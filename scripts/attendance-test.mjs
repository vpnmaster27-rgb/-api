import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { isPresentForDispatch,applyAttendanceResult,reconcileDispatchedAttendance,returnAttendanceTasks } from '../src/dispatchAttendance.js';

test('absence task returns on a later dispatch day only after original employee is present',async()=>{
  const assignment={date:'2026-12-01',account:103008,round:4,preview:false};
  let task={...applyAttendanceResult({id:'return',autoAssignment:assignment,mobileDispatchDate:'2026-12-01'},false,{id:1,account:115070,username:'主管'}),timeline:[]};
  let present=true,exists=true,role='機電';
  const conn={async query(sql,args=[]){
    if(sql.includes('public.staff_schedule_days'))return [];
    if(sql.includes('JOIN public.task_auto_assignments'))return assignment.date<args[0]&&task.assignmentSource==='automatic_supervisor'?[{id:task.id,payload:JSON.stringify(task),assignment}]:[];
    if(sql.startsWith('SELECT id, account'))return exists?[{id:20,account:103008,username:'原處理人',role,is_present:present}]:[];
    if(sql.startsWith('UPDATE public.mechanical_work_orders')){task=JSON.parse(args[0]);return [];}
    throw Error('Must not change rotation records: '+sql);
  }};
  assert.equal(await returnAttendanceTasks(conn,'2026-12-01'),0,'Do not return on the original dispatch day');
  present=false;
  assert.equal(await returnAttendanceTasks(conn,'2026-12-02'),0,'Remain with supervisor while absent');
  present=true;exists=false;
  assert.equal(await returnAttendanceTasks(conn,'2026-12-03'),0,'Deleted employee stays with supervisor');
  exists=true;role='清潔';
  assert.equal(await returnAttendanceTasks(conn,'2026-12-04'),0,'Transferred departments cannot auto-return to mechanical work');
  role='機電';
  assert.equal(await returnAttendanceTasks(conn,'2026-12-04'),1);
  assert.equal(task.assignedAccount,103008);
  assert.equal(task.mobileStatus,'todo');
  assert.equal(task.assignmentSource,'automatic_return');
  assert.equal(task.assignedSupervisor,false);
  assert.equal(task.unassignedReason,null);
  assert.equal(task.attendanceReturnDate,'2026-12-04');
  assert.deepEqual(task.autoAssignment,assignment);
  assert.equal(task.mobileDispatchDate,'2026-12-01');
  assert.equal(await returnAttendanceTasks(conn,'2026-12-04'),0);
  assert.equal(task.timeline.length,1);
});

test('manual transfers and supervisor work already started or completed are never returned',async()=>{
  const original={...applyAttendanceResult({id:'skip'},false,{id:1,account:115070,username:'主管'})};
  for(const change of [{assignmentSource:'manual'},{assignedBy:'主管'},{transferredAt:1},
    {acceptedAt:1},{completedAt:1},{status:'progress'},{status:'done'},
    {mobileStatus:'waiting_upload'},{mobileStatus:'todo'},{unassignedReason:null}]){
    const task={...original,...change};
    const conn={async query(sql){
      if(sql.includes('JOIN public.task_auto_assignments'))return [{id:'skip',payload:JSON.stringify(task),assignment:{date:'2026-12-01',account:103008}}];
      throw Error('Protected task must not be reassigned: '+sql);
    }};
    assert.equal(await returnAttendanceTasks(conn,'2026-12-02'),0);
  }
});

