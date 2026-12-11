import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import {createIncrementalLogSync} from '../src/taskLogSync.js';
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
