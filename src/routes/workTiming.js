import {requireSubmission} from '../routineForms.js';
import { Router } from 'express';
import { withDb, withDispatchTransaction } from '../db.js';
import { requireSession } from '../authSessions.js';
import { taskKind,validateTiming,summarizeTiming } from '../workTiming.js';
import { isBeaconTask,summarizeBeaconReports } from '../beaconReports.js';
import { syncCompletedTaskLogs } from '../taskLogSync.js';
import { takeOverWorkOrder } from '../supervisorTakeover.js';
import {appScope,ownsOrder} from '../appScope.js';
import { assertLatestMutation, mutationTime } from '../taskMutation.js';

import {readCache} from '../readCache.js';

export const workTimingRouter=Router();

const statusError=(status,message)=>Object.assign(new Error(message),{status});

async function resolveLogTask(conn,record,task){
  if(task)return task;
  const id=String(record.taskId);
  const kind=id.startsWith('emergency-')?'emergency':id.startsWith('manual-')?'manual':'repair';
  try{
    const [row]=await conn.query('SELECT payload FROM public.mechanical_work_orders WHERE kind=$1 AND (id=$2 OR payload->>\'id\'=$2) LIMIT 1',[kind,id]);
    return row?.payload??null;
  }catch{return null;}
}


/**
 * 判斷這筆時間紀錄是不是「目前」的負責人。
 * transferredFrom / timeline 的「任務轉移」是舊負責人仍可補傳的例外。
 */
function ownership(task,record,user){
  if(!task)return {owner:false,priorOwner:false};
  const owner=ownsOrder(task,user);
  const startedAt=Number(record.startedAt)||0;
  const priorOwner=startedAt>0&&(
    (task.transferredFrom===user.username&&startedAt<=Number(task.transferredAt))
    || (task.timeline||[]).some(event=>String(event?.text||'').startsWith(`任務轉移：${user.username} →`)&&startedAt<=Number(event?.time))
  );
  return {owner,priorOwner};
}

/**
 * 自動輪派／出勤轉交會直接改寫 assignedAccount，卻不會設定 transferredFrom。
 * 因此只要工單軌跡看得到這個人，就視為他確實處理過：
 * 允許把時間紀錄存進資料庫（歷史事實，供工時報表使用），
 * 但不會讓他改動工單狀態。
 */
function handledBefore(task,user){
  return Boolean(task)&&(task.timeline||[]).some(event=>String(event?.text||event||'').includes(user.username));
}

/**
 * 主管接手別人的任務：把工單改派給主管並留下轉派軌跡。
 * 之後照正常流程寫入工時，所以報表與工單狀態都會歸到主管身上。
 */
async function handOverToSupervisor(conn,task,record,user,modifiedAt){
  if(record.status!=='waiting_upload'||record.completedAt!=null)throw statusError(403,'請先接手任務再進行後續處理');
  return takeOverWorkOrder(conn,task,user,{timingId:record.id,startedAt:record.startedAt,modifiedAt});
}

