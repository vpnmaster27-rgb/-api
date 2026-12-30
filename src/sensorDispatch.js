import { randomUUID } from 'node:crypto';
import { clearStationLamp } from './stationControl.js';
import { stationEquipment, stationPoint } from './taipeiBeacon.js';
import { repairError, changeRepairStatus } from './repairTasks.js';
import { storeSensorPhoto } from './sensorPhotos.js';
import { canAccessRole } from './roleAccess.js';
import { queueUserNotification } from './pushNotifications.js';

export const testEquipment = 'DEMO-01';
export const testAccount = 115070;
const sensors = { VOLTAGE: '電壓感測器', CURRENT: '電流感測器' };
const levels = { YELLOW: '黃燈', FLASHING_RED: '閃紅燈', RED: '紅燈' };
// Maintenance ends the current cycle; it never occupies a visible lamp slot.
const priority = ['YELLOW','FLASHING_RED','RED','MAINTENANCE'];
const prefix = 'SENSOR-LIVE-TEST';
const key = (sensor, level) => `${stationPoint(sensor) ? 'SENSOR-TPE' : prefix}-${sensor}-${level}`;
const initial = () => ({ cycle: 0, phase: 'idle', level: null, draft: '', history: [] });
const sensorKeys = sensor => Object.keys(levels).map(level => key(sensor, level));
const check = (passes, message, status = 409) => { if (!passes) repairError(status, message); };
export function isTestOperator(user) {
  return Number(user?.account) === testAccount && user?.supervisor === true;
}

export const canHandleSensor = user => user?.account != null && canAccessRole(user, ['機電']);

// The test equipment reuses orders across cycles. Do not publish older records to new handlers.
export function appSensorState(state, user) {
  if (isTestOperator(user)) return state;
  return { ...state, history: state.history.filter(event => event.cycle === state.cycle) };
}

export async function seedSensorDispatch(conn) {
  for (const [sensor, name] of Object.entries(sensors)) {
    for (const [level, label] of Object.entries(levels)) {
      const event = key(sensor, level);
      const [row] = await conn.query(`INSERT INTO public.mechanical_work_orders
      (emergency_id,created_at,updated_at,revision,images,external_event_id,category,occurred_at,location,severity,description)
      VALUES (gen_random_uuid(),now(),(extract(epoch FROM now())*1000)::bigint,1,'[]'::jsonb,$1,$2,NOW(),$3,$4,$5) ON CONFLICT(external_event_id) DO NOTHING RETURNING id,payload`,
      [event, '【測試】烽火台', '模擬配電盤－'+name, level === 'FLASHING_RED' ? 'RED' : level, '烽火台測試設備的異常派工。']);
      if (!row) continue;
      const payload = {
        // Installed App versions distinguish only yellow and red in this optional badge.
        // The title/item and canonical sensorLevel carry the exact flashing-red level.
        ...row.payload, severity: level === 'FLASHING_RED' ? null : level,
        title: `【測試】烽火台${label}｜${name}`, item: label,
        sensorTest: true, equipmentId: testEquipment, sensorId: sensor, sensorLevel: level,
        sensorVisible: false, sensorCase: initial(), status: 'unassigned', mobileStatus: 'unassigned',
        timeline: [],
      };
      await conn.query("UPDATE public.mechanical_work_orders SET status='UNASSIGNED',payload=$2::jsonb WHERE emergency_id=$1", [row.id, JSON.stringify(payload)]);
    }
  }
}

// Seed all three orders atomically on the first actual notification. The
// INSERT trigger builds the standard App payload. save() publishes just one.
async function createStationGroup(conn, sensor, at) {
  const name = stationPoint(sensor);
  const rows = await conn.query(`INSERT INTO public.mechanical_work_orders
      (emergency_id,created_at,updated_at,revision,images,external_event_id,category,occurred_at,location,severity,description)
      SELECT gen_random_uuid(),now(),(extract(epoch FROM now())*1000)::bigint,1,'[]'::jsonb,event_id, '烽火台', $2, $3, CASE WHEN event_id=$4 THEN 'YELLOW' ELSE 'RED' END, $5
    FROM unnest($1::text[]) AS t(event_id)
    RETURNING id,external_event_id,payload,revision`,
    [sensorKeys(sensor), new Date(at), '台北車站｜'+name, key(sensor,'YELLOW'), '台北車站烽火台通知｜'+name]);
  check(rows.length === 3, '車站工單初始化失敗。', 503);
  for (const row of rows) {
    const level = Object.keys(levels).find(l => key(sensor,l) === row.external_event_id);
    Object.assign(row.payload, {
      building:'台北車站', title:'【台北車站】烽火台'+levels[level]+'｜'+name, item:levels[level],
      severity:level === 'FLASHING_RED' ? null : level, timeline:[],
      // sensorTest is the legacy App protocol flag for the three-order workflow.
      sensorTest:true, stationBeacon:true, equipmentId:stationEquipment, sensorId:sensor,
      sensorLevel:level, sensorVisible:false, sensorCase:initial(),
    });
  }
  return rows;
}

