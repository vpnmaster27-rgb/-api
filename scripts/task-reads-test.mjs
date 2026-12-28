import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { once } from 'node:events';

// Exercise the real GET routes with an isolated pool and no external services.
process.env.DATABASE_URL='postgresql://127.0.0.1:1/offline';
const {pool}=await import('../src/db.js');
const {tasksRouter}=await import('../src/routes/tasks.js');

test('task validators include transfers and equipment, and App filtering preserves overdue exceptions',async t=>{
  const day=86400000, now=Date.now();
  const base={propertyId:'p7',title:'pump',status:'pending',technicianId:'1',startAt:now-12*day};
  const orders=[
    {...base,id:'due'},
    {...base,id:'planned',startAt:now+day},
    {...base,id:'manual',assignmentSource:'manual',assignedSupervisor:true},
    {...base,id:'unassigned',technicianId:null},
    {...base,id:'today',mobileDispatchDate:'2020-01-01',startAt:now},
    {...base,id:'old',mobileDispatchDate:'2020-01-01',status:'done',completedAt:now-15*day},
  ];
  let revision=1, equipment=1, reads=0;
  pool.query=async(sql,args)=>{
    reads++;
    if(sql.includes('to_regclass'))return {rows:[{ready:false}]};
    if(sql.includes('read_revisions') && Array.isArray(args[0]))return {rows:args[0].map(source=>({source,version:source==='assets'?equipment:1}))};
    if(sql.includes('read_revisions'))return {rows:[{version:revision}]};
    if(sql.includes('read_changes'))return {rows:orders.map((o,i)=>({record_id:o.id,id:o.id,updated_at:100-i,payload:JSON.stringify(o)}))};
    if(sql.includes('FROM public.assets'))return {rows:[10,2].map(id=>({id,facility_id:'p7',category_id:'p',floor:'F',name:'Pump '+id,manufacturer:'M'+equipment}))};
    if(sql.includes('maintenance_asset_rules'))return {rows:[{facility_id:'p7',task_title:'pump',category_id:'p'}]};
    if(sql.includes('work_order_assets'))return {rows:[{work_order_id:'due',asset_id:10}]};
    throw Error(sql);
  };
  const server=express().use('/api',tasksRouter).listen(0,'127.0.0.1');
  t.after(async()=>{server.close();await pool.end();});
  await once(server,'listening');
  const url='http://127.0.0.1:'+server.address().port+'/api/tasks';
  const initial=await fetch(url);
  assert.equal(initial.status,200);
  const data=await initial.json();
  assert.equal(data.count,5);
  assert.deepEqual(data.tasks[0].assetIds,[10]);
  assert.deepEqual(data.tasks[1].assetIds,[2,10]);
  const version=res=>res.headers.get('etag').match(/^"tasks-([\w-]{43})"$/)[1];
  const conditional= res=>fetch(url+'?known='+version(res));
  reads=0;
  const same=await conditional(initial);
  assert.equal(same.status,204);
  assert.equal(await same.text(),'');
  assert.equal(reads,4,'revision queries and form availability without rereading work orders');
  const app=await fetch(url+'/app');
  assert.deepEqual((await app.json()).tasks,[data.tasks[0],data.tasks[4]]);
  const pollApp=()=>fetch(url+'/app',{headers:{'If-None-Match':app.headers.get('etag')}});
  assert.equal((await pollApp()).status,304);
  orders[0].technicianId='2';revision++;
  const moved=await conditional(initial);
  assert.equal((await moved.json()).tasks[0].technicianId,'2');
  assert.equal((await (await pollApp()).json()).tasks[0].technicianId,'2');
  equipment++;
  const changed=await conditional(moved);
  assert.equal((await changed.json()).tasks[0].equipment[0].manufacturer,'M2');
  assert.equal((await conditional(changed)).status,204);
});
