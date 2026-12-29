import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { summarizeTiming,validateTiming } from '../src/workTiming.js';

test('reports average exact durations, round to minutes once, separate kinds and omit incomplete records',()=>{
  const people=[{account:1,username:'A'},{account:2,username:'B'}];
  const catalog=[{title:'water',automationRuleId:'maintenance-45-items'},{title:'repair'}];
  const entry=(minutes,extra={})=>({task_kind:'routine',task_title:'water',account:1,employee_name:'A',started_at:1000,completed_at:1000+minutes*60000,status:'done',...extra});
  const groups=summarizeTiming(catalog,people,[entry(30),entry(90),entry(100,{completed_at:null}),entry(100,{started_at:null}),entry(100,{status:'uploaded'}),entry(45,{task_kind:'nonroutine',task_title:'repair'})]);
  const water=groups.find(g=>g.title==='water');assert.equal(water.employees[0].averageMinutes,60);assert.equal(water.employees[0].count,2);assert.equal(water.employees.length,1);
  assert.equal(groups.find(g=>g.kind==='nonroutine').employees[0].averageMinutes,45);
  const base={id:'id',taskId:'task',revision:1,status:'done',startedAt:1000,completedAt:2000};
  assert.equal(validateTiming(base),true);assert.equal(validateTiming({...base,completedAt:500}),false);assert.equal(validateTiming({...base,completedAt:null}),false);
});

function mobile(store,fetcher){
  let time=100000,id=0;
  const source=fs.readFileSync(new URL('../../../and/src/services/workTiming.js',import.meta.url),'utf8').replace(/^import .*;\r?\n/gm,'').replaceAll('export ','')+'\nglobalThis.api={recordTaskTransition,recordTaskTransitionAndUpload,cacheTimingTasks,cachedTimingTasks,restoreLocalTimingTasks,flushWorkTimes};';
  const context=vm.createContext({Platform:{OS:'web'},FileSystem:{},API_BASE_URL:'https://example.test',AppState:{currentState:'active'},randomUUID:()=>`id-${++id}`,Date:{now:()=>time},console:{warn:()=>{}},setTimeout,clearTimeout,AbortController,canUseNetwork:async()=>true,fetch:fetcher,localStorage:{getItem:k=>store.get(k)||null,setItem:(k,v)=>store.set(k,v)}});
  vm.runInContext(source,context);
  return {...context.api,setTime:t=>{time=t;}};
}

test('supervisor takeover uses the server segment after an older rejected attempt, including offline restart',async()=>{
  const store=new Map();
  const rejected=mobile(store,async(_url,options)=>({ok:true,status:200,json:async()=>({acknowledgements:[],rejections:JSON.parse(options.body).records.map(r=>({id:r.id,status:403,message:'old rejection'}))})}));
  await rejected.recordTaskTransition({id:'takeover',title:'water'},1,'boss','waiting_upload');
  await rejected.flushWorkTimes({account:1,token:'token'});
  const posted=[];
  const client=mobile(store,async(_url,options)=>{
    const {records}=JSON.parse(options.body);posted.push(...records);
    return {ok:true,status:200,json:async()=>({acknowledgements:records.map(r=>({id:r.id,revision:r.revision}))})};
  });
  const task={id:'takeover',title:'water',assignedAccount:1,timingId:'server-timer',acceptedAt:90000};
  await client.recordTaskTransition(task,1,'boss','waiting_upload');
  client.setTime(150000);
  await client.recordTaskTransitionAndUpload(task,1,'boss','done',{account:1,token:'token'});
  assert.equal(posted.length,1);assert.equal(posted[0].id,'server-timer');
  assert.equal(posted[0].startedAt,90000);assert.equal(posted[0].completedAt,150000);
  assert.equal(posted[0].revision,2);
  assert.equal(JSON.parse([...store.values()][0]).records.length,2);
});
test('failed disk writes do not commit changed records or pending flags in memory',async()=>{
  const store=new Map();
  const api=mobile(store,async(_url,options)=>({ok:true,status:200,json:async()=>({
    acknowledgements:JSON.parse(options.body).records.map(({id,revision})=>({id,revision}))
  })}));
  const task={id:'a',title:'pump',status:'pending'};
  await api.cacheTimingTasks([task],1);
  await api.cacheTimingTasks([task],2);
  await api.recordTaskTransition(task,1,'worker','waiting_upload');
  store.set=()=>{throw Error('disk full');};
  await assert.rejects(api.recordTaskTransition(task,1,'worker','done'),/disk full/);
  await api.flushWorkTimes({account:1,token:'test'});
  const [pending]=await api.cachedTimingTasks(1);
  assert.equal(pending.mobileStatus,'waiting_upload');
  assert.equal(pending.timingPending,true);
  assert.equal((await api.cachedTimingTasks(2))[0].status,'pending');
  delete store.set;
  await api.flushWorkTimes({account:1,token:'test'});
  assert.equal((await api.cachedTimingTasks(1))[0].timingPending,false);
});
test('offline timing survives process restart and caches task statuses',async()=>{
  const store=new Map(),posted=[];
  const offline=mobile(store,async()=>{throw Error('offline');});
  const task={id:'job',title:'water',status:'todo'};
  await offline.cacheTimingTasks([task],1);
  await offline.recordTaskTransition(task,1,'A','waiting_upload');
  await offline.flushWorkTimes({account:1,token:'token'});
  const restored=mobile(store,async(_url,options)=>{const {records}=JSON.parse(options.body);posted.push(...records);return {ok:true,json:async()=>({acknowledgements:records.map(r=>({id:r.id,revision:r.revision}))})};});
  assert.equal((await restored.cachedTimingTasks(1))[0].mobileStatus,'waiting_upload');
  restored.setTime(5500000);
  await restored.recordTaskTransition(task,1,'A','done');
  await restored.flushWorkTimes({account:2,token:'another-account'});assert.equal(posted.length,0);
  await restored.flushWorkTimes({account:1,token:'token'});assert.equal(posted.length,1);
  assert.equal(posted[0].startedAt,100000);assert.equal(posted[0].completedAt,5500000);
  assert.equal((await restored.cachedTimingTasks(1))[0].mobileStatus,'done');
  await restored.flushWorkTimes({account:1,token:'token'});assert.equal(posted.length,1);
});
test('ack of a start cannot discard a completion saved during network I/O',async()=>{
  const store=new Map();let respond;
  const client=mobile(store,async(_url,options)=>new Promise(resolve=>{const records=JSON.parse(options.body).records;respond=()=>resolve({ok:true,json:async()=>({acknowledgements:records.map(r=>({id:r.id,revision:r.revision}))})});}));
  const task={id:'job',title:'water'};
  await client.recordTaskTransition(task,1,'A','waiting_upload');
  const upload=client.flushWorkTimes({account:1,token:'token'});
  while(!respond)await new Promise(resolve=>setTimeout(resolve,0));
  client.setTime(200000);await client.recordTaskTransition(task,1,'A','done');respond();await upload;
  const records=JSON.parse([...store.values()][0]).records;
  assert.equal(records[0].dirty,true);assert.equal(records[0].revision,2);
});

