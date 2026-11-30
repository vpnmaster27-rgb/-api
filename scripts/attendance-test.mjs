import test from 'node:test';
import assert from 'node:assert/strict';
import { isPresentForDispatch,applyAttendanceResult } from '../src/dispatchAttendance.js';

test('attendance comes from DB, while original automatic assignment remains intact',async()=>{
  const conn={query:async(_sql,[account])=>account===1?[{is_present:false}]:[{is_present:true}]};
  assert.equal(await isPresentForDispatch(conn,1,'2026-11-30'),false);
  assert.equal(await isPresentForDispatch(conn,2,'2026-11-30'),true);
  const task={id:'test',technicianId:1,assignedTo:'A',autoAssignment:{account:1,round:3}};
  const unassigned=applyAttendanceResult(task,false);
  assert.equal(unassigned.mobileStatus,'unassigned');assert.equal(unassigned.technicianId,null);
  assert.deepEqual(unassigned.autoAssignment,task.autoAssignment);
  const transferred={...task,transferredAt:1,assignedTo:'B'};
  assert.equal(applyAttendanceResult(transferred,false).assignedTo,'B');
});
