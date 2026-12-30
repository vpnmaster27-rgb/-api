import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createApp} from '../src/app.js';
import {withDb,shutdown} from '../src/db.js';
import {issueSession,tokenHash} from '../src/authSessions.js';
import {summarizeTiming} from '../src/workTiming.js';

// Uses disposable fixtures only; never accepts or changes a real employee task.
const prefix=`takeover-test-${randomUUID().slice(0,8)}`,ids=[],sessions=[];
let server;
const query=(sql,args)=>withDb(c=>c.query(sql,args));
try{
  const users=await query('SELECT * FROM public.users ORDER BY account');
  const boss=users.find(u=>Number(u.account)===115070),worker=users.find(u=>!u.supervisor);
  assert.equal(boss.supervisor,true);assert.ok(worker);
  for(const user of [boss,worker])sessions.push(await issueSession(user));
  const base=process.env.TEST_API_BASE || await new Promise(resolve=>{
    server=createApp().listen(0,'127.0.0.1',()=>resolve(`http://127.0.0.1:${server.address().port}`));
  });
  const request=async(path,body,session=sessions[0])=>{
    const res=await fetch(`${base}/api${path}`,{method:'POST',headers:{'Content-Type':'application/json',...(session?{Authorization:`Bearer ${session.token}`}:{})},body:JSON.stringify(body)});
    return {status:res.status,body:await res.json()};
  };
  const seed=async(suffix,extra={})=>{
    const task={id:`${prefix}-${suffix}`,title:`${prefix} 水電度數紀錄表`,cycle:'daily',
      startAt:Date.now()-12*86400000,status:'pending',mobileStatus:'todo',
      assignedAccount:Number(worker.account),assignedToId:Number(worker.account),assignedTo:worker.username,technicianName:worker.username,...extra};
    ids.push(task.id);
    await query('INSERT INTO public.mechanical_work_orders(maintenance_id,maintenance_payload,maintenance_updated_at) VALUES($1,$2,$3)',[task.id,JSON.stringify(task),Date.now()]);
    return task;
  };
  const takeover=(task,session)=>request(`/tasks/${task.id}/takeover`,{expectedAssignee:String(worker.account)},session);
  const pending=await seed('pending');
  assert.equal((await takeover(pending,null)).status,401);
  assert.equal((await takeover(pending,sessions[1])).status,403);
  assert.equal((await request(`/tasks/${pending.id}/takeover`,{expectedAssignee:'stale-account'})).status,409);
  assert.equal((await takeover(await seed('future',{startAt:Date.now()}))).status,409);
  assert.equal((await takeover(await seed('done',{status:'done',mobileStatus:'done'}))).status,409);
  const accepted=await takeover(pending);
  assert.equal(accepted.status,200,JSON.stringify(accepted.body));
  assert.equal(accepted.body.task.id,pending.id);
  assert.equal(Number(accepted.body.task.assignedAccount),115070);
  assert.equal(accepted.body.task.mobileStatus,'waiting_upload');
  assert.equal((await takeover(pending)).body.task.timingId,accepted.body.task.timingId);
  assert.equal(Number((await query('SELECT count(*) FROM public.task_work_times WHERE task_id=$1',[pending.id]))[0].count),1);
  const start=Date.now()-30*60000,oldId=randomUUID();
  const active=await seed('active',{status:'progress',mobileStatus:'waiting_upload',acceptedAt:start});
  await query(`INSERT INTO public.task_work_times(id,task_id,task_title,task_kind,account,employee_name,started_at,revision,status,paused_ms)
    VALUES($1,$2,$3,'routine',$4,$5,$6,1,'waiting_upload',0)`,[oldId,active.id,active.title,worker.account,worker.username,start]);
  const taken=await takeover(active);assert.equal(taken.status,200,JSON.stringify(taken.body));
  const updated=taken.body.task;
  let rows=await query('SELECT * FROM public.task_work_times WHERE task_id=$1',[active.id]);
  const old=rows.find(r=>r.id===oldId);
  assert.equal(old.status,'transferred');assert.ok(Number(old.completed_at)>=start+30*60000);
  const late=await request('/work-times/sync',{records:[{id:oldId,taskId:active.id,account:Number(worker.account),title:active.title,startedAt:start,completedAt:Date.now(),status:'done',revision:9}]},sessions[1]);
  assert.equal(late.status,200);assert.equal(late.body.rejections.length,0);
  assert.equal((await query('SELECT status FROM public.task_work_times WHERE id=$1',[oldId]))[0].status,'transferred');
  const done=await request('/work-times/sync',{records:[{id:updated.timingId,taskId:active.id,account:115070,title:active.title,startedAt:updated.acceptedAt,completedAt:Date.now(),status:'done',revision:2}]});
  assert.equal(done.body.rejections.length,0,JSON.stringify(done.body));
  const final=JSON.parse((await query('SELECT maintenance_payload AS payload FROM public.mechanical_work_orders WHERE maintenance_id=$1',[active.id]))[0].payload);
  assert.equal(final.status,'done');assert.equal(Number(final.assignedAccount),115070);
  rows=await query('SELECT * FROM public.task_work_times WHERE task_id=$1',[active.id]);
  assert.equal(rows.length,2);
  const report=summarizeTiming([final],users,rows)[0];
  assert.ok(report.employees.find(e=>e.account===Number(worker.account)).averageMinutes>=30);
  assert.equal(report.employees.find(e=>e.account===115070).count,1);
  const legacy=await seed('legacy');
  const forbidden=await request('/work-times/sync',{records:[{id:randomUUID(),taskId:legacy.id,account:115070,title:legacy.title,startedAt:Date.now()-60000,completedAt:Date.now(),status:'done',revision:1}]});
  assert.equal(forbidden.body.rejections[0].status,403);
  const sync=await request('/work-times/sync',{records:[{id:randomUUID(),taskId:legacy.id,account:115070,title:legacy.title,startedAt:Date.now(),completedAt:null,status:'waiting_upload',revision:1}]});
  assert.equal(sync.body.rejections.length,0,JSON.stringify(sync.body));
  console.log(`PASS ${process.env.TEST_API_BASE?'deployed':'local'}: pending and active supervisor takeover, authentication, overdue/completed guards, idempotency, original timing, completion, reports, legacy App compatibility`);
}finally{
  if(ids.length){await query('DELETE FROM public.task_work_times WHERE task_id=ANY($1::text[])',[ids]);await query('DELETE FROM public.mechanical_work_orders WHERE maintenance_id=ANY($1::text[])',[ids]);}
  for(const session of sessions)await query('DELETE FROM public.app_sessions WHERE token_hash=$1',[tokenHash(session.token)]);
  if(server)await new Promise(resolve=>server.close(resolve));
  await shutdown();
}
