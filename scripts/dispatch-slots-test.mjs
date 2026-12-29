import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {taskDispatchAt,nextDailyDispatchAt,taipeiDateKey,taipeiTimeIsPastDispatch,validDispatchTime,DEFAULT_DISPATCH_TIME} from '../src/taskDates.js';
const at=(time,date='2026-12-11')=>Date.parse(`${date}T${time}:00+08:00`);

test('each slot releases its following window; boundaries belong to the new slot',()=>{
  for(const [input,slot,day] of [['00:00','18:00','2026-12-10'],['08:00','18:00','2026-12-10'],['08:34','18:00','2026-12-10'],['08:35','08:35'],['08:36','08:35'],['11:44','08:35'],['12:59','08:35'],['13:00','13:00'],['13:01','13:00'],['17:59','13:00'],['18:00','18:00'],['18:01','18:00'],['23:59','18:00']])
    assert.equal(taskDispatchAt({startAt:'2026-12-11',dispatchTime:input}),at(slot,day));
  assert.equal(taskDispatchAt({startAt:'2026-12-11'}),at('18:00','2026-12-10'));
  assert.equal(taskDispatchAt({startAt:'2027-01-01',dispatchTime:'08:00'}),at('18:00','2026-12-31'));
  assert.equal(taskDispatchAt({startAt:'2027-03-01',dispatchTime:'00:00'}),at('18:00','2027-02-28'));
  for(const invalid of ['',null,'8:00','24:00','08:60',800])assert.equal(validDispatchTime(invalid),false);
});
test('restart between slots waits for the next slot, including month and year boundaries',()=>{
  assert.equal(nextDailyDispatchAt(at('08:34')),at('08:35'));
  assert.equal(nextDailyDispatchAt(at('08:35')),at('13:00'));
  assert.equal(nextDailyDispatchAt(at('09:02')),at('13:00'));
  assert.equal(nextDailyDispatchAt(at('18:00','2026-12-31')),at('08:35','2027-01-01'));
  for(const time of ['08:34','08:36','09:02','11:44','13:01','18:01'])assert.equal(taipeiTimeIsPastDispatch(at(time)),false);
  for(const time of ['08:35','13:00','18:00'])assert.equal(taipeiTimeIsPastDispatch(at(time)),true);
});
function dispatchFixture(){
  const tasks=new Map(['11:44','13:00','18:01'].map((dispatchTime,i)=>[String(i),{id:String(i),startAt:'2026-12-11',dispatchTime}]));
  tasks.set('next-morning',{id:'next-morning',startAt:'2026-12-12',dispatchTime:'08:34'});
  tasks.set('next-slot',{id:'next-slot',startAt:'2026-12-12',dispatchTime:'08:35'});
  const calls=[];
  const source=fs.readFileSync(new URL('../src/dailyTaskDispatch.js',import.meta.url),'utf8').replace(/^import .*;\r?\n/gm,'').replaceAll('export ','')+'\nglobalThis.dispatch=dispatchTasksForDate;globalThis.start=startDailyTaskDispatch;';
  const conn={query:async(sql,args)=>{
    if(sql.startsWith('SELECT'))return [...tasks].map(([id,payload])=>({id,payload:JSON.stringify(payload)}));
    tasks.set(args[2],JSON.parse(args[0]));return [];
  }};
  const context=vm.createContext({withDispatchTransaction:fn=>fn(conn),returnAttendanceTasks:async()=>calls.push('return'),
    rotateScheduledTasks:async()=>{calls.push('rotate');return 0;},reconcileDispatchedAttendance:async()=>calls.push('attendance'),
    taskDispatchAt,taipeiDateKey,taipeiTimeIsPastDispatch,nextDailyDispatchAt,DEFAULT_DISPATCH_TIME,Date,JSON,String});
  vm.runInContext(source,context);return {tasks,calls,context};
}
test('fixed slots release their windows once, including the next morning, and missed jobs catch up at a fixed slot',async()=>{
  const {tasks,calls,context}=dispatchFixture();
  assert.equal(await context.dispatch('2026-12-11',at('09:02')),0);assert.deepEqual(calls,[]);
  assert.equal(await context.dispatch('2026-12-11',at('08:35')),1);
  assert.equal(tasks.get('0').mobileDispatchDate,'2026-12-11');assert.equal(tasks.get('1').mobileDispatchDate,undefined);
  assert.equal(await context.dispatch('2026-12-11',at('08:35')),0);
  assert.equal(await context.dispatch('2026-12-11',at('13:00')),1);
  assert.equal(await context.dispatch('2026-12-11',at('18:00')),2);
  assert.equal(tasks.get('2').mobileDispatchDate,'2026-12-11');
  assert.equal(tasks.get('next-morning').mobileDispatchDate,'2026-12-11');
  assert.equal(tasks.get('next-slot').mobileDispatchDate,undefined);
  assert.equal(await context.dispatch('2026-12-11',at('18:00')),0);
  assert.equal(await context.dispatch('2026-12-12',at('08:35','2026-12-12')),1);
  assert.equal(tasks.get('next-slot').mobileDispatchDate,'2026-12-12');assert.equal(tasks.size,5);
});