async function loadGroup(conn, sensor, initializeAt = null) {
  check(Object.hasOwn(sensors, sensor) || stationPoint(sensor), '找不到感測器。', 404);
  const rows = await conn.query('SELECT id,payload,revision FROM public.mechanical_work_orders WHERE emergency_id IS NOT NULL AND external_event_id=ANY($1::text[]) ORDER BY id FOR UPDATE', [sensorKeys(sensor)]);
  if (!rows.length && initializeAt != null && stationPoint(sensor)) return createStationGroup(conn,sensor,initializeAt);
  check(rows.length === 3 && rows.every(row => row.payload.sensorTest === true), '工單尚未初始化。', 503);
  return rows;
}

function view(rows) {
  const first = rows[0];
  const { sensorId, sensorCase } = first.payload;
  return {
    equipmentId: first.payload.equipmentId ?? testEquipment, sensorId, revision: first.revision, ...sensorCase,
    orders: rows.map(row => ({ id: row.payload.id, level: row.payload.sensorLevel,
      visible: row.payload.sensorVisible, status: row.payload.mobileStatus, account: row.payload.assignedToId })),
  };
}

async function save(conn, rows, state, now) {
  const { phase, level, worker, draft } = state;
  const status = { idle: 'unassigned', awaiting_assignment: 'unassigned', assigned: 'todo',
    in_progress: 'waiting_upload', review: 'waiting_upload', done: 'done' }[phase];
  const databaseStatus = { unassigned: 'UNASSIGNED', todo: 'ASSIGNED', waiting_upload: 'IN_PROGRESS', done: 'DONE' }[status];
  for (const row of rows) {
    const redSlot = ['RED','MAINTENANCE'].includes(row.payload.sensorLevel);
    const sensorLevel = redSlot ? (level === 'MAINTENANCE' ? 'MAINTENANCE' : 'RED') : row.payload.sensorLevel;
    const visible = sensorLevel === level && level !== 'MAINTENANCE';
    const station = row.payload.stationBeacon;
    const label = sensorLevel === 'RED' ? '紅燈' : station ? '保養燈（藍色）' : '維修燈';
    const notes = phase === 'review' ? (station ? '待主管覆核' : '待主管覆核（測試）') : state.reviewNote ?? '';
    const payload = {
      ...row.payload,
      ...(station && {occurredAt:new Date(state.signalAt).toISOString()}),
      ...(redSlot ? {
        sensorLevel, severity: sensorLevel === 'RED' ? 'RED' : null,
        item: label,
        title: (station ? '【台北車站】烽火台' : '【測試】烽火台') + label + '｜' +
          (stationPoint(row.payload.sensorId) ?? sensors[row.payload.sensorId]),
      } : {}), status, mobileStatus: status, sensorVisible: visible, sensorCase: state,
      assignedTo: worker?.username ?? null, assignedToId: worker?.account ?? null,
      assignedBy: state.assignedBy ?? null, acceptedAt: state.acceptedAt ?? null,
      completedAt: state.completedAt ?? null, date: new Date(state.startedAt ?? now).toLocaleDateString('en-CA', {timeZone:'Asia/Taipei'}).replaceAll('-', '/'),
      notes: [notes, draft].filter(Boolean).join('\n'), lastModifiedAt: now,
    };
    await conn.query('UPDATE public.mechanical_work_orders SET status=$2,payload=$3::jsonb,revision=revision+1,updated_at=$4 WHERE emergency_id=$1',
      [row.id, databaseStatus, JSON.stringify(payload), now]);
    row.payload = payload;
    row.revision++;
  }
  return view(rows);
}

