import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
const photo='data:image/jpeg;base64,'+(await sharp({create:{width:16,height:16,channels:3,background:'white'}}).jpeg().toBuffer()).toString('base64');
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
    if(sql.startsWith('UPDATE public.mechanical_work_orders')||sql.includes('INSERT INTO public.app_push_deliveries'))return [];
    if(sql.startsWith('CREATE '))return [];
    if(sql.startsWith('INSERT INTO dispatch_private.sensor_photos')){
      assert.equal((await sharp(args[1]).metadata()).format,'jpeg');
      return [{id:'photo-id'}];
    }
    throw Error(sql);
  }};
  return {rows,notifications,act:(user,action,revision,fields={},id=null,today=false)=>
    sensorAction(conn,'CURRENT',action,{revision,...fields},user,id,today)};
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
  assert.equal((await act(worker,'submit',3,{text:'完成',photo})).phase,'review');
  await assert.rejects(act(worker,'approve',4),{status:403});
  assert.equal((await act(boss,'approve',4)).phase,'done');
});

test('text and a decodable photo are both mandatory; lower levels never interrupt review',async()=>{
  const {act,rows}=fixture();
  const signal=(level,eventId=level)=>act(boss,'signal',null,{eventId,level});
  await act(worker,'claim',1,{},'YELLOW');
  for(const fields of [{text:'done'},{text:'   ',photo},{photo},{text:'ok',photo:'data:image/jpeg;base64,ZmFrZQ=='}]){
    await assert.rejects(act(worker,'submit',2,fields),{status:400});
  }
  const flash=await signal('FLASHING_RED');
  assert.equal(flash.level,'FLASHING_RED');
  assert.equal((await signal('YELLOW')).revision,flash.revision);
  const red=await signal('RED');
  const review=await act(worker,'submit',red.revision,{text:' 完成 ',photo});
  assert.equal(review.photoId,'photo-id');
  assert.equal(review.draft,'完成');
  assert(!JSON.stringify(rows).includes('base64'));
  for(const level of ['YELLOW','FLASHING_RED','RED']){
    const result=await signal(level,'repeat-'+level);
    assert.equal(result.phase,'review');
    assert.equal(result.revision,review.revision);
    assert.equal(result.level,'RED');
  }
  const maintenance=await signal('MAINTENANCE');
  assert.equal(maintenance.phase,'done');
  assert.equal(maintenance.level,null);
  assert.equal(maintenance.history.at(-1).type,'maintenance_closed');
  assert.equal(maintenance.photoId,'photo-id');
  assert.equal(maintenance.worker.account,123);
  assert.equal(maintenance.orders.some(o=>o.visible),false);
  assert.equal((await signal('MAINTENANCE')).revision,maintenance.revision);
  await assert.rejects(act(boss,'approve',review.revision),{status:409});
  const next=await signal('YELLOW','new-cycle');
  assert.equal(next.cycle,maintenance.cycle+1);
  assert.notEqual(next.caseId,maintenance.caseId);
  assert.equal(next.phase,'awaiting_assignment');
  assert.equal(next.acceptedAt,null);
  assert.equal(next.level,'YELLOW');
  assert.equal(next.photoId,null);
  assert.equal(next.draft,'');
  assert.equal(next.worker,null);
});

test('today transfer keeps the shared draft and resets acceptance for all three slots',async()=>{
  const {act,rows}=fixture();
  await act(boss,'claim',1,{},'YELLOW');
  await act(boss,'draft',2,{text:'保留文字'});
  await assert.rejects(act(boss,'assign',3,{account:123},'YELLOW'),{status:409});
  await assert.rejects(act(worker,'assign',3,{account:123},'YELLOW',true),{status:403});
  const group=await act(boss,'assign',3,{account:123},'YELLOW',true);
  assert.equal(group.phase,'assigned');
  assert.ok(rows.every(r=>r.payload.sensorCase.draft==='保留文字' && r.payload.assignedToId===123 && !r.payload.acceptedAt));
  await act(worker,'claim',4,{},'YELLOW');
  await act(worker,'submit',5,{text:'ok',photo});
  await assert.rejects(act(boss,'assign',6,{account:123},'YELLOW',true),{status:409});
});
