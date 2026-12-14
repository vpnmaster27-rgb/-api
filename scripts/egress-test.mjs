import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {readAssetCatalog} from '../src/taskAssets.js';
import {createReadCache} from '../src/readCache.js';

test('changing explicit asset links does not download the COBie equipment list again',async()=>{
  const versions={};
  let equipmentReads=0,linkReads=0;
  const db={async query(sql,args){
    if(sql.includes('read_revisions'))return args[0].map(source=>({source,version:versions[source]||1}));
    if(sql.includes('FROM public.assets'))return [{name:'asset '+ ++equipmentReads}];
    if(sql.includes('maintenance_asset_rules'))return [];
    if(sql.includes('work_order_assets'))return [{asset_id:++linkReads}];
    throw Error(sql);
  }};
  const first=await readAssetCatalog(db);
  first.assets[0].name='modified';
  versions.work_order_assets=2;
  const next=await readAssetCatalog(db);
  assert.equal(next.assets[0].name,'asset 1');
  assert.equal(next.explicit[0].asset_id,2);
  versions.asset_floors=2;
  assert.equal((await readAssetCatalog(db)).assets[0].name,'asset 2');
  assert.equal(linkReads,2);
});

test('02 preserves all sensor fields, checks every revision and sees a change made by another process',async()=>{
  const source=fs.readFileSync(new URL('../src/routes/sensors.js',import.meta.url),'utf8')
    .replace(/^import .*;\r?$/gm,'').replace('export const sensorsRouter','const sensorsRouter');
  let get,guard,version=1,checks=0,loads=0;
  const db={async query(sql,args){
    assert.match(sql,/read_revisions/);
    assert.deepEqual([...args[0]],['emergency_tasks']);
    checks++;
    return [{source:'emergency_tasks',version}];
  }};
  const data={equipmentId:'DEMO-01',sensors:[{sensorId:'CURRENT',phase:'assigned',history:[{type:'signal'}],orders:[{visible:true}]},{sensorId:'VOLTAGE'}],activeLights:[{sensorId:'CURRENT',level:'RED'}]};
  vm.runInNewContext(source,{
    Router:()=>({use:(path,session,fn)=>{guard=fn;},get:(path,fn)=>{get=fn;},post(){}}),
    requireSession(){},isTestOperator:u=>u?.supervisor,testEquipment:data.equipmentId,
    withDispatchTransaction:fn=>fn(db),readCache:createReadCache(),
    sensorOverview:async()=>{loads++;return structuredClone(data);}
  });
  const req={params:{equipment:data.equipmentId}};
  let status,response;
  const res={set(){},status(n){status=n;return this;},json(value){response=value;}};
  guard(req,res,()=>assert.fail('unexpected access'));assert.equal(status,403);
  for(let i=0;i<10;i++){
    await get(req,res);assert.deepEqual(response,data);response.sensors[0].history.length=0;
  }
  assert.equal(loads,1);
  version++;data.sensors[0].phase='in_progress';
  await get(req,res);assert.deepEqual(response,data);assert.equal(loads,2);assert.equal(checks,11);
});
