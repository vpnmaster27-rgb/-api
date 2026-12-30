import test from 'node:test';
import assert from 'node:assert/strict';
import { chooseRotation, rotationKey } from '../src/taskRotation.js';
import { rotateScheduledTasks as rotateAtTime } from '../src/rotationDispatch.js';
const rotateScheduledTasks=(conn,date,actual,check,options={})=>rotateAtTime(conn,date,actual,check,{now:Date.parse(`${date}T08:35:00+08:00`),...options});
import { refreshRosterAssignments } from '../src/rosterRotationWatch.js';

const people = ['A','B','C','D'].map((username,i) => ({ id:i+1,account:i+1,username,role:'機電' }));
const choose = (state, staff=people, daily=new Map()) => chooseRotation(state,staff,daily,new Map(),()=>0);

test('later-slot previews never consume turns; overdue pending dispatch checks the actual day shift and is idempotent',async()=>{
  const db=fakeDatabase(),date='2030-01-01';
  const template={title:'water',propertyId:'p7',automationRuleId:'maintenance-45-items',hours:1,status:'pending'};
  db.tasks.set('later',{...template,id:'later',startAt:date,dispatchTime:'13:01'});
  await rotateScheduledTasks(db,date,true);
  assert.equal(db.logs.size,0);assert.equal(db.tasks.get('later').autoAssignment.preview,true);
  await rotateScheduledTasks(db,date,true,undefined,{now:Date.parse(`${date}T13:00:00+08:00`)});
  assert.equal(db.logs.size,1);assert.equal(db.tasks.get('later').autoAssignment.preview,false);
  db.tasks.set('overnight',{...template,id:'overnight',startAt:date,dispatchTime:'18:01'});
  db.scheduleDays.set('2030-01-02','shift');db.shifts=[{date:'2030-01-02',account:2,is_working:true,shift_code:'D1'}];
  await rotateScheduledTasks(db,'2030-01-02',true);
  assert.equal(db.tasks.get('overnight').assignedAccount,2);
  assert.equal(db.logs.get('overnight').date,'2030-01-02');
  await rotateScheduledTasks(db,'2030-01-02',true);
  assert.equal(db.logs.size,2);
});

test('18:00 dispatch includes next morning but excludes its 08:35 boundary and never consumes a second turn',async()=>{
  const db=fakeDatabase(),date='2030-01-01';
  const template={title:'water',propertyId:'p7',automationRuleId:'maintenance-45-items',hours:1,status:'pending'};
  db.scheduleDays.set(date,'shift');db.shifts=[{date,account:2,is_working:true,shift_code:'N1'}];
  db.tasks.set('morning',{...template,id:'morning',startAt:'2030-01-02',dispatchTime:'08:34'});
  db.tasks.set('boundary',{...template,id:'boundary',startAt:'2030-01-02',dispatchTime:'08:35'});
  const now=Date.parse(`${date}T18:00:00+08:00`);
  assert.equal(await rotateScheduledTasks(db,date,true,undefined,{now}),1);
  assert.equal(db.tasks.get('morning').assignedAccount,2);
  assert.equal(db.tasks.get('morning').mobileDispatchDate,date);
  assert.equal(db.tasks.get('morning').startAt,'2030-01-02');
  assert.equal(db.tasks.get('boundary').mobileDispatchDate,undefined);
  assert.equal(db.logs.size,1);
  assert.equal(await rotateScheduledTasks(db,date,true,undefined,{now}),0);
  assert.equal(db.logs.size,1);
});

test('same task must exhaust A B C D before repeating; each task has independent rounds', () => {
  const state = {};
  assert.deepEqual(Array.from({length:8},()=>choose(state).username),['A','B','C','D','A','B','C','D']);
  assert.equal(state.round,2);
  assert.equal(choose({}).username,'A');
  assert.notEqual(rotationKey({automationRuleId:'maintenance-45-items',title:'water'}),rotationKey({automationRuleId:'maintenance-45-items',title:'lift'}));
});
test('new employee enters next round, removed employees do not block rounds', () => {
  const state = {};
  assert.equal(choose(state).username,'A');
  const added=[...people,{id:5,account:5,username:'E'}];
  assert.deepEqual(Array.from({length:3},()=>choose(state,added).username),['B','C','D']);
  const next=Array.from({length:5},()=>choose(state,added).username);
  assert.deepEqual(new Set(next),new Set(['A','B','C','D','E']));
  const removed={round:1,members:['1','2'],used:['1']};
  assert.equal(choose(removed,[people[0]]).username,'A');
  assert.equal(removed.round,2);
});
test('daily uniqueness is preferred, strict per-task round takes precedence', () => {
  assert.equal(choose({},people,new Map([['1',1]])).username,'B');
  assert.equal(choose({round:1,members:['1','2'],used:['2']},people,new Map([['1',1]])).username,'A');
});

