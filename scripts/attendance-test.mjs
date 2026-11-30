import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { isPresentForDispatch,applyAttendanceResult } from '../src/dispatchAttendance.js';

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

test('supervisor manual transfers remain todo even when overdue; automatic transfers stay unassigned',()=>{
  const source=fs.readFileSync(new URL('../../../and/src/services/tasksApi.js',import.meta.url),'utf8').replace(/^import .*;\r?\n/gm,'').replaceAll('export ','')+'\nglobalThis.convert=toAppTask;';
  const context=vm.createContext({taskDeadlineAt:()=>Date.now()-86400000,Date,AbortController,ApiError:Error});
  vm.runInContext(source,context);
  const task={id:'test',status:'progress',mobileStatus:'todo',assignmentSource:'manual',assignedSupervisor:true};
  assert.equal(context.convert(task).status,'todo');
  assert.equal(context.convert({...task,assignedSupervisor:false}).status,'expected');
  assert.equal(context.convert({...task,assignmentSource:'automatic_supervisor',mobileStatus:'unassigned'}).status,'unassigned');
});