test('daily dispatch runs old absence-task returns before new automatic assignments',async()=>{
  const source=fs.readFileSync(new URL('../src/dailyTaskDispatch.js',import.meta.url),'utf8')
    .replace(/^import .*;\r?\n/gm,'').replaceAll('export ','')+'\nglobalThis.dispatch=dispatchTasksForDate;';
  const steps=[];
  const context=vm.createContext({withDispatchTransaction:fn=>fn({query:async()=>[]}),
    returnAttendanceTasks:async(_conn,date)=>steps.push(['return',date]),
    rotateScheduledTasks:async(_conn,date,actual)=>steps.push(['dispatch',date,actual]),
    reconcileDispatchedAttendance:async(_conn,date)=>steps.push(['reconcile',date]),taipeiDateKey:()=> '2026-12-02',taipeiTimeIsPastDispatch:()=>true,Date,JSON,String});
  vm.runInContext(source,context);
  await context.dispatch('2026-12-02');
  assert.deepEqual(steps,[['return','2026-12-02'],['dispatch','2026-12-02',true],['reconcile','2026-12-02']]);
});

test('logged dispatch with a stale preview is routed to supervisor without consuming another turn',async()=>{
  const assignment={date:'2026-12-01',account:103008,username:'陳文鑫',round:4,preview:false};
  const tasks=new Map([
    ['stale',{id:'stale',assignedAccount:103008,assignedTo:'陳文鑫',status:'pending',mobileStatus:'todo',autoAssignment:{...assignment,preview:true}}],
    ['manual',{id:'manual',assignedAccount:103008,status:'progress',mobileStatus:'todo',assignmentSource:'manual',transferredAt:1}],
    ['accepted',{id:'accepted',assignedAccount:103008,status:'progress',mobileStatus:'waiting_upload',acceptedAt:1}],
    ['done',{id:'done',assignedAccount:103008,status:'done',mobileStatus:'done'}],
  ]);
  const conn={async query(sql,args=[]){
    if(sql.includes('JOIN public.task_auto_assignments'))return [...tasks].map(([id,task])=>({id,payload:JSON.stringify(task),assignment}));
    if(sql.startsWith('SELECT is_present'))return [{is_present:false}];
    if(sql.includes('WHERE supervisor=true'))return [{id:1,account:115070,username:'主管',role:'機電'}];
    if(sql.startsWith('UPDATE public.mechanical_work_orders')){tasks.set(args[2],JSON.parse(args[0]));return [];}
    throw Error(sql);
  }};
  const untouched=JSON.stringify([...tasks].slice(1));
  assert.equal(await reconcileDispatchedAttendance(conn,'2026-12-01'),1);
  const fixed=tasks.get('stale');
  assert.equal(fixed.assignedAccount,115070);
  assert.equal(fixed.mobileStatus,'unassigned');
  assert.equal(fixed.autoAssignment.account,103008);
  assert.equal(fixed.autoAssignment.preview,false);
  assert.equal(fixed.autoAssignment.round,4);
  assert.equal(JSON.stringify([...tasks].slice(1)),untouched);
  assert.equal(await reconcileDispatchedAttendance(conn,'2026-12-01'),0);
  assert.equal(fixed.timeline.length,1);
});

test('attendance comes from DB, while original automatic assignment remains intact',async()=>{
  const conn={query:async(sql,[account])=>sql.includes('public.staff_schedule_days')?[]:account===1?[{is_present:false}]:[{is_present:true}]};
  assert.equal(await isPresentForDispatch(conn,1,'2026-11-30'),false);
  assert.equal(await isPresentForDispatch(conn,2,'2026-11-30'),true);
  const task={id:'test',technicianId:1,assignedTo:'A',autoAssignment:{account:1,round:3}};
  const unassigned=applyAttendanceResult(task,false,{id:99,account:115070,username:'主管'});
  assert.equal(unassigned.mobileStatus,'unassigned');assert.equal(unassigned.technicianId,99);
  assert.equal(unassigned.assignedAccount,115070);assert.equal(unassigned.assignedTo,'主管');
  assert.equal(unassigned.assignmentSource,'automatic_supervisor');
  assert.deepEqual(unassigned.autoAssignment,task.autoAssignment);
  const transferred={...task,transferredAt:1,assignedTo:'B'};
  assert.equal(applyAttendanceResult(transferred,false).assignedTo,'B');
});

