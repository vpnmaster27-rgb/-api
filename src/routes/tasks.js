import { checkToday } from '../todayDispatch.js';
import { createHash } from 'node:crypto';
import {attachForms,submitForm,readAnswers,requireSubmission} from '../routineForms.js';
import { Router, json } from 'express';
import { keepTask } from '../taskRetention.js';
import { requireSession } from '../authSessions.js';
import { appScope, ownsOrder } from '../appScope.js';
import { takeOverWorkOrder,closeWorkSegment } from '../supervisorTakeover.js';
import { withDb, withDispatchTransaction } from '../db.js';
import { taipeiDateKey, taskStartDateKey, taskDeadlineAt, validDispatchTime, DEFAULT_DISPATCH_TIME } from '../taskDates.js';
import { rotateScheduledTasks } from '../rotationDispatch.js';
import { hydrateAssetTasks,loadAssetCatalog,readAssetCatalog,persistTaskAssets } from '../taskAssets.js';
import { syncCompletedTaskLogs } from '../taskLogSync.js';
import { assertLatestMutation, mutationTime, stampTask, WEB_OPERATOR } from '../taskMutation.js';
import {readCache} from '../readCache.js';

export const tasksRouter = Router();

tasksRouter.put('/tasks/:id/form',requireSession,json({type:'application/vnd.dispatch.form+json',limit:'24mb'}),async(req,res,next)=>{
  try{
    await submitForm(withDb,withDispatchTransaction,req.params.id,req.authUser,req.body);
    res.json({saved:true});
  }catch(e){if(e.status)return res.status(e.status).json({message:e.message});next(e);}
});
tasksRouter.get('/tasks/:id/form',requireSession,async(req,res,next)=>{
  try{
    res.set('Cache-Control','no-store').json(await withDb(conn=>readAnswers(conn,req.params.id,req.authUser)));
  }catch(e){if(e.status)return res.status(e.status).json({message:e.message});next(e);}
});

tasksRouter.post('/tasks/:id/takeover',requireSession,async(req,res,next)=>{
  try{
    if(req.authUser.supervisor!==true)return res.status(403).json({message:'只有主管可以接手逾期任務'});
    const task=await withDispatchTransaction(async conn=>{
      const [row]=await conn.query('SELECT maintenance_payload AS payload FROM public.mechanical_work_orders WHERE maintenance_id=$1 FOR UPDATE',[req.params.id]);
      if(!row)throw Object.assign(new Error('找不到此工單'),{status:404});
      const previous=JSON.parse(row.payload);
      if(String(previous.assignedAccount??previous.assignedToId)===String(req.authUser.account)||previous.assignedTo===req.authUser.username){
        if(previous.assignmentSource==='supervisor_takeover'&&previous.mobileStatus==='waiting_upload')return previous;
        throw Object.assign(new Error('任務已在您的帳號，請使用原本操作'),{status:409});
      }
      if(req.body?.expectedAssignee!==String(previous.assignedAccount??previous.assignedToId??previous.assignedTo??previous.technicianName??''))throw Object.assign(new Error('任務已轉移，請重新整理後再接手'),{status:409});
      if(!(await appScope(conn,req.authUser)).includes(previous))throw Object.assign(new Error('非派駐大樓工單'),{status:403});
      const modifiedAt=mutationTime(previous);
      assertLatestMutation(previous,req.body?.baseVersion);
      const updated=await takeOverWorkOrder(conn,previous,req.authUser,{modifiedAt});
      await conn.query(`INSERT INTO public.task_work_times(id,task_id,task_title,task_kind,account,employee_name,started_at,completed_at,revision,status,paused_ms)
        VALUES($1,$2,$3,$4,$5,$6,$7,NULL,1,'waiting_upload',0)`,
        [updated.timingId,updated.id,updated.title,updated.automationRuleId||updated.cycle?'routine':'nonroutine',req.authUser.account,req.authUser.username,updated.acceptedAt]);
      return updated;
    });
    res.set('Cache-Control','no-store').json({task});
  }catch(error){if(error.status)return res.status(error.status).json({message:error.message});next(error);}
});

