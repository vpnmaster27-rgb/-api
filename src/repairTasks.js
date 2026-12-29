import { randomUUID } from 'node:crypto';

export const repairStatus = task => task.mobileStatus || task.status;
export const ownsRepair = (task, user) => String(task.assignedToId) === String(user.account);
export function repairError(status, message) { const error = new Error(message); error.status = status; throw error; }
export function checkRepairWrite(task, user, revision) {
  if (!ownsRepair(task, user)) repairError(403, '此叫修任務已不屬於目前帳號，請重新整理');
  if (Number(revision) !== task.revision) repairError(409, '案件已更新，請重新整理後再操作');
  if (repairStatus(task) === 'done') repairError(409, '已完成的案件不能再變更或轉移');
}
export function pauseRepairClock(task, now) {
  return { ...task, pausedMs: (Number(task.pausedMs) || 0) + (task.pausedAt ? Math.max(0, now - task.pausedAt) : 0), pausedAt: null };
}
export function changeRepairStatus(task, status, now = Date.now()) {
  const previous = repairStatus(task);
  const allowed = { todo: ['waiting_upload'], waiting_upload: ['parts', 'done'], uploaded: ['parts', 'waiting_upload', 'done'], parts: ['waiting_upload', 'done'] };
  if (!allowed[previous]?.includes(status)) repairError(409, '任務狀態已改變，請重新整理後再操作');
  let next = previous === 'parts' ? pauseRepairClock(task, now) : { ...task };
  if (previous === 'todo') next = { ...next, acceptedAt: now, pausedMs: 0, timingId: randomUUID() };
  if (status === 'parts') next.pausedAt = now;
  return { ...next, status, mobileStatus: status, completedAt: status === 'done' ? now : null };
}
export function transferRepair(task, person, actor, now = Date.now()) {
  if (String(person.account) === String(task.assignedToId)) repairError(400, '請選擇其他處理人');
  const stopped = pauseRepairClock(task, now);
  const segment = task.acceptedAt ? { account: task.assignedToId, name: task.assignedTo, startedAt: task.acceptedAt, endedAt: now, pausedMs: stopped.pausedMs } : null;
  // Same handoff rule as maintenance: the new assignee starts at 待接取.
  return { ...task, assignedToId: Number(person.account), assignedTo: person.username,
    transferCount:(task.transferCount||0)+1,
    transferredFrom: task.assignedTo, transferredAt: now, transferredBy: actor.username,
    status: 'todo', mobileStatus: 'todo', acceptedAt: null, completedAt: null,
    timingId: null, pausedAt: null, pausedMs: 0,
    timingSegments: [...(task.timingSegments || []), ...(segment ? [segment] : [])] };
}
