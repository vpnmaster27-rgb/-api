import {rotateScheduledTasks} from './rotationDispatch.js';
import {rotationKey} from './taskRotation.js';
import {taskStartDateKey} from './taskDates.js';

// Rewind only untouched actual assignments in their current round. Completed,
// accepted and manually transferred tasks, and all older dates, are immutable.
export async function replanSchedule(conn,coveredDates,today){
  const dates=new Set(coveredDates.filter(date=>date>=today));
  if(!dates.size)return {replanned:0,redispatched:0,protected:0};
  const rows=await conn.query('SELECT id,maintenance_payload AS payload FROM public.mechanical_work_orders WHERE maintenance_id IS NOT NULL FOR UPDATE');
  const logs=await conn.query('SELECT work_order_id,task_key,assignment FROM public.task_auto_assignments');
  const logMap=new Map(logs.map(row=>[row.work_order_id,row]));
  const states=new Map((await conn.query('SELECT task_key,state FROM public.task_rotation_states')).map(row=>[row.task_key,row.state]));
  const targets=[];let protectedCount=0;
  for(const row of rows){
    const task=JSON.parse(row.payload),key=rotationKey(task);
    if(!key||!dates.has(taskStartDateKey(task)))continue;
    if(task.status==='done'||task.mobileStatus==='done'||task.acceptedAt||task.completedAt||task.transferredAt||task.assignedBy
      || ['waiting_upload','uploaded','parts'].includes(task.mobileStatus)||task.status==='parts'){protectedCount++;continue;}
    const log=logMap.get(task.id);
    if(log&&states.get(key)?.round!==log.assignment.round){protectedCount++;continue;}
    targets.push({task,key,log});
  }
  const targetIds=new Set(targets.map(row=>row.task.id));
  for(const {task,key,log} of targets){
    if(log){
      await conn.query('DELETE FROM public.task_auto_assignments WHERE work_order_id=$1',[task.id]);
      const state=states.get(key),account=String(log.assignment.account);
      const stillUsed=logs.some(other=>!targetIds.has(other.work_order_id)&&other.task_key===key
        &&other.assignment.round===log.assignment.round&&String(other.assignment.account)===account);
      if(!stillUsed)state.used=state.used.filter(id=>String(id)!==account);
    }
    const next={...task,status:'pending',mobileStatus:'todo',assignmentSource:'automatic_schedule',assignedSupervisor:false,unassignedReason:null};
    delete next.autoAssignment;delete next.mobileDispatchDate;
    await conn.query('UPDATE public.mechanical_work_orders SET maintenance_payload=$1,maintenance_updated_at=$2 WHERE maintenance_id=$3',[JSON.stringify(next),Date.now(),task.id]);
  }
  for(const [key,state] of states)await conn.query(`INSERT INTO public.task_rotation_states(task_key,state) VALUES($1,$2::jsonb)
    ON CONFLICT(task_key) DO UPDATE SET state=EXCLUDED.state`,[key,JSON.stringify(state)]);
  const redispatched=await rotateScheduledTasks(conn,today,false,undefined,{throughDate:[...dates].sort().at(-1),coveredOnly:true});
  const before=new Map(rows.map(row=>[row.id,row.payload]));
  for(const row of await conn.query('SELECT id,maintenance_payload AS payload FROM public.mechanical_work_orders WHERE maintenance_id IS NOT NULL')){
    if(row.payload!==before.get(row.id)&&!targetIds.has(row.id))throw new Error(`重排超出允許範圍 ${row.id}，整批回滾`);
  }
  return {replanned:targets.length,redispatched,protected:protectedCount};
}
