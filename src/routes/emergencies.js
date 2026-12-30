import { checkToday } from '../todayDispatch.js';
import {appScope} from '../appScope.js';
import {resolveLocation} from '../operations.js';
import { Router } from 'express';
import { keepTask } from '../taskRetention.js';
import { completedBeaconReports } from '../beaconReports.js';
import { withDb,withDispatchTransaction } from '../db.js';
import { requireSession } from '../authSessions.js';
import { syncCompletedTaskLogs } from '../taskLogSync.js';
import { ownsRepair,repairStatus,repairError,changeRepairStatus,pauseRepairClock } from '../repairTasks.js';
import { WEB_OPERATOR,stampTask } from '../taskMutation.js';
import { canHandleSensor,appSensorState,sensorAction } from '../sensorDispatch.js';
import {readCache} from '../readCache.js';

export const emergenciesRouter=Router();
emergenciesRouter.use('/emergencies',requireSession);
// Web operators use their authenticated identity with management rights.
// App endpoints keep their employee sessions and ownership checks.
emergenciesRouter.use('/web/emergencies',(req,_res,next)=>{
  req.webAdministrator=true;
  req.authUser={username:req.webUser?.username||WEB_OPERATOR,supervisor:true,account:req.webUser?.account??null};
  next();
});
const run=fn=>async(req,res,next)=>{try{await fn(req,res);}catch(error){if(error.status)res.status(error.status).json({message:error.message});else next(error);}};
const taskFrom=row=>({...row.payload,revision:row.revision});
// Preserve the partner's intake code in storage. Older clients render it as a lamp.
function forClient(task) {
  if (task.sensorTest === true) return task;
  const {severity, sensorLevel, ...ordinary} = task;
  return ordinary;
}
function forApp(task,user) {
  return task.sensorTest ? {...task,supportsSensorPhoto:true,sensorCase:appSensorState(task.sensorCase,user)} : forClient(task);
}
const uuid=id=>{
  const value=String(id).replace(/^emergency-/,'');
  if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value))repairError(400,'案件識別碼不正確');
  return value;
};
emergenciesRouter.post('/emergencies/manual',run(async(req,res)=>{
  const b=req.body||{},user=req.authUser,id=uuid(b.id);
  if(!['title','description','category','date','item'].every(k=>typeof b[k]==='string'&&b[k].trim()&&b[k].length<=(k==='description'?20000:300)))repairError(400,'請確認緊急通報必填欄位');
  if(!user.supervisor&&String(b.assignedToId)!==String(user.account))repairError(403,'僅能指派自己');
  if(b.photo&&(!/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(b.photo)||b.photo.length>2000000))repairError(400,'請選擇較小的照片');
  const task=await withDispatchTransaction(async c=>{
    const [old]=await c.query('SELECT payload,revision FROM public.mechanical_work_orders WHERE manual_id=$1',[id]);
    if(old){
      if(String(old.payload.createdByAccount)!==String(user.account))repairError(409,'案件編號已使用');
      return taskFrom(old);
    }
    const [person]=await c.query('SELECT account,username FROM public.users WHERE account=$1',[b.assignedToId]);
    if(!person)repairError(400,'找不到處理人');
    const now=Date.now(),place=await resolveLocation(c,b);
    if(!place.building&&!String(b.building||'').trim())repairError(400,'請選擇建物');
    // Legacy clients use the presence of externalEventId to route edits through the API.
    const value={id:'manual-'+id,externalEventId:'manual-'+id,source:'manual',title:b.title.trim(),
      description:b.description.trim(),item:b.item,date:b.date,category:b.category,notes:String(b.notes||'').slice(0,20000),
      building:String(b.building||'').slice(0,160),...place,locationNote:String(b.locationNote||'').slice(0,200),
      photo:b.photo||'',assignedBy:user.username,assignedToId:Number(person.account),assignedTo:person.username,
      createdByAccount:Number(user.account),createdAt:now,status:'todo',mobileStatus:'todo',timeline:[{time:now,text:'手動通報'}]};
    const [row]=await c.query("INSERT INTO public.mechanical_work_orders(manual_id,payload,status,updated_at,revision) VALUES($1,$2,'ASSIGNED',$3,1) RETURNING payload,revision",[id,JSON.stringify(value),now]);
    return taskFrom(row);
  });
  res.status(201).json({task});
}));
const listEmergencies=run(async(req,res)=>{
  let scope;
  const allRows=await withDb(async c=>{
    if(!req.webAdministrator)scope=await appScope(c,req.authUser);
    const external=await readCache.rows(c,'emergency_tasks');
    if(req.webAdministrator)return external;
    const manual=await c.query(`SELECT id,payload,revision,status,updated_at FROM public.mechanical_work_orders
      WHERE manual_id IS NOT NULL AND ($1 OR payload->>'assignedToId'=$2) AND (status!='DONE' OR updated_at>=$3)`,
      [req.authUser.supervisor===true,String(req.authUser.account),Date.now()-14*86400000]);
    return external.concat(manual);
  });
  const rows=allRows.filter(row=>{
    const task=row.payload;
    if(scope && String(task.assignedToId)!==String(req.authUser.account) && !scope.includes(task))return false;
    if(String(task.sensorTest)==='true'){
      if(String(task.sensorVisible)!=='true'||task.sensorLevel==='MAINTENANCE')return false;
      if(req.webAdministrator)return true;
      return canHandleSensor(req.authUser) && (task.assignedToId==null ||
        String(task.assignedToId)===String(req.authUser.account) ||
        (req.authUser.supervisor===true && task.sensorCase?.phase==='review'));
    }
    return req.webAdministrator||String(task.assignedToId)===String(req.authUser.account)
      ||(req.authUser.supervisor===true&&task.assignedToId==null&&['OPEN','UNASSIGNED'].includes(row.status));
  }).sort((a,b)=>Number(b.updated_at)-Number(a.updated_at)||String(a.id).localeCompare(String(b.id)));
  const tasks=rows.map(taskFrom).filter(task=>keepTask(task));
  // Also order older clients that render the response as-is.
  const rank={RED:3,FLASHING_RED:2,YELLOW:1};
  const beacons=tasks.filter(t=>t.sensorTest===true)
    .sort((a,b)=>(rank[b.sensorLevel]??0)-(rank[a.sensorLevel]??0));
  let index=0;
  for(let i=0;i<tasks.length;i++)if(tasks[i].sensorTest===true)tasks[i]=beacons[index++];
  const result={tasks:req.webAdministrator ? tasks : tasks.map(task=>forApp(task,req.authUser))};
  if(req.webAdministrator){
    // Closed cycles live on the hidden lamp orders, even during a new alarm.
    result.completedSensorTasks=completedBeaconReports(allRows.map(row=>row.payload));
    result.tasks=tasks.filter(task=>task.sensorTest!==true).map(forClient);
    // This Web list can be read without a session. Omit drafts, review notes, and employee data.
    result.sensorTasks=tasks.filter(task=>task.sensorTest===true).map(task=>({
      title:task.title,equipmentId:task.equipmentId,sensorId:task.sensorId,level:task.sensorLevel,
      status:task.mobileStatus,phase:task.sensorCase?.phase,assigned:task.assignedToId!=null,
      signals:(task.sensorCase?.history||[]).filter(event=>event.cycle===task.sensorCase.cycle&&event.type==='signal'&&event.from!==event.to)
        .map(({at,from,to})=>({at,from,to})),
    }));
  }
  res.set('Cache-Control','no-store').json(result);
});
emergenciesRouter.get('/emergencies',listEmergencies);
// Only return this worker's closed cycles. No access to the test control API is needed.
emergenciesRouter.get('/emergencies/sensor-completions',run(async(req,res)=>{
  if(!canHandleSensor(req.authUser))repairError(403,'沒有查看烽火台紀錄的權限');
  const rows=await withDb(c=>readCache.rows(c,'emergency_tasks'));
  const sensors=[];
  for(const {payload:p} of rows){
    if(!p.sensorTest || p.sensorLevel!=='YELLOW')continue;
    const owners=new Map(),closed=new Set();
    const history=p.sensorCase?.history || [];
    for(const event of history){
      if(['claim','assign'].includes(event.type)) owners.set(event.cycle,event.account);
      if(['clear','maintenance_closed'].includes(event.type) && Date.now()-event.at<14*86400000 &&
          String(owners.get(event.cycle))===String(req.authUser.account))closed.add(event.cycle);
    }
    if(closed.size)sensors.push({equipmentId:p.equipmentId,sensorId:p.sensorId,
      history:history.filter(e=>closed.has(e.cycle)&&['claim','assign','submit','clear','maintenance_closed'].includes(e.type))});
  }
  res.set('Cache-Control','no-store').json({sensors});
}));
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
  const manual=req.params.id.startsWith('manual-');
  if(manual&&(req.webAdministrator||claim))repairError(403,'手動通報請由手機處理');
  const key=manual?'manual_id':'emergency_id';
  const id=uuid(manual?req.params.id.slice(7):req.params.id);
  const task=await withDispatchTransaction(async conn=>{
    const [row]=await conn.query(`SELECT payload,revision FROM public.mechanical_work_orders WHERE ${key}=$1 FOR UPDATE`,[id]);
    if(!row)repairError(404,'找不到此緊急異常案件');
    const previous=taskFrom(row),user=req.authUser;
    const today=transfer && !req.webAdministrator && req.body?.todayDispatch===true && await checkToday(conn,'emergency',previous,user,req.body);
    if(!req.webAdministrator&&(transfer||claim)){
      const scope=await appScope(conn,user);
      if(!scope.includes(previous)||(transfer&&!scope.member(req.body?.account)))repairError(403,'請確認案件與人員屬於同一棟大樓');
    }
    if(previous.sensorTest===true){
      if(req.webAdministrator)repairError(403,'請使用 App 操作烽火台任務。');
      if(!transfer&&!claim&&req.body?.status!=='waiting_upload')repairError(400,'請使用感測器表單操作。');
      if(!transfer && claim!==(previous.assignedToId==null))repairError(409,'處理人已變更，請重新整理。');
      await sensorAction(conn,previous.sensorId,transfer?'assign':'claim',req.body??{},user,previous.id,today);
      const [current]=await conn.query('SELECT payload,revision FROM public.mechanical_work_orders WHERE emergency_id=$1',[id]);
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
      next={...previous,transferCount:(previous.transferCount||0)+1,assignedToId:Number(person.account),assignedTo:person.username,assignedBy:user.username,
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
    await conn.query(`UPDATE public.mechanical_work_orders SET payload=$1,revision=$2,updated_at=$3,status=$4 WHERE ${key}=$5`,[JSON.stringify(next),next.revision,now,status,id]);
    return next;
  });
  if(!transfer&&repairStatus(task)==='done')await syncCompletedTaskLogs();
  return forClient(task);
}
emergenciesRouter.post('/emergencies/:id/transfer',run(async(req,res)=>{const task=await mutate(req,true);res.json(req.body?.todayDispatch===true?{ok:true}:{task});}));
emergenciesRouter.post('/emergencies/:id/status',run(async(req,res)=>res.json({task:await mutate(req,false)})));
emergenciesRouter.post('/emergencies/:id/claim',run(async(req,res)=>res.json({task:await mutate(req,false,true)})));
emergenciesRouter.post('/web/emergencies/:id/transfer',run(async(req,res)=>res.json({task:await mutate(req,true)})));
emergenciesRouter.post('/web/emergencies/:id/status',run(async(req,res)=>res.json({task:await mutate(req,false)})));
