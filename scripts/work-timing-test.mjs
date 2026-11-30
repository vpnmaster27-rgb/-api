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
  const water=groups.find(g=>g.title==='water');assert.equal(water.employees[0].averageMinutes,60);assert.equal(water.employees[0].count,2);assert.equal(water.employees[1].averageMinutes,null);
  assert.equal(groups.find(g=>g.kind==='nonroutine').employees[0].averageMinutes,45);
  const base={id:'id',taskId:'task',revision:1,status:'done',startedAt:1000,completedAt:2000};
  assert.equal(validateTiming(base),true);assert.equal(validateTiming({...base,completedAt:500}),false);assert.equal(validateTiming({...base,completedAt:null}),false);
});

function mobile(store,fetcher){
  let time=100000,id=0;
  const source=fs.readFileSync(new URL('../../../and/src/services/workTiming.js',import.meta.url),'utf8').replace(/^import .*;\r?\n/gm,'').replaceAll('export ','')+'\nglobalThis.api={recordTaskTransition,cacheTimingTasks,cachedTimingTasks,restoreLocalTimingTasks,flushWorkTimes};';
  const context=vm.createContext({Platform:{OS:'web'},FileSystem:{},API_BASE_URL:'https://example.test',AppState:{currentState:'active'},randomUUID:()=>`id-${++id}`,Date:{now:()=>time},console:{warn:()=>{}},setTimeout,clearTimeout,AbortController,fetch:fetcher,localStorage:{getItem:k=>store.get(k)||null,setItem:(k,v)=>store.set(k,v)}});
  vm.runInContext(source,context);
  return {...context.api,setTime:t=>{time=t;}};
}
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
