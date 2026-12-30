import test from 'node:test';
import assert from 'node:assert/strict';
import { clearStationLamp } from '../src/stationControl.js';
import { approveStation, sensorAction } from '../src/sensorDispatch.js';

const sensor = '2-1@2f-01';
const supervisor = {id:1,account:115070,username:'主管',role:'管理員',supervisor:true};
function station(...readings) {
  const calls = [];
  const request = async (url,options) => {
    assert.equal(options.redirect,'error');
    if (url.endsWith('/lamps')) {
      assert.equal(options.headers.Authorization,undefined);
      const reading = readings.shift();
      if (reading instanceof Error) throw reading;
      return Response.json({lamps:{[sensor]:typeof reading === 'string' ? {lamp:reading} : reading,
        '2-1@2f-02':{lamp:'red'},ph:{source:'water',lamp:'red'}}});
    }
    assert.equal(url,'https://taipei-station-beacon.skhb-6200.chatgpt.site/api/control');
    assert.equal(options.method,'POST');
    assert.equal(options.headers.Authorization,'Bearer fixture');
    calls.push(JSON.parse(options.body));
    return new Response(null,{status:typeof readings[0]==='number'?readings.shift():200});
  };
  return {calls,clear:(input={})=>clearStationLamp({sensor,level:'RED',occurredAt:10,...input},{request,token:'fixture'})};
}

test('each actionable alarm clears only the reviewed point and verifies the read-back',async()=>{
  for (const [lamp,level] of [['yellow','YELLOW'],['flashRed','FLASHING_RED'],['red','RED']]) {
    const {calls,clear}=station(lamp,'green');
    const result=await clear({level});
    assert.equal(result.lamp,'green');
    assert.deepEqual(calls,[{key:sensor,action:'clear'}]);
  }
});
test('maintenance off before clear, skip redundant clear if already restored to green',async()=>{
  for (const restore of ['green','red']) {
    const {calls,clear}=station('maintenance',restore,'green');
    await clear({level:'MAINTENANCE'});
    assert.deepEqual(calls.map(c=>c.action),restore==='green'?['maintenance-off']:['maintenance-off','clear']);
  }
});
test('no blind clear for water, unknown points, changed alarms or invalid credentials',async()=>{
  const {calls,clear}=station('red',{lamp:'red',at:11},'maintenance');
  await assert.rejects(clear({sensor:'ph'}),/人工複核/);
  await assert.rejects(clear(),/燈號已變動/);
  await assert.rejects(clear(),/燈號已變動/);
  await assert.rejects(clear({sensor:'other'}),/識別/);
  assert.deepEqual(calls,[]);
  for(const status of [401,403,409,500])await assert.rejects(station('red',status).clear(),{status:422});
});
test('water points require green even if source is missing and never send control commands',async()=>{
  for(const key of ['ecoli','coliform','ph','chlorine','endpoint']){
    for(const lamp of ['yellow','flashRed','red','maintenance','green']){
      const request=async(url,options)=>{
        assert.ok(url.endsWith('/api/lamps'));
        assert.equal(options.method??'GET','GET');
        return Response.json({lamps:{[key]:{lamp}}});
      };
      const check=clearStationLamp({sensor:key,level:'MAINTENANCE',occurredAt:10},{request,token:'fixture'});
      if(lamp==='green')assert.deepEqual((await check).actions,[]);
      else await assert.rejects(check,/人工複核/);
    }
  }
});
test('missing point, network failure or successful POST without green cannot complete',async()=>{
  for(const readings of [[null],[Error('offline')],['red','red'],['red',Error('lost response')]])
    await assert.rejects(station(...readings).clear(),{status:422});
  const {calls,clear}=station('green');
  assert.equal((await clear()).lamp,'green');
  assert.deepEqual(calls,[]);
});

function fixture(){
  const rows=['YELLOW','FLASHING_RED','RED'].map((level,id)=>({id,revision:5,payload:{
    id,sensorTest:true,stationBeacon:true,equipmentId:'TPE-STATION',sensorId:sensor,sensorLevel:level,
    sensorVisible:level==='RED',sensorCase:{level:'RED',phase:'review',cycle:1,signalAt:10,
      draft:'處理完成',photoId:'photo',history:[{cycle:1,type:'signal',occurredAt:10,to:'RED'}]},
  }}));
  const conn={async query(sql,args){
    if(sql.startsWith('SELECT id,payload'))return rows;
    if(sql.includes('jsonb_set'))rows[args[0]].payload.stationReview=JSON.parse(args[1]);
    else if(sql.includes("payload-'stationReview'"))delete rows[args[0]].payload.stationReview;
    else if(!sql.startsWith('UPDATE public.mechanical_work_orders SET status='))throw Error(sql);
    return [];
  }};
  return {rows,conn,approve:(clear,revision=5,user=supervisor)=>
    approveStation(fn=>fn(conn),sensor,{revision},user,clear)};
}
test('only supervisor on a current complete submission can clear; no simulated route for real tasks',async()=>{
  const {approve,rows,conn}=fixture();
  const blocked=()=>assert.fail('unexpected control request');
  await assert.rejects(approve(blocked,4),{status:409});
  await assert.rejects(approve(blocked,5,{...supervisor,supervisor:false}),{status:403});
  await assert.rejects(sensorAction(conn,sensor,'approve',{revision:5},supervisor),{status:422});
  rows[0].payload.sensorCase.photoId=null;
  await assert.rejects(approve(blocked),{status:409});
});
test('failed verification releases review, retry succeeds, completion is recorded once',async()=>{
  const {rows,approve}=fixture();
  await assert.rejects(approve(station('red','red').clear),{status:422});
  assert.ok(rows.every(r=>r.payload.sensorCase.phase==='review' && !r.payload.stationReview));
  const result=await approve(station('green').clear);
  assert.equal(result.phase,'done');
  assert.equal(result.history.at(-1).simulated,false);
  assert.equal(result.history.at(-1).lamp,'green');
  assert.ok(rows.every(r=>!r.payload.sensorVisible && !r.payload.stationReview));
  await assert.rejects(approve(()=>assert.fail('duplicate')),{status:409});
});
test('a second reviewer cannot submit or reject during I/O, new revision wins',async()=>{
  const {approve,conn,rows}=fixture();
  await assert.rejects(approve(async()=>{
    await assert.rejects(approve(()=>assert.fail('duplicate')),{status:422});
    await assert.rejects(sensorAction(conn,sensor,'reject',{revision:5,note:'退回'},supervisor),{status:422});
    rows.forEach(row=>row.revision++);
    return {lamp:'green',verifiedAt:Date.now()};
  }),{status:409});
  assert.ok(rows.every(r=>r.payload.sensorCase.phase==='review'));
});
