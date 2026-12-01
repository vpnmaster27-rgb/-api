export const taskKind = task => task.automationRuleId || task.cycle ? 'routine' : 'nonroutine';
export function validateTiming(record) {
  if (!record || typeof record.id !== 'string' || record.id.length>180 || !record.id
    || typeof record.taskId !== 'string' || !record.taskId || record.taskId.length>100
    || !Number.isInteger(record.revision) || record.revision<1
    || !['waiting_upload','uploaded','parts','done'].includes(record.status)) return false;
  if (record.timingVersion === 2 && (!Number.isFinite(record.pausedMs) || record.pausedMs < 0 || (record.pausedAt != null && (!Number.isFinite(record.pausedAt) || record.pausedAt <= 0)))) return false;
  if (record.status === 'parts' && (record.timingVersion !== 2 || record.pausedAt == null)) return false;
  const validTime = value => typeof value==='number' && Number.isFinite(value) && value>0;
  if (record.startedAt!==null && !validTime(record.startedAt)) return false;
  if (record.completedAt!==null && !validTime(record.completedAt)) return false;
  if (record.completedAt!==null && record.status!=='done') return false;
  if (record.status==='done' && record.completedAt===null) return false;
  return record.startedAt===null || record.completedAt===null || record.completedAt>=record.startedAt;
}

export function summarizeTiming(catalog, people, records) {
  const groups=new Map();
  const tasks=new Map(catalog.filter(task=>task.id!=null).map(task=>[String(task.id),task]));
  const segments=new Map(),countedTasks=new WeakMap();
  const segmentKey=(row,index)=>row.task_id?JSON.stringify([row.task_id,Number(row.account),Number(row.started_at)]):`legacy:${index}`;
  // A transfer closes the former handler's time without completing the case.
  // Prefer its server cutoff over a duplicate or late App completion upload.
  for(const [index,row] of records.entries()){
    const task=tasks.get(String(row.task_id)),kind=task?taskKind(task):row.task_kind;
    if(row.started_at==null||row.completed_at==null
      || !(row.status==='done'||(kind==='nonroutine'&&row.status==='transferred')))continue;
    const key=segmentKey(row,index),previous=segments.get(key);
    if(!previous||(row.status==='transferred'&&previous.status!=='transferred')
      ||(row.status===previous.status&&Number(row.revision||0)>Number(previous.revision||0)))segments.set(key,row);
  }
  const groupKey=(kind,title,id)=>JSON.stringify(kind==='routine'?[kind,title]:[kind,id||title]);
  const creationDate=task=>task?.createdAt??task?.date??(/^(?:repair|emergency)-(\d{13})$/.exec(String(task?.id))?.[1] ? Number(String(task.id).split('-')[1]) : null);
  const makeGroup=(kind,title,task)=>({kind,title,taskId:kind==='nonroutine'?task?.id:null,createdAt:kind==='nonroutine'?creationDate(task):null,employees:[]});
  for(const task of catalog) {
    if (!task.title) continue;
    const kind=taskKind(task),key=groupKey(kind,task.title,task.id);
    groups.set(key,makeGroup(kind,task.title,task));
  }
  for(const [index,row] of records.entries()) {
    const task=tasks.get(String(row.task_id));
    const kind=task?taskKind(task):row.task_kind,title=task?.title||row.task_title;
    const key=groupKey(kind,title,row.task_id);
    if(!groups.has(key))groups.set(key,makeGroup(kind,title,task||{id:row.task_id}));
    const group=groups.get(key);
    // A roster entry or assignment alone does not establish that someone handled a task.
    if(row.started_at==null||!Number.isFinite(Number(row.started_at))||Number(row.started_at)<=0)continue;
    let employee=group.employees.find(p=>p.account===Number(row.account));
    if(!employee){employee={account:Number(row.account),name:people.find(person=>Number(person.account)===Number(row.account))?.username||row.employee_name,count:0,totalMs:0,averageMinutes:null};group.employees.push(employee);}
    if(segments.get(segmentKey(row,index))!==row)continue;
    const duration=Number(row.completed_at)-Number(row.started_at)-Number(row.paused_ms || 0);
    if(!Number.isFinite(duration)||duration<0)continue;
    if(!countedTasks.has(employee))countedTasks.set(employee,new Set());
    const counted=countedTasks.get(employee),taskId=row.task_id||segmentKey(row,index);
    if(!counted.has(taskId)){employee.count++;counted.add(taskId);}
    employee.totalMs+=duration;
  }
  for(const group of groups.values()){
    group.employees.sort((a,b)=>a.account-b.account);
    for(const e of group.employees)if(e.count)e.averageMinutes=Math.ceil(e.totalMs/e.count/60000);
  }
  return [...groups.values()].sort((a,b)=>a.title.localeCompare(b.title,'zh-Hant'));
}
