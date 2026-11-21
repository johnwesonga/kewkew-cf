import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFile, readdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { getPlatformProxy, unstable_splitSqlQuery, type PlatformProxy } from 'wrangler';

// Supply a real local D1 binding at the runtime import boundary. Route SQL is unmocked.
const { runtime } = vi.hoisted(() => ({ runtime: { DB: undefined as D1Database | undefined } }));
vi.mock('cloudflare:workers', () => ({ env: runtime }));
import { actions } from './+page.server';

type ActionEvent = Parameters<NonNullable<typeof actions.changeSessionState>>[0];
let proxy: PlatformProxy<{ DB: D1Database }> | undefined;
let database: D1Database;

async function run(sql: string, ...values: (string | number)[]) {
	return database.prepare(sql).bind(...values).run();
}

beforeEach(async () => {
	proxy = await getPlatformProxy<{ DB: D1Database }>({
		configPath: resolve('tests/fixtures/wrangler.json'),
		persist: false,
		remoteBindings: false,
		envFiles: []
	});
	database = proxy.env.DB;
	runtime.DB = database;
	// Apply the committed schema in filename order, including both existing 0014 migrations.
	for (const file of (await readdir('migrations')).filter((file) => file.endsWith('.sql')).sort()) {
		const sql = await readFile(resolve('migrations', file), 'utf8');
		await database.batch(unstable_splitSqlQuery(sql).map((statement) => database.prepare(statement)));
	}
	await run("INSERT INTO organizations (id, name) VALUES ('org-a', 'A'), ('org-b', 'B')");
	for (const user of ['admin', 'operator', 'unassigned', 'suspended', 'outsider']) {
		await run('INSERT INTO users (id, name, email) VALUES (?, ?, ?)', user, user, `${user}@example.test`);
		await run('INSERT INTO organization_memberships (organization_id, user_id, role, status) VALUES (?, ?, ?, ?)',
			user === 'outsider' ? 'org-b' : 'org-a', user,
			['admin', 'suspended', 'outsider'].includes(user) ? 'admin' : 'operator',
			user === 'suspended' ? 'suspended' : 'active');
	}
	for (const [organization, location] of [['org-a', 'east'], ['org-a', 'west'], ['org-b', 'other']]) {
		await run("INSERT INTO locations (id, organization_id, name, timezone) VALUES (?, ?, ?, 'UTC')", location, organization, location);
	}
	await run("INSERT INTO membership_location_access (organization_id, user_id, location_id) VALUES ('org-a', 'operator', 'east'), ('org-a', 'unassigned', 'west')");
	await run("INSERT INTO services (id, organization_id, location_id, name) VALUES ('service', 'org-a', 'east', 'Service')");
	await run("INSERT INTO queues (id, organization_id, location_id, service_id, name, identity_policy) VALUES ('queue', 'org-a', 'east', 'service', 'Queue', 'anonymous')");
	await run("INSERT INTO queue_sessions (id, organization_id, queue_id, state) VALUES ('session', 'org-a', 'queue', 'open')");
}, 30_000);

afterEach(async () => {
	runtime.DB = undefined;
	await proxy?.dispose();
	proxy = undefined;
});

function change(user: string | null = 'admin', transition = 'pause', requestId = crypto.randomUUID(), organization = 'org-a') {
	const form = new FormData();
	for (const [key, value] of Object.entries({ queueId: 'queue', sessionId: 'session', requestId, transition })) form.set(key, value);
	const event = {
		locals: { user: user ? { id: user } : null },
		url: new URL(`https://example.test/staff/queues?organization=${organization}`),
		request: new Request('https://example.test/staff/queues', { method: 'POST', body: form })
	} as ActionEvent;
	return actions.changeSessionState!(event);
}

async function snapshot() {
	return {
		session: await database.prepare("SELECT state, closed_at, transition_request_id FROM queue_sessions WHERE id = 'session'").first(),
		events: (await database.prepare('SELECT * FROM queue_session_events ORDER BY occurred_at, id').all()).results
	};
}

// Interleave a real committed database change immediately before the route's mutation batch.
function beforeMutation(callback: () => Promise<unknown>) {
	runtime.DB = new Proxy(database, {
		get(target, key) {
			if (key === 'batch') return async (statements: D1PreparedStatement[]) => {
				await callback();
				return target.batch(statements);
			};
			const value = Reflect.get(target, key);
			return typeof value === 'function' ? value.bind(target) : value;
		}
	});
}

