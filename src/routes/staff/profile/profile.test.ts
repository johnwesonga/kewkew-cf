import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RequestEvent } from '@sveltejs/kit';

const { updateUser, getProfileWorkspaces } = vi.hoisted(() => ({ updateUser: vi.fn(), getProfileWorkspaces: vi.fn() }));
vi.mock('cloudflare:workers', () => ({ env: { DB: {}, BETTER_AUTH_SECRET: 'test' } }));
vi.mock('#lib/server/auth', () => ({ createAuth: () => ({ api: { updateUser } }) }));

vi.mock('#lib/server/profile-workspace', () => ({ getProfileWorkspaces }));

import { actions, load } from './+page.server';

type ProfileEvent = Parameters<NonNullable<typeof actions.default>>[0];
function event(name = 'Jordan', signedIn = true): ProfileEvent {
	const body = new FormData();
	body.set('name', name);
	body.set('userId', 'someone-else');
	body.set('email', 'attacker@example.com');
	body.set('role', 'admin');
	return {
		locals: { user: signedIn ? { id: 'current-user', name: 'Original', email: 'staff@example.com', password: 'private' } : null },
		url: new URL('https://example.com/staff/profile'),
		request: new Request('https://example.com/staff/profile', { method: 'POST', body, headers: { cookie: 'session=test' } })
	} as unknown as ProfileEvent;
}

beforeEach(() => { updateUser.mockReset(); getProfileWorkspaces.mockReset().mockResolvedValue([]); });

describe('personal profile', () => {
	it('requires authentication for reads and writes', async () => {
		const input = event('Jordan', false);
		await expect(load(input as RequestEvent as Parameters<typeof load>[0])).rejects.toMatchObject({ status: 303, location: '/staff/sign-in' });
		await expect(actions.default!(input)).rejects.toMatchObject({ status: 303, location: '/staff/sign-in' });
		expect(updateUser).not.toHaveBeenCalled();
	});

	it('returns only the name and email needed for display', async () => {
		expect(await load(event() as RequestEvent as Parameters<typeof load>[0])).toEqual({
			user: { name: 'Original', email: 'staff@example.com' }, saved: false, editing: false, organization: null
		});
	});

	it.each(['admin', 'operator'])('retains the selected workspace and its authorized %s role', async (role) => {
		const selected = { organizationId: 'second', organizationName: 'Second', role, locationCount: 2 };
		getProfileWorkspaces.mockResolvedValue([{ organizationId: 'first', role: 'operator', locationCount: 1 }, selected]);
		const input = event();
		input.url.searchParams.set('organization', 'second');
		expect(await load(input as Parameters<typeof load>[0])).toMatchObject({ organization: selected });
		expect(getProfileWorkspaces).toHaveBeenCalledWith({}, 'current-user');
	});

	it('uses the first active membership for a direct profile visit', async () => {
		const organization = { organizationId: 'first', role: 'admin', locationCount: 3 };
		getProfileWorkspaces.mockResolvedValue([organization]);
		expect(await load(event() as Parameters<typeof load>[0])).toMatchObject({ organization });
	});

	it('opens edit mode without losing the selected workspace', async () => {
		const organization = { organizationId: 'second', role: 'admin', locationCount: 2 };
		getProfileWorkspaces.mockResolvedValue([organization]);
		const input = event();
		input.url.searchParams.set('organization', 'second');
		input.url.searchParams.set('edit', '1');
		expect(await load(input as Parameters<typeof load>[0])).toMatchObject({ editing: true, organization });
	});

	it('rejects an inaccessible or suspended workspace instead of displaying its navigation', async () => {
		const input = event();
		input.url.searchParams.set('organization', 'unavailable');
		await expect(load(input as Parameters<typeof load>[0])).rejects.toMatchObject({ status: 404 });
	});

	it('preserves the workspace after saving', async () => {
		const input = event();
		input.url.searchParams.set('organization', 'second');
		await expect(actions.default!(input)).rejects.toMatchObject({ location: '/staff/profile?saved=1&organization=second' });
	});

	it.each(['   ', 'x'.repeat(101)])('rejects invalid names before writing', async (name) => {
		expect(await actions.default!(event(name))).toMatchObject({ status: 400, data: { name: name.trim(), nameError: expect.any(String) } });
		expect(updateUser).not.toHaveBeenCalled();
	});

	it('saves a trimmed name using session headers and ignores injected identity and access fields', async () => {
		const input = event('  Jordan Lee  ');
		await expect(actions.default!(input)).rejects.toMatchObject({ status: 303, location: '/staff/profile?saved=1' });
		expect(updateUser).toHaveBeenCalledExactlyOnceWith({ body: { name: 'Jordan Lee' }, headers: input.request.headers });
	});

	it('accepts the maximum name length', async () => {
		await expect(actions.default!(event('x'.repeat(100)))).rejects.toMatchObject({ status: 303 });
		expect(updateUser).toHaveBeenCalledOnce();
	});

	it('preserves input and hides internal errors when persistence fails', async () => {
		updateUser.mockRejectedValue(new Error('private database detail'));
		expect(await actions.default!(event('Jordan'))).toMatchObject({ status: 500, data: { name: 'Jordan', message: 'Your profile could not be saved. Please try again.' } });
	});
});