test('new cleaning and security accounts never enter mechanical rotation or trigger its roster rebuild',async()=>{
  const db=fakeDatabase(),transaction=work=>work(db);
  db.tasks.set('mechanical',{id:'mechanical',title:'water',automationRuleId:'maintenance-45-items',status:'pending',startAt:'2030-01-01'});
  assert.equal(await refreshRosterAssignments(transaction),true);
  db.people.push({id:5,account:5,username:'cleaner',role:'清潔'},{id:6,account:6,username:'security',role:'保全'},
    {id:7,account:7,username:'admin',role:'管理員'},{id:8,account:8,username:'unset',role:null});
  assert.equal(await refreshRosterAssignments(transaction),false);
  await rotateScheduledTasks(db,'2030-01-01',false);
  const assigned=db.tasks.get('mechanical').autoAssignment;
  assert.ok(assigned.members.every(account=>Number(account)<=4));assert.ok(assigned.account<=4);
});

test('monthly shifts repeat a working member instead of selecting the remaining off-duty member',async()=>{
  const db=fakeDatabase();
  db.scheduleDays.set('2030-01-01','file1');db.scheduleDays.set('2030-01-02','file1');
  db.shifts=[{date:'2030-01-01',account:1,is_working:true,shift_code:'D1'},
    {date:'2030-01-01',account:4,is_working:false,shift_code:'例假日'},
    {date:'2030-01-02',account:1,is_working:true,shift_code:'D1'}];
  const template={title:'water',propertyId:'p7',automationRuleId:'maintenance-45-items',hours:1,status:'pending'};
  const key=rotationKey(template);
  db.states.set(key,{round:1,members:['1','2','3','4'],used:['1','2','3']});
  db.tasks.set('off-original',{...template,id:'off-original',startAt:'2030-01-01'});
  db.tasks.set('future',{...template,id:'future',startAt:'2030-01-02'});
  await rotateScheduledTasks(db,'2030-01-01',true);
  const actual=db.tasks.get('off-original'),preview=db.tasks.get('future');
  assert.equal(actual.autoAssignment.account,1);assert.equal(actual.autoAssignment.scheduledWorking,true);
  assert.equal(actual.assignedAccount,1);assert.notEqual(actual.mobileStatus,'unassigned');
  assert.equal(db.logs.size,1);assert.equal(preview.autoAssignment.account,1);
  assert.equal(preview.autoAssignment.round,1);assert.equal(preview.autoAssignment.preview,true);
  assert.equal(db.states.get(key).round,1);assert.deepEqual(db.states.get(key).used,['1','2','3']);
});

test('only scheduled-but-absent actual recipient goes to supervisor; all-off plan stays unassigned without supervisor',async()=>{
  const db=fakeDatabase();db.people[3].is_present=false;
  db.scheduleDays.set('2030-01-01','file');db.scheduleDays.set('2030-01-02','file');
  db.shifts=[{date:'2030-01-01',account:4,is_working:true,shift_code:'D1'}];
  const template={title:'water',propertyId:'p7',automationRuleId:'maintenance-45-items',hours:1,status:'pending',dispatchTime:'08:35'};
  const key=rotationKey(template);db.states.set(key,{round:1,members:['1','2','3','4'],used:['1','2','3']});
  db.tasks.set('absent',{...template,id:'absent',startAt:'2030-01-01'});
  db.tasks.set('all-off',{...template,id:'all-off',startAt:'2030-01-02',assignedAccount:2});
  await rotateScheduledTasks(db,'2030-01-01',true);
  assert.equal(db.tasks.get('absent').autoAssignment.account,4);
  assert.equal(db.tasks.get('absent').autoAssignment.scheduledWorking,true);
  assert.equal(db.tasks.get('absent').assignedAccount,115070);
  assert.equal(db.tasks.get('absent').mobileStatus,'unassigned');
  assert.equal(db.tasks.get('all-off').assignmentSource,'schedule_pending');
  assert.equal(db.tasks.get('all-off').assignedAccount,null);
  assert.notEqual(db.tasks.get('all-off').mobileStatus,'unassigned');
  assert.deepEqual(db.states.get(key).used,['1','2','3','4']);
});