test('a rejected record is quarantined instead of retried forever',async()=>{
  const store=new Map();let calls=0;
  const client=mobile(store,async(_url,options)=>{
    calls+=1;
    const {records}=JSON.parse(options.body);
    return {ok:true,status:200,json:async()=>({acknowledgements:[],rejections:records.map(r=>({id:r.id,taskId:r.taskId,status:403,message:'此任務已改派給其他人'}))})};
  });
  await client.recordTaskTransition({id:'reassigned',title:'water'},1,'A','waiting_upload');
  await client.flushWorkTimes({account:1,token:'token'});
  const saved=JSON.parse([...store.values()][0]).records[0];
  assert.equal(saved.rejected,true);
  assert.equal(saved.dirty,false);
  assert.equal(saved.rejectedReason,'此任務已改派給其他人');
  // 資料保留、但不再進入下一次上傳佇列
  assert.equal(saved.taskId,'reassigned');
  await client.flushWorkTimes({account:1,token:'token'});
  assert.equal(calls,1);
});

test('an old server rejecting the whole batch still lets the healthy records through',async()=>{
  const store=new Map();let batchCalls=0;
  const client=mobile(store,async(_url,options)=>{
    const {records}=JSON.parse(options.body);
    batchCalls+=1;
    if(records.some(r=>r.taskId==='reassigned'))return {ok:false,status:403,json:async()=>({message:'此任務不屬於目前帳號'})};
    return {ok:true,status:200,json:async()=>({acknowledgements:records.map(r=>({id:r.id,revision:r.revision}))})};
  });
  for(const id of ['healthy-a','reassigned','healthy-b'])await client.recordTaskTransition({id,title:id},1,'A','waiting_upload');
  await client.flushWorkTimes({account:1,token:'token'});
  const saved=JSON.parse([...store.values()][0]).records;
  const byId=id=>saved.find(r=>r.taskId===id);
  assert.equal(byId('healthy-a').dirty,false);
  assert.equal(byId('healthy-b').dirty,false);
  assert.equal(byId('reassigned').dirty,false);
  assert.equal(byId('reassigned').rejected,true);
  // 1 次整批 + 3 次逐一隔離，不會無限重試
  assert.equal(batchCalls,4);
});

test('accepting a task right away reports the rejection instead of silently reverting',async()=>{
  const store=new Map();
  const client=mobile(store,async(_url,options)=>{
    const {records}=JSON.parse(options.body);
    return {ok:true,status:200,json:async()=>({acknowledgements:[],rejections:records.map(r=>({id:r.id,taskId:r.taskId,status:403,message:'此任務已改派給其他人，請聯絡主管'}))})};
  });
  await assert.rejects(
    () => client.recordTaskTransitionAndUpload({id:'job',title:'water'},1,'A','waiting_upload',{account:1,token:'token'}),
    /此任務已改派給其他人/,
  );
  const saved=JSON.parse([...store.values()][0]).records[0];
  assert.equal(saved.dirty,false);
  assert.equal(saved.rejected,true);
  assert.equal(saved.rejectedReason,'此任務已改派給其他人，請聯絡主管');
});

test('accepting a task that belongs to the account succeeds immediately',async()=>{
  const store=new Map();
  const client=mobile(store,async(_url,options)=>{
    const {records}=JSON.parse(options.body);
    return {ok:true,status:200,json:async()=>({acknowledgements:records.map(r=>({id:r.id,revision:r.revision})),rejections:[]})};
  });
  const snapshot=await client.recordTaskTransitionAndUpload({id:'mine',title:'water'},1,'A','waiting_upload',{account:1,token:'token'});
  assert.equal(snapshot.mobileStatus,'waiting_upload');
  const saved=JSON.parse([...store.values()][0]).records[0];
  assert.equal(saved.dirty,false);
  assert.equal(saved.rejected,false);
});
