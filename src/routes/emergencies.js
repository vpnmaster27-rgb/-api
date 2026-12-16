import { Router } from 'express';
import { keepTask } from '../taskRetention.js';
import { withDb,withDispatchTransaction } from '../db.js';
import { requireSession } from '../authSessions.js';
import { syncCompletedTaskLogs } from '../taskLogSync.js';
import { ownsRepair,repairStatus,repairError,changeRepairStatus,pauseRepairClock } from '../repairTasks.js';
import { WEB_OPERATOR,stampTask } from '../taskMutation.js';
import { canHandleSensor,appSensorState,sensorAction } from '../sensorDispatch.js';
import {readCache} from '../readCache.js';

export const emergenciesRouter=Router();
emergenciesRouter.use('/emergencies',requireSession);
// The existing Web management interface operates as the system administrator.
// App endpoints keep their employee sessions and ownership checks.
emergenciesRouter.use('/web/emergencies',(req,_res,next)=>{
  req.webAdministrator=true;
  req.authUser={username:WEB_OPERATOR,supervisor:true,account:null};
  next();
});
const run=fn=>async(req,res,next)=>{try{await fn(req,res);}catch(error){if(error.status)res.status(error.status).json({message:error.message});else next(error);}};
const taskFrom=row=>({...row.payload,revision:row.revision});
function forApp(task,user) {
  return task.sensorTest ? {...task,supportsSensorPhoto:true,sensorCase:appSensorState(task.sensorCase,user)} : task;
}
const uuid=id=>{
  const value=String(id).replace(/^emergency-/,'');
  if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value))repairError(400,'案件識別碼不正確');
  return value;
};
const listEmergencies=run(async(req,res)=>{
  const rows=(await withDb(c=>readCache.rows(c,'emergency_tasks'))).filter(row=>{
    const task=row.payload;
    if(String(task.sensorTest)==='true'){
      if(String(task.sensorVisible)!=='true')return false;
      if(req.webAdministrator)return true;
      return canHandleSensor(req.authUser) && (task.assignedToId==null ||
        String(task.assignedToId)===String(req.authUser.account) ||
        (req.authUser.supervisor===true && task.sensorCase?.phase==='review'));
    }
    return req.authUser.supervisor===true||String(task.assignedToId)===String(req.authUser.account)
      ||(task.assignedToId==null&&['OPEN','UNASSIGNED'].includes(row.status));
  }).sort((a,b)=>Number(b.updated_at)-Number(a.updated_at)||String(a.id).localeCompare(String(b.id)));
  const tasks=rows.map(taskFrom).filter(task=>keepTask(task));
  const result={tasks:req.webAdministrator ? tasks : tasks.map(task=>forApp(task,req.authUser))};
  if(req.webAdministrator){
    result.tasks=tasks.filter(task=>task.sensorTest!==true);
    // This Web list can be read without a session. Omit drafts, review notes, and employee data.
    result.sensorTasks=tasks.filter(task=>task.sensorTest===true).map(task=>({
      title:task.title,equipmentId:task.equipmentId,sensorId:task.sensorId,level:task.sensorLevel,
      status:task.mobileStatus,phase:task.sensorCase?.phase,assigned:task.assignedToId!=null,
      signals:(task.sensorCase?.history||[]).filter(event=>event.type==='signal'&&event.from!==event.to)
        .map(({at,from,to})=>({at,from,to})),
    }));
  }
  res.set('Cache-Control','no-store').json(result);
});
emergenciesRouter.get('/emergencies',listEmergencies);
emergenciesRouter.get('/emergencies/photos/:id',run(async(req,res)=>{
  const user=req.authUser;
  if(!canHandleSensor(user))repairError(403,'沒有查看照片的權限');
  const [photo]=await withDb(c=>c.query(
    'SELECT jpeg FROM dispatch_private.sensor_photos WHERE id=$1 AND (owner_id=$2 OR $3::boolean)',
    [uuid(req.params.id),user.id,user.supervisor===true]));
  if(!photo)repairError(404,'找不到照片');
  res.set('Cache-Control','private, no-store').json({photo:'data:image/jpeg;base64,'+photo.jpeg.toString('base64')});
}));
emergenciesRouter.get('/web/emergencies',listEmergencies);

