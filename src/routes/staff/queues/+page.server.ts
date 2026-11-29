import { env as cloudflareEnv } from 'cloudflare:workers';
import { error, fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { and, asc, count, eq, exists, gte, inArray, not, or, sql } from 'drizzle-orm';
import { createDatabase } from '#lib/server/database';
import { filterStaffQueues } from '#lib/server/staff-access';
import { canCloseQueueSession, canOpenQueueSession, resolveSessionTransition, validateQueueConfiguration } from '#lib/server/queue-rules';
import { localOccurrenceDate, resolveManualServiceStart } from '#lib/server/queue-scheduling';
import {
	locations,
	membershipLocationAccess,
	organizationMemberships,
	organizations,
	queueSessionEvents,
	queueSchedules,
	queueSessions,
	queues,
	services,
	tickets
} from '#lib/server/schema';

export const load: PageServerLoad = async ({ locals, url }) => {
	if (!locals.user) redirect(303, '/staff/sign-in');
	const userId = locals.user.id;

	const db = createDatabase((cloudflareEnv as Env).DB);
	const memberships = await db
		.select({
			organizationId: organizations.id,
			organizationName: organizations.name,
			role: organizationMemberships.role
		})
		.from(organizationMemberships)
		.innerJoin(organizations, eq(organizations.id, organizationMemberships.organizationId))
		.where(and(
			eq(organizationMemberships.userId, userId),
			eq(organizationMemberships.status, 'active')
		))
		.orderBy(asc(sql`lower(${organizations.name})`), asc(organizations.id));

	if (memberships.length === 0) redirect(303, '/staff');

	const requestedOrganizationId = url.searchParams.get('organization');
	const organization = requestedOrganizationId
		? memberships.find((membership) => membership.organizationId === requestedOrganizationId)
		: memberships[0];
	if (!organization) error(404, 'Workspace not found');
	if (organization.role !== 'admin') {
		redirect(303, `/staff/live?organization=${encodeURIComponent(organization.organizationId)}`);
	}

	const locationCountRows = organization.role === 'admin'
		? await db.select({ value: count() }).from(locations).where(and(
			eq(locations.organizationId, organization.organizationId),
			exists(db.select({ userId: organizationMemberships.userId }).from(organizationMemberships).where(and(
				eq(organizationMemberships.organizationId, locations.organizationId),
				eq(organizationMemberships.userId, userId),
				eq(organizationMemberships.role, 'admin'),
				eq(organizationMemberships.status, 'active')
			)))
		))
		: await db.select({ value: count() }).from(membershipLocationAccess)
			.innerJoin(locations, and(
				eq(locations.organizationId, membershipLocationAccess.organizationId),
				eq(locations.id, membershipLocationAccess.locationId)
			))
			.innerJoin(organizationMemberships, and(
				eq(organizationMemberships.organizationId, membershipLocationAccess.organizationId),
				eq(organizationMemberships.userId, membershipLocationAccess.userId)
			))
			.where(and(
				eq(membershipLocationAccess.organizationId, organization.organizationId),
				eq(membershipLocationAccess.userId, userId),
				eq(organizationMemberships.role, 'operator'),
				eq(organizationMemberships.status, 'active')
			));

	const rows = await db
		.select({
			id: queues.id,
			organizationId: queues.organizationId,
			publicId: queues.publicId,
			name: queues.name,
			locationId: locations.id,
			locationName: locations.name,
			locationIsActive: locations.isActive,
			serviceId: services.id,
			serviceName: services.name,
			serviceIsActive: services.isActive,
			identityPolicy: queues.identityPolicy,
			isActive: queues.isActive,
			activeTicketCapacity: queues.activeTicketCapacity,
			scheduleEnabled: sql<number>`COALESCE((SELECT enabled FROM queue_schedules WHERE queue_id = ${queues.id}), 0)`,
			sessionId: queueSessions.id,
			sessionState: queueSessions.state
		})
		.from(queues)
		.innerJoin(locations, and(
			eq(locations.organizationId, queues.organizationId),
			eq(locations.id, queues.locationId)
		))
		.innerJoin(services, and(
			eq(services.organizationId, queues.organizationId),
			eq(services.id, queues.serviceId),
			eq(services.locationId, queues.locationId)
		))
		.leftJoin(queueSessions, and(
			eq(queueSessions.organizationId, queues.organizationId),
			eq(queueSessions.queueId, queues.id),
			sql`${queueSessions.state} IN ('open', 'paused')`
		))
		.where(and(
			eq(queues.organizationId, organization.organizationId),
			exists(db.select({ userId: organizationMemberships.userId })
				.from(organizationMemberships)
				.where(and(
					eq(organizationMemberships.organizationId, queues.organizationId),
					eq(organizationMemberships.userId, userId),
					eq(organizationMemberships.role, 'admin'),
					eq(organizationMemberships.status, 'active')
				)))
		))
		.orderBy(asc(sql`lower(${locations.name})`), asc(sql`lower(${queues.name})`), asc(queues.id));
	const assignedLocationRows: { locationId: string }[] = [];
	const visibleQueues = filterStaffQueues(rows, {
		organizationId: organization.organizationId,
		role: organization.role,
		status: 'active',
		locationIds: assignedLocationRows.map((row) => row.locationId)
	});

	const queueLocations = organization.role === 'admin'
		? await db.select({ id: locations.id, name: locations.name, isActive: locations.isActive, timezone: locations.timezone })
			.from(locations)
			.where(eq(locations.organizationId, organization.organizationId))
			.orderBy(asc(sql`lower(${locations.name})`), asc(locations.id))
		: [];
	const queueServices = organization.role === 'admin'
		? await db.select({ id: services.id, locationId: services.locationId, name: services.name, isActive: services.isActive })
			.from(services)
			.where(eq(services.organizationId, organization.organizationId))
			.orderBy(asc(sql`lower(${services.name})`), asc(services.id))
		: [];
	const now = Date.now();
	const blockedOccurrences = queueLocations.length === 0 ? [] : await db
		.select({
			queueId: queueSessions.queueId,
			queueName: queues.name,
			occurrenceDate: queueSessions.occurrenceKey
		})
		.from(queueSessions)
		.innerJoin(queues, and(eq(queues.id, queueSessions.queueId), eq(queues.organizationId, queueSessions.organizationId)))
		.where(and(
			eq(queueSessions.organizationId, organization.organizationId),
			eq(queueSessions.occurrenceStatus, 'blocked'),
			or(...queueLocations.map((location) => and(
				eq(queues.locationId, location.id),
				gte(queueSessions.occurrenceKey, localOccurrenceDate(now, location.timezone))
			)))
		))
		.orderBy(asc(queueSessions.occurrenceKey)).limit(20);

	return {
		user: { name: locals.user.name, email: locals.user.email },
		organizations: memberships,
		organization,
		locationCount: locationCountRows[0]?.value ?? 0,
		queues: visibleQueues.map((queue) => ({
			...queue,
			transitionRequestId: queue.sessionId ? crypto.randomUUID() : null
		})),
		queueLocations,
		queueServices,
		blockedOccurrences,
		createRequestId: organization.role === 'admin' ? crypto.randomUUID() : null,
		created: url.searchParams.get('created') === '1',
		deleted: url.searchParams.get('deleted') === '1',
		updated: url.searchParams.get('updated') === '1',
		opened: url.searchParams.get('opened') === '1',
		sessionUpdated: url.searchParams.get('sessionUpdated'),
		sessionUnchanged: url.searchParams.get('sessionUnchanged') === '1',
		sessionCloseBlocked: url.searchParams.get('sessionCloseBlocked') === '1'
	};
};

export const actions: Actions = {
	changeSessionState: async ({ locals, request, url }) => {
		if (!locals.user) redirect(303, '/staff/sign-in');
		const form = await request.formData();
		const queueId = String(form.get('queueId') ?? '');
		const organizationId = url.searchParams.get('organization') ?? '';
		const requestedReturnTo = String(form.get('returnTo') ?? '');
		const boardReturnPath = `/staff/queues/${encodeURIComponent(queueId)}/board`;
		const returnPath = requestedReturnTo === '/staff/live'
			? '/staff/live'
			: requestedReturnTo === boardReturnPath
				? boardReturnPath
				: '/staff/queues';
		const returnTo = (result: string) => `${returnPath}?organization=${encodeURIComponent(organizationId)}&${result}`;
		const sessionId = String(form.get('sessionId') ?? '');
		const requestId = String(form.get('requestId') ?? '');
		const transition = String(form.get('transition') ?? '');
		const invalid = (message: string, status = 400) => fail(status, { message });
		if (!organizationId || !queueId || !sessionId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestId) || !['pause', 'resume', 'close'].includes(transition)) {
			return invalid('This session form has expired. Reload the page and try again.');
		}

		const db = createDatabase((cloudflareEnv as Env).DB);
		const userId = locals.user.id;
		const adminAccess = exists(db.select({ userId: organizationMemberships.userId })
			.from(organizationMemberships)
			.where(and(
				eq(organizationMemberships.organizationId, queueSessions.organizationId),
				eq(organizationMemberships.userId, userId),
				eq(organizationMemberships.role, 'admin'),
				eq(organizationMemberships.status, 'active')
			)));
		const operatorAccess = exists(db.select({ userId: membershipLocationAccess.userId })
			.from(membershipLocationAccess)
			.innerJoin(organizationMemberships, and(
				eq(organizationMemberships.organizationId, membershipLocationAccess.organizationId),
				eq(organizationMemberships.userId, membershipLocationAccess.userId)
			))
			.innerJoin(queues, and(
				eq(queues.organizationId, membershipLocationAccess.organizationId),
				eq(queues.locationId, membershipLocationAccess.locationId),
				eq(queues.id, queueSessions.queueId)
			))
			.where(and(
				eq(membershipLocationAccess.organizationId, queueSessions.organizationId),
				eq(membershipLocationAccess.userId, userId),
				eq(organizationMemberships.role, 'operator'),
				eq(organizationMemberships.status, 'active')
			)));
		const access = or(adminAccess, operatorAccess);
		const session = await db.select({ state: queueSessions.state })
			.from(queueSessions)
			.innerJoin(queues, and(
				eq(queues.organizationId, queueSessions.organizationId),
				eq(queues.id, queueSessions.queueId)
			))
			.where(and(
				eq(queueSessions.id, sessionId),
				eq(queueSessions.queueId, queueId),
				eq(queueSessions.organizationId, organizationId),
				access
			))
			.get();
		if (!session) error(404, 'Session not found');
		const priorRequest = await db.select({ id: queueSessionEvents.id })
			.from(queueSessionEvents)
			.where(eq(queueSessionEvents.requestId, requestId))
			.get();
		if (priorRequest) redirect(303, returnTo('sessionUnchanged=1'));
		const resolvedTransition = resolveSessionTransition(session.state, transition as 'pause' | 'resume' | 'close');
		if (!resolvedTransition) return invalid('Closed sessions cannot be paused, resumed, or closed again.', 409);
		const { nextState, changed } = resolvedTransition;
		if (!changed) {
			redirect(303, returnTo('sessionUnchanged=1'));
		}

		const now = new Date().toISOString();
		const update = db.update(queueSessions)
			.set({ state: nextState, transitionRequestId: requestId, closedAt: nextState === 'closed' ? now : null })
			.where(and(
				eq(queueSessions.id, sessionId),
				eq(queueSessions.queueId, queueId),
				eq(queueSessions.organizationId, organizationId),
				eq(queueSessions.state, session.state),
				not(exists(db.select({ id: queueSessionEvents.id }).from(queueSessionEvents).where(eq(queueSessionEvents.requestId, requestId)))),
				...(nextState === 'closed' ? [not(exists(db.select({ id: tickets.id }).from(tickets).where(and(
					eq(tickets.queueSessionId, sessionId),
					inArray(tickets.status, ['waiting', 'called', 'serving'])
				))))] : []),
				access
			));
		const event = db.insert(queueSessionEvents).select(db.select({
			id: sql<string>`${crypto.randomUUID()}`.as('id'),
			organizationId: queueSessions.organizationId,
			queueId: queueSessions.queueId,
			sessionId: queueSessions.id,
			fromState: sql<'open' | 'paused'>`${session.state}`.as('from_state'),
			toState: queueSessions.state,
			actorUserId: sql<string>`${userId}`.as('actor_user_id'),
			requestId: sql<string>`${requestId}`.as('request_id'),
			occurredAt: sql<string>`${now}`.as('occurred_at')
		}).from(queueSessions).where(and(
			eq(queueSessions.id, sessionId),
			eq(queueSessions.organizationId, organizationId),
			eq(queueSessions.state, nextState),
			eq(queueSessions.transitionRequestId, requestId)
		))).onConflictDoNothing();
		const result = await db.batch([update, event]);
		if (result[0]?.meta.changes !== 1) {
			if (nextState === 'closed') {
				const activeTickets = await db.select({ status: tickets.status }).from(tickets).where(and(
					eq(tickets.queueSessionId, sessionId),
					inArray(tickets.status, ['waiting', 'called', 'serving'])
				));
				if (!canCloseQueueSession(activeTickets.map(({ status }) => status))) {
					redirect(303, returnTo('sessionCloseBlocked=1'));
				}
			}
			const current = await db.select({ state: queueSessions.state }).from(queueSessions).where(and(
				eq(queueSessions.id, sessionId),
				eq(queueSessions.organizationId, organizationId)
			)).get();
			if (current?.state === nextState) redirect(303, returnTo('sessionUnchanged=1'));
			return invalid('The session changed before this request completed. Refresh the page and try again.', 409);
		}

		redirect(303, returnTo(`sessionUpdated=${nextState}`));
	},
	openSession: async ({ locals, request, url }) => {
		if (!locals.user) redirect(303, '/staff/sign-in');
		const form = await request.formData();
		const organizationId = url.searchParams.get('organization') ?? '';
		const returnPath = String(form.get('returnTo') ?? '') === '/staff/live' ? '/staff/live' : '/staff/queues';
		const returnTo = (result: string) => `${returnPath}?organization=${encodeURIComponent(organizationId)}&${result}`;
		const queueId = String(form.get('queueId') ?? '');
		const openRequestId = String(form.get('openRequestId') ?? '');
		const scheduledServiceStartDate = String(form.get('scheduledServiceStartDate') ?? '');
		const scheduledServiceStartTime = String(form.get('scheduledServiceStartTime') ?? '');
		const invalid = (message: string, status = 400) => fail(status, { message });
		if (!organizationId || !queueId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(openRequestId)) {
			return invalid('This session form has expired. Reload the page and try again.');
		}

		const db = createDatabase((cloudflareEnv as Env).DB);
		const userId = locals.user.id;
		const adminAccess = exists(db.select({ userId: organizationMemberships.userId })
			.from(organizationMemberships)
			.where(and(
				eq(organizationMemberships.organizationId, queues.organizationId),
				eq(organizationMemberships.userId, userId),
				eq(organizationMemberships.role, 'admin'),
				eq(organizationMemberships.status, 'active')
			)));
		const operatorAccess = exists(db.select({ userId: membershipLocationAccess.userId })
			.from(membershipLocationAccess)
			.innerJoin(organizationMemberships, and(
				eq(organizationMemberships.organizationId, membershipLocationAccess.organizationId),
				eq(organizationMemberships.userId, membershipLocationAccess.userId)
			))
			.where(and(
				eq(membershipLocationAccess.organizationId, queues.organizationId),
				eq(membershipLocationAccess.locationId, queues.locationId),
				eq(membershipLocationAccess.userId, userId),
				eq(organizationMemberships.role, 'operator'),
				eq(organizationMemberships.status, 'active')
			)));
		const access = or(adminAccess, operatorAccess);
		const eligibleQueue = await db.select({
			queueActive: queues.isActive,
			locationActive: locations.isActive,
			serviceActive: services.isActive,
			timezone: locations.timezone,
			scheduleEnabled: sql<number>`COALESCE((SELECT enabled FROM queue_schedules WHERE queue_id = ${queues.id}), 0)`
		})
			.from(queues)
			.innerJoin(locations, and(
				eq(locations.organizationId, queues.organizationId),
				eq(locations.id, queues.locationId)
			))
			.innerJoin(services, and(
				eq(services.organizationId, queues.organizationId),
				eq(services.id, queues.serviceId),
				eq(services.locationId, queues.locationId)
			))
			.where(and(
				eq(queues.id, queueId),
				eq(queues.organizationId, organizationId),
				access
			))
			.get();
		if (!eligibleQueue) error(404, 'Queue not found');
		if (eligibleQueue.scheduleEnabled === 1) return invalid('Disable the recurring schedule before opening a manual session.');
		if (!canOpenQueueSession(eligibleQueue.queueActive, eligibleQueue.locationActive, eligibleQueue.serviceActive)) {
			return invalid('Activate the queue, location, and service before opening a session.');
		}
		const scheduledStart = resolveManualServiceStart(
			scheduledServiceStartDate,
			scheduledServiceStartTime,
			eligibleQueue.timezone
		);
		if (!scheduledStart.valid) return invalid(scheduledStart.message);

		const now = new Date().toISOString();
		const currentSession = db.select({ id: queueSessions.id })
			.from(queueSessions)
			.where(and(
				eq(queueSessions.organizationId, queues.organizationId),
				eq(queueSessions.queueId, queues.id),
				sql`${queueSessions.state} IN ('open', 'paused')`
			));
		const inserted = await db.insert(queueSessions).select(
			db.select({
				id: sql<string>`${crypto.randomUUID()}`.as('id'),
				organizationId: queues.organizationId,
				queueId: queues.id,
				state: sql<'open'>`'open'`.as('state'),
				openedAt: sql<string>`${now}`.as('opened_at'),
				closedAt: sql<null>`NULL`.as('closed_at'),
				openRequestId: sql<string>`${openRequestId}`.as('open_request_id'),
				transitionRequestId: sql<null>`NULL`.as('transition_request_id'),
				nextTicketNumber: sql<number>`1`.as('next_ticket_number'),
				nextQueueSequence: sql<number>`1`.as('next_queue_sequence'),
				lastJoinAttemptDigest: sql<null>`NULL`.as('last_join_attempt_digest'),
				scheduleId: sql<null>`NULL`.as('schedule_id'),
				scheduleVersion: sql<null>`NULL`.as('schedule_version'),
				occurrenceKey: sql<null>`NULL`.as('occurrence_key'),
				signupOpensAt: sql<null>`NULL`.as('signup_opens_at'),
				scheduledServiceStartAt: sql<string | null>`${scheduledStart.timestamp}`.as('scheduled_service_start_at'),
				occurrenceTicketCap: sql<null>`NULL`.as('occurrence_ticket_cap'),
				occurrenceStatus: sql<'active'>`'active'`.as('occurrence_status')
			})
				.from(queues)
				.innerJoin(locations, and(
					eq(locations.organizationId, queues.organizationId),
					eq(locations.id, queues.locationId)
				))
				.innerJoin(services, and(
					eq(services.organizationId, queues.organizationId),
					eq(services.id, queues.serviceId),
					eq(services.locationId, queues.locationId)
				))
				.where(and(
					eq(queues.id, queueId),
					eq(queues.organizationId, organizationId),
					eq(queues.isActive, 1),
					eq(locations.isActive, 1),
					eq(services.isActive, 1),
					eq(locations.timezone, eligibleQueue.timezone),
					access,
					not(exists(db.select({ id: queueSchedules.id }).from(queueSchedules).where(and(
						eq(queueSchedules.organizationId, queues.organizationId),
						eq(queueSchedules.queueId, queues.id),
						eq(queueSchedules.enabled, 1)
					)))),
					not(exists(currentSession))
				))
		).onConflictDoNothing().run();

		if (inserted.meta.changes === 0) {
			const priorRequest = await db.select({ id: queueSessions.id })
				.from(queueSessions)
				.where(and(
					eq(queueSessions.organizationId, organizationId),
					eq(queueSessions.queueId, queueId),
					eq(queueSessions.openRequestId, openRequestId)
				))
				.get();
			if (priorRequest) redirect(303, returnTo('opened=1'));

			const existing = await db.select({ id: queueSessions.id })
				.from(queueSessions)
				.where(and(
					eq(queueSessions.organizationId, organizationId),
					eq(queueSessions.queueId, queueId),
					sql`${queueSessions.state} IN ('open', 'paused')`
				))
				.get();
			if (existing) return invalid('A session is already open or paused for this queue.', 409);
			return invalid('The queue changed before the session could open. Refresh the page and try again.', 409);
		}

		redirect(303, returnTo('opened=1'));
	},
	setQueueActive: async ({ locals, request, url }) => {
		if (!locals.user) redirect(303, '/staff/sign-in');
		const form = await request.formData();
		const organizationId = url.searchParams.get('organization') ?? '';
		const queueId = String(form.get('queueId') ?? '');
		const activeValue = String(form.get('active') ?? '');
		if (!organizationId || !queueId || (activeValue !== '0' && activeValue !== '1')) {
			return fail(400, { activationMessage: 'Choose a valid queue activation change.' });
		}

		const db = createDatabase((cloudflareEnv as Env).DB);
		const result = await db.update(queues)
			.set({ isActive: Number(activeValue), updatedAt: new Date().toISOString() })
			.where(and(
				eq(queues.id, queueId),
				eq(queues.organizationId, organizationId),
				exists(db.select({ userId: organizationMemberships.userId })
					.from(organizationMemberships)
					.where(and(
						eq(organizationMemberships.organizationId, queues.organizationId),
						eq(organizationMemberships.userId, locals.user.id),
						eq(organizationMemberships.role, 'admin'),
						eq(organizationMemberships.status, 'active')
					)))
			))
			.run();
		if (result.meta.changes !== 1) error(404, 'Queue not found');

		redirect(303, `/staff/queues?organization=${encodeURIComponent(organizationId)}&updated=1`);
	},
	createQueue: async ({ locals, request, url }) => {
		if (!locals.user) redirect(303, '/staff/sign-in');
		const userId = locals.user.id;
		const form = await request.formData();
		const organizationId = url.searchParams.get('organization') ?? '';
		const name = String(form.get('queueName') ?? '').trim();
		const locationId = String(form.get('locationId') ?? '');
		const serviceId = String(form.get('serviceId') ?? '');
		const identityPolicy = String(form.get('identityPolicy') ?? '');
		const capacityInput = String(form.get('activeTicketCapacity') ?? '').trim();
		const createRequestId = String(form.get('createRequestId') ?? '');
		const values = { queueName: name, locationId, serviceId, identityPolicy, activeTicketCapacity: capacityInput, createRequestId };
		const invalid = (message: string) => fail(400, { message, ...values });

		if (!organizationId) error(404, 'Workspace not found');
		if (!locationId || !serviceId) return invalid('Choose a location and service.');
		const configuration = validateQueueConfiguration({ name, identityPolicy, capacityInput });
		if (!configuration.valid) return invalid(configuration.message);
		if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(createRequestId)) {
			return invalid('This form has expired. Reload the page and try again.');
		}

		const db = createDatabase((cloudflareEnv as Env).DB);
		const adminMembership = await db.select({ userId: organizationMemberships.userId })
			.from(organizationMemberships)
			.where(and(
				eq(organizationMemberships.organizationId, organizationId),
				eq(organizationMemberships.userId, userId),
				eq(organizationMemberships.role, 'admin'),
				eq(organizationMemberships.status, 'active')
			))
			.get();
		if (!adminMembership) error(404, 'Workspace not found');

		const validSelection = await db.select({ locationId: locations.id })
			.from(locations)
			.innerJoin(services, and(
				eq(services.organizationId, locations.organizationId),
				eq(services.locationId, locations.id),
				eq(services.id, serviceId)
			))
			.where(and(
				eq(locations.organizationId, organizationId),
				eq(locations.id, locationId)
			))
			.get();
		if (!validSelection) return invalid('Choose a service that belongs to the selected location.');

		const queueId = crypto.randomUUID();
		const publicId = crypto.randomUUID().replaceAll('-', '');
		const now = new Date().toISOString();
		const inserted = await db.insert(queues).select(
			db.select({
				id: sql<string>`${queueId}`.as('id'),
				publicId: sql<string>`${publicId}`.as('public_id'),
				organizationId: sql<string>`${organizationId}`.as('organization_id'),
				locationId: sql<string>`${locationId}`.as('location_id'),
				serviceId: sql<string>`${serviceId}`.as('service_id'),
				name: sql<string>`${configuration.value.name}`.as('name'),
				identityPolicy: sql<'anonymous' | 'name_required'>`${configuration.value.identityPolicy}`.as('identity_policy'),
				activeTicketCapacity: configuration.value.activeTicketCapacity !== null ? sql<number>`${configuration.value.activeTicketCapacity}`.as('active_ticket_capacity') : sql<null>`NULL`.as('active_ticket_capacity'),
				isActive: sql<number>`0`.as('is_active'),
				createdByUserId: sql<string>`${userId}`.as('created_by_user_id'),
				createRequestId: sql<string>`${createRequestId}`.as('create_request_id'),
				createdAt: sql<string>`${now}`.as('created_at'),
				updatedAt: sql<string>`${now}`.as('updated_at')
			})
				.from(organizationMemberships)
				.innerJoin(locations, and(
					eq(locations.organizationId, organizationMemberships.organizationId),
					eq(locations.id, locationId)
				))
				.innerJoin(services, and(
					eq(services.organizationId, locations.organizationId),
					eq(services.locationId, locations.id),
					eq(services.id, serviceId)
				))
				.where(and(
					eq(organizationMemberships.organizationId, organizationId),
					eq(organizationMemberships.userId, userId),
					eq(organizationMemberships.role, 'admin'),
					eq(organizationMemberships.status, 'active')
				))
		).onConflictDoNothing({ target: [queues.organizationId, queues.createdByUserId, queues.createRequestId] }).run();

		if (inserted.meta.changes === 0) {
			const existing = await db.select({ id: queues.id }).from(queues).where(and(
				eq(queues.organizationId, organizationId),
				eq(queues.createdByUserId, userId),
				eq(queues.createRequestId, createRequestId)
			)).get();
			if (!existing) error(404, 'Workspace not found');
		}

		redirect(303, `/staff/queues?organization=${encodeURIComponent(organizationId)}&created=1`);
	}
};