async function applySignal(conn, rows, body) {
  const {revision,orders,...state} = view(rows);
  const now = Date.now();
  check(priority.includes(body.level), 'level 必須是 YELLOW、FLASHING_RED、RED 或 MAINTENANCE。', 400);
  check(typeof body.eventId === 'string' && /^[\w-]{1,80}$/.test(body.eventId), '請提供有效的 eventId。', 400);
  const prior = state.history.find(event => event.eventId === body.eventId);
  if (prior) {
    check(prior.to === body.level, 'eventId 已用於不同燈號。');
    return 'duplicate';
  }
  // Compare station events on their source clock, not the server's receipt time.
  const maintenanceEnd = state.phase === 'done' && state.closeReason === 'maintenance';
  if (body.occurredAt != null && (body.occurredAt < state.signalAt || (!maintenanceEnd && body.occurredAt <= state.completedAt)))
    return 'stale';
  if (body.level === 'MAINTENANCE') {
    const active = Boolean(state.level);
    const event = {
      type:active ? 'maintenance_closed' : 'ignored', at:now, cycle:active ? state.cycle : 0,
      eventId:body.eventId, from:state.level, to:'MAINTENANCE', level:'MAINTENANCE',
      occurredAt:body.occurredAt, source:body.source,
    };
    if (active) {
      Object.assign(state, {phase:'done', level:null, completedAt:now, closeReason:'maintenance'});
    }
    state.history.push(event);
    if (body.occurredAt != null) state.signalAt = body.occurredAt;
    for (const row of rows) delete row.payload.stationReview;
    await save(conn, rows, state, now);
    return active ? 'applied' : 'no_active_order';
  }
  // Old installations could leave a maintenance lamp open. Close its cycle
  // at the original transition before accepting a fresh alarm.
  if (state.level === 'MAINTENANCE') {
    const last = state.history.findLast(e=>e.cycle===state.cycle && e.type==='signal' && e.to==='MAINTENANCE');
    state.history.push({type:'maintenance_closed',at:last?.at ?? now,cycle:state.cycle,
      occurredAt:last?.occurredAt,from:last?.from,to:'MAINTENANCE',level:'MAINTENANCE'});
    state.level = null;
  }
  if (state.level && priority.indexOf(body.level) <= priority.indexOf(state.level)) {
    // Deduplicate delayed retries even after approval without invalidating an open form.
    const ignored = { type:'ignored', occurredAt:body.occurredAt, at:now, cycle:state.cycle, eventId:body.eventId, to:body.level };
    await conn.query(`UPDATE public.mechanical_work_orders SET payload=jsonb_insert(payload,
      '{sensorCase,history,-1}', $2::jsonb, true) WHERE emergency_id=ANY($1::uuid[])`,
      [rows.map(row=>row.id),JSON.stringify(ignored)]);
    return 'ignored_priority';
  }
  if (!state.level) {
    Object.assign(state, initial(), {
      history: state.history, cycle: state.cycle + 1, caseId: randomUUID(), closeReason:null, startedAt: now, worker: null,
      photoId: null, assignedBy: null, acceptedAt: null, completedAt: null, reviewNote: '',
      phase: 'awaiting_assignment',
    });
  } else if (state.level !== body.level && state.phase === 'review') {
    state.phase = 'in_progress';
    state.reviewNote = '燈號已變更，請重新送審。';
  }
  const origin = body.occurredAt == null ? {} : {occurredAt:body.occurredAt,source:body.source};
  if (body.occurredAt != null) {
    state.signalAt = body.occurredAt;
    for (const row of rows) delete row.payload.stationReview;
  }
  state.history.push({ type:'signal', at:now, cycle:state.cycle, eventId:body.eventId, caseId:state.caseId, from:state.level, to:body.level, ...origin });
  state.level = body.level;
  await save(conn, rows, state, now);
  return 'applied';
}

// No employee session or simulated supervisor. The receiver can only signal.
export async function receiveStationSignal(conn, event) {
  check(stationPoint(event.sensor), '找不到車站點位。', 400);
  const rows = await loadGroup(conn, event.sensor, event.occurredAt);
  return applySignal(conn, rows, event);
}

