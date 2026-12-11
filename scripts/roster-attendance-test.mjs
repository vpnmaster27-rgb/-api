import test from 'node:test';
import assert from 'node:assert/strict';
import {rosterAttendance,loadRosterSchedules} from '../src/rosterAttendance.js';
import {serverClock} from '../src/serverClock.js';
const date='2026-12-11',at=(time,day=date)=>Date.parse(`${day}T${time}:00+08:00`);
const shift={date,account:1,shift_code:'D1',is_working:true,start_minute:510,end_minute:1050};
const schedule={days:new Set([date]),entries:[shift]};

test('D1 shows before shift, on duty and after shift at exact 08:30 and 17:30 boundaries',()=>{
  for(const [time,status,onDuty] of [['08:29','before_shift',false],['08:30','working',true],['17:29','working',true],['17:30','after_shift',false]]){
    const result=rosterAttendance(1,schedule,at(time));assert.equal(result.attendanceStatus,status);assert.equal(result.isOnDuty,onDuty);
    assert.equal(result.shiftCode,'D1');assert.equal(result.shiftStartAt,at('08:30'));assert.equal(result.shiftEndAt,at('17:30'));
  }
  assert.equal(rosterAttendance(1,schedule,at('08:29')).attendanceNextChangeAt,at('08:30'));
  assert.equal(rosterAttendance(1,schedule,at('12:00')).attendanceNextChangeAt,at('17:30'));
});
test('day off and missing data never falsely show working; invalid shifts are explicit',()=>{
  const off={days:new Set([date]),entries:[{...shift,is_working:false,shift_code:'例假日',start_minute:null,end_minute:null}]};
  assert.equal(rosterAttendance(1,off,at('12:00')).attendanceLabel,'排休');
  assert.equal(rosterAttendance(2,schedule,at('12:00')).attendanceLabel,'未排班');
  const unknown=rosterAttendance(1,{days:new Set(),entries:[]},at('12:00'));
  assert.equal(unknown.attendanceLabel,'尚無班表');assert.equal(unknown.isOnDuty,null);
  assert.equal(rosterAttendance(1,{...schedule,entries:[{...shift,end_minute:null}]},at('12:00')).attendanceLabel,'班別時間未設定');
});
test('previous-day overnight shift stays working through midnight despite today being off, across years',()=>{
  const night={date:'2026-12-31',account:1,shift_code:'N1',is_working:true,start_minute:1320,end_minute:1800};
  const off={...shift,date:'2027-01-01',is_working:false,shift_code:'休',start_minute:null,end_minute:null};
  const data={days:new Set(['2026-12-31','2027-01-01']),entries:[night,off]};
  assert.equal(rosterAttendance(1,data,at('22:00','2026-12-31')).isOnDuty,true);
  assert.equal(rosterAttendance(1,data,at('05:59','2027-01-01')).isOnDuty,true);
  assert.equal(rosterAttendance(1,data,at('05:59','2027-01-01')).scheduleDate,'2026-12-31');
  assert.equal(rosterAttendance(1,data,at('06:00','2027-01-01')).attendanceLabel,'排休');
});
test('one batch loads current and previous Taipei date; missing employee days stay covered',async()=>{
  let params,calls=0;
  const result=await loadRosterSchedules({query:async(_sql,args)=>{params=args;calls++;return [{date,account:null}];}},at('00:10'));
  assert.deepEqual(params,['2026-12-10','2026-12-11']);assert.equal(calls,1);
  assert.equal(result.days.has(date),true);assert.equal(result.entries.length,0);
});
test('server clock remains Taipei regardless of machine timezone',()=>{
  const clock=serverClock(at('08:30'));assert.equal(clock.timeZone,'Asia/Taipei');
  assert.equal(clock.todayNineAt,at('09:00'));assert.equal(clock.nextNineAt,at('09:00'));
  assert.equal(serverClock(at('09:00')).nextNineAt,at('09:00','2026-12-12'));
});
