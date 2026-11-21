type ProfileWorkspace = {
	organizationId: string;
	organizationName: string;
	role: 'admin' | 'operator';
	locationCount: number;
};

export async function getProfileWorkspaces(database: D1Database, userId: string) {
	const result = await database.prepare(`
		SELECT o.id AS organizationId, o.name AS organizationName, m.role,
			CASE WHEN m.role = 'admin' THEN
				(SELECT COUNT(*) FROM locations l WHERE l.organization_id = m.organization_id)
			ELSE
				(SELECT COUNT(*) FROM membership_location_access a
				 WHERE a.organization_id = m.organization_id AND a.user_id = m.user_id)
			END AS locationCount
		FROM organization_memberships m
		JOIN organizations o ON o.id = m.organization_id
		WHERE m.user_id = ? AND m.status = 'active'
		ORDER BY lower(o.name), o.id
	`).bind(userId).all<ProfileWorkspace>();
	return result.results;
}
