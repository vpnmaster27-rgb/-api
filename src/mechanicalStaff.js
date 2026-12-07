import {normalizeRole} from './roleAccess.js';

export const isMechanicalWorker=person=>!!person&&person.supervisor!==true&&normalizeRole(person.role)==='機電';
export async function loadMechanicalPeople(conn){
  const rows=await conn.query('SELECT id, account, username, role, supervisor FROM public.users WHERE supervisor = false ORDER BY id');
  return rows.filter(isMechanicalWorker).map(({id,account,username})=>({id,account,username}));
}
