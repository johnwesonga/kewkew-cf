<script lang="ts">
	import StaffAvatar from '#lib/StaffAvatar.svelte';
	type Props = {
		name: string;
		email: string;
		organizationId?: string | null;
	};
	let { name, email, organizationId = null }: Props = $props();
	let profileUrl = $derived(organizationId ? `/staff/profile?organization=${encodeURIComponent(organizationId)}` : '/staff/profile');
</script>

<a class="staff-account-chip" href={profileUrl} aria-label="My profile" style="color: inherit; text-decoration: none;">
	<StaffAvatar name={name} />
	<span class="staff-account-copy"><strong>{name}</strong><small>{email}</small></span>
</a>