// Reserve a single hidden row briefly. No database connection or global
// dispatch lock is held while the remote site is processing a control call.
const liveReservation = rows => rows.find(row => row.payload.stationReview?.until > Date.now());
export async function approveStation(transaction, sensor, body, operator, clear = clearStationLamp) {
  check(canHandleSensor(operator) && operator.supervisor === true, '只有主管可覆核。', 403);
  check(stationPoint(sensor), '找不到車站點位。', 404);
  const id = randomUUID();
  const reserved = await transaction(async conn => {
    const rows = await loadGroup(conn, sensor);
    const {phase, draft, photoId, history, cycle, level, signalAt} = view(rows);
    check(rows.every(r => r.payload.stationBeacon && r.payload.sensorId === sensor &&
      r.payload.equipmentId === stationEquipment && r.revision === body.revision),
      '工單版本已更新，請重新整理。');
    check(phase === 'review' && level, '目前沒有可覆核的工單。');
    check(photoId && draft?.trim(), '請先退回補齊照片及文字說明。');
    check(!liveReservation(rows), '此點位正在消燈，請稍後重新整理。', 422);
    const target = rows.find(row => !row.payload.sensorVisible);
    check(target && rows.filter(row=>row.payload.sensorVisible).length === 1, '請確認目前的工單狀態。');
    // Priority can keep the order red while the station has already dropped
    // to yellow. Compare the live lamp with the most recent received change.
    const latest = history.filter(e => e.cycle === cycle && e.occurredAt && ['ignored','signal'].includes(e.type))
      .reduce((prev,e) => e.occurredAt >= prev.occurredAt ? e : prev, {to:level,occurredAt:signalAt});
    await conn.query("UPDATE public.mechanical_work_orders SET payload=jsonb_set(payload,'{stationReview}',$2::jsonb) WHERE emergency_id=$1",
      [target.id, JSON.stringify({id, until:Date.now()+30000})]);
    return {rowId:target.id, cycle, historySize:history.length, level:latest.to, occurredAt:latest.occurredAt};
  });
  try {
    const verified = await clear({sensor, level:reserved.level, occurredAt:reserved.occurredAt});
    check(verified?.lamp === 'green' && Number.isFinite(verified.verifiedAt), '尚未確認烽火台轉綠。', 422);
    return await transaction(async conn => {
      const rows = await loadGroup(conn, sensor);
      const {revision, orders, ...state} = view(rows);
      check(revision === body.revision && state.phase === 'review' && state.cycle === reserved.cycle &&
        liveReservation(rows)?.payload.stationReview.id === id, '工單狀態已改變，請重新整理。');
      // Even a lower-priority notification can be a new alarm if it arrived
      // after the green read-back. Such events do not increment revision.
      check(!state.history.slice(reserved.historySize).some(e => e.at >= verified.verifiedAt),
        '覆核時收到新的燈號，請重新確認。', 422);
      const now = Date.now();
      for (const row of rows) delete row.payload.stationReview;
      state.history.push({type:'clear', at:now, cycle:state.cycle, level:state.level, sensorId:sensor,
        by:operator.username, simulated:false, lamp:'green', verifiedAt:verified.verifiedAt, actions:verified.actions});
      state.phase = 'done';
      state.completedAt = now;
      state.level = null;
      return appSensorState(await save(conn, rows, state, now), operator);
    });
  } catch (error) {
    // A crashed worker's reservation also expires on its own.
    await transaction(conn => conn.query("UPDATE public.mechanical_work_orders SET payload=payload-'stationReview' WHERE emergency_id=$1 AND payload#>>'{stationReview,id}'=$2",
      [reserved.rowId,id])).catch(() => {});
    throw error;
  }
}

