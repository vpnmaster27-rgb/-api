import { Router } from 'express';
import { withDb, withDispatchTransaction } from '../db.js';
import { requireSession } from '../authSessions.js';
import { taskKind,validateTiming,summarizeTiming } from '../workTiming.js';

export const workTimingRouter=Router();
workTimingRouter.get('/work-times/capabilities',requireSession,(_req,res)=>res.json({pauseTiming:true}));
workTimingRouter.post('/work-times/sync',requireSession,async(req,res,next)=>{
  try {
    const records=req.body?.records;
    if(!Array.isArray(records)||records.length>50||!records.every(validateTiming))return res.status(400).json({message:'時間紀錄格式不正確'});
    const acknowledgements=await withDispatchTransaction(async conn=>{
      const acks=[];
      for(const record of records){
        if(Number(record.account)!==Number(req.authUser.account)) {const e=new Error('時間紀錄帳號不符');e.status=403;throw e;}
        const [existing]=await conn.query('SELECT * FROM public.task_work_times WHERE id=$1',[record.id]);
        if(existing&&(Number(existing.account)!==Number(record.account)||existing.task_id!==record.taskId||existing.started_at!==record.startedAt)){const e=new Error('時間紀錄識別碼衝突');e.status=409;throw e;}
        const [row]=await conn.query('SELECT payload FROM public.work_orders WHERE id=$1 FOR UPDATE',[record.taskId]);
        const task=row?JSON.parse(row.payload):null;
        const title=task?.title||String(record.title||'').trim().slice(0,300);
        if(!title||(!task&&!/^(repair|emergency)-/.test(record.taskId))){const e=new Error('找不到計時任務');e.status=400;throw e;}
        const owner=task&&(Number(task.assignedAccount||task.assignedToId)===Number(record.account)||task.technicianName===req.authUser.username||task.assignedTo===req.authUser.username);
        const priorOwner=task&&record.startedAt&&(
          (task.transferredFrom===req.authUser.username&&record.startedAt<=task.transferredAt)
          || task.timeline?.some(event=>String(event.text||'').startsWith(`任務轉移：${req.authUser.username} →`)&&record.startedAt<=event.time)
        );
        if(task&&!owner&&!priorOwner&&!existing){const e=new Error('此任務不屬於目前帳號');e.status=403;throw e;}
        await conn.query(`INSERT INTO public.task_work_times(id,task_id,task_title,task_kind,account,employee_name,started_at,completed_at,revision,status,paused_ms,paused_at)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) ON CONFLICT(id) DO UPDATE SET completed_at=EXCLUDED.completed_at,revision=EXCLUDED.revision,status=EXCLUDED.status,paused_ms=EXCLUDED.paused_ms,paused_at=EXCLUDED.paused_at,received_at=NOW()
          WHERE task_work_times.revision<EXCLUDED.revision AND task_work_times.completed_at IS NULL`,
        [record.id,record.taskId,title,task?taskKind(task):'nonroutine',record.account,req.authUser.username,record.startedAt,record.completedAt,record.revision,record.status,record.pausedMs || 0,record.pausedAt || null]);
        if(task&&owner&&(!existing||existing.revision<record.revision)&&!existing?.completed_at){
          // Never let an older start/upload retry undo a completed work order.
          if(task.status!=='done'||record.status==='done'){
            const updated={...task,mobileStatus:record.status,status:record.status==='done'?'done':'progress',
              acceptedAt:record.startedAt,completedAt:record.completedAt,
              timeline:[...(task.timeline||[]),{time:record.completedAt||record.startedAt||Date.now(),text:`${req.authUser.username}：${record.status==='done'?'標記完成':record.status==='uploaded'?'已上傳':'接取任務'}`} ]};
            await conn.query('UPDATE public.work_orders SET payload=$1,updated_at=$2 WHERE id=$3',[JSON.stringify(updated),Date.now(),task.id]);
          }
        }
        acks.push({id:record.id,revision:record.revision});
      }
      return acks;
    });
    res.json({acknowledgements});
  }catch(error){if(error.status)return res.status(error.status).json({message:error.message});next(error);}
});

workTimingRouter.get('/reports/task-durations',async(_req,res,next)=>{
  try{
    const result=await withDb(async conn=>{
      const people=await conn.query('SELECT account,username FROM public.users ORDER BY id');
      const catalog=(await conn.query('SELECT payload FROM public.work_orders')).flatMap(row=>{try{return [JSON.parse(row.payload)];}catch{return [];}});
      const repairs=await conn.query('SELECT payload FROM public.repair_tasks');
      const emergencies=await conn.query('SELECT payload FROM public.emergency_tasks');
      for(const row of emergencies)catalog.push(row.payload);
      for(const row of repairs){try{catalog.push(typeof row.payload==='string'?JSON.parse(row.payload):row.payload);}catch{/* Ignore unreadable historical payloads. */}}
      const records=await conn.query('SELECT * FROM public.task_work_times');
      return summarizeTiming(catalog,people,records);
    });
    res.set('Cache-Control','no-store').json({groups:result,generatedAt:Date.now()});
  }catch(error){next(error);}
});
