import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
function setup(){
  const rows=[{id:'one',payload:JSON.stringify({id:'one',title:'task',assignedAccount:1,mobileDispatchDate:'2026-12-11'})}],emergencies=[],state=new Map(),events=[],queries=[];
  let reject=false;
  const conn={query:async(sql,args=[])=>{
    queries.push(sql);
    if(sql.startsWith('SELECT id,account'))return [{id:1,account:1,username:'A'},{id:2,account:2,username:'B'}];
    if(sql.startsWith('SELECT task_id'))return [...state].filter(([id])=>args[0].includes(id)).map(([task_id,signature])=>({task_id,signature}));
    if(sql.startsWith('INSERT INTO public.app_notification_state')){state.set(args[0],args[1]);return [];}
    if(sql.startsWith('INSERT INTO public.app_notifications')){events.push(args);return [{id:events.length}];}
    if(sql.startsWith('INSERT INTO public.app_push_deliveries'))return [];
    if(sql.includes('FROM public.app_push_deliveries p'))return [];
    throw Error(sql);
  }};
  const source=fs.readFileSync(new URL('../src/pushNotifications.js',import.meta.url),'utf8').replace(/^import .*;\r?\n/gm,'').replaceAll('export ','')+'\nglobalThis.run=runPushCycle;';
  const context=vm.createContext({Map,Set,JSON,String,process:{env:{}},taipeiDateKey:()=> '2026-12-11',
    readCache:{rows:async(_conn,name)=>name==='work_orders'?rows:emergencies},withDispatchTransaction:async fn=>{
      const before=[...state],length=events.length;await fn(conn);
      if(reject){state.clear();for(const pair of before)state.set(...pair);events.length=length;throw Error('rollback');}
    }});
  vm.runInContext(source,context);
  return {run:context.run,rows,emergencies,state,events,queries,setReject:value=>{reject=value;}};
}
test('unchanged notification cycles skip user/state reloads; handoff notifies only the new recipient',async()=>{
  const f=setup();await f.run();assert.equal(f.events.length,1);
  const reads=f.queries.filter(sql=>sql.startsWith('SELECT task_id')||sql.startsWith('SELECT id,account')).length;
  await f.run();assert.equal(f.events.length,1);assert.equal(f.queries.filter(sql=>sql.startsWith('SELECT task_id')||sql.startsWith('SELECT id,account')).length,reads);
  const task=JSON.parse(f.rows[0].payload);task.assignedAccount=2;task.transferredAt=1;f.rows[0].payload=JSON.stringify(task);
  await f.run();assert.equal(f.events.length,2);assert.equal(f.events.at(-1)[0],2);
});
test('shared emergency still notifies everyone, then only its assigned recipient; rolled-back events retry',async()=>{
  const f=setup();f.rows.length=0;
  const task={id:'emergency-one',title:'alarm',mobileStatus:'unassigned'};f.emergencies.push({payload:task});
  f.setReject(true);await assert.rejects(f.run());assert.equal(f.events.length,0);
  f.setReject(false);await f.run();assert.equal(f.events.length,2);
  await f.run();assert.equal(f.events.length,2);
  task.assignedToId=2;task.mobileStatus='waiting_upload';await f.run();assert.equal(f.events.length,3);assert.equal(f.events.at(-1)[0],2);
});