test('old Apps preserve configured time; invalid times fail and dispatched tasks cannot be rescheduled',async()=>{
  const source=fs.readFileSync(new URL('../src/routes/tasks.js',import.meta.url),'utf8').replace(/^import .*;\r?\n/gm,'').replaceAll('export ','')+'\nglobalThis.upsert=upsertTask;';
  const context=vm.createContext({Router:()=>({get(){},post(){},put(){}}),json:()=>()=>{},requireSession(){},taskDeadlineAt:()=>1,
    validDispatchTime,DEFAULT_DISPATCH_TIME,persistTaskAssets:async(_conn,task)=>task,Date,Map,JSON,String,Number});
  vm.runInContext(source,context);
  let task={id:'test',dispatchTime:'11:44',status:'pending'};
  const conn={query:async(sql,args)=>{
    if(sql.startsWith('SELECT'))return [{payload:JSON.stringify(task)}];
    task=JSON.parse(args[1]);return [{id:'test'}];
  }};
  await context.upsert(conn,{id:'test',status:'pending'});assert.equal(task.dispatchTime,'11:44');
  await context.upsert(conn,{...task,dispatchTime:'18:01'});assert.equal(task.dispatchTime,'18:01');
  await assert.rejects(context.upsert(conn,{...task,dispatchTime:'25:00'}),error=>error.status===400);
  task.mobileDispatchDate='2026-12-11';
  await context.upsert(conn,{...task,dispatchTime:'08:00'});assert.equal(task.dispatchTime,'18:01');
});

test('scheduler failure waits for the next fixed slot rather than retrying a minute later',async()=>{
  const source=fs.readFileSync(new URL('../src/dailyTaskDispatch.js',import.meta.url),'utf8').replace(/^import .*;\r?\n/gm,'').replaceAll('export ','')+'\nglobalThis.start=startDailyTaskDispatch;';
  const scheduled=[];
  class Clock extends Date{static now(){return at('08:35');}}
  const context=vm.createContext({withDispatchTransaction:async()=>{throw Error('database unavailable');},
    taskDispatchAt,taipeiDateKey:time=>taipeiDateKey(time??Clock.now()),taipeiTimeIsPastDispatch:time=>taipeiTimeIsPastDispatch(time??Clock.now()),nextDailyDispatchAt:time=>nextDailyDispatchAt(time??Clock.now()),DEFAULT_DISPATCH_TIME,Date:Clock,
    console:{error(){},log(){}},setTimeout:(fn,delay)=>{scheduled.push(delay);return 1;},clearTimeout(){}});
  vm.runInContext(source,context);const stop=context.start();await new Promise(setImmediate);
  assert.deepEqual(scheduled,[at('13:00')-at('08:35')]);stop();
});