const validId = (id) => typeof id === 'string' && id.length > 0 && id.length <= 64 && !id.includes('\0');
const validTask = (task) => task && typeof task === 'object' && !Array.isArray(task)
  && validId(String(task.id ?? ''));

// 表單與答案走獨立端點，不接受工單 payload 回寫。
function withoutFormData(task) {
  if (!task || typeof task !== 'object' || Array.isArray(task)) return task;
  const { routineForm: _form, formData: _formData, baseVersion: _base, clientModifiedAt: _time, source: _source, actor: _actor, ...savedTask } = task;
  return { ...savedTask, dispatchTime:savedTask.dispatchTime??DEFAULT_DISPATCH_TIME, dueAt: taskDeadlineAt(savedTask) };
}

async function readTasks(conn, visible) {
  const rows = (await readCache.rows(conn,'work_orders')).sort((a,b)=>Number(b.updated_at)-Number(a.updated_at));
  const tasks = (rows ?? []).flatMap((row) => {
    try {
      const task = JSON.parse(String(row.payload ?? ''));
      return validTask(task) && keepTask(task) ? [withoutFormData(task)] : [];
    } catch {
      return [];
    }
  });
  // Visibility depends only on the work order, never the appended COBie details.
  return attachForms(conn,await hydrateAssetTasks(conn,visible ? tasks.filter(visible) : tasks));
}