async function storeRecord(conn,record,user,logs){
  if(Number(record.account)!==Number(user.account))throw statusError(403,'時間紀錄不屬於目前帳號');
  const [existing]=await conn.query('SELECT * FROM public.task_work_times WHERE id=$1',[record.id]);
  if(existing&&(Number(existing.account)!==Number(record.account)||existing.task_id!==record.taskId||Number(existing.started_at)!==Number(record.startedAt))){
    throw statusError(409,'時間紀錄識別碼衝突');
  }
  const [row]=await conn.query('SELECT maintenance_payload AS payload FROM public.mechanical_work_orders WHERE maintenance_id=$1 FOR UPDATE',[record.taskId]);
  let task=null;
  try{task=row?JSON.parse(row.payload):null;}catch{task=null;}
  const title=task?.title||String(record.title||'').trim().slice(0,300);
  if(!title||(!task&&!/^(repair|emergency)-/.test(record.taskId)))throw statusError(400,'找不到計時任務');
  let {owner,priorOwner}=ownership(task,record,user);
  const modifiedAt=mutationTime(task);
  const writing=task&&(!existing||existing.revision<record.revision)&&!existing?.completed_at;
  if(task&&existing&&record.revision===existing.revision&&record.status!==existing.status)throw statusError(409,'已有其他操作先送達後台，請重新整理');
  if(task&&existing?.status==='transferred')throw statusError(409,'工單已轉派');
  if(writing&&owner){
    assertLatestMutation(task,record.baseVersion);
    if(task.status==='done'||task.mobileStatus==='done')throw statusError(409,'工單已完成');
  }
  const historical=!owner&&!priorOwner&&!existing&&handledBefore(task,user);
  if(task&&!owner&&!priorOwner&&!existing&&!historical){
    // 主管可以直接接手；其他帳號一律擋下，避免代為完成或工時歸錯人。
    if(user.supervisor!==true)throw statusError(403,'此任務已改派給其他人，請聯絡主管');
    if(!(await appScope(conn,user)).includes(task))throw statusError(403,'非派駐大樓工單');
    assertLatestMutation(task,record.baseVersion);
    task=await handOverToSupervisor(conn,task,record,user,modifiedAt);
    owner=true;
  }
  if(task&&owner&&record.status==='done'&&!existing?.completed_at)await requireSubmission(conn,task);
  await conn.query(`INSERT INTO public.task_work_times(id,task_id,task_title,task_kind,account,employee_name,started_at,completed_at,revision,status,paused_ms,paused_at)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) ON CONFLICT(id) DO UPDATE SET completed_at=EXCLUDED.completed_at,revision=EXCLUDED.revision,status=EXCLUDED.status,paused_ms=EXCLUDED.paused_ms,paused_at=EXCLUDED.paused_at,received_at=NOW()
    WHERE task_work_times.revision<EXCLUDED.revision AND task_work_times.completed_at IS NULL`,
  [record.id,record.taskId,title,task?taskKind(task):'nonroutine',record.account,user.username,record.startedAt,record.completedAt,record.revision,record.status,record.pausedMs || 0,record.pausedAt || null]);
  // Only the current owner may move the work order itself; 補傳的歷史紀錄只寫入工時表。
  if(writing&&owner){
      const updated={...task,timingId:record.id,timingRevision:record.revision,lastModifiedAt:modifiedAt,lastModifiedBy:user.username,mobileStatus:record.status,status:record.status==='done'?'done':task.status==='vendor'?'vendor':'progress',
        acceptedAt:record.startedAt,completedAt:record.completedAt,
        timeline:[...(task.timeline||[]),{time:record.completedAt||record.startedAt||Date.now(),text:`${user.username}：${record.status==='done'?'標記完成':record.status==='uploaded'?'已上傳':'接取任務'}`} ]};
      await conn.query('UPDATE public.mechanical_work_orders SET maintenance_payload=$1,maintenance_updated_at=$2 WHERE maintenance_id=$3',[JSON.stringify(updated),Date.now(),task.id]);
      task=updated;
  }
  // 「每筆任務」紀錄：只在這筆工時第一次變成完成時寫一次，重送不會重複。
  const firstCompletion=record.status==='done'&&Number(record.completedAt)>0
    &&!Number(existing?.completed_at)&&(!existing||Number(existing.revision)<Number(record.revision));
  if(firstCompletion&&logs){
    logs.push({
      task:await resolveLogTask(conn,record,task)||{title:record.title},
      startedAt:record.startedAt,completedAt:record.completedAt,
      handler:user.username,account:user.account,pausedMs:record.pausedMs,
    });
  }
  return {id:record.id,revision:record.revision,...(historical?{historical:true}:{}),...(task&&owner?{lastModifiedAt:task.lastModifiedAt||0}:{})};
}

workTimingRouter.get('/work-times/capabilities',requireSession,(_req,res)=>res.json({pauseTiming:true}));

workTimingRouter.post('/work-times/sync',requireSession,async(req,res,next)=>{
  try{
    const records=req.body?.records;
    if(!Array.isArray(records)||records.length>50||!records.every(validateTiming))return res.status(400).json({message:'時間紀錄格式不正確'});
    // 每一筆各自用 SAVEPOINT 隔離：單筆被拒絕時不再讓整批（最多 50 筆）一起失敗。
    // 舊版是「一筆 403 → 整個交易 ROLLBACK」，導致 App 每 15 秒重試同一批、永遠卡死。
    const {acknowledgements,rejections,logs}=await withDispatchTransaction(async conn=>{
      const acks=[],rejects=[],logs=[];
      for(const [index,record] of records.entries()){
        const savepoint=`timing_record_${index}`;
        await conn.query(`SAVEPOINT ${savepoint}`);
        try{
          acks.push(await storeRecord(conn,record,req.authUser,logs));
          await conn.query(`RELEASE SAVEPOINT ${savepoint}`);
        }catch(error){
          await conn.query(`ROLLBACK TO SAVEPOINT ${savepoint}`);
          if(!error.status)throw error;
          rejects.push({id:record.id,taskId:record.taskId,status:error.status,message:error.message});
        }
      }
      return {acknowledgements:acks,rejections:rejects,logs};
    });
    // 交易成功後才寫檔，rollback 掉的資料不會留下 log。
    if(logs.length)await syncCompletedTaskLogs();
    res.json({acknowledgements,rejections});
  }catch(error){if(error.status)return res.status(error.status).json({message:error.message});next(error);}
});

