import {taipeiDateKey} from './taskDates.js';
const DAY=86400000;
const midnight=date=>Date.parse(`${date}T00:00:00+08:00`);
const validShift=row=>row?.is_working===true&&Number.isInteger(row.start_minute)&&Number.isInteger(row.end_minute)
  &&row.start_minute>=0&&row.start_minute<1440&&row.end_minute>row.start_minute&&row.end_minute<=2880;
export async function loadRosterSchedules(conn,now=Date.now()){
  const today=taipeiDateKey(now),yesterday=taipeiDateKey(midnight(today)-DAY);
  const rows=await conn.query(`SELECT d.work_date::text AS date,s.account,s.shift_code,s.is_working,s.start_minute,s.end_minute
    FROM public.staff_schedule_days d LEFT JOIN public.staff_schedules s ON s.work_date=d.work_date
    WHERE d.work_date BETWEEN $1 AND $2 ORDER BY d.work_date`,[yesterday,today]);
  return {days:new Set(rows.map(row=>row.date)),entries:rows.filter(row=>row.account!=null)};
}
export function rosterAttendance(account,schedule,now=Date.now()){
  const today=taipeiDateKey(now),todayStart=midnight(today);
  const entries=schedule.entries.filter(row=>String(row.account)===String(account));
  const windows=entries.filter(validShift).map(row=>({...row,startAt:midnight(row.date)+row.start_minute*60000,endAt:midnight(row.date)+row.end_minute*60000}));
  const active=windows.find(row=>row.startAt<=now&&now<row.endAt);
  const current=entries.find(row=>row.date===today);
  const selected=active||windows.find(row=>row.date===today)||current;
  let attendanceStatus,attendanceLabel,isOnDuty=false;
  if(active){attendanceStatus='working';attendanceLabel='出勤中';}
  else if(!schedule.days.has(today)){attendanceStatus='unknown';attendanceLabel='尚無班表';isOnDuty=null;}
  else if(!current){attendanceStatus='unscheduled';attendanceLabel='未排班';}
  else if(!current.is_working){attendanceStatus='off';attendanceLabel='排休';}
  else if(!validShift(current)){attendanceStatus='unknown';attendanceLabel='班別時間未設定';isOnDuty=null;}
  else if(now<selected.startAt){attendanceStatus='before_shift';attendanceLabel='尚未上班';}
  else{attendanceStatus='after_shift';attendanceLabel='已下班';}
  if(active)isOnDuty=true;
  const nextChange=Math.min(todayStart+DAY,...windows.flatMap(row=>[row.startAt,row.endAt]).filter(time=>time>now));
  return {attendanceSource:'schedule',attendanceStatus,attendanceLabel,isOnDuty,
    shiftCode:selected?.shift_code??null,scheduleDate:selected?.date??today,
    shiftStartAt:selected?.startAt??null,shiftEndAt:selected?.endAt??null,attendanceNextChangeAt:nextChange};
}
