<script lang="ts">
	import { enhance } from '$app/forms';
	import { tick } from 'svelte';
	import StaffAvatar from '#lib/StaffAvatar.svelte';
	import type { PageProps } from './$types';
	import StaffSidebar from '#lib/StaffSidebar.svelte';
	import StaffAccountChip from '#lib/StaffAccountChip.svelte';
	let { data, form }: PageProps = $props();
	let saving = $state(false);
	let nameInput = $state<HTMLInputElement>();
	let editing = $derived(data.editing || !!form);
	$effect(() => {
		if (editing && nameInput) nameInput.focus();
	});
	let profileUrl = $derived(data.organization ? `/staff/profile?organization=${encodeURIComponent(data.organization.organizationId)}` : '/staff/profile');
</script>

<svelte:head><title>My profile · Kewkew</title></svelte:head>

<div class="staff-shell">
	<header class="topbar">
		<a class="brand" href="/staff/live" aria-label="Kewkew staff workspace">
			<span class="brand-mark" aria-hidden="true">k</span>
			<span class="brand-name">Kewkew<small>Queue, without the wait</small></span>
		</a>
		<div class="staff-header-actions">
			{#if data.organization}<span class="staff-current-organization">{data.organization.organizationName}</span>{/if}
			<StaffAccountChip name={data.user.name} email={data.user.email} organizationId={data.organization?.organizationId} />
			<form method="POST" action="/staff?/signOut"><button class="staff-signout" type="submit">Sign out</button></form>
		</div>
	</header>
	<div class="staff-workspace">
		<StaffSidebar organizationId={data.organization?.organizationId ?? null} organizationRole={data.organization?.role ?? null} locationCount={data.organization?.locationCount ?? 0} active="profile" />
		<main class="staff-content"><div class="staff-page">
			<header class="staff-page-heading"><div><p class="eyebrow">Your account</p><h1>My profile</h1><p class="staff-page-subhead">Keep your name up to date across your organizations.</p></div></header>
			{#if data.saved && !editing}<div class="profile-notice" role="status"><strong>Profile updated</strong><span>Your changes have been saved.</span></div>{/if}
			<section class="staff-card profile-card" aria-labelledby="profile-details-title">
				<div class="profile-card-heading">
					<div><h2 id="profile-details-title">Personal details</h2><p>Your name is shared across your Kewkew workspaces.</p></div>
					{#if !editing}<a class="profile-button secondary" href={`${profileUrl}${data.organization ? '&' : '?'}edit=1`}>Edit profile</a>{/if}
				</div>
				{#if editing}
					<form method="POST" action={profileUrl} class="profile-form" aria-busy={saving} use:enhance={() => {
						saving = true;
						return async ({ result, update }) => {
							try {
								await update();
								if (result.type === 'failure' || result.type === 'error') {
									await tick();
									nameInput?.focus();
								}
							} finally { saving = false; }
						};
					}}>
						{#if form?.message}<p class="profile-error profile-save-error" role="alert">{form.message}</p>{/if}
						<fieldset disabled={saving}>
							<div class="profile-field">
								<label for="profile-name">Name <span class="profile-required">(required)</span></label>
								<input bind:this={nameInput} id="profile-name" name="name" type="text" autocomplete="name" required maxlength="100" value={form?.name ?? data.user.name} aria-invalid={form?.nameError ? 'true' : undefined} aria-describedby={form?.nameError ? 'profile-name-error profile-name-help' : 'profile-name-help'} />
								<small id="profile-name-help">The name colleagues will see. Use 1–100 characters.</small>
								{#if form?.nameError}<p class="profile-error" id="profile-name-error" role="alert">{form.nameError}</p>{/if}
							</div>
							<div class="profile-field">
								<label for="profile-email">Sign-in email</label>
								<input id="profile-email" type="email" value={data.user.email} readonly aria-describedby="profile-email-help" />
								<small id="profile-email-help">Your sign-in email cannot be changed here.</small>
							</div>
							<div class="profile-actions">
								<button class="profile-button primary" type="submit">{saving ? 'Saving…' : 'Save changes'}</button>
								{#if !saving}<a class="profile-button secondary" href={profileUrl}>Cancel</a>{/if}
								<span class="profile-saving" role="status">{saving ? 'Saving your profile…' : ''}</span>
							</div>
						</fieldset>
					</form>
				{:else}
					<div class="profile-identity"><StaffAvatar name={data.user.name} size="large" /><div><strong>{data.user.name}</strong><span>Staff account</span></div></div>
					<dl class="profile-details"><div><dt>Name</dt><dd>{data.user.name}</dd></div><div><dt>Sign-in email</dt><dd>{data.user.email}</dd></div></dl>
				{/if}
			</section>
		</div></main>
	</div>
</div>

<style>
	.profile-card, .profile-notice { max-width: 680px; }
	.profile-card { padding: 28px; }
	.profile-card-heading { display: flex; justify-content: space-between; align-items: flex-start; gap: 20px; padding-bottom: 24px; border-bottom: 1px solid var(--line); }
	.profile-card-heading h2 { margin: 0 0 8px; font-size: 18px; }
	.profile-card-heading p, .profile-form small { margin: 0; color: var(--muted); font-size: 13px; line-height: 1.6; }
	.profile-button { display: inline-flex; justify-content: center; align-items: center; min-height: 44px; padding: 10px 16px; border: 1px solid transparent; border-radius: 8px; font-size: 13px; font-weight: 600; text-decoration: none; white-space: nowrap; cursor: pointer; }
	.primary { background: var(--green); color: white; }
	.primary:hover { background: var(--green-dark); }
	.secondary { background: var(--paper); color: var(--ink); border-color: var(--line); }
	.secondary:hover { background: var(--canvas); }
	.profile-button:focus-visible, .profile-form input:focus-visible { outline: 2px solid var(--green); outline-offset: 3px; }
	.profile-form fieldset { display: grid; gap: 24px; min-width: 0; margin: 0; padding: 24px 0 0; border: 0; }
	.profile-field { display: grid; gap: 8px; }
	.profile-field label { font-size: 13px; font-weight: 600; }
	.profile-required { color: var(--muted); font-weight: 400; }
	.profile-form input { width: 100%; min-width: 0; min-height: 44px; padding: 12px; border: 1px solid var(--line); border-radius: 8px; background: var(--paper); color: var(--ink); font: inherit; }
	.profile-form input[readonly] { background: var(--canvas); color: var(--muted); }
	.profile-form [aria-invalid='true'] { border-color: var(--red); }
	.profile-error { margin: 0; color: var(--red); font-size: 13px; line-height: 1.6; }
	.profile-save-error { padding-top: 20px; }
	.profile-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; padding-top: 20px; border-top: 1px solid var(--line); }
	.profile-actions button:disabled { opacity: .65; cursor: wait; }
	.profile-saving { color: var(--muted); font-size: 13px; }
	.profile-notice { display: grid; gap: 4px; margin-bottom: 20px; padding: 16px 20px; background: var(--mint); color: var(--green); border: 1px solid var(--green); border-radius: 10px; font-size: 13px; }
	.profile-identity { display: flex; align-items: center; gap: 16px; margin-top: 24px; }
	.profile-identity div { display: grid; gap: 6px; min-width: 0; }
	.profile-identity strong { overflow-wrap: anywhere; }
	.profile-identity span { color: var(--muted); font-size: 13px; }
	.profile-details { display: grid; gap: 24px; margin: 28px 0 0; }
	.profile-details div { display: grid; gap: 8px; }
	.profile-details dt { color: var(--muted); font-size: 13px; }
	.profile-details dd { margin: 0; overflow-wrap: anywhere; font-size: 14px; }
	@media (max-width: 540px) {
		.profile-card { padding: 20px; }
		.profile-card-heading { flex-direction: column; gap: 16px; }
		.profile-actions .profile-button { flex: 1; }
	}
</style>
