// During the single-building rollout all legacy staff belong to 摩天大樓.
// Once postings exist, even expired postings must disable that fallback.
export async function appScope(conn,user) {
  const [row] = await conn.query(`WITH active AS (
    SELECT p.facility_id,p.account FROM public.ops_postings p
    JOIN public.asset_facilities f ON f.id=p.facility_id AND f.active
    WHERE (now() AT TIME ZONE 'Asia/Taipei')::date BETWEEN p.starts AND coalesce(p.ends,'infinity'::date)
  ), mine AS (SELECT facility_id FROM active WHERE account=$1)
  SELECT NOT EXISTS(SELECT 1 FROM public.ops_postings)
    AND (SELECT count(*)=1 AND min(id)='p7' AND bool_and(active) FROM public.asset_facilities) AS legacy,
    ARRAY(SELECT facility_id FROM mine) AS sites,
    ARRAY(SELECT DISTINCT account::text FROM active JOIN mine USING(facility_id)) AS peers`,[user.account]);
  const sites=new Set(row.legacy?['p7']:row.sites);
  const peers=new Set([String(user.account),...row.peers]);
  return {
    sites,
    member: account=>row.legacy||peers.has(String(account)),
    includes(task) {
      const site=task.routineFacilityId||task.propertyId||task.facilityId;
      return site?sites.has(site):row.legacy;
    },
  };
}

export function ownsOrder(task,user) {
  const id=task.assignedAccount??task.assignedToId;
  return id!=null ? String(id)===String(user.account) :
    (task.assignedTo||task.technicianName)===user.username;
}
