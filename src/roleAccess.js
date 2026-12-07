export const normalizeRole=value=>typeof value==='string'?value.trim()||null:null;
export function roleAccess(user){
  const role=normalizeRole(user?.role);
  return {role,isAdmin:role==='管理員'};
}

// Server-side entry point for future group-scoped endpoints. Supervisor status
// and job title do not grant access to another organization group.
export function canAccessRole(user,allowedRoles){
  const {role,isAdmin}=roleAccess(user);
  return isAdmin||(role!==null&&allowedRoles.map(normalizeRole).includes(role));
}
