import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import {createIncrementalLogSync} from '../src/taskLogSync.js';
import {createGateway} from '../src/localGateway.js';
const remove=async directory=>{
  const resolved=path.resolve(directory);
  if(!resolved.startsWith(path.resolve(os.tmpdir())+path.sep)||!path.basename(resolved).startsWith('dispatch-cache-'))throw Error('Unexpected test path');
  await rm(resolved,{recursive:true,force:true});
};
function fixture(){
  const task={id:'test',title:'完成任務',status:'done',completedAt:2000,acceptedAt:1000,assignedTo:'甲'},calls=[];
  let version=1;
  const conn={query:async(sql,args)=>{
    calls.push(sql);
    if(sql.startsWith('SELECT version'))return [{version:args[0]==='work_orders'?version:0}];
    if(sql.includes('read_changes'))return args[0]==='work_orders'&&version>args[1]?[{id:'test',record_id:'test',change_version:version,deleted:false,payload:JSON.stringify(task),updated_at:1}]:[];
    if(sql.startsWith('SELECT * FROM public.task_work_times'))return [];
    throw Error(sql);
  }};
  return {database:fn=>fn(conn),calls,change(){version++;task.assignedTo='乙';}};
}
test('57P01 retries in background; a third retry can recover without an alert or duplicate',async()=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),'dispatch-cache-'));
  try{
    const db=fixture(),messages=[],queue=[],writes=[];
    let calls=0;
    const sync=createIncrementalLogSync({database:async f=>{
      if(++calls<=3)throw Object.assign(Error('terminating connection due to administrator command'),{code:'57P01'});
      return db.database(f);
    },root:()=>directory,append:async item=>writes.push(item),report:msg=>messages.push(msg),
    schedule:(callback,ms)=>{assert.equal(ms,3000);queue.push(callback);return 1;}});
    await sync();
    for(let n=0;n<3;n++){
      assert.equal(sync.status().alertAt,0);
      assert.equal(sync.status().state,'retrying');
      await sync();assert.equal(calls,n+1);
      assert.equal(queue.length,1);
      await queue.shift()();
    }
    await sync();
    assert.equal(writes.length,1);assert.equal(queue.length,0);
    assert.equal(sync.status().state,'ok');assert.equal(sync.status().alertAt,0);
    assert.equal(messages.length,4);assert.match(messages[3],/同步已恢復/);
    assert.ok(messages.every(s=>/^\[\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\]/.test(s)));
  }finally{await remove(directory);}
});
test('only exhausted retries alert; repeated failure holds one incident until recovery',async()=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),'dispatch-cache-'));
  try{
    const queue=[],db=fixture();
    let offline=true,count=0;
    const sync=createIncrementalLogSync({database:async f=>{
      count++;
      if(offline)throw Object.assign(Error('lost'),{code:'ECONNRESET'});
      return db.database(f);
    },root:()=>directory,append:async()=>true,report:()=>{},
    schedule:fn=>{queue.push(fn);return 1;}});
    const gateway=createGateway({local:'http://127.0.0.1:3000',logStatus:sync.status});
    let incident=0;
    for(let cycle=1;cycle<=2;cycle++){
      await sync();
      for(let i=0;i<3;i++){
        assert.equal(gateway.snapshot().logSync.alertAt,incident);
        await queue.shift()();
      }
      assert.equal(queue.length,0);assert.equal(count,cycle*4);
      const s=gateway.snapshot().logSync;
      assert.equal(s.state,'failed');assert.ok(s.alertAt);
      if(incident)assert.equal(incident,s.alertAt);
      incident=s.alertAt;
    }
    await assert.rejects(readFile(path.join(directory,'.sync-cursor.json')));
    offline=false;await sync();
    assert.equal(gateway.snapshot().logSync.alertAt,0);
    assert.equal(sync.status().state,'ok');
    gateway.stop();
  }finally{await remove(directory);}
});
test('log checkpoint survives restart; unchanged cycles fetch no bodies; backdated edits still sync by version',async()=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),'dispatch-cache-'));
  try{
    const db=fixture(),entries=[];
    const options={database:db.database,append:async value=>{entries.push(value);return true;},root:()=>directory};
    const sync=createIncrementalLogSync(options);await sync();assert.equal(entries.length,1);
    const before=db.calls.filter(sql=>sql.includes('read_changes')).length;
    await sync();await createIncrementalLogSync(options)();
    assert.equal(entries.length,1);assert.equal(db.calls.filter(sql=>sql.includes('read_changes')).length,before);
    db.change();await sync();assert.equal(entries.length,2);assert.equal(entries[1].handler,'乙');
    assert.equal(JSON.parse(await readFile(path.join(directory,'.sync-cursor.json'),'utf8')).work_orders,2);
  }finally{await remove(directory);}
});
test('failed disk writes keep the cursor; concurrent triggers coalesce and retry the same entry',async()=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),'dispatch-cache-'));
  try{
    const db=fixture();let fail=true,writes=0;
    const sync=createIncrementalLogSync({database:db.database,root:()=>directory,append:async()=>{writes++;return !fail;}});
    const first=sync();assert.equal(first,sync());assert.equal(await first,null);
    await assert.rejects(readFile(path.join(directory,'.sync-cursor.json')));
    fail=false;await sync();assert.equal(writes,2);
    assert.equal(JSON.parse(await readFile(path.join(directory,'.sync-cursor.json'),'utf8')).work_orders,1);
  }finally{await remove(directory);}
});
