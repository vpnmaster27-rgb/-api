// Temporary attendance source until clock-in integration: persistent DB flag.
// Attendance never removes an account from the automatic rotation roster.
export async function isPresentForDispatch(conn, account, _dateKey) {
  const [person] = await conn.query('SELECT is_present FROM public.users WHERE account=$1', [account]);
  return person?.is_present === true;
}

export function applyAttendanceResult(task, present) {
  if (present || task.transferredAt || task.assignedBy) return task;
  // Preserve autoAssignment: an absent automatic recipient still used a turn.
  return { ...task, technicianId: null, technicianName: '', assignedTo: null,
    assignedToId: null, assignedAccount: null, status: 'pending', mobileStatus: 'unassigned',
    unassignedReason: 'automatic_assignee_absent' };
}