async function upsertTask(conn, task, catalog, completions, mutation) {
  if(task.dispatchTime!=null&&!validDispatchTime(task.dispatchTime))throw Object.assign(new Error('分派時間必須為 HH:mm，例如 08:00'),{status:400});
  let savedTask = withoutFormData(task);
  const [existing] = await conn.query('SELECT maintenance_payload AS payload FROM public.mechanical_work_orders WHERE maintenance_id=$1 FOR UPDATE', [String(task.id)]);
  const previous = existing ? JSON.parse(existing.payload) : null;
  // Preserve explicit facility identities on updates from older Web clients.
  if(previous?.routineTemplateId)savedTask.routineTemplateId=previous.routineTemplateId;
  if(previous?.propertyId&&!savedTask.propertyId)savedTask.propertyId=previous.propertyId;
  // Older installed Apps do not send this new setting; preserve the DB value.
  if(task.dispatchTime==null&&previous?.dispatchTime)savedTask.dispatchTime=previous.dispatchTime;
  if(previous?.mobileDispatchDate)savedTask.dispatchTime=previous.dispatchTime??DEFAULT_DISPATCH_TIME;
  if (mutation) {
    if (mutation.expectedExisting && !previous) {
      throw Object.assign(new Error('工單已刪除，請重新整理'), { status: 409 });
    }
    // App status changes travel through work-times/sync. This route only changes companions.
    if(mutation.user&&previous)savedTask={...previous,companions:savedTask.companions||[]};
    if(mutation.user && previous && !ownsOrder(previous,mutation.user))throw Object.assign(new Error('工單已轉派'),{status:409});
    assertLatestMutation(previous,mutation.baseVersion);
    mutation.time=mutationTime(previous);
    savedTask = stampTask(savedTask, mutation.time, mutation.operator);
  }
  if (previous) {
    // Older App clients map any in-progress work to progress when saving other fields.
    if (mutation?.fromApp && previous.status==='vendor' && savedTask.status==='progress'
      && ['waiting_upload','uploaded'].includes(savedTask.mobileStatus)) savedTask.status='vendor';
    if (previous.autoAssignment) {
      savedTask.autoAssignment = previous.autoAssignment;
      // A stale employee snapshot must not turn a supervisor's unassigned task
      // back into a todo (or accept it on behalf of its former owner).
      if (['automatic_supervisor','automatic_return'].includes(previous.assignmentSource)
        && String(task.assignedAccount ?? task.assignedToId) !== String(previous.assignedAccount ?? previous.assignedToId)) {
        for (const key of ['status','mobileStatus','acceptedAt','completedAt','companions']) {
          if (previous[key] === undefined) delete savedTask[key];
          else savedTask[key] = previous[key];
        }
      }
      // Neither a stale plan nor an ordinary status update can rewrite who
      // received an actual automatic dispatch. Manual transfers use their endpoint.
      if (previous.mobileDispatchDate || previous.transferredAt || previous.assignedBy || previous.autoAssignment.scheduleDigest) {
        for (const key of ['technicianId','technicianName','assignedTo','assignedToId','assignedAccount','assignedBy','mobileDispatchDate','assignmentSource','assignedSupervisor','unassignedReason','attendanceReturnedAt','attendanceReturnDate']) {
          if (previous[key] !== undefined) savedTask[key] = previous[key];
        }
      }
    }
    {
      const events = [...(previous.timeline || []), ...(savedTask.timeline || [])];
      savedTask.timeline = [...new Map(events.map(event => [`${event.time}:${event.text}`, event])).values()];
    }
  }
  // Assignment fields remain
  // controlled by the transfer and dispatch flows.
  if (previous?.transferredAt && mutation) {
    for (const key of ['technicianId','technicianName','assignedTo','assignedToId','assignedAccount','assignedBy','transferredAt','transferCount','transferredFrom','assignmentSource','assignedSupervisor','unassignedReason']) {
      if (previous[key] === undefined) delete savedTask[key];
      else savedTask[key] = previous[key];
    }
  }
  if(savedTask.status==='done'||savedTask.mobileStatus==='done')await requireSubmission(conn,previous);
  const updated = await conn.query(
    `INSERT INTO public.mechanical_work_orders(maintenance_id,maintenance_payload,maintenance_updated_at)
     VALUES ($1, $2, $3)
     ON CONFLICT (maintenance_id) DO UPDATE
     SET maintenance_payload = EXCLUDED.maintenance_payload, maintenance_updated_at = EXCLUDED.maintenance_updated_at
     WHERE COALESCE((public.mechanical_work_orders.maintenance_payload::jsonb->>'transferredAt')::bigint, 0)
       <= COALESCE((EXCLUDED.maintenance_payload::jsonb->>'transferredAt')::bigint, 0)
     RETURNING id`,
    [String(savedTask.id), JSON.stringify(savedTask), Date.now()],
  );
  if (!updated.length) {
    const error = new Error('任務已轉移，請重新整理後再操作');
    error.status = 409;
    throw error;
  }
  const persisted = await persistTaskAssets(conn,savedTask,catalog);
  // 「每筆任務」log：只在完成狀態由「未完成」變成完成時記錄一次，重複同步不會重寫。
  if (completions) {
    const wasDone = Boolean(previous) && (previous.status === 'done' || previous.mobileStatus === 'done' || Number(previous.completedAt) > 0);
    const isDone = persisted.status === 'done' || persisted.mobileStatus === 'done';
    if (isDone && !wasDone && Number(persisted.completedAt) > 0) {
      // startAt 是排程日期（yyyy-mm-dd），不是接取時間；只有 acceptedAt 才是真的開始處理時間
      const acceptedAt = Number(persisted.acceptedAt);
      completions.push({
        task: persisted,
        startedAt: acceptedAt > 0 ? acceptedAt : undefined,
        completedAt: persisted.completedAt,
        handler: persisted.technicianName || persisted.assignedTo,
        account: persisted.assignedAccount ?? persisted.assignedToId,
        pausedMs: persisted.pausedMs,
      });
    }
  }
  return persisted;
}

function markForToday(task) {
  // Saving a work order only creates a plan, never an actual dispatch.
  return task;
}

function completedRetentionHours() {
  return 14 * 24;
}

