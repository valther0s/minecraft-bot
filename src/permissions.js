// Permission levels, highest first. Usernames are never trusted: only Discord
// user IDs (owner) and role IDs (admin/moderator/viewer) grant access.
const ORDER = ['owner', 'admin', 'moderator', 'viewer', 'none'];
const rank = (level) => ORDER.indexOf(level);

export function levelOf(member, userId, config) {
  const r = config.roles;
  if (r.ownerIds.includes(userId)) return 'owner';
  const roles = member?.roles?.cache;
  const has = (list) => roles && list.some((id) => roles.has(id));
  if (has(r.adminRoles)) return 'admin';
  if (has(r.moderatorRoles)) return 'moderator';
  if (has(r.viewerRoles)) return 'viewer';
  return 'none';
}

export function hasViewers(config) {
  return config.roles.viewerRoles.length > 0 ||
    config.roles.adminRoles.length > 0 ||
    config.roles.moderatorRoles.length > 0;
}

export function can(level, required, config) {
  if (required === 'public') return true;
  // "viewer" means read-only; if no roles are configured, read-only is public.
  if (required === 'viewer' && !hasViewers(config)) return true;
  return rank(level) <= rank(required) && rank(level) !== -1;
}
