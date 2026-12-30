import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {withDb,shutdown} from '../src/db.js';
import {issueSession,tokenHash} from '../src/authSessions.js';
import {createApp} from '../src/app.js';
import {syncCompletedTaskLogs} from '../src/taskLogSync.js';

const dir=await fs.mkdtemp(path.join(os.tmpdir(),'dispatch-log-sync-'));
process.env.TASK_LOG_DIR=dir;
const uuid=randomUUID(),repairId=`repair-${uuid}`,emergencyId=`emergency-${uuid}`,fallbackId=`log-test-${uuid}`;
const building=`log-test-${uuid}`;
const query=(sql,args)=>withDb(c=>c.query(sql,args));
let session,server;
try{
  const [user]=await query('SELECT * FROM public.users WHERE account=115070');
  session=await issueSession(user);
  server=createApp().listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
  const base=process.env.TEST_API_BASE||`http://127.0.0.1:${server.address().port}`;
  const make=id=>({id,title:id,building,assignedToId:115070,assignedTo:user.username,
    status:'waiting_upload',mobileStatus:'waiting_upload',acceptedAt:Date.now()-90000,timingId:randomUUID(),pausedMs:0});
  await query('INSERT INTO public.mechanical_work_orders(repair_id,payload,revision,updated_at) VALUES($1,$2,1,$3)',[repairId,JSON.stringify(make(repairId)),Date.now()]);
  // DONE database envelope prevents temporary fixture from entering the shared OPEN pool.
  await query(`INSERT INTO public.mechanical_work_orders(emergency_id,external_event_id,category,occurred_at,location,severity,status,payload,revision,updated_at)
    VALUES($1,$2,'TEST',now(),'test','YELLOW','DONE',$3,1,$4)`,[uuid,`log-test-${uuid}`,JSON.stringify(make(emergencyId)),Date.now()]);
  await query('UPDATE public.mechanical_work_orders SET payload=$1 WHERE emergency_id=$2',[JSON.stringify(make(emergencyId)),uuid]);
  const fallback={...make(fallbackId),propertyName:building,status:'done',mobileStatus:'done',completedAt:Date.now()};
  await query('INSERT INTO public.mechanical_work_orders(maintenance_id,maintenance_payload,maintenance_updated_at) VALUES($1,$2,$3)',[fallbackId,JSON.stringify(fallback),Date.now()]);
  for(const [route,id] of [['repairs',repairId],['emergencies',emergencyId]]){
    const response=await fetch(`${base}/api/${route}/${id}/status`,{method:'POST',headers:{Authorization:`Bearer ${session.token}`,'Content-Type':'application/json'},body:JSON.stringify({revision:1,status:'done'})});
    assert.equal(response.status,200,await response.text());
  }
  await syncCompletedTaskLogs();
  const month=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Taipei',year:'numeric',month:'2-digit'}).format(new Date());
  const files=await fs.readdir(path.join(dir,building));
  assert.equal(files.length,1);
  const filename=path.join(dir,building,files[0]),before=await fs.readFile(filename,'utf8');
  for(const id of [repairId,emergencyId,fallbackId])assert.equal(before.split(`任務：${id} ｜`).length-1,1);
  await syncCompletedTaskLogs();
  assert.equal(await fs.readFile(filename,'utf8'),before,'repeat synchronization must not append duplicates');
  const water=await fs.readFile(path.join(dir,'摩天大樓','2026-12-摩天大樓.txt'),'utf8');
  assert.ok(water.includes('水電度數紀錄表'));assert.ok(water.includes('顧元翔（115070）'));
  console.log('PASS: repair and emergency completion, routine history, untimed completion fallback, local export and duplicate-free retries');
}finally{
  await query('DELETE FROM public.task_work_times WHERE task_id=ANY($1::text[])',[[repairId,emergencyId,fallbackId]]);
  await query('DELETE FROM public.mechanical_work_orders WHERE repair_id=$1',[repairId]);
  await query('DELETE FROM public.mechanical_work_orders WHERE emergency_id=$1',[uuid]);
  await query('DELETE FROM public.mechanical_work_orders WHERE maintenance_id=$1',[fallbackId]);
  if(session)await query('DELETE FROM public.app_sessions WHERE token_hash=$1',[tokenHash(session.token)]);
  if(server)await new Promise(r=>server.close(r));
  await shutdown();
  // Only the verified temporary test folder is removed.
  await fs.rm(dir,{recursive:true,force:true});
}
