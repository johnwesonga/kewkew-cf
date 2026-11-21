import { env as cloudflareEnv } from 'cloudflare:workers';
import { error, fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { createAuth } from '#lib/server/auth';
import { getProfileWorkspaces } from '#lib/server/profile-workspace';

export const load: PageServerLoad = async ({ locals, url }) => {
	if (!locals.user) redirect(303, '/staff/sign-in');
	const organizations = await getProfileWorkspaces((cloudflareEnv as Env).DB, locals.user.id);
	const requested = url.searchParams.get('organization');
	const organization = requested
		? organizations.find((entry) => entry.organizationId === requested)
		: organizations[0] ?? null;
	if (requested && !organization) error(404, 'Workspace not found');
	return {
		organization,
		user: { name: locals.user.name, email: locals.user.email },
		saved: url.searchParams.get('saved') === '1',
		editing: url.searchParams.get('edit') === '1'
	};
};

export const actions: Actions = {
	default: async ({ locals, request, url }) => {
		if (!locals.user) redirect(303, '/staff/sign-in');
		const form = await request.formData();
		const value = form.get('name');
		const name = typeof value === 'string' ? value.trim() : '';
		if (!name || name.length > 100) {
			return fail(400, { name, nameError: 'Enter a name between 1 and 100 characters.', message: '' });
		}
		const env = cloudflareEnv as Env;
		const auth = createAuth(env.DB, url.origin, env.BETTER_AUTH_SECRET);
		try {
			// Only the name is forwarded. Better Auth derives the user from the session.
			await auth.api.updateUser({ body: { name }, headers: request.headers });
		} catch {
			return fail(500, { name, nameError: '', message: 'Your profile could not be saved. Please try again.' });
		}
		const query = new URLSearchParams({ saved: '1' });
		const organization = url.searchParams.get('organization');
		if (organization) query.set('organization', organization);
		redirect(303, `/staff/profile?${query}`);
	}
};