function isVisibleInApp(task, now = Date.now()) {
  if (!task.mobileDispatchDate) return false;
  const completed = task.status === 'done' || task.mobileStatus === 'done';
  const retentionHours = completedRetentionHours();
  if (!completed || retentionHours === 0) return true;
  const completedAt = Number(task.completedAt);
  // Older completed records without a timestamp remain visible because their age is unknown.
  return !Number.isFinite(completedAt) || completedAt <= 0 || now < completedAt + retentionHours * 60 * 60 * 1000;
}

function isOverdueForApp(task, now = Date.now()) {
  const dueAt = taskDeadlineAt(task);
  const status = task.status === 'done'
    ? 'done'
    : (task.mobileStatus || (() => {
      if (!task.technicianId && task.status === 'pending') return 'unassigned';
      if (task.status === 'parts'||task.status === 'vendor') return 'waiting_upload';
      return 'todo';
    })());
  const supervisorPending = task.assignmentSource === 'manual' && task.assignedSupervisor === true && status === 'todo';
  return dueAt > 0 && dueAt < now && status !== 'done' && status !== 'unassigned' && !supervisorPending;
}

tasksRouter.get('/tasks', async (req, res, next) => {
  try {
    const tasks = await withDb(readTasks);
    const body = JSON.stringify({ tasks, count: tasks.length });
    // Validate the complete, current response (including retention and equipment).
    // A query parameter keeps cross-origin background GETs free of OPTIONS preflights.
    const version = createHash('sha256').update(body).digest('base64url');
    res.set({ 'Cache-Control': 'no-store', ETag: `"tasks-${version}"` });
    if (req.query.known === version) return res.status(204).end();
    res.type('json').send(body);
  } catch (err) { next(err); }
});

tasksRouter.get('/tasks/app',requireSession, async (req, res, next) => {
  try {
    const today = taipeiDateKey();
    // Keep missed/older unfinished work orders visible as overdue. The daily
    // dispatch marker still controls normal tasks, while supervisors can review
    // every overdue task even if it was created before the daily App dispatch.
    const appTasks = await withDb(async conn => {
      const scope=req.authUser.supervisor && await appScope(conn,req.authUser);
      return readTasks(conn, task => (ownsOrder(task,req.authUser) || (scope && scope.includes(task) &&
        (isOverdueForApp(task)||task.mobileStatus==='unassigned'||(!task.technicianId&&task.status==='pending')))) && (
      (task.mobileDispatchDate && task.mobileDispatchDate <= today && isVisibleInApp(task))
      || isOverdueForApp(task)
      ));
    });
    const response = JSON.stringify({
      tasks: appTasks,
      count: appTasks.length,
      date: today,
      timeZone: 'Asia/Taipei',
      completedRetentionHours: completedRetentionHours(),
    });
    const etag = `"${createHash('sha256').update(response).digest('base64url')}"`;
    res.set({ 'Cache-Control': 'no-store', ETag: etag });
    if (req.get('If-None-Match') === etag) return res.status(304).end();
    res.type('json').send(response);
  } catch (err) { next(err); }
});

/** Web's one-time localStorage migration. The first complete dataset wins. */
tasksRouter.post('/tasks/initialize', async (req, res, next) => {
  try {
    const tasks = req.body?.tasks;
    if (!Array.isArray(tasks) || tasks.length > 10000 || !tasks.every(validTask)) {
      return res.status(400).json({ error: 'invalid_tasks', message: '任務資料格式不正確' });
    }
    const result = await withDispatchTransaction(async (conn) => {
      const current = await conn.query('SELECT COUNT(*)::int AS task_count FROM public.mechanical_work_orders WHERE maintenance_id IS NOT NULL');
      const time = mutationTime();
      let imported = 0;
      let catalog;
      for (const originalTask of tasks) {
        const task = markForToday(originalTask);
        const exists = await conn.query('SELECT id FROM public.mechanical_work_orders WHERE maintenance_id = $1', [String(task.id)]);
        if (exists.length) continue;
        catalog ??= await loadAssetCatalog(conn);
        await upsertTask(conn, task, catalog, undefined, { time, operator: req.webUser?.username||WEB_OPERATOR });
        imported += 1;
      }
      return { initialized: Number(current?.[0]?.task_count ?? 0) === 0, imported };
    });
    res.status(result.imported ? 201 : 200).json(result);
  } catch (err) { next(err); }
});