test('stale employee upload cannot overwrite supervisor unassigned state',async()=>{
  const source=fs.readFileSync(new URL('../src/routes/tasks.js',import.meta.url),'utf8')
    .replace(/^import .*;\r?\n/gm,'').replaceAll('export ','')+'\nglobalThis.saveTask=upsertTask;';
  const context=vm.createContext({json:()=>()=>{},Router:()=>({get(){},post(){},put(){}}),taskDeadlineAt:()=>1,
    requireSession:()=>{},DEFAULT_DISPATCH_TIME:'08:00',persistTaskAssets:async(_conn,task)=>task,Date,Map,Number,String,JSON});
  vm.runInContext(source,context);
  const previous={id:'test',autoAssignment:{account:103008,preview:false},assignedAccount:115070,
    technicianId:1,assignedTo:'主管',assignmentSource:'automatic_supervisor',assignedSupervisor:true,
    status:'pending',mobileStatus:'unassigned',acceptedAt:null,completedAt:null,mobileDispatchDate:'2026-12-01'};
  const conn={async query(sql){if(sql.startsWith('SELECT maintenance_payload AS payload'))return [{payload:JSON.stringify(previous)}];return [{id:'test'}];}};
  const saved=await context.saveTask(conn,{...previous,assignedAccount:103008,assignedTo:'陳文鑫',
    status:'progress',mobileStatus:'waiting_upload',acceptedAt:123,autoAssignment:{preview:true}});
  assert.equal(saved.assignedAccount,115070);
  assert.equal(saved.mobileStatus,'unassigned');
  assert.equal(saved.acceptedAt,null);
  assert.equal(saved.autoAssignment.preview,false);
  const returned={...previous,assignedAccount:103008,assignedTo:'陳文鑫',assignmentSource:'automatic_return',
    assignedSupervisor:false,unassignedReason:null,mobileStatus:'todo',attendanceReturnDate:'2026-12-02'};
  const returnConn={async query(sql){if(sql.startsWith('SELECT maintenance_payload AS payload'))return [{payload:JSON.stringify(returned)}];return [{id:'test'}];}};
  const after=await context.saveTask(returnConn,previous);
  assert.equal(after.assignedAccount,103008);
  assert.equal(after.mobileStatus,'todo');
  assert.equal(after.assignmentSource,'automatic_return');
  assert.equal(after.attendanceReturnDate,'2026-12-02');
  const scheduled={...previous,assignmentSource:'automatic_schedule',mobileDispatchDate:undefined,
    assignedAccount:103008,assignedTo:'陳文鑫',mobileStatus:'todo',autoAssignment:{account:103008,preview:true,scheduleDigest:'current-file'}};
  const scheduleConn={async query(sql){if(sql.startsWith('SELECT maintenance_payload AS payload'))return [{payload:JSON.stringify(scheduled)}];return [{id:'test'}];}};
  const refreshed=await context.saveTask(scheduleConn,{...scheduled,assignedAccount:115035,assignedTo:'舊班表人員'});
  assert.equal(refreshed.assignedAccount,103008);
  assert.equal(refreshed.assignedTo,'陳文鑫');
});

test('supervisor manual transfers remain todo even when overdue; automatic transfers stay unassigned',()=>{
  const source=fs.readFileSync(new URL('../../../and/src/services/tasksApi.js',import.meta.url),'utf8').replace(/^import .*;\r?\n/gm,'').replaceAll('export ','')+'\nglobalThis.convert=toAppTask;';
  const context=vm.createContext({taskDeadlineAt:()=>Date.now()-86400000,Date,AbortController,ApiError:Error});
  vm.runInContext(source,context);
  const task={id:'test',status:'progress',mobileStatus:'todo',assignmentSource:'manual',assignedSupervisor:true};
  assert.equal(context.convert(task).status,'todo');
  assert.equal(context.convert({...task,assignedSupervisor:false}).status,'expected');
  assert.equal(context.convert({...task,assignmentSource:'automatic_supervisor',mobileStatus:'unassigned'}).status,'unassigned');
});
