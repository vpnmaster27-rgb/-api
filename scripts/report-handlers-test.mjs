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

test('reports only handlers, keep incomplete handlers, and separate same-name repair cases with creation dates',()=>{
  const people=[{account:1,username:'A'},{account:2,username:'B'},{account:3,username:'C'}];
  const catalog=[{id:'repair-a',title:'漏水',createdAt:1000},{id:'repair-b',title:'漏水',createdAt:2000},{id:'routine',title:'保養',cycle:'月'}];
  const records=[
    {task_id:'repair-a',task_kind:'nonroutine',task_title:'漏水',account:1,employee_name:'A',started_at:1000,completed_at:61000,status:'done'},
    {task_id:'repair-b',task_kind:'nonroutine',task_title:'漏水',account:2,employee_name:'B',started_at:2000,completed_at:null,status:'uploaded'},
    {task_id:'repair-b',task_kind:'nonroutine',task_title:'漏水',account:3,employee_name:'C',started_at:null,completed_at:null,status:'uploaded'},
  ];
  const groups=summarizeTiming(catalog,people,records),first=groups.find(g=>g.taskId==='repair-a'),second=groups.find(g=>g.taskId==='repair-b');
  assert.equal(first.createdAt,1000);assert.equal(second.createdAt,2000);
  assert.deepEqual(first.employees.map(e=>e.account),[1]);assert.equal(first.employees[0].averageMinutes,1);
  assert.deepEqual(second.employees.map(e=>e.account),[2]);assert.equal(second.employees[0].averageMinutes,null);
  assert.equal(groups.find(g=>g.kind==='routine').employees.length,0);
});

test('reports creation dates for App repair payloads and legacy timestamp IDs',()=>{
  const groups=summarizeTiming([{id:'repair-uuid',title:'叫修',date:'2026-12-01'}],[],[
    {task_id:'emergency-1796024353398',task_kind:'nonroutine',task_title:'通報',account:1,employee_name:'A',started_at:1796024353400,completed_at:null,status:'uploaded'},
  ]);
  assert.equal(groups.find(g=>g.taskId==='repair-uuid').createdAt,'2026-12-01');
  assert.equal(groups.find(g=>g.taskId==='emergency-1796024353398').createdAt,1796024353398);
});


