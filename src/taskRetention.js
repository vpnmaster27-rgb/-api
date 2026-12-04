export const COMPLETED_TASK_RETENTION_MS=14*24*60*60*1000;

// Remove from operational lists only. Timing, logs and intake event identities
// remain available for reports, history and duplicate-event protection.
export function keepTask(task,now=Date.now()){
  if(task.status!=='done'&&task.mobileStatus!=='done')return true;
  const completedAt=Number(task.completedAt);
  return !Number.isFinite(completedAt)||completedAt<=0||now<completedAt+COMPLETED_TASK_RETENTION_MS;
}
