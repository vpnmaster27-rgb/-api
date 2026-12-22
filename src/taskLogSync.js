import path from 'node:path';
import {mkdir,readFile,writeFile,rename} from 'node:fs/promises';
import {withDb} from './db.js';
import {appendTaskLog,logRoot} from './taskLog.js';
import {readChanges} from './readCache.js';
const sources=['work_orders','repair_tasks','emergency_tasks','task_work_times'];
const parse=value=>typeof value==='string'?JSON.parse(value):value;

export function createIncrementalLogSync({database=withDb,append=appendTaskLog,root=logRoot}={}){
  let running,checkpoint,loadedRoot;
  return function sync(){
    if(running)return running;
    running=(async()=>{
      const directory=root(),file=path.join(directory,'.sync-cursor.json');
      if(loadedRoot!==directory){
        try{checkpoint=JSON.parse(await readFile(file,'utf8'));if(!checkpoint||typeof checkpoint!=='object')checkpoint={};}catch{checkpoint={};}
        loadedRoot=directory;
      }
      const result=await database(async conn=>{
        const next={},affected=new Set(),catalog=new Map();
        for(const source of sources){
          const delta=await readChanges(conn,source,Number(checkpoint[source])||0);
          next[source]=delta.version;
          for(const row of delta.changes){
            if(row.deleted||row.id==null)continue;
            if(source==='task_work_times'){if(row.task_id)affected.add(String(row.task_id));}
            else{
              const task=parse(row.payload);affected.add(String(task.id));
              catalog.set(String(task.id),{...task,logUpdatedAt:Number(row.updated_at)});
            }
          }
        }
        if(!affected.size)return {next,records:[],tasks:[]};
        const ids=[...affected];
        const records=await conn.query("SELECT * FROM public.task_work_times WHERE task_id=ANY($1::text[]) AND status='done' AND completed_at IS NOT NULL ORDER BY received_at,id",[ids]);
        const missing=ids.filter(id=>!catalog.has(id));
        if(missing.length)for(const source of sources.slice(0,3)){
          const rows=await conn.query(`SELECT payload,updated_at FROM public.${source} WHERE id::text=ANY($1::text[]) OR payload::jsonb->>'id'=ANY($1::text[])`,[missing]);
          for(const row of rows){const task=parse(row.payload);catalog.set(String(task.id),{...task,logUpdatedAt:Number(row.updated_at)});}
        }
        const manual=missing.filter(id=>id.startsWith('manual-'));
        if(manual.length){
          const rows=await conn.query("SELECT payload FROM public.manual_emergencies WHERE payload->>'id'=ANY($1::text[])",[manual]);
          for(const row of rows)catalog.set(row.payload.id,row.payload);
        }
        return {next,records,tasks:[...catalog.values()]};
      });
      const catalog=new Map(result.tasks.map(task=>[String(task.id),task])),timed=new Set();
      for(const row of result.records){
        timed.add(String(row.task_id));
        const saved=await append({recordId:`timing:${row.id}`,task:catalog.get(String(row.task_id))||{title:row.task_title},
          startedAt:Number(row.started_at),completedAt:Number(row.completed_at),uploadedAt:new Date(row.received_at).getTime(),
          handler:row.employee_name,account:row.account,pausedMs:Number(row.paused_ms)||0});
        if(saved===false)throw Error('完成紀錄尚未寫入，保留原同步進度');
      }
      for(const task of result.tasks){
        if(timed.has(String(task.id))||!(task.status==='done'||task.mobileStatus==='done')||!Number(task.completedAt))continue;
        const saved=await append({recordId:`task:${task.id}:${task.completedAt}`,task,startedAt:Number(task.acceptedAt),completedAt:Number(task.completedAt),
          uploadedAt:task.logUpdatedAt||Number(task.completedAt),handler:task.assignedTo||task.technicianName,account:task.assignedAccount??task.assignedToId,pausedMs:Number(task.pausedMs)||0});
        if(saved===false)throw Error('任務紀錄尚未寫入，保留原同步進度');
      }
      if(JSON.stringify(checkpoint)!==JSON.stringify(result.next)){
        await mkdir(directory,{recursive:true});
        const temporary=file+`.${process.pid}.tmp`;
        await writeFile(temporary,JSON.stringify(result.next),'utf8');await rename(temporary,file);
        checkpoint=result.next;
      }
      return {completedRecords:result.records.length,directory};
    })().catch(error=>{console.error('[task-log-sync] 同步失敗，下次自動重試',error.message);return null;}).finally(()=>{running=null;});
    return running;
  };
}
export const syncCompletedTaskLogs=createIncrementalLogSync();
export function startTaskLogSync(){
  console.log(`[task-log-sync] 每60秒增量同步至 ${logRoot()}`);
  void syncCompletedTaskLogs();
  const timer=setInterval(()=>void syncCompletedTaskLogs(),60000);timer.unref();
  return ()=>clearInterval(timer);
}
