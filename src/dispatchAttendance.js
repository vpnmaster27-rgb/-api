import {isScheduledWorking} from './staffSchedule.js';
import {normalizeRole} from './roleAccess.js';
import {isMechanicalWorker} from './mechanicalStaff.js';
// Planned shifts and actual clock-in are separate conditions.
// Attendance never removes an account from the automatic rotation roster.
export async function isPresentForDispatch(conn, account, dateKey) {
  const [person] = await conn.query('SELECT is_present FROM public.users WHERE account=$1', [account]);
  return person?.is_present === true && await isScheduledWorking(conn,account,dateKey)!==false;
}

export async function attendanceSupervisor(conn) {
  const people = await conn.query(`SELECT id, account, username, role FROM public.users WHERE supervisor=true
    ORDER BY is_present DESC, CASE WHEN group_label='機電組長' THEN 0 ELSE 1 END, id`);
  const person=people.find(user=>['機電','管理員'].includes(normalizeRole(user.role)));
  if (!person) throw new Error('未設定可接收自動轉派任務的主管帳號');
  return person;
}

export function applyAttendanceResult(task, present, supervisor) {
  if (present || task.transferredAt || task.assignedBy) return task;
  if (!supervisor) throw new Error('未設定主管帳號');
  // Preserve autoAssignment: an absent automatic recipient still used a turn.
  return { ...task, technicianId: Number(supervisor.id), technicianName: supervisor.username, assignedTo: supervisor.username,
    assignedToId: Number(supervisor.account), assignedAccount: Number(supervisor.account),
    assignedSupervisor: true, assignmentSource: 'automatic_supervisor',
    status: 'pending', mobileStatus: 'unassigned', acceptedAt: null, completedAt: null,
    unassignedReason: 'automatic_assignee_absent' };
}

// The dispatch log is authoritative even if an older client restored a preview.
// Recheck only today's untouched tasks; transfers and work already started stay put.
export async function reconcileDispatchedAttendance(conn, dateKey) {
  const rows = await conn.query(`SELECT w.id,w.maintenance_payload AS payload,a.assignment
    FROM public.mechanical_work_orders w JOIN public.task_auto_assignments a ON a.work_order_id=w.maintenance_id
    WHERE a.assignment->>'date'=$1 FOR UPDATE OF w`, [dateKey]);
  let corrected = 0;
  for (const row of rows) {
    let task;
    try { task = JSON.parse(row.payload); } catch { continue; }
    const assignment = row.assignment;
    if (!assignment?.account || task.transferredAt || task.assignedBy || task.assignmentSource === 'manual'
      || task.status === 'done' || task.acceptedAt || task.completedAt
      || !['todo','unassigned',undefined,null].includes(task.mobileStatus)
      || !['pending','progress',undefined,null].includes(task.status)) continue;
    let next = { ...task, mobileDispatchDate: task.mobileDispatchDate || dateKey,
      autoAssignment: { ...assignment, preview: false } };
    if (task.assignmentSource !== 'automatic_supervisor'
      && String(task.assignedAccount ?? task.assignedToId) === String(assignment.account)
      && !await isPresentForDispatch(conn, assignment.account, dateKey)) {
      next = applyAttendanceResult(next, false, await attendanceSupervisor(conn));
      next.timeline = [...(task.timeline || []), {time:Date.now(),
        text:`自動轉交主管：${assignment.username || task.assignedTo} 未出勤 → ${next.technicianName}（未分派）`}];
    }
    if (JSON.stringify(next) === JSON.stringify(task)) continue;
    await conn.query('UPDATE public.mechanical_work_orders SET maintenance_payload=$1,maintenance_updated_at=$2 WHERE maintenance_id=$3',
      [JSON.stringify(next),Date.now(),row.id]);
    corrected++;
  }
  return corrected;
}

// Run during daily dispatch only. Keep checking older unattended absence tasks
// until their original automatic recipient returns to work.
export async function returnAttendanceTasks(conn, dateKey) {
  const rows = await conn.query(`SELECT w.id,w.maintenance_payload AS payload,a.assignment
    FROM public.mechanical_work_orders w JOIN public.task_auto_assignments a ON a.work_order_id=w.maintenance_id
    WHERE a.assignment->>'date'<$1
      AND w.maintenance_payload::jsonb->>'assignmentSource'='automatic_supervisor'
    FOR UPDATE OF w`, [dateKey]);
  let returned = 0;
  for (const row of rows) {
    let task;
    try { task = JSON.parse(row.payload); } catch { continue; }
    if (!row.assignment?.account || task.assignmentSource !== 'automatic_supervisor'
      || task.unassignedReason !== 'automatic_assignee_absent'
      || task.transferredAt || task.assignedBy || task.acceptedAt || task.completedAt
      || task.status !== 'pending' || task.mobileStatus !== 'unassigned') continue;
    const [person] = await conn.query('SELECT id, account, username, role, supervisor, is_present FROM public.users WHERE account=$1', [row.assignment.account]);
    if (!isMechanicalWorker(person)||person.is_present !== true || await isScheduledWorking(conn,person.account,dateKey)===false) continue;
    const time = Date.now();
    const next = { ...task, technicianId:Number(person.id),technicianName:person.username,
      assignedTo:person.username,assignedToId:Number(person.account),assignedAccount:Number(person.account),
      assignedSupervisor:false,assignmentSource:'automatic_return',unassignedReason:null,
      status:'pending',mobileStatus:'todo',acceptedAt:null,completedAt:null,
      attendanceReturnedAt:time,attendanceReturnDate:dateKey,
      timeline:[...(task.timeline || []),{time,text:`出勤恢復自動轉回：${task.assignedTo || task.technicianName} → ${person.username}（待接取）`}] };
    await conn.query('UPDATE public.mechanical_work_orders SET maintenance_payload=$1,maintenance_updated_at=$2 WHERE maintenance_id=$3',
      [JSON.stringify(next),time,row.id]);
    returned++;
  }
  return returned;
}
