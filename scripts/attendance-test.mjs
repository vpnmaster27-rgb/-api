import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { isPresentForDispatch,applyAttendanceResult,reconcileDispatchedAttendance } from '../src/dispatchAttendance.js';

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
    if(sql.includes('WHERE supervisor=true'))return [{id:1,account:115070,username:'主管'}];
    if(sql.startsWith('UPDATE public.work_orders')){tasks.set(args[2],JSON.parse(args[0]));return [];}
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
  const conn={query:async(_sql,[account])=>account===1?[{is_present:false}]:[{is_present:true}]};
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
  const context=vm.createContext({Router:()=>({get(){},post(){},put(){}}),taskDeadlineAt:()=>1,
    persistTaskAssets:async(_conn,task)=>task,Date,Map,Number,String,JSON});
  vm.runInContext(source,context);
  const previous={id:'test',autoAssignment:{account:103008,preview:false},assignedAccount:115070,
    technicianId:1,assignedTo:'主管',assignmentSource:'automatic_supervisor',assignedSupervisor:true,
    status:'pending',mobileStatus:'unassigned',acceptedAt:null,completedAt:null,mobileDispatchDate:'2026-12-01'};
  const conn={async query(sql){if(sql.startsWith('SELECT payload'))return [{payload:JSON.stringify(previous)}];return [{id:'test'}];}};
  const saved=await context.saveTask(conn,{...previous,assignedAccount:103008,assignedTo:'陳文鑫',
    status:'progress',mobileStatus:'waiting_upload',acceptedAt:123,autoAssignment:{preview:true}});
  assert.equal(saved.assignedAccount,115070);
  assert.equal(saved.mobileStatus,'unassigned');
  assert.equal(saved.acceptedAt,null);
  assert.equal(saved.autoAssignment.preview,false);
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
