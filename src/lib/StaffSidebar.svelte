<script lang="ts">
	type Props = {
		organizationId: string | null;
		organizationRole: 'admin' | 'operator' | null;
		locationCount: number;
		active: 'overview' | 'live' | 'setup' | 'staff' | 'queues' | 'profile';
	};
	let { organizationId, organizationRole, locationCount, active }: Props = $props();
	let isAdmin = $derived(organizationRole === 'admin' && organizationId !== null);
	let query = $derived(organizationId ? `?organization=${encodeURIComponent(organizationId)}` : '');
	let overviewUrl = $derived(`/staff${query}`);
	let liveUrl = $derived(`/staff/live${query}`);
	let setupUrl = $derived(`/staff/setup${query}`);
	let profileUrl = $derived(`${overviewUrl}#organization-profile-title`);
	let locationsUrl = $derived(`${overviewUrl}#locations-title`);
	let servicesUrl = $derived(`${overviewUrl}#services-title`);
	let staffUrl = $derived(`/staff/access${query}`);
	let queuesUrl = $derived(`/staff/queues${query}`);
</script>

<aside class="staff-sidebar">
	<p class="staff-sidebar-label">Workspace</p>
	<nav class="staff-nav-list" aria-label="Staff workspace">
		<a class:active={active === 'live'} class="staff-nav-link" href={liveUrl} aria-current={active === 'live' ? 'page' : undefined}>
			<span class="staff-nav-icon" aria-hidden="true">▦</span> Live queues
		</a>
		{#if isAdmin}
			<a class:active={active === 'setup'} class="staff-nav-link" href={setupUrl} aria-current={active === 'setup' ? 'page' : undefined}>
				<span class="staff-nav-icon" aria-hidden="true">⚙</span> Setup
			</a>
			<div class="staff-nav-subnav" role="group" aria-label="Setup pages">
				<a href={profileUrl}>Organization</a>
				<a href={locationsUrl}>Locations</a>
				<a href={servicesUrl}>Services</a>
				<a class:active={active === 'queues'} href={queuesUrl} aria-current={active === 'queues' ? 'page' : undefined}>Queue configuration</a>
				<a class:active={active === 'staff'} href={staffUrl} aria-current={active === 'staff' ? 'page' : undefined}>Staff access</a>
			</div>
		{/if}
		<a class:active={active === 'profile'} class="staff-nav-link" href={`/staff/profile${query}`} aria-current={active === 'profile' ? 'page' : undefined}>
			<span class="staff-nav-icon" aria-hidden="true">♙</span> My profile
		</a>
	</nav>
	{#if organizationRole}
		<div class="staff-sidebar-card">
			<strong>Your access</strong>
			<p>{organizationRole === 'admin' ? 'Organization administrator' : 'Assigned locations only'}</p>
			<span>{locationCount} {locationCount === 1 ? 'location' : 'locations'}</span>
		</div>
	{/if}
</aside>
