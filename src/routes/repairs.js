import { checkToday } from '../todayDispatch.js';
import {appScope} from '../appScope.js';
import { Router } from 'express';
import { keepTask } from '../taskRetention.js';
import { withDb, withDispatchTransaction } from '../db.js';
import { requireSession } from '../authSessions.js';
import { syncCompletedTaskLogs } from '../taskLogSync.js';
import {resolveLocation} from '../operations.js';
import { ownsRepair, repairStatus, repairError, checkRepairWrite, changeRepairStatus, transferRepair } from '../repairTasks.js';
import {readCache} from '../readCache.js';

export const repairsRouter = Router();
repairsRouter.use('/repairs', requireSession);
const taskFrom = row => ({ ...row.payload, revision: row.revision });
const run = work => async (req, res, next) => { try { await work(req, res); } catch (error) { if (error.status) res.status(error.status).json({ message: error.message }); else next(error); } };
const categories = ['空調類', '機電類', '消防類', '衛生設備類', '土木類', '公共事務類', '其他類'];
async function targetPerson(conn, account) {
  if (account == null || !Number.isSafeInteger(Number(account))) repairError(400, '請選擇有效的處理人');
  const [person] = await conn.query('SELECT account, username FROM public.users WHERE account=$1', [Number(account)]);
  if (!person) repairError(400, '找不到指定處理人');
  return person;
}
async function insertRepair(conn, body, user, legacy = false) {
  if (!body || !/^repair-[\w-]{1,90}$/.test(body.id || '')) repairError(400, '案件識別碼不正確');
  const [existing] = await conn.query('SELECT payload,revision FROM public.mechanical_work_orders WHERE repair_id=$1', [body.id]);
  // Old local snapshots may only import once, never overwrite a transferred task.
  if(existing){
    if((existing.payload.source==='web')!==!!user.web && !legacy)repairError(409,'案件編號已使用');
    if(!legacy&&existing.payload.createdByAccount!=null&&String(existing.payload.createdByAccount)!==String(user.account))
      repairError(409,'案件編號已使用，請重新整理');
    return taskFrom(existing);
  }
  for (const key of ['title', 'date', 'category', 'item', 'description']) if (typeof body[key] !== 'string' || !body[key].trim()) repairError(400, '必填欄位尚未填寫完整');
  if (!categories.includes(body.category) || body.title.length > 300 || body.description.length > 20000) repairError(400, '案件內容格式不正確');
  if (!user.supervisor && String(body.assignedToId) !== String(user.account)) repairError(403, '一般帳號新增案件只能指派自己');
  const person = await targetPerson(conn, body.assignedToId);
  const importedStatus = legacy ? repairStatus(body) : 'todo';
  const status = ['todo','parts','done'].includes(importedStatus) ? importedStatus : 'waiting_upload';
  const stamp=Date.now();
  const createdAt=legacy?null:operationTime(body,stamp);
  const dueAt=Number(body.dueAt)||null;
  if(body.dueAt!=null&&(!Number.isSafeInteger(dueAt)||dueAt<createdAt||dueAt>8640000000000000))repairError(400,'完成期限早於建單時間');
  const applicableSops=user.web||body.source==='android'?await conn.query(`SELECT id,code,title,version,url FROM public.ops_sops
    WHERE active AND (facility_id IS NULL OR facility_id=$1) AND (asset_id IS NULL OR asset_id=$2)
    AND (category IS NULL OR category=$3)`,[body.facilityId||null,body.assetId||null,body.category]):[];
  const task = { applicableSops,dispatchedAt:legacy?null:stamp,createdAt,dueAt,operationAt:createdAt,source:user.web?'web':body.source==='android'?'android':legacy?'import':'app',
    legacyImport:legacy,id: body.id, title: body.title.trim(), date: body.date.trim(), category: body.category,
    item: body.item.trim(), description: body.description.trim(), notes: String(body.notes || '').slice(0,20000),
    photo: typeof body.photo === 'string' ? body.photo : '', building: String(body.building || ''),
    ...await resolveLocation(conn,body),locationNote:String(body.locationNote||'').slice(0,200),
    assignedToId: Number(person.account), assignedTo: person.username, assignedBy: user.username,
    createdByAccount: user.web?null:Number(user.account), status, mobileStatus: status,
    acceptedAt: legacy && Number(body.acceptedAt) > 0 ? Number(body.acceptedAt) : null,
    completedAt: status === 'done' ? (Number(body.completedAt) || Date.now()) : null,
    pausedMs: legacy ? Math.max(0, Number(body.pausedMs) || 0) : 0,
    pausedAt: status === 'parts' ? (Number(body.pausedAt) || Date.now()) : null };
  const [saved] = await conn.query('INSERT INTO public.mechanical_work_orders(repair_id,payload,revision,updated_at) VALUES($1,$2,1,$3) ON CONFLICT(repair_id) DO NOTHING RETURNING payload,revision', [task.id,JSON.stringify(task),Date.now()]);
  if (saved) return taskFrom(saved);
  const [current] = await conn.query('SELECT payload,revision FROM public.mechanical_work_orders WHERE repair_id=$1',[task.id]);
  return taskFrom(current);
}
const webRepairSummary=({id,title,assignedTo,building,facilityId,status,createdAt,date,category})=>
  ({id,title,assignedTo,building,facilityId,status,createdAt,date,category});
