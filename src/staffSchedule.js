export async function loadStaffSchedules(conn,fromDate){
  const days=await conn.query('SELECT work_date::text AS date,source_digest FROM public.staff_schedule_days WHERE work_date >= $1 ORDER BY work_date',[fromDate]);
  const rows=days.length?await conn.query('SELECT work_date::text AS date,account,is_working,shift_code,start_minute,end_minute FROM public.staff_schedules WHERE work_date >= $1',[fromDate]):[];
  return {days:new Map(days.map(day=>[day.date,day.source_digest])),
    entries:new Map(rows.map(row=>[`${row.date}:${row.account}`,row]))};
}

// A covered date with no employee cell is not assumed to be a working day.
// Uncovered dates preserve the existing attendance and preview rules.
export async function isScheduledWorking(conn,account,date){
  const [row]=await conn.query(`SELECT d.work_date,s.is_working FROM public.staff_schedule_days d
    LEFT JOIN public.staff_schedules s ON s.work_date=d.work_date AND s.account=$2
    WHERE d.work_date=$1`,[date,account]);
  return row?row.is_working===true:null;
}