workTimingRouter.get('/reports/task-durations',async(_req,res,next)=>{
  try{
    const result=await withDb(async conn=>{
      const people=await conn.query('SELECT account,username FROM public.users ORDER BY id');
      const catalog=(await readCache.rows(conn,'work_orders')).flatMap(row=>{try{return [JSON.parse(row.payload)];}catch{return [];}});
      // Include archived orders too. A title-level average cannot reconstruct an order's history.
      const routineOrders=catalog.filter(t=>taskKind(t)==='routine').map(t=>({
        id:t.id,no:t.no,title:t.title,cycle:t.cycle,startAt:t.startAt||t.startDate,createdAt:t.createdAt,
        status:t.status,mobileStatus:t.mobileStatus,assignedTo:t.assignedTo||t.technicianName,
        mobileDispatchedAt:t.mobileDispatchedAt,acceptedAt:t.acceptedAt,completedAt:t.completedAt,
        timeline:Array.isArray(t.timeline)?t.timeline.map(({time,text})=>({time,text})):[]
      }));
      const repairs=await readCache.rows(conn,'repair_tasks');
      const emergencies=await readCache.rows(conn,'emergency_tasks');
      const manual=await conn.query(`SELECT payload->>'id' AS id,payload->>'title' AS title,
        payload->>'createdAt' AS "createdAt",payload->>'date' AS date
        FROM public.mechanical_work_orders WHERE manual_id IS NOT NULL AND payload->>'source'='manual'
        AND payload->>'createdByAccount' IS NOT NULL
        AND coalesce(payload->>'cycle','')='' AND coalesce(payload->>'automationRuleId','')=''
        AND payload->>'sensorTest' IS DISTINCT FROM 'true'`);
      const knownIds=new Set([...catalog,...emergencies.map(r=>r.payload)].map(t=>String(t.id)));
      // Only a matching original case establishes a manual one-off. Timing rows
      // can also belong to external alarms, test fixtures or deleted orders.
      const reportTasks=catalog.filter(t=>taskKind(t)==='routine'||(
        (t.manualEntry===true||/^wo-/.test(t.id))&&['repair','emergency'].includes(t.caseType)&&!t.sensorTest&&!t.externalEventId
        &&[null,undefined,'manual','web'].includes(t.source)
      ));
      for(const row of repairs){
        let task;
        try{task=typeof row.payload==='string'?JSON.parse(row.payload):row.payload;}catch{continue;}
        if(!task?.id)continue;
        knownIds.add(String(task.id));
        // Older App repairs predate the source field, but store their creator.
        if(/^repair-/.test(task.id)&&(task.createdByAccount!=null||task.source==='web')&&taskKind(task)==='nonroutine'
          && !task.sensorTest&&!task.externalEventId&&[null,undefined,'app','android','import','web'].includes(task.source))
          reportTasks.push(task);
      }
      for(const task of manual){
        if(!/^manual-/.test(task.id))continue;
        knownIds.add(task.id);
        reportTasks.push(task);
      }
      const templates=await conn.query('SELECT name,source FROM public.routine_templates');
      const key=value=>String(value??'').normalize('NFKC').replace(/\s+/g,'').toLowerCase();
      const reserved=new Set(templates.flatMap(t=>[t.name,t.source==='系統管理員'?'':t.source]).map(key).filter(Boolean));
      // Exclude before aggregating so timing rows cannot recreate a manual group.
      const included=reportTasks.filter(t=>taskKind(t)==='routine'||t.source==='web'||!reserved.has(key(t.title)));
      const reportIds=new Set(included.map(t=>String(t.id)));
      const records=await readCache.rows(conn,'task_work_times');
      // Only emergency sensor orders own lamp histories. Free-text titles on
      // normal orders, including repairs of beacon equipment, are not signals.
      const beaconTasks=emergencies.map(row=>row.payload).filter(isBeaconTask);
      const beaconIds=new Set(beaconTasks.map(task=>String(task.id)));
      for(const record of records){
        if(record.task_id!=null && !knownIds.has(String(record.task_id)) && !beaconIds.has(String(record.task_id))
          && isBeaconTask({id:record.task_id,title:record.task_title})){
          beaconTasks.push({id:record.task_id,title:record.task_title});beaconIds.add(String(record.task_id));
        }
      }
      return {
        groups:summarizeTiming(included,people,records.filter(record=>reportIds.has(String(record.task_id))||
          (record.task_kind==='routine'&&!knownIds.has(String(record.task_id))&&!beaconIds.has(String(record.task_id))))),
        manualCasesOnly:true,excludesAutomationNames:true,
        routineOrders,beaconReports:summarizeBeaconReports(beaconTasks,people),
      };
    });
    res.set('Cache-Control','no-store').json({...result,generatedAt:Date.now()});
  }catch(error){next(error);}
});
