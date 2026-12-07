import test from 'node:test';
import assert from 'node:assert/strict';
import {parseScheduleRows,validateSchedule} from '../src/staffScheduleImport.js';
import {chooseRotation} from '../src/taskRotation.js';
import {isPresentForDispatch} from '../src/dispatchAttendance.js';

const data=[['2026年12月班表'],['序號','部門名稱','員工編號','姓名','職務名稱',12,12],
  [null,null,null,null,null,1,2],[null,null,null,null,null,'二','三'],
  [1,'摩天大樓','101','甲','機電工程師','D1','假日／休息日'],
  [2,'摩天大樓','102','乙','機電工程師','例假日','C1'],['D1 0830~1730','C1 2220~0720']];
const parse=rows=>parseScheduleRows([{sheet:'工作表1',data:rows}]);
test('typed monthly schedule uses account and day cells, shift legend and overnight end',()=>{
  const schedule=parse(data);validateSchedule(schedule);
  assert.equal(schedule.entries.length,4);assert.equal(schedule.entries[0].account,101);
  assert.equal(schedule.entries[0].startMinute,510);assert.equal(schedule.entries[0].endMinute,1050);
  assert.equal(schedule.entries[1].isWorking,false);assert.equal(schedule.entries[1].startMinute,null);
  assert.equal(schedule.entries[3].endMinute,1880);assert.equal(schedule.dates[1],'2026-12-02');
  assert.ok(schedule.warnings.some(w=>w.includes('2026-12-31')));
});
test('unknown and blank shifts fail instead of assuming attendance; duplicate accounts fail',()=>{
  for(const code of ['D99','']){const rows=structuredClone(data);rows[4][5]=code;assert.throws(()=>parse(rows));}
  const rows=structuredClone(data);rows[5][2]='101';assert.throws(()=>parse(rows),/重複/);
});
const people=[1,2,3,4].map(account=>({id:account,account,username:String(account)}));
test('schedule prefers working members without shrinking round membership or admitting newcomers early',()=>{
  const state={round:1,members:['1','2','3'],used:['1']};
  const chosen=chooseRotation(state,people,new Map(),new Map(),()=>0,new Set(['3','4']));
  assert.equal(chosen.account,3);assert.deepEqual(state.members,['1','2','3']);
  assert.deepEqual(state.used,['1','3']);assert.equal(state.round,1);
  assert.equal(chooseRotation(state,people,new Map(),new Map(),()=>0,new Set(['3','4'])).account,3);
  assert.deepEqual(state.used,['1','3'],'repeat working member without consuming off-duty member or admitting newcomer early');
  assert.equal(chooseRotation(state,people,new Map(),new Map(),()=>0,new Set(['2'])).account,2);
  assert.equal(state.round,1);
  const next=chooseRotation(state,people,new Map(),new Map(),()=>0,new Set(['4']));
  assert.equal(next.account,4);assert.equal(state.round,2);
});
test('all-off day neither selects anyone nor consumes or advances the round',()=>{
  const state={round:1,members:['1','2'],used:['1','2']};
  assert.equal(chooseRotation(state,people,new Map(),new Map(),()=>0,new Set()),null);
  assert.equal(state.round,1);assert.deepEqual(state.used,['1','2']);
});
test('scheduled leave and missing employee cell override clock-in; missing date uses original DB flag',async()=>{
  const conn=(present,shift)=>({query:async sql=>sql.includes('SELECT is_present')?[{is_present:present}]:shift});
  assert.equal(await isPresentForDispatch(conn(true,[{is_working:false}]),101,'2026-12-01'),false);
  assert.equal(await isPresentForDispatch(conn(true,[{is_working:null}]),101,'2026-12-01'),false);
  assert.equal(await isPresentForDispatch(conn(false,[{is_working:true}]),101,'2026-12-01'),false);
  assert.equal(await isPresentForDispatch(conn(true,[{is_working:true}]),101,'2026-12-01'),true);
  assert.equal(await isPresentForDispatch(conn(true,[]),101,'2026-12-31'),true);
});
