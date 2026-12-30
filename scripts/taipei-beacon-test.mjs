import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomBytes} from 'node:crypto';
import {parseBeaconEvent,stationPoint} from '../src/taipeiBeacon.js';
import {beaconReceiver} from '../src/routes/taipeiBeacon.js';
import {receiveStationSignal} from '../src/sensorDispatch.js';

const sample = {site:'台北車站',key:'2-1@2f-02',source:'manual',test:false,
  eventId:'abc-123',at:new Date().toISOString(),to:'yellow'};

test('station names and only four actionable destination colors',()=>{
  for (const [to,level] of Object.entries({yellow:'YELLOW',flashRed:'FLASHING_RED',red:'RED',maintenance:'MAINTENANCE'}))
    assert.equal(parseBeaconEvent({...sample,to}).level,level);
  for (const to of ['green','flashYellow','stopped','blue','unknown','constructor'])
    assert.equal(parseBeaconEvent({...sample,to}).ignored,'unhandled_light');
  for (const change of [{site:'Elsewhere'},{at:'bad'},{key:'2-1'},{eventId:''},{test:'false'},{key:'__proto__'}])
    assert.ok(parseBeaconEvent({...sample,...change}).error);
  assert.notEqual(stationPoint(sample.key),stationPoint('2-1@2f-01'));
  assert.equal(stationPoint('ph'),'pH');
});

test('reject invalid credentials, ignore tests, simulations and irrelevant lights before DB',async()=>{
  const token=randomBytes(32).toString('hex');
  const receiver=beaconReceiver(()=>assert.fail('must not dispatch'),createHash('sha256').update(token).digest('hex'));
  const response={set(){},status(code){this.code=code;return this;},json(value){return value;}};
  const call=(changes,key=token)=>receiver({params:{token:key},body:{...sample,...changes}},response,e=>{throw e;});
  assert.equal((await call({},'f'.repeat(64))).error,'unauthorized');
  assert.equal(response.code,401);
  assert.equal((await call({test:true})).ignored,'test');
  assert.equal((await call({source:'test'})).ignored,'test');
  assert.equal((await call({source:'simulation'})).ignored,'simulation');
  assert.equal((await call({to:'green'})).ignored,'unhandled_light');
});

function memoryStation(){
  const rows=new Map();
  const conn={async query(sql,args){
    if(sql.startsWith('SELECT id,payload'))return args[0].map(id=>rows.get(id)).filter(Boolean);
    if(sql.startsWith('INSERT INTO public.mechanical_work_orders'))return args[0].map(id=>{
      const row={id,payload:{id},external_event_id:id,revision:1};
      rows.set(id,row);return row;
    });
    if(sql.startsWith('UPDATE public.mechanical_work_orders'))return [];
    throw Error(sql);
  }};
  return {rows,conn};
}
test('water notifications create separate coliform and E. coli incidents through the receiver',async()=>{
  const {rows,conn}=memoryStation();
  const token=randomBytes(32).toString('hex');
  const receiver=beaconReceiver(fn=>fn(conn),createHash('sha256').update(token).digest('hex'));
  const send=async(key,to,eventId)=>{
    let result;
    const response={set(){},status(code){assert.fail('unexpected HTTP '+code);},json(value){result=value;}};
    await receiver({params:{token},body:{...sample,key,to,eventId,source:'water'}},response,e=>{throw e;});
    return result;
  };
  const active=()=>[...rows.values()].map(r=>r.payload).filter(p=>p.sensorVisible);
  assert.equal((await send('ecoli','green','normal')).ignored,'unhandled_light');
  assert.equal(rows.size,0);
  for(const [key,name] of [['coliform','大腸桿菌群'],['ecoli','大腸桿菌']]){
    assert.equal((await send(key,'red','alarm-'+key)).result,'applied');
    assert.equal((await send(key,'red','alarm-'+key)).result,'duplicate');
    assert.equal((await send(key,'yellow','lower-'+key)).result,'ignored_priority');
    const task=active().find(t=>t.sensorId===key);
    assert.equal(task.title,'【台北車站】烽火台紅燈｜'+name);
    assert.equal(task.sensorCase.phase,'awaiting_assignment');
  }
  assert.equal(active().length,2);
  assert.equal((await send('coliform','maintenance','close')).result,'applied');
  assert.deepEqual(active().map(t=>t.sensorId),['ecoli']);
  await send('coliform','flashRed','again');
  assert.equal(active().find(t=>t.sensorId==='coliform').sensorCase.cycle,2);
  assert.equal(active().find(t=>t.sensorId==='ecoli').sensorCase.cycle,1);
});
test('one group per key, preserve priority, deduplicate, isolate units and reject conflicting ids',async()=>{
  const {rows,conn}=memoryStation();
  const send=change=>receiveStationSignal(conn,parseBeaconEvent({...sample,...change}));
  assert.equal(await send({}),'applied');
  assert.equal(await send({}),'duplicate');
  await assert.rejects(send({to:'red'}),{status:409});
  assert.equal(await send({to:'maintenance',eventId:'e2'}),'applied');
  assert.equal([...rows.values()].some(r=>r.payload.sensorVisible),false);
  assert.equal(await send({to:'maintenance',eventId:'again'}),'no_active_order');
  assert.equal(await send({to:'red',eventId:'e3'}),'applied');
  assert.equal(await send({to:'maintenance',eventId:'e2'}),'duplicate');
  assert.equal(await send({to:'maintenance',eventId:'old',at:'2020-01-01T00:00:00Z'}),'stale');
  const state=[...rows.values()][0].payload.sensorCase;
  assert.equal(state.cycle,2);
  assert.equal(state.history.filter(e=>e.type==='maintenance_closed').length,1);
  assert.equal(state.history.find(e=>e.type==='maintenance_closed').occurredAt,Date.parse(sample.at));
  assert.equal(await send({to:'red',eventId:'e4',at:'2020-01-01T00:00:00Z'}),'stale');
  assert.equal(await send({key:'2-1@2f-01',eventId:'e5'}),'applied');
  assert.equal(rows.size,6);
  const visible=[...rows.values()].filter(row=>row.payload.sensorVisible);
  assert.deepEqual(visible.map(row=>row.payload.sensorLevel),['RED','YELLOW']);
  assert.ok(visible.every(row=>row.payload.equipmentId==='TPE-STATION' && !row.payload.title.includes('測試')));
});