describe('queue session state actions against local D1', () => {
	it.each(['admin', 'operator'])('allows an authorized %s and persists the matching audit event', async (user) => {
		const requestId = crypto.randomUUID();
		await expect(change(user, 'pause', requestId)).rejects.toMatchObject({ status: 303, location: expect.stringContaining('sessionUpdated=paused') });
		const result = await snapshot();
		expect(result.session).toMatchObject({ state: 'paused', closed_at: null, transition_request_id: requestId });
		expect(result.events).toHaveLength(1);
		expect(result.events[0]).toMatchObject({ organization_id: 'org-a', queue_id: 'queue', session_id: 'session', actor_user_id: user, from_state: 'open', to_state: 'paused', request_id: requestId });
	});

	it.each(['unassigned', 'suspended', 'outsider'])('rejects %s without changing persisted state or history', async (user) => {
		const before = await snapshot();
		await expect(change(user)).rejects.toMatchObject({ status: 404 });
		expect(await snapshot()).toEqual(before);
	});

	it('rejects unauthenticated actions without writes', async () => {
		const before = await snapshot();
		await expect(change(null)).rejects.toMatchObject({ status: 303, location: '/staff/sign-in' });
		expect(await snapshot()).toEqual(before);
	});

	it('rejects a session paired with the wrong organization', async () => {
		const before = await snapshot();
		await expect(change('outsider', 'pause', crypto.randomUUID(), 'org-b')).rejects.toMatchObject({ status: 404 });
		expect(await snapshot()).toEqual(before);
	});

	it('does not repeat an earlier request even after another transition', async () => {
		const requestId = crypto.randomUUID();
		await expect(change('admin', 'pause', requestId)).rejects.toMatchObject({ status: 303 });
		await expect(change('admin', 'resume')).rejects.toMatchObject({ status: 303 });
		const before = await snapshot();
		await expect(change('admin', 'pause', requestId)).rejects.toMatchObject({ status: 303, location: expect.stringContaining('sessionUnchanged=1') });
		expect(await snapshot()).toEqual(before);
		expect(before.events).toHaveLength(2);
	});

	it('records only one transition when two pause requests compete', async () => {
		const outcomes = await Promise.allSettled([change(), change()]);
		for (const outcome of outcomes) {
			expect(outcome).toMatchObject({ status: 'rejected', reason: { status: 303 } });
		}
		const result = await snapshot();
		expect(result.session).toMatchObject({ state: 'paused' });
		expect(result.events).toHaveLength(1);
	});

	it('closes an empty session with its timestamp and audit event', async () => {
		await expect(change('admin', 'close')).rejects.toMatchObject({ status: 303, location: expect.stringContaining('sessionUpdated=closed') });
		const result = await snapshot();
		expect(result.session).toMatchObject({ state: 'closed', closed_at: expect.any(String) });
		expect(result.events).toHaveLength(1);
		expect(result.events[0]).toMatchObject({ from_state: 'open', to_state: 'closed', actor_user_id: 'admin' });
	});

	it.each(['waiting', 'called', 'serving'])('refuses closure when a %s ticket arrives after the initial read', async (status) => {
		beforeMutation(() => run(`INSERT INTO tickets (
			id, organization_id, queue_id, queue_session_id, ticket_number, queue_sequence,
			join_attempt_digest, status, identity_policy, joined_at, created_at, updated_at
		) VALUES ('ticket', 'org-a', 'queue', 'session', 1, 1, 'join', ?, 'anonymous', ?, ?, ?)`,
		status, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z'));
		const before = await snapshot();
		await expect(change('admin', 'close')).rejects.toMatchObject({ status: 303, location: expect.stringContaining('sessionCloseBlocked=1') });
		expect(await snapshot()).toEqual(before);
	});

	it('rechecks authorization in the write after membership suspension', async () => {
		beforeMutation(() => run("UPDATE organization_memberships SET status = 'suspended' WHERE user_id = 'admin'"));
		const before = await snapshot();
		expect(await change()).toMatchObject({ status: 409 });
		expect(await snapshot()).toEqual(before);
	});

	it('rechecks operator location access in the write after assignment removal', async () => {
		beforeMutation(() => run("DELETE FROM membership_location_access WHERE user_id = 'operator'"));
		const before = await snapshot();
		expect(await change('operator')).toMatchObject({ status: 409 });
		expect(await snapshot()).toEqual(before);
	});

	it('rolls back the session update if audit insertion fails', async () => {
		await database.prepare("CREATE TRIGGER reject_session_event BEFORE INSERT ON queue_session_events BEGIN SELECT RAISE(ABORT, 'injected audit failure'); END").run();
		const before = await snapshot();
		await expect(change()).rejects.toThrow('injected audit failure');
		expect(await snapshot()).toEqual(before);
	});
});