tasksRouter.post('/tasks/sync', async (req, res, next) => {
  try {
    const tasks = req.body?.tasks ?? [];
    const deletedIds = req.body?.deletedIds ?? [];
    if (!Array.isArray(tasks) || tasks.length > 10000 || !tasks.every(validTask)
      || !Array.isArray(deletedIds) || deletedIds.length > 10000 || !deletedIds.every(validId)) {
      return res.status(400).json({ error: 'invalid_tasks', message: '任務資料格式不正確' });
    }
    const completions = [];
    const conflicts = [];
    const versions=Object.create(null);
    let saved = 0;
    let deleted = 0;
    await withDispatchTransaction(async (conn) => {
      const catalog=tasks.length ? await readAssetCatalog(conn) : undefined;
      const time = mutationTime();
      const expectedExistingIds = new Set(Array.isArray(req.body?.expectedExistingIds) ? req.body.expectedExistingIds : []);
      for (const task of tasks) {
        try {
          const stored=await upsertTask(conn, markForToday(task),catalog,completions,{
            baseVersion:req.body?.baseVersions?.[String(task.id)],
            time,operator:req.webUser?.username||WEB_OPERATOR,expectedExisting:expectedExistingIds.has(String(task.id)),
          });
          versions[String(task.id)]=stored.lastModifiedAt;
          saved++;
        } catch (error) {
          if (error.status !== 409) throw error;
          conflicts.push({ id: String(task.id), message: error.message });
        }
      }
      for (const id of deletedIds) {
        const [row] = await conn.query('SELECT maintenance_payload AS payload FROM public.mechanical_work_orders WHERE maintenance_id=$1 FOR UPDATE', [id]);
        if (!row) continue;
        try { assertLatestMutation(JSON.parse(row.payload),req.body?.baseVersions?.[id]); }
        catch (error) {
          if (error.status !== 409) throw error;
          conflicts.push({ id, message: error.message });
          continue;
        }
        await conn.query('DELETE FROM public.mechanical_work_orders WHERE maintenance_id = $1', [id]);
        deleted++;
      }
      await rotateScheduledTasks(conn, taipeiDateKey(), false);
    });
    // 交易成功後才寫檔
    if (completions.length) await syncCompletedTaskLogs();
    res.json({ saved, deleted, conflicts, versions });
  } catch (err) { next(err); }
});