async function mutate(req,transfer,claim=false){
  const id=uuid(req.params.id);
  const task=await withDispatchTransaction(async conn=>{
    const [row]=await conn.query('SELECT payload,revision FROM public.emergency_tasks WHERE id=$1 FOR UPDATE',[id]);
    if(!row)repairError(404,'找不到此緊急異常案件');
    const previous=taskFrom(row),user=req.authUser;
    if(previous.sensorTest===true){
      if(req.webAdministrator)repairError(403,'請使用 App 操作烽火台任務。');
      if(!transfer&&!claim&&req.body?.status!=='waiting_upload')repairError(400,'請使用感測器表單操作。');
      if(!transfer && claim!==(previous.assignedToId==null))repairError(409,'處理人已變更，請重新整理。');
      await sensorAction(conn,previous.sensorId,transfer?'assign':'claim',req.body??{},user,previous.id);
      const [current]=await conn.query('SELECT payload,revision FROM public.emergency_tasks WHERE id=$1',[id]);
      return forApp(taskFrom(current),user);
    }
    if(claim){
      if(previous.assignedToId!=null||!['todo','unassigned'].includes(repairStatus(previous)))repairError(409,'案件已被接取或指派，請重新整理');
    }else if(!(req.webAdministrator||ownsRepair(previous,user)||(transfer&&user.supervisor)))repairError(403,'此案件不屬於目前帳號，或沒有分派權限');
    if(req.webAdministrator&&!transfer&&previous.assignedToId==null)repairError(409,'請先指定處理人，再更新案件狀態');
    if(transfer&&!user.supervisor)repairError(403,'只有主管可指派緊急異常案件');
    if(Number(req.body?.revision)!==previous.revision)repairError(409,'案件已更新，請重新整理');
    if(repairStatus(previous)==='done')repairError(409,'已完成案件不能再次變更');
    const now=Date.now();let next;
    if(claim){
      next=changeRepairStatus({...previous,status:'todo',mobileStatus:'todo',assignedToId:Number(user.account),assignedTo:user.username,
        assignedBy:user.username,assignmentSource:'self_claim'},'waiting_upload',now);
    }else if(transfer){
      if(repairStatus(previous)==='unassigned'&&!user.supervisor)repairError(403,'只有主管可分派');
      const account=Number(req.body?.account);
      if(!Number.isSafeInteger(account))repairError(400,'請選擇有效的處理人');
      const [person]=await conn.query('SELECT account,username,is_present FROM public.users WHERE account=$1',[account]);
      if(!person)repairError(400,'找不到指定處理人');
      if(person.is_present!==true)repairError(409,'指定處理人目前未出勤，請重新選擇');
      if(String(previous.assignedToId)===String(account))repairError(400,'案件已在該人員身上');
      const stopped=pauseRepairClock(previous,now);
      next={...previous,assignedToId:Number(person.account),assignedTo:person.username,assignedBy:user.username,
        transferredFrom:previous.assignedTo||'主管未分派',transferredAt:now,transferredBy:user.username,
        status:'todo',mobileStatus:'todo',acceptedAt:null,completedAt:null,timingId:null,pausedMs:0,pausedAt:null,
        timingSegments:[...(previous.timingSegments||[]),...(previous.acceptedAt?[{account:previous.assignedToId,name:previous.assignedTo,startedAt:previous.acceptedAt,endedAt:now,pausedMs:stopped.pausedMs}]:[])]};
    }else next=changeRepairStatus(previous,req.body?.status,now);
    next.revision=previous.revision+1;
    next=stampTask(next,now,user.username);
    next.timeline=[...(previous.timeline||[]),{time:now,text:transfer?
      `任務轉移：${previous.assignedTo||'主管未分派'} → ${next.assignedTo}（操作人：${user.username}）`:
      `${user.username}：${claim?'自行接取':({'waiting_upload':'接取／處理中',parts:'待料',done:'標記完成'})[repairStatus(next)]||repairStatus(next)}`}];
    if(previous.acceptedAt||next.acceptedAt){
      const timing=transfer?previous:next;
      const paused=Number(timing.pausedMs||0)+(transfer&&timing.pausedAt?Math.max(0,now-timing.pausedAt):0);
      const timingId=timing.timingId||`emergency-server-${previous.id}-${previous.assignedToId}-${previous.acceptedAt}`;
      await conn.query(`INSERT INTO public.task_work_times(id,task_id,task_title,task_kind,account,employee_name,started_at,completed_at,revision,status,paused_ms,paused_at)
        VALUES($1,$2,$3,'nonroutine',$4,$5,$6,$7,$8,$9,$10,$11)
        ON CONFLICT(id) DO UPDATE SET completed_at=EXCLUDED.completed_at,revision=EXCLUDED.revision,status=EXCLUDED.status,paused_ms=EXCLUDED.paused_ms,paused_at=EXCLUDED.paused_at,received_at=now()`,
      [timingId,previous.id,previous.title,timing.assignedToId,timing.assignedTo,Number(timing.acceptedAt),transfer?now:next.completedAt,next.revision,transfer?'transferred':repairStatus(next),paused,transfer?null:next.pausedAt||null]);
    }
    const status=({unassigned:'UNASSIGNED',todo:'ASSIGNED',waiting_upload:'IN_PROGRESS',uploaded:'IN_PROGRESS',parts:'PARTS',done:'DONE'})[repairStatus(next)];
    await conn.query('UPDATE public.emergency_tasks SET payload=$1,revision=$2,updated_at=$3,status=$4 WHERE id=$5',[JSON.stringify(next),next.revision,now,status,id]);
    return next;
  });
  if(!transfer&&repairStatus(task)==='done')await syncCompletedTaskLogs();
  return task;
}
emergenciesRouter.post('/emergencies/:id/transfer',run(async(req,res)=>res.json({task:await mutate(req,true)})));
emergenciesRouter.post('/emergencies/:id/status',run(async(req,res)=>res.json({task:await mutate(req,false)})));
emergenciesRouter.post('/emergencies/:id/claim',run(async(req,res)=>res.json({task:await mutate(req,false,true)})));
emergenciesRouter.post('/web/emergencies/:id/transfer',run(async(req,res)=>res.json({task:await mutate(req,true)})));
emergenciesRouter.post('/web/emergencies/:id/status',run(async(req,res)=>res.json({task:await mutate(req,false)})));
