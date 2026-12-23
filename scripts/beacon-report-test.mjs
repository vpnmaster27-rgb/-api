import {createReadCache} from '../src/readCache.js';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import express from 'express';
import { summarizeBeaconReports,isBeaconTask } from '../src/beaconReports.js';
import { summarizeTiming, taskKind } from '../src/workTiming.js';

const start=Date.parse('2026-12-06T16:00:00Z');
const event=(type,offset,extra={})=>({type,at:start+offset,cycle:1,...extra});
const history=[
  event('signal',0,{from:null,to:'YELLOW',eventId:'first'}),
  event('signal',1000,{from:'YELLOW',to:'YELLOW',eventId:'repeat'}),
  event('signal',10000,{from:'YELLOW',to:'RED'}),
  event('signal',20000,{from:'RED',to:'FLASHING_RED'}),
  event('submit',30000,{level:'FLASHING_RED',text:'Private draft',by:'技師'}),
  event('reject',40000,{note:'Private note',by:'主管甲'}),
  event('signal',50000,{from:'FLASHING_RED',to:'YELLOW'}),
  event('submit',60000,{level:'YELLOW',by:'技師'}),
  event('clear',70000,{level:'YELLOW',by:'主管乙'}),
  event('signal',100000,{cycle:2,from:null,to:'RED'}),
];
const tasks=['YELLOW','FLASHING_RED','RED'].map((level,index)=>({id:'sensor-'+index,sensorTest:true,equipmentId:'DEMO-01',sensorId:'VOLTAGE',sensorLevel:level,title:'烽火台',sensorCase:{history}}));
const reports=summarizeBeaconReports(tasks);
const assigned=summarizeBeaconReports([{...tasks[0],sensorCase:{history:[
  ...history,event('assign',2000,{account:12,by:'主管'}),event('claim',3000,{account:12})
]}}],[{account:12,username:'人員'}]).find(r=>r.cycle===1);
assert.deepEqual(assigned.timeline.slice(1,3).map(e=>[e.type,e.handler]),[['assigned','人員'],['claimed','人員']]);
assert.equal(assigned.timeline[1].operator,'主管');
assert.equal(reports.length,2,'one report per cycle, not one per lamp');
const finished=reports.find(report=>report.cycle===1),pending=reports.find(report=>report.cycle===2);
assert.equal(finished.receivedAt,start);assert.equal(finished.initialLevel,'YELLOW');
assert.equal(finished.approvedAt,start+70000);assert.equal(finished.durationMs,70000);
assert.equal(finished.timeline.length,8);assert.equal(finished.timeline.filter(event=>event.type==='light_changed').length,3);
assert.equal(finished.timeline.find(event=>event.type==='review_rejected').reviewer,'主管甲');
assert.equal(finished.timeline.at(-1).reviewer,'主管乙');
assert.equal(pending.approvedAt,null);assert.equal(pending.durationMs,null);
assert(!JSON.stringify(reports).includes('Private'),'drafts and rejection notes are not exposed');
assert.equal(isBeaconTask({title:'普通叫修'}),false);
assert.equal(isBeaconTask({title:'烽火台電源維修'}),false);
assert.equal(isBeaconTask({title:'烽火台紅燈｜檢查',source:'partner'}),false);
assert.equal(isBeaconTask({title:'烽火台紅燈｜檢查',id:'manual-123'}),false);
assert.equal(isBeaconTask({title:'【台北車站】烽火台黃燈｜歷史任務'}),true);
const old=summarizeBeaconReports([{id:'old',title:'【測試】烽火台黃燈｜舊資料'}])[0];
assert.equal(old.historyAvailable,false);assert.equal(old.durationMs,null);
const missing=summarizeBeaconReports([{...tasks[0],sensorCase:{history:[event('signal',0,{from:'RED',to:'YELLOW'}),event('clear',1000,{level:'YELLOW'})]}}])[0];
assert.equal(missing.receivedAt,null);assert.equal(missing.durationMs,null,'missing reception is not inferred');
const otherEquipment=summarizeBeaconReports([...tasks,{...tasks[0],equipmentId:'DEMO-02'}]);assert.equal(otherEquipment.length,4);