export async function sensorAction(conn, sensor, action, body, operator, presentedOrder = null, allowReassignment = false) {
  const reviewing = action === 'approve' || action === 'reject';
  const appCommand = (presentedOrder != null && ['claim','assign'].includes(action)) || action === 'submit' || reviewing;
  check(appCommand ? canHandleSensor(operator) : isTestOperator(operator), '沒有此操作權限。', 403);
  if (reviewing || action === 'assign') check(operator.supervisor === true, '只有主管可指派或覆核。', 403);
  let notifyId = operator.id;
  const rows = await loadGroup(conn, sensor);
  if (stationPoint(sensor) && reviewing) {
    check(action !== 'approve', '車站覆核須先確認烽火台燈號。', 422);
    check(!liveReservation(rows), '此點位正在消燈，請稍後重新整理。', 422);
  }
  const { revision, orders, ...state } = view(rows);
  const now = Date.now();
  const record = (type, detail = {}) => state.history.push({ type, at: now, cycle: state.cycle, ...detail });

  if (action === 'signal') {
    check(!stationPoint(sensor), '請使用車站通知端點。', 403);
    await applySignal(conn, rows, {level:body.level,eventId:body.eventId});
    return view(rows);
  } else {
    check(body.revision === revision, '工單版本已更新，請重新取得 revision。');
    if (presentedOrder) check(orders.some(order => order.id === presentedOrder && order.visible), '這張工單已隱藏，請重新整理。');
    const selfStart = presentedOrder != null && action === 'claim' && state.phase === 'awaiting_assignment';
    if (action === 'assign' || selfStart) {
      const reassign = allowReassignment && presentedOrder && action==='assign' && ['assigned','in_progress'].includes(state.phase);
      check(state.phase === 'awaiting_assignment' || reassign, '任務已被接取或指定處理人。');
      let person = operator;
      if (action === 'assign' && presentedOrder != null) {
        const account = Number(body.account);
        check(Number.isSafeInteger(account) && account > 0, '請選擇有效的處理人。', 400);
        [person] = await conn.query('SELECT id,account,username,is_present,role FROM public.users WHERE account=$1', [account]);
        check(canHandleSensor(person), '請選擇能處理緊急異常的人員。', 400);
        notifyId = person.id;
      } else if (!selfStart) {
        check(Number(body.account) === testAccount, '此測試僅能分派給 115070。', 400);
      }
      check(person.is_present === true, '處理人目前未出勤。');
      if (reassign) {
        record('transfer', {from:state.worker?.account,account:Number(person.account),by:operator.username,acceptedAt:state.acceptedAt});
        state.acceptedAt=null;
      }
      state.worker = { account: Number(person.account), username: person.username };
      state.assignedBy = operator.username;
      state.phase = 'assigned';
      record('assign', { account: state.worker.account, by: operator.username });
    }
    if (action !== 'assign') {
      if (!reviewing) check(state.worker?.account === Number(operator.account), '這組工單尚未分派給目前帳號。', 403);
      if (action === 'claim') {
        check(state.phase === 'assigned', '工單已接取或尚未分派。');
        state.phase = 'in_progress';
        state.acceptedAt = changeRepairStatus({ status: 'todo' }, 'waiting_upload', now).acceptedAt;
        record('claim', { account: state.worker.account });
      } else if (action === 'draft' || action === 'submit') {
        check(state.phase === 'in_progress', '僅處理中的工單可以填寫。');
        check(typeof body.text === 'string' && body.text.length <= 2000 && (action === 'draft' || body.text.trim()), '請提供有效的處理紀錄，最多 2000 字。', 400);
        state.draft = action === 'submit' ? body.text.trim() : body.text;
        if (action === 'submit') {
          state.photoId = await storeSensorPhoto(conn, body.photo, operator.id);
          state.phase = 'review';
          state.reviewNote = '';
          record('submit', { level: state.level, text: state.draft, photoId:state.photoId, by: operator.username });
        }
      } else if (action === 'reject' || action === 'approve') {
        check(state.phase === 'review', '目前沒有可覆核的工單。');
        if (action === 'reject') {
          check(typeof body.note === 'string' && !!body.note.trim() && body.note.length <= 500, '請提供退回原因，最多 500 字。', 400);
          state.phase = 'in_progress';
          state.reviewNote = body.note;
          record('reject', { note: body.note, by: operator.username });
        } else {
          check(state.photoId && state.draft?.trim(), '請先退回補齊照片及文字說明。', 400);
          state.phase = 'done';
          state.completedAt = now;
          record('clear', { level: state.level, sensorId: sensor, by: operator.username, simulated: true });
          state.level = null;
        }
      } else repairError(400, '請使用測試 API 填寫及送審，現有 App 僅提供接取測試。');
    }
  }
  const result = await save(conn, rows, state, now);
  if (action === 'assign') {
    const active = rows.find(row => row.payload.sensorVisible);
    await queueUserNotification(conn, notifyId, active.payload.stationBeacon ? '烽火台派工' : '烽火台測試派工', active.payload.title, active.payload.id);
  }
  return appSensorState(result, operator);
}

export async function sensorOverview(conn) {
  const results = [];
  for (const sensor of Object.keys(sensors)) results.push(view(await loadGroup(conn, sensor)));
  // Existing Android builds read completed incidents through this endpoint.
  // Include one history per station point, never the in-progress draft.
  const completed = await conn.query(`SELECT payload->>'sensorId' AS sensor,
    payload#>'{sensorCase,history}' AS history FROM public.mechanical_work_orders
    WHERE emergency_id IS NOT NULL AND payload->>'stationBeacon'='true' AND payload->>'sensorLevel'='YELLOW'
    AND (payload#>'{sensorCase,history}' @> '[{"type":"clear"}]'::jsonb OR payload#>'{sensorCase,history}' @> '[{"type":"maintenance_closed"}]'::jsonb)`);
  const records = completed.map(({sensor,history}) => {
    const closed = new Set(history.filter(e=>e.type==='clear'||e.type==='maintenance_closed').map(e=>e.cycle));
    return {equipmentId:stationEquipment, sensorId:sensor, history:history.filter(e=>closed.has(e.cycle))};
  });
  return { equipmentId: testEquipment, sensors: [...results,...records], activeLights: results.filter(item => item.level)
    .map(({ sensorId, level }) => ({ sensorId, level })) };
}
