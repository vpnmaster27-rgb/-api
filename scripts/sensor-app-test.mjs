import test from 'node:test';
import assert from 'node:assert/strict';
import { sensorAction } from '../src/sensorDispatch.js';

const boss={id:1,account:115070,username:'主管',role:'管理員',supervisor:true,is_present:true};
const worker={id:2,account:123,username:'甲',role:'機電',supervisor:false,is_present:true};
function fixture(){
  const rows=['YELLOW','FLASHING_RED','RED'].map(id=>({id,revision:1,payload:{
    id,sensorTest:true,sensorId:'CURRENT',sensorLevel:id,sensorVisible:id==='YELLOW',
    sensorCase:{phase:'awaiting_assignment',level:'YELLOW',cycle:2,history:[{cycle:1,type:'clear'}]}
  }}));
  const notifications=[];
  const conn={async query(sql,args){
    if(sql.startsWith('SELECT id,payload'))return rows;
    if(sql.includes('FROM public.users'))return [{...worker,is_present:args[0]===worker.account}];
    if(sql.includes('INSERT INTO public.app_notifications')){notifications.push(args[0]);return [{id:4}];}
    if(sql.startsWith('UPDATE public.emergency_tasks')||sql.includes('INSERT INTO public.app_push_deliveries'))return [];
    throw Error(sql);
  }};
  return {rows,notifications,act:(user,action,revision,fields={},id=null)=>
    sensorAction(conn,'CURRENT',action,{revision,...fields},user,id)};
}
test('start atomically claims the visible lamp, rejects stale or hidden orders',async()=>{
  const {act,rows}=fixture();
  await assert.rejects(act(worker,'claim',1,{},'RED'),{status:409});
  await assert.rejects(act({...worker,role:'清潔'},'claim',1,{},'YELLOW'),{status:403});
  const result=await act(worker,'claim',1,{},'YELLOW');
  assert.equal(result.phase,'in_progress');
  assert.ok(result.acceptedAt);
  assert.deepEqual(result.history.map(e=>e.type),['assign','claim']);
  assert.ok(rows.every(row=>row.payload.assignedToId===worker.account && row.revision===2));
  await assert.rejects(act(boss,'assign',1,{account:123},'YELLOW'),{status:409});
});
test('supervisor assigns present worker, worker starts and submits, only supervisor reviews',async()=>{
  const {act,notifications}=fixture();
  await assert.rejects(act(worker,'signal',1,{level:'RED',eventId:'fake'}),{status:403});
  await assert.rejects(act(worker,'assign',1,{account:123},'YELLOW'),{status:403});
  await assert.rejects(act(boss,'assign',1,{account:456},'YELLOW'),{status:409});
  const result=await act(boss,'assign',1,{account:123},'YELLOW');
  assert.equal(result.phase,'assigned');
  assert.ok(!result.acceptedAt);
  assert.deepEqual(notifications,[worker.id]);
  await assert.rejects(act(boss,'claim',2,{},'YELLOW'),{status:403});
  assert.equal((await act(worker,'claim',2,{},'YELLOW')).history.at(-1).account,123);
  assert.equal((await act(worker,'submit',3,{text:'完成'})).phase,'review');
  await assert.rejects(act(worker,'approve',4),{status:403});
  assert.equal((await act(boss,'approve',4)).phase,'done');
});
