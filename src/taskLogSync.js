import {withDb} from './db.js';
import {appendTaskLog,logRoot} from './taskLog.js';

let running;
const parse=value=>typeof value==='string'?JSON.parse(value):value;

// The shared database is the source, so Render and the local API can each
// materialize the same logs without exposing a public file-download endpoint.
export function syncCompletedTaskLogs(){
  if(running)return running;
  running=(async()=>{
    const {records,tasks}=await withDb(async conn=>{
      const records=await conn.query("SELECT * FROM public.task_work_times WHERE status='done' AND completed_at IS NOT NULL ORDER BY received_at,id");
      const tasks=[];
      for(const table of ['work_orders','repair_tasks','emergency_tasks']){
        const rows=await conn.query(`SELECT payload,updated_at FROM public.${table}
          WHERE payload::jsonb->>'status'='done' OR payload::jsonb->>'mobileStatus'='done'
          OR payload::jsonb->>'id' IN (SELECT task_id FROM public.task_work_times WHERE status='done' AND completed_at IS NOT NULL)`);
        for(const row of rows){const task=parse(row.payload);tasks.push({...task,logUpdatedAt:Number(row.updated_at)});}
      }
      return {records,tasks};
    });
    const catalog=new Map(tasks.map(task=>[String(task.id),task]));
    const timed=new Set();
    for(const row of records){
      timed.add(String(row.task_id));
      await appendTaskLog({recordId:`timing:${row.id}`,task:catalog.get(String(row.task_id))||{title:row.task_title},
        startedAt:Number(row.started_at),completedAt:Number(row.completed_at),
        uploadedAt:new Date(row.received_at).getTime(),handler:row.employee_name,account:row.account,pausedMs:Number(row.paused_ms)||0});
    }
    for(const task of tasks){
      if(timed.has(String(task.id))||!(task.status==='done'||task.mobileStatus==='done')||!Number(task.completedAt))continue;
      await appendTaskLog({recordId:`task:${task.id}:${task.completedAt}`,task,
        startedAt:Number(task.acceptedAt),completedAt:Number(task.completedAt),uploadedAt:task.logUpdatedAt||Number(task.completedAt),
        handler:task.assignedTo||task.technicianName,account:task.assignedAccount??task.assignedToId,pausedMs:Number(task.pausedMs)||0});
    }
    return {completedRecords:records.length,directory:logRoot()};
  })().catch(error=>{console.error('[task-log-sync] 同步失敗，下次自動重試',error.message);return null;})
    .finally(()=>{running=null;});
  return running;
}

export function startTaskLogSync(){
  console.log(`[task-log-sync] 每60秒自動同步至 ${logRoot()}`);
  void syncCompletedTaskLogs();
  const timer=setInterval(()=>void syncCompletedTaskLogs(),60000);
  timer.unref();
  return ()=>clearInterval(timer);
}
