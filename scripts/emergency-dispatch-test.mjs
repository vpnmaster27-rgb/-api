import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import fs from 'node:fs';
import {parse} from 'dotenv';
import {withDb,shutdown} from '../src/db.js';
import {createApp} from '../src/app.js';
import {issueSession,tokenHash} from '../src/authSessions.js';
const eventId='dispatch-acceptance-test-'+randomUUID();
const partner=parse(fs.readFileSync(new URL('../../../emergency-api/.env',import.meta.url)));
const tokens=[],created=[];let uuid,server;
try{
  const users=await withDb(c=>c.query('SELECT id,account,username,supervisor,is_present FROM public.users'));
  const supervisor=users.find(u=>Number(u.account)===115070&&u.supervisor&&u.is_present);
  const employee=users.find(u=>!u.supervisor&&u.is_present),absent=users.find(u=>!u.supervisor&&!u.is_present);
  assert(supervisor&&employee&&absent,'Need present supervisor, present employee and absent employee');
  for(const person of [supervisor,employee,absent])tokens.push((await issueSession(person)).token);
  const externalBody={event_id:eventId,category:'POWER',occurred_at:new Date().toISOString(),location:'緊急異常端對端測試區',severity:'RED',description:'Temporary acceptance test',images:['https://example.com/photo.jpg']};
  let response=await fetch('https://partner-emergency-api.onrender.com/v1/emergency-tasks',{method:'POST',headers:{Authorization:'Bearer '+partner.PARTNER_API_KEY,'Content-Type':'application/json'},body:JSON.stringify(externalBody),signal:AbortSignal.timeout(90000)});
  assert.equal(response.status,201);uuid=(await response.json()).task_id;created.push(uuid);
  response=await fetch('https://partner-emergency-api.onrender.com/v1/emergency-tasks',{method:'POST',headers:{Authorization:'Bearer '+partner.PARTNER_API_KEY,'Content-Type':'application/json'},body:JSON.stringify(externalBody),signal:AbortSignal.timeout(90000)});
  assert.equal(response.status,409);
  const id='emergency-'+uuid;
  const [dbTask]=await withDb(c=>c.query('SELECT status,payload FROM public.mechanical_work_orders WHERE emergency_id=$1',[uuid]));
  assert.equal(dbTask.status,'OPEN');assert.equal(dbTask.payload.id,id);
  server=createApp().listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
  const base=process.env.EMERGENCY_TEST_BASE||`http://127.0.0.1:${server.address().port}`;
  const call=async(who,path='',body,expected=200)=>{
    const r=await fetch(base+'/api/emergencies'+path,{method:body?'POST':'GET',headers:{'Content-Type':'application/json',...(who!=null?{Authorization:'Bearer '+tokens[who]}:{})},...(body?{body:JSON.stringify(body)}:{})});
    const data=await r.json();assert.equal(r.status,expected,JSON.stringify(data));return data;
  };
  await call(null,'',undefined,401);
  let task=(await call(0)).tasks.find(t=>t.id===id);assert.equal(task.mobileStatus,'todo');assert.equal(task.assignedToId,null);
  assert((await call(1)).tasks.some(t=>t.id===id));
  await call(1,`/${id}/transfer`,{revision:task.revision,account:employee.account},403);
  await call(0,`/${id}/transfer`,{revision:task.revision,account:absent.account},409);
  const revision=task.revision;
  task=(await call(0,`/${id}/transfer`,{revision,account:employee.account})).task;
  assert.equal(task.mobileStatus,'todo');assert.equal(task.assignedToId,Number(employee.account));
  assert(!(await call(0)).tasks.some(t=>t.id===id&&t.mobileStatus==='unassigned'));
  assert((await call(1)).tasks.some(t=>t.id===id&&t.mobileStatus==='todo'));
  await call(0,`/${id}/transfer`,{revision,account:supervisor.account},409);
  task=(await call(1,`/${id}/status`,{revision:task.revision,status:'waiting_upload'})).task;
  assert(task.acceptedAt);
  task=(await call(1,`/${id}/status`,{revision:task.revision,status:'parts'})).task;assert(task.pausedAt);
  task=(await call(1,`/${id}/status`,{revision:task.revision,status:'waiting_upload'})).task;assert.equal(task.pausedAt,null);
  await call(1,`/${id}/transfer`,{revision:task.revision,account:supervisor.account},403);
  task=(await call(0,`/${id}/transfer`,{revision:task.revision,account:supervisor.account})).task;
  assert.equal(task.timingSegments.length,1);
  await call(1,`/${id}/status`,{revision:task.revision,status:'done'},403);
  task=(await call(0,`/${id}/status`,{revision:task.revision,status:'waiting_upload'})).task;
  task=(await call(0,`/${id}/status`,{revision:task.revision,status:'done'})).task;
  assert.equal(task.mobileStatus,'done');assert(task.completedAt);
  await call(0,`/${id}/transfer`,{revision:task.revision,account:employee.account},409);
  const rows=await withDb(c=>c.query('SELECT status,account FROM public.task_work_times WHERE task_id=$1',[id]));
  assert(rows.some(r=>r.status==='transferred'&&Number(r.account)===Number(employee.account)));
  assert(rows.some(r=>r.status==='done'&&Number(r.account)===Number(supervisor.account)));
  const report=await(await fetch(base+'/api/reports/task-durations')).json();
  const group=report.groups.find(g=>g.taskId===id);
  assert.equal(group,undefined,'external emergency timing must stay out of manual one-off reports');
  const [count]=await withDb(c=>c.query('SELECT count(*)::int n FROM public.mechanical_work_orders WHERE emergency_id IS NOT NULL AND external_event_id=$1',[eventId]));assert.equal(count.n,1);
  const [shared]=await withDb(c=>c.query(`INSERT INTO public.mechanical_work_orders
      (emergency_id,created_at,updated_at,revision,images,external_event_id,category,occurred_at,location,severity,description)
      VALUES(gen_random_uuid(),now(),(extract(epoch FROM now())*1000)::bigint,1,'[]'::jsonb,$1,'POWER',now(),'共同接取測試','YELLOW','Temporary acceptance test') RETURNING id,payload,revision`,[eventId+'-race']));
  created.push(shared.id);
  const sharedId=shared.payload.id;
  const attempts=await Promise.all([1,2].map(async who=>{
    const r=await fetch(base+'/api/emergencies/'+sharedId+'/claim',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+tokens[who]},body:JSON.stringify({revision:shared.revision})});
    return {who,status:r.status,body:await r.json()};
  }));
  assert.deepEqual(attempts.map(a=>a.status).sort(),[200,409]);
  const winner=attempts.find(a=>a.status===200),loser=attempts.find(a=>a.status===409);
  assert(winner.body.task.acceptedAt);assert.equal(winner.body.task.mobileStatus,'waiting_upload');
  assert((await call(winner.who)).tasks.some(t=>t.id===sharedId));
  assert(!(await call(loser.who)).tasks.some(t=>t.id===sharedId));
  await call(loser.who,`/${sharedId}/status`,{revision:winner.body.task.revision,status:'done'},403);
  console.log(JSON.stringify({passed:true,eventId,checks:['external API 201 + duplicate 409','shared emergency pool visible to everyone','supervisor-only assignment','absent assignment target rejected','employee todo + common pool removal','revision conflicts','accept/pause/resume','transfer retains both handler times','completion + report','one event one task','concurrent self-claim: exactly one 200 and one 409','losing claimant cannot see or complete the task']}));
}finally{
  if(server)await new Promise(r=>server.close(r));
  await withDb(async c=>{
    for(const value of created){await c.query('DELETE FROM public.task_work_times WHERE task_id=$1',['emergency-'+value]);await c.query('DELETE FROM public.mechanical_work_orders WHERE emergency_id=$1',[value]);}
    for(const token of tokens)await c.query('DELETE FROM public.app_sessions WHERE token_hash=$1',[tokenHash(token)]);
  });
  await shutdown();
}
