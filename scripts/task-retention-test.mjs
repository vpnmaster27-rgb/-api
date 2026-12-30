import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {randomUUID} from 'node:crypto';
import {keepTask,COMPLETED_TASK_RETENTION_MS as age} from '../src/taskRetention.js';
import {createApp} from '../src/app.js';
import {withDb,shutdown} from '../src/db.js';
import {issueSession,tokenHash} from '../src/authSessions.js';

const now=Date.now();
for(const task of [{status:'done'},{status:'progress',mobileStatus:'done'}]){
  assert.equal(keepTask({...task,completedAt:now-age+1},now),true);
  assert.equal(keepTask({...task,completedAt:now-age},now),false);
  assert.equal(keepTask({...task,completedAt:now-age-1},now),false);
}
assert.equal(keepTask({status:'progress',completedAt:now-100*age},now),true);
const mobileSource=fs.readFileSync(new URL('../../../and/src/services/taskRetention.js',import.meta.url),'utf8').replaceAll('export ','');
const context=vm.createContext({Date});vm.runInContext(mobileSource+';globalThis.keep=keepTask',context);
assert.equal(context.keep({status:'done',completedAt:now-age},now),false);
const id=randomUUID(),routine=`retention-${id}`,repair=`repair-${id}`,emergency=`emergency-${id}`;
const query=(sql,args)=>withDb(c=>c.query(sql,args));
let server,session;
try{
  const [user]=await query('SELECT * FROM public.users WHERE account=115070');
  session=await issueSession(user);
  const task=key=>({id:key,title:'Retention temporary test',status:'done',mobileStatus:'done',completedAt:now-age-10000,
    assignedToId:115070,assignedTo:user.username,mobileDispatchDate:'2026-11-01'});
  await query('INSERT INTO public.mechanical_work_orders(maintenance_id,maintenance_payload,maintenance_updated_at) VALUES($1,$2,$3)',[routine,JSON.stringify(task(routine)),now]);
  await query('INSERT INTO public.mechanical_work_orders(repair_id,payload,revision,updated_at) VALUES($1,$2,1,$3)',[repair,JSON.stringify(task(repair)),now]);
  await query(`INSERT INTO public.mechanical_work_orders(emergency_id,external_event_id,category,occurred_at,location,severity,status,payload,revision,updated_at)
    VALUES($1,$2,'TEST',now(),'test','YELLOW','DONE',$3,1,$4)`,[id,routine,JSON.stringify(task(emergency)),now]);
  await query('UPDATE public.mechanical_work_orders SET payload=$1 WHERE emergency_id=$2',[JSON.stringify(task(emergency)),id]);
  const base=process.env.TEST_API_BASE||await new Promise(resolve=>{server=createApp().listen(0,'127.0.0.1',()=>resolve(`http://127.0.0.1:${server.address().port}`));});
  for(const [route,key] of [['tasks',routine],['tasks/app',routine],['repairs',repair],['emergencies',emergency],['web/emergencies',emergency]]){
    const response=await fetch(`${base}/api/${route}`,{headers:{Authorization:`Bearer ${session.token}`}});
    assert.equal(response.status,200);const body=await response.json();
    assert.ok(!body.tasks.some(t=>t.id===key),`${route} leaked expired task`);
  }
  assert.equal((await query('SELECT id FROM public.mechanical_work_orders WHERE maintenance_id=$1',[routine])).length,1,'history must survive list cleanup');
  console.log('PASS: exact 14-day boundary, unfinished overdue retention, App offline parity and all five App/Web list endpoints');
}finally{
  await query('DELETE FROM public.mechanical_work_orders WHERE maintenance_id=$1',[routine]);
  await query('DELETE FROM public.mechanical_work_orders WHERE repair_id=$1',[repair]);
  await query('DELETE FROM public.mechanical_work_orders WHERE emergency_id=$1',[id]);
  if(session)await query('DELETE FROM public.app_sessions WHERE token_hash=$1',[tokenHash(session.token)]);
  if(server)await new Promise(resolve=>server.close(resolve));
  await shutdown();
}
