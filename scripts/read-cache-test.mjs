import test from 'node:test';
import assert from 'node:assert/strict';
import {createReadCache,readChanges} from '../src/readCache.js';
function fixture(){
  let version=1,reads=0,rows=new Map([['one',{id:'one',payload:'original',version:1}]]);
  return {get reads(){return reads;},set(id,payload,deleted=false){version++;rows.set(id,{id:deleted?null:id,record_id:id,payload,version,deleted});},
    async query(sql,args){
      if(sql.startsWith('SELECT version'))return [{version}];
      reads++;return [...rows].filter(([,row])=>row.version>args[1]).map(([id,row])=>({...row,record_id:id,change_version:row.version}));
    }};
}
test('unchanged reads only transfer a version; updates, deletes, and new rows refresh across cache instances',async()=>{
  const db=fixture(),a=createReadCache(),b=createReadCache();
  assert.equal((await a.rows(db,'work_orders'))[0].payload,'original');
  await a.rows(db,'work_orders');assert.equal(db.reads,1);
  await b.rows(db,'work_orders');assert.equal(db.reads,2);
  db.set('one','transferred');assert.equal((await a.rows(db,'work_orders'))[0].payload,'transferred');
  assert.equal((await b.rows(db,'work_orders'))[0].payload,'transferred');
  db.set('one',null,true);assert.equal((await a.rows(db,'work_orders')).length,0);
  db.set('one','recreated');assert.equal((await a.rows(db,'work_orders'))[0].payload,'recreated');
});
test('simultaneous readers coalesce and callers cannot mutate cached objects',async()=>{
  const db=fixture(),cache=createReadCache();
  const [a,b]=await Promise.all([cache.rows(db,'work_orders'),cache.rows(db,'work_orders')]);
  assert.equal(db.reads,1);a[0].payload='bad';assert.equal(b[0].payload,'original');
  assert.equal((await cache.rows(db,'work_orders'))[0].payload,'original');
});
test('failed delta fetch retries without skipping a revision',async()=>{
  const db=fixture(),cache=createReadCache();await cache.rows(db,'work_orders');db.set('one','completed');
  const original=db.query.bind(db);let fail=true;
  db.query=async(...args)=>{if(args[0].includes('read_changes')&&fail){fail=false;throw Error('temporary');}return original(...args);};
  await assert.rejects(cache.rows(db,'work_orders'));
  assert.equal((await cache.rows(db,'work_orders'))[0].payload,'completed');
});
test('asset catalog is shared until a database revision changes',async()=>{
  const cache=createReadCache();let version=1,loads=0;
  const conn={query:async()=>[{source:'assets',version}]};
  const load=async()=>{loads++;return {assets:[{name:'A'}]};};
  const first=await cache.value(conn,'assets',['assets'],load);first.assets[0].name='mutated';
  assert.equal((await cache.value(conn,'assets',['assets'],load)).assets[0].name,'A');assert.equal(loads,1);
  version++;await cache.value(conn,'assets',['assets'],load);assert.equal(loads,2);
});
