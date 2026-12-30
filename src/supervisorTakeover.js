import {randomUUID} from 'node:crypto';
import {taskDeadlineAt} from './taskDates.js';

export async function closeWorkSegment(conn,task,time,from){
  // Close every open segment of the previous handler at the server handoff time.
  const closed=await conn.query(`UPDATE public.task_work_times SET completed_at=$1,status='transferred',
    paused_ms=paused_ms+CASE WHEN paused_at IS NOT NULL THEN GREATEST(0,$1-paused_at) ELSE 0 END,
    paused_at=NULL,revision=revision+1,received_at=now()
    WHERE task_id=$2 AND completed_at IS NULL AND (account=$3 OR employee_name=$4)
    RETURNING id`,[time,task.id,task.assignedAccount??task.assignedToId??null,from]);
  if(!closed.length&&Number(task.acceptedAt)>0&&Number(task.acceptedAt)<=time){
    const [previous]=await conn.query('SELECT account,username FROM public.users WHERE account=$1 OR username=$2 LIMIT 1',[task.assignedAccount??task.assignedToId??null,from]);
    if(previous)await conn.query(`INSERT INTO public.task_work_times(id,task_id,task_title,task_kind,account,employee_name,started_at,completed_at,revision,status,paused_ms)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,1,'transferred',$9) ON CONFLICT(id) DO NOTHING`,
      [`takeover-${task.id}-${previous.account}-${task.acceptedAt}`,task.id,task.title,task.automationRuleId||task.cycle?'routine':'nonroutine',previous.account,previous.username,Number(task.acceptedAt),time,(Number(task.pausedMs)||0)+(task.pausedAt?Math.max(0,time-Number(task.pausedAt)):0)]);
  }
}

const error=(status,message)=>Object.assign(new Error(message),{status});
export async function takeOverWorkOrder(conn,task,user,{time=Date.now(),timingId=randomUUID(),startedAt=time,modifiedAt=time}={}){
  if(user.supervisor!==true)throw error(403,'只有主管可以接手他人的逾期任務');
  if(task.status==='done'||task.mobileStatus==='done'||task.completedAt)throw error(409,'任務已完成，不能接手');
  const due=taskDeadlineAt(task);
  if(!due||due>=time)throw error(409,'只能接手已逾期且尚未完成的任務');
  const from=task.assignedTo||task.technicianName||'未分派';
  await closeWorkSegment(conn,task,time,from);
  const next={...task,lastModifiedAt:modifiedAt,lastModifiedBy:user.username,technicianId:Number(user.id),technicianName:user.username,assignedTo:user.username,
    assignedToId:Number(user.account),assignedAccount:Number(user.account),assignedSupervisor:true,
    assignedBy:`${user.username}（主管接手）`,transferredAt:time,transferredFrom:from,
    assignmentSource:'supervisor_takeover',unassignedReason:null,status:'progress',mobileStatus:'waiting_upload',
    acceptedAt:startedAt,completedAt:null,timingId,timingRevision:1,pausedMs:0,pausedAt:null,
    timeline:[...(task.timeline||[]),{time,text:`任務轉移：${from} → ${user.username}（主管接手）`}]};
  await conn.query('UPDATE public.mechanical_work_orders SET maintenance_payload=$1,maintenance_updated_at=$2 WHERE maintenance_id=$3',[JSON.stringify(next),time,task.id]);
  return next;
}