// Exercise the real reports route with a read-only in-memory transport, never the live DB.
const fixtures=sql=>{
  if(sql.includes('FROM public.users'))return [];
  if(sql.includes('FROM public.work_orders'))return [
    {id:'routine',title:'保養',cycle:'月'},{id:'test-cobie',title:'設備測試'},
    {id:'wo-ABCD',caseType:'emergency',title:'網站通報'},{id:'wo-XYZ',caseType:'repair',title:'網站叫修'},
    {id:'wo-same',caseType:'repair',title:' 保 養 '},{id:'wo-source',caseType:'emergency',title:'ＡＢＣ維護'}
  ].map(t=>({payload:JSON.stringify(t)}));
  if(sql.includes('FROM public.repair_tasks'))return [{payload:{id:'repair-123',title:'烽火台電源維修',createdByAccount:1}}];
  if(sql.includes('FROM public.manual_emergencies'))return [{id:'manual-1',title:'手機通報'}];
  if(sql.includes('FROM public.emergency_tasks'))return [...tasks,{id:'external',source:'partner',title:'外部通報'}].map(payload=>({payload}));
  if(sql.includes('FROM public.task_work_times'))return [
    ...['external','missing','test-cobie','repair-123','wo-same','wo-source'].map(task_id=>({task_id,task_title:'舊計時',task_kind:'nonroutine',account:1,started_at:start,completed_at:start+1000,status:'done'})),
    {task_id:'sensor-0',task_title:'烽火台',task_kind:'nonroutine',account:1,employee_name:'人員',started_at:start,completed_at:start+70000,status:'done'},
    {task_id:'old',task_title:'【測試】烽火台黃燈｜舊資料',task_kind:'nonroutine',account:1,employee_name:'人員',started_at:start,completed_at:start+70000,status:'done'},
  ];
  throw Error('Unexpected query: '+sql);
};
let deltaReads=0;
const conn={async query(sql,args){
  if(sql.includes('FROM public.routine_templates'))return [{name:'保養',source:'abc維護'}];
  if(sql.includes('FROM public.users')||sql.includes('FROM public.manual_emergencies'))return fixtures(sql);
  if(sql.startsWith('SELECT version'))return [{version:1}];
  assert.match(sql,/FROM public.read_changes/);
  deltaReads++;
  return fixtures('FROM public.'+args[0]).map((row,i)=>({...row,id:String(i),record_id:String(i),change_version:1,deleted:false}));
}};
const route=fs.readFileSync(new URL('../src/routes/workTiming.js',import.meta.url),'utf8').replace(/^import .*;\r?\n/gm,'').replace('export const workTimingRouter','const workTimingRouter');
const backend=vm.createContext({Router:express.Router,readCache:createReadCache(),requireSession(){},withDb:fn=>fn(conn),summarizeTiming,taskKind,isBeaconTask,summarizeBeaconReports});
vm.runInContext(route+'\nglobalThis.router=workTimingRouter;',backend);
const server=express().use('/api',backend.router).listen(0,'127.0.0.1');await new Promise(resolve=>server.once('listening',resolve));
let data;
try{
  const response=await fetch(`http://127.0.0.1:${server.address().port}/api/reports/task-durations`);
  assert.equal(response.status,200);data=await response.json();assert.equal(data.beaconReports.length,3);
  assert.deepEqual(data.groups.map(group=>group.title).sort(),['保養','烽火台電源維修','網站通報','網站叫修','手機通報'].sort());
  assert.equal(data.groups.find(g=>g.taskId==='repair-123').employees[0].totalMs,1000);
  const again=await (await fetch(response.url)).json();
  assert.deepEqual(data.routineOrders.map(t=>t.id),['routine']);
  assert.deepEqual(again.groups,data.groups);
  assert.deepEqual(again.beaconReports,data.beaconReports);
  assert.equal(deltaReads,4,'unchanged report does not reload any of the four tables');
}finally{await new Promise(resolve=>server.close(resolve));}

const localFrontend=new URL('../../app.js',import.meta.url);
const source=fs.readFileSync(fs.existsSync(localFrontend)?localFrontend:new URL('../site/app.js',import.meta.url),'utf8');
const helpers=source.slice(source.indexOf('  function beaconTimestamp('),source.indexOf('  async function renderReports('));
const frontend=vm.createContext({escapeHtml:value=>String(value??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')});
vm.runInContext(helpers,frontend);
const html=frontend.renderBeaconReports(data.beaconReports,'');
assert(html.includes('烽火台任務歷程'));assert(html.includes('收到需派發任務的信號'));assert(html.includes('主管覆核退回'));assert(html.includes('主管覆核通過'));
assert(html.includes('1 分 10 秒'));assert(html.includes('尚未結束'));assert(html.includes('閃紅燈'));assert(html.includes('2026/12/07'));
assert(html.includes('缺少歷程，無法計算'));
assert(frontend.renderBeaconReports(data.beaconReports,'不存在').includes('沒有符合搜尋'));
assert.equal(frontend.beaconDuration(86461000),'1 天 1 分 1 秒');assert.equal(frontend.beaconDuration(null),'—');
console.log('PASS: multi-lamp deduplication, multiple cycles/changes, reject/resubmit/approval, exact elapsed duration, unfinished/missing history, API separation, search and Taipei report rendering.');