tasksRouter.post('/tasks/:id/transfer',requireSession,transferOrder);
tasksRouter.post('/web/tasks/:id/transfer',transferOrder);
async function transferOrder(req,res,next) {
  try {
    if (!validId(req.params.id) || !Number.isInteger(Number(req.body?.account))) {
      return res.status(400).json({ message: '請選擇有效的處理人' });
    }
    const result = await withDispatchTransaction(async (conn) => {
      const [person] = await conn.query('SELECT id, account, username, supervisor FROM public.users WHERE account = $1', [Number(req.body.account)]);
      if (!person) return { status: 400, message: '找不到指定處理人' };
      const [row] = await conn.query('SELECT maintenance_payload AS payload FROM public.mechanical_work_orders WHERE maintenance_id = $1 FOR UPDATE', [req.params.id]);
      if (!row) return { status: 404, message: '找不到此工單' };
      const previous = JSON.parse(row.payload);
      const time = mutationTime(previous);
      assertLatestMutation(previous,req.body?.baseVersion);
      if(previous.status==='done'||previous.mobileStatus==='done')return {status:409,message:'已完成工單不可轉派'};
      if(req.authUser&&!req.webUser){
        const scope=await appScope(conn,req.authUser);
        const manageable=req.body.todayDispatch===true
          ? await checkToday(conn,'maintenance',previous,req.authUser,req.body)
          : req.authUser.supervisor&&scope.includes(previous)&&(isOverdueForApp(previous)||previous.mobileStatus==='unassigned'||(!previous.technicianId&&previous.status==='pending'));
        if(!ownsOrder(previous,req.authUser)&&!manageable)return {status:403,message:'沒有轉派此工單的權限'};
        if(ownsOrder(previous,req.authUser)&&String(req.authUser.account)===String(person.account))return {status:400,message:'請選擇其他處理人'};
        if(!scope.includes(previous)||!scope.member(person.account))return {status:403,message:'請選擇同棟人員'};
      }
      const from = previous.assignedTo || previous.technicianName || '未分派';
      const actor = req.authUser?.username||WEB_OPERATOR;
      if(previous.acceptedAt)await closeWorkSegment(conn,previous,time,from);
      const task = stampTask(withoutFormData({ ...previous,
        technicianId: Number(person.id), technicianName: person.username,
        assignedTo: person.username, assignedToId: Number(person.account), assignedAccount: Number(person.account),
        assignedBy: actor, transferredAt: time, transferredFrom: from,transferCount:(previous.transferCount||0)+1,
        assignmentSource: 'manual', assignedSupervisor: person.supervisor === true, unassignedReason: null,
        status: 'progress', mobileStatus: 'todo', acceptedAt: null, completedAt: null, timingId:null,timingRevision:0,pausedMs:0,pausedAt:null, companions: [],
        mobileDispatchDate: previous.mobileDispatchDate || taipeiDateKey(),
        mobileDispatchedAt: previous.mobileDispatchDate ? previous.mobileDispatchedAt : time,
        timeline: [...(previous.timeline || []), { time, text: `任務轉移：${from} → ${person.username}（操作人：${actor}）` }],
      }), time, actor);
      const updated = await conn.query('UPDATE public.mechanical_work_orders SET maintenance_payload = $1, maintenance_updated_at = $2 WHERE maintenance_id = $3 AND maintenance_payload = $4 RETURNING id', [JSON.stringify(task), time, req.params.id, row.payload]);
      return updated.length ? { task } : { status: 409, message: '工單已更新，請重新整理後再轉移' };
    });
    if (result.status) return res.status(result.status).json({ message: result.message });
    res.set('Cache-Control', 'no-store');
    res.json(req.body.todayDispatch===true?{ok:true}:result);
  } catch (err) { next(err); }
}

tasksRouter.put('/tasks/:id',requireSession,updateOrder);
tasksRouter.put('/web/tasks/:id',updateOrder);
async function updateOrder(req,res,next) {
  try {
    const task = req.body && {
      ...req.body,
      technicianName: req.body.technicianName || req.body.assignedTo || '',
      ...(req.body.status === 'done' && !req.body.completedAt ? { completedAt: Date.now() } : {}),
    };
    if (!validId(req.params.id) || !validTask(task) || String(task.id) !== req.params.id) {
      return res.status(400).json({ error: 'invalid_task', message: '任務資料格式不正確' });
    }
    const dispatchedTask = withoutFormData(markForToday(task));
    const completions = [];
    const time = mutationTime();
    const operator=req.authUser?.username||WEB_OPERATOR;
    const savedTask=await withDispatchTransaction((conn) => upsertTask(conn, dispatchedTask, undefined, completions,{
      time,operator,expectedExisting:true,fromApp:!req.webUser&&!!req.authUser,user:req.webUser?undefined:req.authUser,baseVersion:req.body.baseVersion,
    }));
    if (completions.length) await syncCompletedTaskLogs();
    res.set('Cache-Control', 'no-store');
    const [updated]=await withDb(conn=>attachForms(conn,[savedTask]));
    res.json({ task: updated });
  } catch (err) { next(err); }
}