test('schedule import preview scope leaves uncovered dates and manual/active tasks unchanged',async()=>{
  const db=fakeDatabase();db.scheduleDays.set('2030-01-01','file');
  db.shifts=[{date:'2030-01-01',account:2,is_working:true,shift_code:'D1'}];
  const template={title:'water',propertyId:'p7',automationRuleId:'maintenance-45-items',status:'pending',hours:1,dispatchTime:'08:35'};
  db.tasks.set('scheduled',{...template,id:'scheduled',startAt:'2030-01-01'});
  db.tasks.set('manual',{...template,id:'manual',startAt:'2030-01-01',assignedBy:'manager',assignedTo:'A'});
  db.tasks.set('active',{...template,id:'active',startAt:'2030-01-01',mobileStatus:'waiting_upload',assignedTo:'A'});
  db.tasks.set('uncovered',{...template,id:'uncovered',startAt:'2030-01-31',assignedTo:'D'});
  const before=structuredClone(db.tasks);
  await rotateScheduledTasks(db,'2030-01-01',false,undefined,{throughDate:'2030-01-31',coveredOnly:true});
  assert.equal(db.tasks.get('scheduled').assignedAccount,2);
  for(const id of ['manual','active','uncovered'])assert.deepEqual(db.tasks.get(id),before.get(id));
});

function fakeDatabase() {
  const tasks=new Map(), states=new Map(), logs=new Map();
  return {tasks,states,logs,people:structuredClone(people),scheduleDays:new Map(),shifts:[],async query(sql,v=[]) {
    if(sql.includes('LEFT JOIN public.staff_schedules'))return this.scheduleDays.has(v[0])?[{is_working:this.shifts.find(row=>row.date===v[0]&&String(row.account)===String(v[1]))?.is_working??null}]:[];
    if(sql.includes('public.staff_schedule_days'))return [...this.scheduleDays].filter(([date])=>date>=v[0]).map(([date,source_digest])=>({date,source_digest}));
    if(sql.includes('public.staff_schedules'))return this.shifts.filter(row=>row.date>=v[0]);
    if(sql.includes('JOIN public.task_auto_assignments')) return [...tasks].filter(([id])=>logs.get(id)?.date===v[0]).map(([id,task])=>({id,payload:JSON.stringify(task),assignment:structuredClone(logs.get(id))}));
    if(sql.startsWith('SELECT is_present'))return this.people.filter(p=>Number(p.account)===Number(v[0])).map(p=>({is_present:p.is_present!==false}));
    if(sql.includes('WHERE supervisor=true'))return [{id:99,account:115070,username:'主管',role:'機電'}];
    if(sql.startsWith('SELECT id, account'))return structuredClone(this.people);
    if(sql.startsWith('SELECT state FROM'))return states.has(v[0]) ? [{state:structuredClone(states.get(v[0]))}] : [];
    if(sql.includes('maintenance_payload AS payload FROM public.mechanical_work_orders'))return [...tasks].map(([id,payload])=>({id,payload:JSON.stringify(payload)}));
    if(sql.startsWith('SELECT task_key'))return [...states].map(([task_key,state])=>({task_key,state:structuredClone(state)}));
    if(sql.startsWith('SELECT work_order_id'))return [...logs].map(([work_order_id,assignment])=>({work_order_id,assignment:structuredClone(assignment)}));
    if(sql.startsWith('INSERT INTO public.task_auto_assignments')) {if(!logs.has(v[0]))logs.set(v[0],JSON.parse(v[2]));return [];}
    if(sql.startsWith('INSERT INTO public.task_rotation_states')) {states.set(v[0],JSON.parse(v[1]));return [];}
    if(sql.startsWith('UPDATE public.mechanical_work_orders')) {tasks.set(v[2],JSON.parse(v[0]));return [];}
    throw Error(sql);
  }};
}
test('dispatch history persists across dates; transfer and reruns never consume extra turns; previews do not consume', async () => {
  const db=fakeDatabase();
  for(let d=1;d<=8;d++)db.tasks.set(`job-${d}`,{id:`job-${d}`,title:'water',propertyId:'p7',automationRuleId:'maintenance-45-items',hours:1,startAt:Date.parse(`2026-12-0${d}T09:00:00+08:00`),status:'pending'});
  await rotateScheduledTasks(db,'2026-12-01',false);
  assert.equal(db.logs.size,0);
  assert.equal([...db.states.values()][0]?.used.length || 0,0);
  const recipients=[];
  for(let d=1;d<=8;d++) {
    await rotateScheduledTasks(db,`2026-12-0${d}`,true);
    const task=db.tasks.get(`job-${d}`),record=db.logs.get(task.id);
    recipients.push(record.account);
    assert.equal(record.account,task.assignedAccount);
    task.assignedTo='manual-transferee';task.transferredAt=Date.now();
    await rotateScheduledTasks(db,`2026-12-0${d}`,true);
    assert.equal(db.logs.size,d);
    assert.equal(db.logs.get(task.id).account,record.account);
    assert.equal(db.tasks.get(task.id).assignedTo,'manual-transferee');
  }
  assert.equal(new Set(recipients.slice(0,4)).size,4);
  assert.equal(new Set(recipients.slice(4,8)).size,4);
});
test('legacy transfer seeds original automation recipient rather than transferee', async () => {
  // Old history stays readable after renaming the group in users.group_label.
  for (const group of ['一般機電', '機電工程師']) {
    const db=fakeDatabase();db.tasks.set('old',{id:'old',title:'water',automationRuleId:'maintenance-45-items',startAt:Date.parse('2026-11-01T09:00:00+08:00'),assignedTo:'B',technicianId:2,assignedBy:'manager',timeline:[{text:`依自動化規則排程，指派給${group}：A`}]});
    await rotateScheduledTasks(db,'2026-12-01',true);
    assert.equal(db.logs.get('old').account,1);
  }
});

