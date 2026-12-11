import { withDispatchTransaction } from './db.js';
import { rotateScheduledTasks } from './rotationDispatch.js';
import { reconcileDispatchedAttendance, returnAttendanceTasks } from './dispatchAttendance.js';
import { nextDailyDispatchAt, taipeiDateKey, taskDispatchAt, taipeiTimeIsPastDispatch, DEFAULT_DISPATCH_TIME } from './taskDates.js';

export async function dispatchTasksForDate(dateKey = taipeiDateKey(), now = Date.now()) {
  if(dateKey!==taipeiDateKey(now)||!taipeiTimeIsPastDispatch(now))return 0;
  return withDispatchTransaction(async (conn) => {
    await returnAttendanceTasks(conn, dateKey);
    const assigned=await rotateScheduledTasks(conn, dateKey, true, undefined, {now});
    await reconcileDispatchedAttendance(conn, dateKey);
    const rows = await conn.query('SELECT id, payload FROM public.work_orders');
    let dispatched = assigned || 0;
    for (const row of rows ?? []) {
      let task;
      try { task = JSON.parse(String(row.payload ?? '')); } catch { continue; }
      const due=taskDispatchAt(task);
      if (!due || due>now || task.mobileDispatchDate || task.assignmentSource === 'schedule_pending'
        || task.status==='done'||task.mobileStatus==='done') continue;
      // Automated previews must not leak to the App if no eligible recipient
      // was available; rotation is the only authority for an actual assignment.
      if((task.automationRuleId||task.cycle)&&task.autoAssignment?.preview!==false&&!task.assignedBy&&!task.transferredAt)continue;
      const updated = { ...task, dispatchTime:task.dispatchTime??DEFAULT_DISPATCH_TIME, mobileDispatchDate: dateKey, mobileDispatchedAt:now };
      await conn.query(
        'UPDATE public.work_orders SET payload = $1, updated_at = $2 WHERE id = $3',
        [JSON.stringify(updated), Date.now(), String(row.id)],
      );
      dispatched += 1;
    }
    return dispatched;
  });
}

export function startDailyTaskDispatch() {
  let stopped = false;
  let timer = null;

  const run = async () => {
    if (stopped) return;
    if (taipeiTimeIsPastDispatch()) {
      try {
        const dateKey = taipeiDateKey();
        const count = await dispatchTasksForDate(dateKey);
        console.log(`[task-dispatch] ${dateKey} 已派送 ${count} 筆今日任務至 App`);
      } catch (error) {
        console.error('[task-dispatch] 任務派送失敗，保留至下一個派發時段重試', error?.message || error);
      }
    }
    if (stopped) return;
    timer = setTimeout(run, Math.max(1, nextDailyDispatchAt() - Date.now()));
  };

  void run();
  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
  };
}
