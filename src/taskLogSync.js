import path from 'node:path';
import {mkdir,readFile,writeFile,rename} from 'node:fs/promises';
import {withDb} from './db.js';
import {appendTaskLog,logRoot} from './taskLog.js';
import {readChanges} from './readCache.js';
const sources=['work_orders','repair_tasks','emergency_tasks','task_work_times'];
const parse=value=>typeof value==='string'?JSON.parse(value):value;
const stamp=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Taipei',dateStyle:'short',timeStyle:'medium'});
const transient=error=>/^(08[A-Z0-9]{3}|57P0[123]|53300|ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|EPIPE)$/.test(error?.code)
  || /terminating connection due to administrator command|connection terminated|connection timeout|timeout exceeded when trying to connect|server closed the connection|connection ended unexpectedly/i.test(error?.message);

export function createIncrementalLogSync({database=withDb,append=appendTaskLog,root=logRoot,
  schedule=setTimeout,report=(msg,bad)=>bad?console.error(msg):console.log(msg)}={}){
  let running,checkpoint,loadedRoot,retryTimer,stopped=false;
  let status={state:'starting',attempt:0,at:0,alertAt:0};
  async function once(){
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
        if(missing.length){
          const rows=await conn.query(`SELECT coalesce(payload,maintenance_payload::jsonb) AS payload,
            coalesce(updated_at,maintenance_updated_at) AS updated_at FROM public.mechanical_work_orders
            WHERE manual_id IS NULL AND (id=ANY($1::text[]) OR coalesce(payload,maintenance_payload::jsonb)->>'id'=ANY($1::text[]))`,[missing]);
          for(const row of rows){const task=parse(row.payload);catalog.set(String(task.id),{...task,logUpdatedAt:Number(row.updated_at)});}
        }
        const manual=missing.filter(id=>id.startsWith('manual-'));
        if(manual.length){
          const rows=await conn.query("SELECT payload FROM public.mechanical_work_orders WHERE manual_id IS NOT NULL AND payload->>'id'=ANY($1::text[])",[manual]);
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
  }
  function run(attempt){
    if(running)return running;
    // A request completing a task must not wait for the retry delays.
    if(stopped||retryTimer)return Promise.resolve(null);
    running=once().then(result=>{
      const at=Date.now();
      if(status.state!=='starting'&&status.state!=='ok')
        report(`[${stamp.format(at)}] [task-log-sync] 同步已恢復，已更新至最新進度`,false);
      status={state:'ok',attempt:0,at,alertAt:0};
      return result;
    }).catch(error=>{
      const at=Date.now(),retryable=transient(error);
      const again=retryable&&attempt<3&&!stopped;
      const exhausted=retryable&&attempt===3;
      const alertAt=status.alertAt||(exhausted?at:0);
      status={state:again?'retrying':exhausted?'failed':'error',attempt,at,alertAt};
      const phase=attempt?`重試 ${attempt}/3`:'首次同步';
      const msg=String(error?.message||'未知錯誤').replace(/[\r\n]+/g,' ').replace(/postgres(?:ql)?:\/\/\S+/gi,'[連線資訊]').slice(0,220);
      report(`[${stamp.format(at)}] [task-log-sync] ${phase}失敗，${again?'3 秒後重試':'保留進度，等待下一輪'}：${msg}`,true);
      if(again)retryTimer=schedule(()=>{retryTimer=null;return run(attempt+1);},3000);
      return null;
    }).finally(()=>{running=null;});
    return running;
  }
  const sync=()=>run(0);
  sync.status=()=>({...status});
  sync.stop=()=>{stopped=true;clearTimeout(retryTimer);retryTimer=null;};
  return sync;
}
export const syncCompletedTaskLogs=createIncrementalLogSync();
export function startTaskLogSync(){
  console.log(`[task-log-sync] 每60秒增量同步至 ${logRoot()}`);
  void syncCompletedTaskLogs();
  const timer=setInterval(()=>void syncCompletedTaskLogs(),60000);timer.unref();
  return ()=>{clearInterval(timer);syncCompletedTaskLogs.stop();};
}