test('absent D still completes the round and leaves an unassigned supervisor task', async () => {
  const db=fakeDatabase();
  const template={title:'water',propertyId:'p7',automationRuleId:'maintenance-45-items',hours:1,status:'pending'};
  const key=rotationKey(template);
  db.states.set(key,{round:1,members:['1','2','3','4'],used:['1','2','3']});
  db.tasks.set('D-job',{...template,id:'D-job',startAt:Date.parse('2030-01-01T09:00:00+08:00')});
  await rotateScheduledTasks(db,'2030-01-01',true,async()=>false);
  const task=db.tasks.get('D-job');
  assert.equal(task.mobileStatus,'unassigned');
  assert.equal(task.technicianId,99);
  assert.equal(task.assignedAccount,115070);
  assert.equal(task.assignmentSource,'automatic_supervisor');
  assert.equal(task.autoAssignment.account,4);
  assert.equal(db.logs.get('D-job').account,4);
  assert.deepEqual(db.states.get(key).used,['1','2','3','4']);
  task.assignedTo='A';task.assignedBy='manager';task.transferredAt=1;
  await rotateScheduledTasks(db,'2030-01-01',true,async()=>false);
  assert.equal(db.tasks.get('D-job').assignedTo,'A');
  assert.equal(db.logs.get('D-job').account,4);
  assert.equal(db.logs.size,1);
});

test('DB newcomer triggers preview rebuild for every job; each current round remains frozen', async () => {
  const db=fakeDatabase();
  for(const title of ['water','lift'])for(let day=1;day<=10;day++) {
    const id=`${title}-${day}`;
    db.tasks.set(id,{id,title,propertyId:'p7',automationRuleId:'maintenance-45-items',hours:1,status:'pending',startAt:Date.UTC(2030,0,day,1)});
  }
  const transaction=work=>work(db);
  assert.equal(await refreshRosterAssignments(transaction),true);
  assert.equal(await refreshRosterAssignments(transaction),false);
  db.people.push({id:5,account:5,username:'E',role:'機電'});
  assert.equal(await refreshRosterAssignments(transaction),true);
  for(const title of ['water','lift']) {
    const plans=[...db.tasks.values()].filter(t=>t.title===title).map(t=>t.autoAssignment);
    assert.equal(plans.filter(a=>a.round===1).length,4);
    assert.ok(plans.filter(a=>a.round===1).every(a=>a.account!==5));
    assert.deepEqual(new Set(plans.filter(a=>a.round===2).map(a=>a.account)),new Set([1,2,3,4,5]));
  }
  assert.equal(db.logs.size,0);
  assert.equal(await refreshRosterAssignments(transaction),false);
});
