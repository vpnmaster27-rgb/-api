import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { withDb, shutdown } from '../src/db.js';
import { issueSession, tokenHash } from '../src/authSessions.js';
import { createApp } from '../src/app.js';

// Uses existing staff identities, temporary sessions/cases only; always cleans them up.
const ids = [`repair-test-${randomUUID()}`,`repair-test-${randomUUID()}`];
const tokens = [];
let server;
try {
  const staff = await withDb(c=>c.query('SELECT * FROM public.users ORDER BY supervisor DESC,id'));
  const supervisor = staff.find(p=>p.supervisor);
  const [a,b] = staff.filter(p=>!p.supervisor);
  assert.ok(supervisor && a && b,'Need one supervisor and two ordinary accounts');
  for (const person of [a,b,supervisor]) tokens.push((await issueSession(person)).token);
  let base = process.env.REPAIR_TEST_BASE;
  if (!base) {
    server = createApp().listen(0,'127.0.0.1');
    await new Promise(resolve=>server.once('listening',resolve));
    base = `http://127.0.0.1:${server.address().port}`;
  }
  const call = async (who,path='',body,expected=200) => {
    const response = await fetch(`${base}/api/repairs${path}`,{
      method:body===undefined?'GET':'POST',headers:{'Content-Type':'application/json',...(who!=null?{Authorization:`Bearer ${tokens[who]}`}:{})},
      ...(body===undefined?{}:{body:JSON.stringify(body)}),signal:AbortSignal.timeout(90000),
    });
    const data = await response.json();
    assert.equal(response.status,expected,`${path}: ${JSON.stringify(data)}`);
    return data;
  };
  const original = {id:ids[0],title:'叫修同步測試',date:'2026/12/01',category:'空調類',item:'其他',description:'Temporary test',assignedToId:a.account};
  await call(null,'',undefined,401);
  await call(0,'',{...original,assignedToId:b.account},403);
  let task = (await call(0,'',original,201)).task;
  assert.equal(task.assignedTo,a.username);
  assert.ok(!(await call(1)).tasks.some(t=>t.id===task.id));
  task = (await call(0,`/${task.id}/status`,{revision:task.revision,status:'waiting_upload'})).task;
  assert.ok(task.acceptedAt);
  const oldRevision=task.revision;
  task = (await call(0,`/${task.id}/status`,{revision:task.revision,status:'parts'})).task;
  assert.ok(task.pausedAt);
  await call(0,`/${task.id}/status`,{revision:oldRevision,status:'done'},409);
  await call(0,`/${task.id}/transfer`,{revision:task.revision,account:a.account},400);
  task = (await call(0,`/${task.id}/transfer`,{revision:task.revision,account:b.account})).task;
  assert.equal(task.mobileStatus,'todo');
  assert.equal(task.assignedTo,b.username);
  assert.equal(task.timingSegments.length,1);
  assert.ok(!(await call(0)).tasks.some(t=>t.id===task.id));
  assert.ok((await call(1)).tasks.some(t=>t.id===task.id));
  await call(0,`/${task.id}/status`,{revision:oldRevision,status:'done'},403);
  await call(0,'/import',original); // stale legacy upload must never reclaim it
  assert.equal((await call(1)).tasks.find(t=>t.id===task.id).assignedToId,Number(b.account));
  task = (await call(1,`/${task.id}/transfer`,{revision:task.revision,account:supervisor.account})).task;
  task = (await call(2,`/${task.id}/status`,{revision:task.revision,status:'waiting_upload'})).task;
  task = (await call(2,`/${task.id}/status`,{revision:task.revision,status:'done'})).task;
  await call(2,`/${task.id}/transfer`,{revision:task.revision,account:b.account},409);
  await call(2,'',{...original,id:ids[1],assignedToId:b.account},201);
  assert.ok((await call(1)).tasks.some(t=>t.id===ids[1]));
  const timings=await withDb(c=>c.query('SELECT status FROM public.task_work_times WHERE task_id=$1',[ids[0]]));
  assert.ok(timings.some(t=>t.status==='done'));
  assert.ok(timings.some(t=>t.status==='transferred'));
  console.log('PASS: authentication, assignment, accept/pause, stale revision, self exclusion, cross-account handoff, old-owner denial, import replay, transfer to supervisor, completion lock and timing persistence');
} finally {
  if(server)await new Promise(resolve=>server.close(resolve));
  await withDb(async c=>{
    for(const id of ids){await c.query('DELETE FROM public.mechanical_work_orders WHERE repair_id=$1',[id]);await c.query('DELETE FROM public.task_work_times WHERE task_id=$1',[id]);}
    for(const token of tokens)await c.query('DELETE FROM public.app_sessions WHERE token_hash=$1',[tokenHash(token)]);
  });
  await shutdown();
}
