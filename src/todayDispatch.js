import { appScope } from './appScope.js';
import { withDb } from './db.js';
import { readCache } from './readCache.js';
import { repairError } from './repairTasks.js';
import { canAccessRole } from './roleAccess.js';
import { taipeiDateKey, validDispatchTime } from './taskDates.js';

const sources = new Map([['maintenance','work_orders'],['repair','repair_tasks'],['emergency','emergency_tasks']]);
function authorize(user) {
  if (user?.supervisor !== true || !canAccessRole(user,['機電'])) repairError(403,'限本模組主管使用');
}
const siteOf = p => p.routineFacilityId || p.propertyId || p.facilityId;
function summary(kind,p,date) {
  const sensor = p.sensorTest ? p.sensorCase : null;
  if (p.sensorTest && (!p.sensorVisible || !sensor || sensor.phase==='idle')) return;
  const maintenance = kind==='maintenance';
  // 08:00 work is released at 18:00 on the previous day. Group by the
  // work calendar, including after a handoff, never by an edit or claim time.
  // Pass null explicitly: taipeiDateKey(undefined) means now.
  const released = taipeiDateKey(p.mobileDispatchDate ?? null);
  const stamp = sensor ? sensor.startedAt : p.dispatchedAt ?? p.createdAt;
  const day = maintenance
    ? taipeiDateKey(p.startAt ?? null) || taipeiDateKey(p.startDate ?? null)
      || taipeiDateKey(p.autoAssignment?.scheduledDate ?? null) || released
    : taipeiDateKey(stamp ?? null);
  if (day!==date) return;
  const preview = maintenance && (!released || released>date);
  const at = maintenance
    ? (validDispatchTime(p.dispatchTime) ? Date.parse(date+'T'+p.dispatchTime+':00+08:00') : null)
    : new Date(stamp).getTime();
  const status = sensor?.phase==='review' ? 'review' :
    p.status==='done'||sensor?.phase==='done' ? 'done' : p.mobileStatus ||
      (p.status==='pending'&&!p.technicianId?'unassigned':p.status==='progress'?'todo':p.status);
  return {
    id:p.id, title:p.title || p.name || p.item || String(p.id), status,
    at,
    building:p.propertyName || p.property || p.building || '', site:siteOf(p)||'p7',
    account:preview ? null : p.assignedAccount ?? p.assignedToId ?? null,
    assignedTo:preview ? '' : p.assignedTo || p.technicianName || '',
    revision:p.revision, baseVersion:Number(p.lastModifiedAt||0),
    canTransfer:!preview && ['unassigned','pending','todo','waiting_upload','uploaded','parts','vendor'].includes(status)
  };
}

// A point has three slots. Previous cycles survive only in the shared history.
function closedCycles(p,date,people) {
  const cycles=new Map();
  for (const event of p.sensorCase.history || []) {
    if (event.type==='signal' && event.to!=='MAINTENANCE' && !cycles.has(event.cycle))
      cycles.set(event.cycle,{at:event.at});
    const cycle=cycles.get(event.cycle);
    if (!cycle) continue;
    if (event.type==='assign'||event.type==='claim') cycle.account=event.account;
    if (event.type==='clear'||event.type==='maintenance_closed') cycle.closed=true;
  }
  return [...cycles].flatMap(([n,c])=>c.closed && taipeiDateKey(c.at)===date ? [{
    id:p.id+'#'+n, title:'烽火台 · '+(p.title?.split('｜').pop()||p.sensorId)+' · 第 '+n+' 次',
    site:siteOf(p)||'p7',building:p.building,at:c.at,status:'done',canTransfer:false,
    assignedTo:people.find(u=>Number(u.account)===Number(c.account))?.username || (c.account?'已指派':'')
  }]:[]);
}

export async function listToday(req,res,next) {
  try {
    const user=req.authUser, kind=req.params.kind, date=taipeiDateKey();
    authorize(user);
    if (!sources.has(kind)) return res.sendStatus(404);
    const data=await withDb(async conn=>{
      const scope=await appScope(conn,user);
      const people=(await conn.query(`SELECT u.account,u.username,u.role,u.is_present,
        ARRAY(SELECT facility_id FROM public.ops_postings WHERE account=u.account
          AND (now() AT TIME ZONE 'Asia/Taipei')::date BETWEEN starts AND coalesce(ends,'infinity'::date)) AS sites
        FROM public.users u ORDER BY u.username`)).filter(u=>scope.member(u.account));
      const rows=await readCache.rows(conn,sources.get(kind));
      if (kind==='emergency'){
        const midnight=Date.parse(date+'T00:00:00+08:00');
        rows.push(...await conn.query(`SELECT payload - 'photo' - 'photos' - 'notes' - 'description' - 'timeline' AS payload,revision
          FROM public.mechanical_work_orders WHERE manual_id IS NOT NULL AND (payload->>'createdAt')::bigint >= $1`,[midnight]));
      }
      const tasks=[];
      for (const row of rows) {
        const p=kind==='maintenance'?JSON.parse(row.payload):{...row.payload,revision:row.revision};
        if (!scope.includes(p)) continue;
        const item=summary(kind,p,date);
        if (item) tasks.push(item);
        if (p.sensorTest && p.sensorLevel==='YELLOW' && p.sensorCase) {
          tasks.push(...closedCycles(p,date,people));
        }
      }
      const candidates=people.filter(u=>u.is_present && canAccessRole(u,['機電'])).map(u=>({
        account:u.account,username:u.username,sites:u.sites.length?u.sites.filter(s=>scope.sites.has(s)):['p7']
      }));
      return {date,tasks:tasks.sort((a,b)=>b.at-a.at),candidates};
    });
    res.set('Cache-Control','private, no-store').json(data);
  } catch (error) { next(error); }
}

// Called only inside the transfer transaction after SELECT FOR UPDATE.
export async function checkToday(conn,kind,previous,user,body) {
  authorize(user);
  const date=taipeiDateKey(), item=summary(kind,previous,date);
  if (body.date!==date || !item?.canTransfer || (kind!=='maintenance' && body.revision!==previous.revision))
    repairError(409,'日期或工單狀態已變更，請重新整理');
  if (!(await appScope(conn,user)).includes(previous)) repairError(403,'限本棟工單');
  if (String(item.account)===String(body.account)) repairError(409,'請選擇其他處理人');
  if (!Number.isSafeInteger(Number(body.account))) repairError(409,'請重新選擇處理人');
  const [target]=await conn.query('SELECT account,role,is_present FROM public.users WHERE account=$1 FOR SHARE',[Number(body.account)]);
  if (!target?.is_present || !canAccessRole(target,['機電']) || !(await appScope(conn,target)).includes(previous))
    repairError(403,'請選擇同棟、已出勤且可處理此任務的人員');
  return true;
}
