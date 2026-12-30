import test from 'node:test';
import assert from 'node:assert/strict';
import {createApp,validateEvent} from '../server.js';
const valid={event_id:'test-event',category:'POWER',occurred_at:'2026-12-02T09:30:00+08:00',location:'測試機房',severity:'YELLOW'};

test('required fields, severity, timestamp and image URLs are validated',()=>{
  assert.deepEqual(validateEvent(valid).task.images,[]);
  for(const key of ['event_id','category','occurred_at','location','severity'])assert(validateEvent({...valid,[key]:''}).error);
  for(const patch of [{severity:'yellow'},{severity:'GREEN'},{occurred_at:'not a date'},
    {occurred_at:'2026-02-30T09:00:00+08:00'},{occurred_at:'2026-12-02T09:00:00'},
    {images:'x'},{images:['javascript:alert(1)']},{images:[null]},{description:42}])assert(validateEvent({...valid,...patch}).error);
  assert(!validateEvent({...valid,severity:'RED',images:['https://example.com/photo.jpg']}).error);
});

test('HTTP authentication, 201, duplicate 409, malformed 400 and health',async()=>{
  let inserts=0,dispatched=0,mode='success';
  const supabase={rpc:async(name,{event})=>{
    assert.equal(name,'receive_mechanical_emergency');
    assert.equal(event.external_event_id,valid.event_id);
    inserts++;
    return mode==='success'?{data:{...event,id:'88f1af5e-32c4-4e6b-a0ee-e36ca07ce690'}}:{error:{code:mode}};
  }};
  const logs=[];
  const server=createApp({supabase,apiKey:'test-secret',dispatch:async()=>{dispatched++;throw Error('hook error');},logger:{error:(...args)=>logs.push(args)}}).listen(0,'127.0.0.1');
  await new Promise(resolve=>server.once('listening',resolve));
  const base=`http://127.0.0.1:${server.address().port}`;
  const post=(body=valid,key='test-secret')=>fetch(base+'/v1/emergency-tasks',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+key},body:typeof body==='string'?body:JSON.stringify(body)});
  try{
    assert.equal((await fetch(base+'/health')).status,200);
    assert.equal((await post(valid,'wrong')).status,401);assert.equal(inserts,0);
    assert.equal((await post({severity:'RED'})).status,400);assert.equal(inserts,0);
    assert.equal((await post('{bad json')).status,400);assert.equal(inserts,0);
    const created=await post();assert.equal(created.status,201);assert((await created.json()).task_id);
    await new Promise(resolve=>setImmediate(resolve));assert.equal(dispatched,1);
    mode='23505';assert.equal((await post()).status,409);assert.equal(dispatched,1);
    mode='database_error';assert.equal((await post()).status,500);
    assert(logs.length);assert(!JSON.stringify(logs).includes('test-secret'));
  }finally{await new Promise(resolve=>server.close(resolve));}
});

test('201 is returned without waiting for dispatch hook',async()=>{
  let called=false;
  const supabase={rpc:async()=>({data:{id:'test-id'}})};
  const server=createApp({supabase,apiKey:'test-secret',dispatch:()=>{called=true;return new Promise(()=>{});}}).listen(0,'127.0.0.1');
  await new Promise(resolve=>server.once('listening',resolve));
  try{
    const response=await fetch(`http://127.0.0.1:${server.address().port}/v1/emergency-tasks`,{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer test-secret'},body:JSON.stringify(valid),signal:AbortSignal.timeout(2000)});
    assert.equal(response.status,201);await new Promise(resolve=>setImmediate(resolve));assert(called);
  }finally{await new Promise(resolve=>server.close(resolve));}
});
