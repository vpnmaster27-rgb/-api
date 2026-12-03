import test from 'node:test';
import assert from 'node:assert/strict';
import {summarizeTiming} from '../src/workTiming.js';
const people=[{account:113046,username:'A'},{account:115070,username:'B'}];
const segment=(account,start,minutes,status='done',extra={})=>({task_id:'repair-test',task_kind:'nonroutine',
  task_title:'repair',account,employee_name:account===113046?'A':'B',started_at:start,
  completed_at:start+minutes*60000,status,revision:1,...extra});
const report=records=>summarizeTiming([],people,records).find(g=>g.title==='repair');

test('handoff preserves A thirty minutes and B one minute independently',()=>{
  const group=report([segment(113046,1000,30,'transferred'),segment(115070,1801000,1)]);
  assert.equal(group.employees[0].averageMinutes,30);assert.equal(group.employees[0].count,1);
  assert.equal(group.employees[1].averageMinutes,1);assert.equal(group.employees[1].count,1);
});
test('pause at transfer is excluded, and handoff counts before the next employee completes',()=>{
  const group=report([segment(113046,1000,40,'transferred',{paused_ms:10*60000}),
    segment(115070,2401000,1,'waiting_upload',{completed_at:null})]);
  assert.equal(group.employees[0].averageMinutes,30);
  assert.equal(group.employees[1].averageMinutes,null);
});
test('return handoffs sum each employee segments and count each case once',()=>{
  const group=report([segment(113046,1000,30,'transferred'),segment(115070,1801000,10,'transferred'),
    segment(113046,2401000,20)]);
  assert.equal(group.employees[0].count,1);assert.equal(group.employees[0].totalMs,50*60000);
  assert.equal(group.employees[0].averageMinutes,50);
  assert.equal(group.employees[1].averageMinutes,10);
});
test('duplicate client completion cannot extend or double count a server handoff segment',()=>{
  for(const rows of [
    [segment(113046,1000,90),segment(113046,1000,30,'transferred')],
    [segment(113046,1000,30,'transferred'),segment(113046,1000,90)],
  ]){
    const employee=report(rows).employees[0];
    assert.equal(employee.count,1);assert.equal(employee.averageMinutes,30);
  }
});
test('incomplete and invalid intervals stay excluded; routine reports remain separate',()=>{
  const groups=summarizeTiming([],people,[segment(113046,1000,30,'waiting_upload',{completed_at:null}),
    segment(113046,1000,-1,'transferred'),segment(115070,1000,10,'transferred',{task_kind:'routine',task_id:'routine-other'}),
    segment(115070,1000,2,'done',{task_kind:'routine'})]);
  assert.equal(groups.find(g=>g.kind==='routine').employees.find(e=>e.account===115070).averageMinutes,6);
  assert.equal(groups.find(g=>g.kind==='nonroutine').employees[0].count,0);
});
