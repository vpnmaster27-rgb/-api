// Temporary attendance source until clock-in integration: persistent DB flag.
// Attendance never removes an account from the automatic rotation roster.
export async function isPresentForDispatch(conn, account, _dateKey) {
  const [person] = await conn.query('SELECT is_present FROM public.users WHERE account=$1', [account]);
  return person?.is_present === true;
}

export async function attendanceSupervisor(conn) {
  const [person] = await conn.query(`SELECT id, account, username FROM public.users WHERE supervisor=true
    ORDER BY is_present DESC, CASE WHEN group_label='機電組長' THEN 0 ELSE 1 END, id LIMIT 1`);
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