repairsRouter.post('/web/repairs',run(async(req,res)=>{
  if(!/^repair-web-[\da-f-]{36}$/i.test(req.body?.id)||!req.body?.facilityId)repairError(400,'請確認建物與叫修編號');
  const task=await withDispatchTransaction(c=>insertRepair(c,{...req.body,operationAt:null},
    {web:true,supervisor:true,username:req.webUser?.username||'系統管理員',account:req.webUser?.account}));
  res.status(201).json({task:webRepairSummary(task)});
}));
repairsRouter.get('/web/repairs',run(async(req,res)=>{
  const rows=await withDb(c=>readCache.rows(c,'repair_tasks'));
  const tasks=rows.filter(r=>r.payload.source==='web').map(r=>webRepairSummary(r.payload))
    .sort((a,b)=>b.createdAt-a.createdAt);
  res.set('Cache-Control','no-store').json({tasks});
}));
repairsRouter.get('/repairs', run(async (req,res) => {
  const rows = (await withDb(async c=>{
    const scope=req.authUser.supervisor && await appScope(c,req.authUser);
    return (await readCache.rows(c,'repair_tasks')).filter(({payload:p})=>String(p.assignedToId)===String(req.authUser.account)||
      (scope&&scope.includes(p)&&!p.assignedToId));
  })).sort((a,b)=>Number(b.updated_at)-Number(a.updated_at));
  res.set('Cache-Control','no-store').json({ tasks: rows.map(taskFrom).filter(task=>keepTask(task)) });
}));
repairsRouter.post('/repairs', run(async (req,res) => {
  const task = await withDispatchTransaction(c => insertRepair(c,req.body,req.authUser));
  if (!ownsRepair(task,req.authUser) && !req.authUser.supervisor) repairError(409,'案件已轉移，請重新整理');
  res.status(201).json({ task });
}));
repairsRouter.post('/repairs/import', run(async (req,res) => {
  const task = await withDispatchTransaction(c => insertRepair(c,req.body,req.authUser,true));
  // Import acknowledgement contains no task belonging to another account.
  res.json({ imported: true, task: ownsRepair(task,req.authUser) || req.authUser.supervisor ? task : null });
}));
function operationTime(body,now){
  if(!body.operationAt)return now;
  const at=body.operationAt;
  if(!Number.isSafeInteger(at)||at<1000000000000||at>now+300000)return now;
  return Math.min(at,now);
}
async function mutate(req, transfer) {
  const task=await withDispatchTransaction(async conn => {
    const [row] = await conn.query('SELECT payload,revision FROM public.mechanical_work_orders WHERE repair_id=$1 FOR UPDATE',[req.params.id]);
    if (!row) repairError(404,'找不到此叫修案件');
    const previous = taskFrom(row);
    const action=transfer?'transfer':req.body?.status;
    if(!['transfer','waiting_upload','parts','done'].includes(action))repairError(400,'請確認叫修操作');
    if(req.body?.opId&&!transfer){
      const args=[req.authUser.account,req.body.opId,previous.id,action];
      const saved=await conn.query('INSERT INTO public.ops_receipts(account,op_id,task_id,action) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING op_id',args);
      if(!saved.length){
        if(ownsRepair(previous,req.authUser)&&(await conn.query('SELECT 1 FROM public.ops_receipts WHERE account=$1 AND op_id=$2 AND task_id=$3 AND action=$4',args)).length)return previous;
        repairError(409,'此操作已處理，請重新整理');
      }
    }
    if(transfer && req.body?.todayDispatch===true) await checkToday(conn,'repair',previous,req.authUser,req.body);
    else checkRepairWrite(previous, req.authUser, req.body?.revision);
    const now=transfer?Date.now():Math.max(previous.operationAt||previous.acceptedAt||0,operationTime(req.body,Date.now()));
    if(transfer&&!(await appScope(conn,req.authUser)).member(req.body.account))repairError(403,'請選擇同棟人員');
    const next = transfer
      ? transferRepair(previous,await targetPerson(conn,req.body?.account),req.authUser,now)
      : changeRepairStatus(previous,req.body?.status,now);
    next.operationAt=now;
    next.lastModifiedBy=req.authUser.username;
    next.source=previous.source||'app';
    next.revision = previous.revision + 1;
    // Keep timing in the existing reports without counting a handoff as completion.
    if (previous.acceptedAt || next.acceptedAt) {
      const timing = transfer ? previous : next;
      const pausedMs = (Number(timing.pausedMs) || 0) + (transfer && timing.pausedAt ? Math.max(0,now-timing.pausedAt) : 0);
      const id = timing.timingId || `repair-server-${previous.id}-${previous.assignedToId}-${previous.acceptedAt}`;
      await conn.query(`INSERT INTO public.task_work_times(id,task_id,task_title,task_kind,account,employee_name,started_at,completed_at,revision,status,paused_ms,paused_at)
        VALUES($1,$2,$3,'nonroutine',$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT(id) DO UPDATE SET started_at=EXCLUDED.started_at,completed_at=EXCLUDED.completed_at,revision=EXCLUDED.revision,status=EXCLUDED.status,paused_ms=EXCLUDED.paused_ms,paused_at=EXCLUDED.paused_at,received_at=NOW()`,
        [id,previous.id,previous.title,previous.assignedToId,previous.assignedTo,Number(timing.acceptedAt), transfer ? now : next.completedAt,next.revision,transfer ? 'transferred' : repairStatus(next),pausedMs,transfer ? null : next.pausedAt || null]);
    }
    await conn.query('UPDATE public.mechanical_work_orders SET payload=$1,revision=$2,updated_at=$3 WHERE repair_id=$4',[JSON.stringify(next),next.revision,now,next.id]);
    return next;
  });
  if(!transfer&&repairStatus(task)==='done')await syncCompletedTaskLogs();
  return task;
}
repairsRouter.post('/repairs/:id/status', run(async(req,res) => res.json({task:await mutate(req,false)})));
repairsRouter.post('/repairs/:id/transfer', run(async(req,res) => {const task=await mutate(req,true);res.json(req.body?.todayDispatch===true?{ok:true}:{task});}));
