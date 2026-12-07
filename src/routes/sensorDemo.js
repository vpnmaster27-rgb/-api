import { randomUUID } from 'node:crypto';
import { Router, json } from 'express';

const levels = ['YELLOW', 'FLASHING_RED', 'RED'];
const equipment = { id: 'DEMO-01', name: '測試配電盤' };
const workers = ['測試技師甲', '測試技師乙'];
const sessionLifetime = 2 * 60 * 60 * 1000;
const maxHistory = 150;

function newSensor(id, name) {
  return {
    id, name, level: null, phase: 'idle', worker: null, draft: '', reviewNote: '',
    revision: 0, cycle: 0, history: [], signals: new Map(),
    orders: levels.map(level => ({ id: `${id}-${level}`, level, visible: false, status: 'idle', worker: null })),
  };
}

function updateOrders(sensor) {
  for (const order of sensor.orders) {
    order.visible = order.level === sensor.level;
    order.worker = sensor.worker;
    order.status = sensor.phase;
  }
}

function record(sensor, action, detail = {}) {
  sensor.history.push({ action, at: new Date().toISOString(), cycle: sensor.cycle, ...detail });
  if (sensor.history.length > maxHistory) sensor.history.shift();
}

function snapshot(session) {
  const sensors = session.sensors.map(({ signals, ...sensor }) => sensor);
  return { equipment, levels, workers, sensors, activeLights: sensors.filter(sensor => sensor.level).map(({ id, level }) => ({ id, level })) };
}

function requireState(condition, message, status = 409) {
  if (!condition) throw Object.assign(new Error(message), { status });
}

export function createSensorDemoRouter() {
  const router = Router();
  const sessions = new Map();
  const actions = {
    signal(sensor, body) {
      requireState(levels.includes(body.level), '請選擇黃、閃紅或紅。', 400);
      requireState(typeof body.eventId === 'string' && /^[\w-]{1,80}$/.test(body.eventId), '請提供有效事件編號。', 400);
      if (sensor.level === body.level) return;
      const previous = sensor.level;
      if (!previous) {
        sensor.cycle++;
        sensor.phase = 'awaiting_assignment';
        sensor.worker = null;
        sensor.draft = '';
        sensor.reviewNote = '';
      } else if (sensor.phase === 'in_review') {
        sensor.phase = 'in_progress';
        sensor.reviewNote = '燈號變更，請確認最新狀態後重新送審。';
      }
      sensor.level = body.level;
      record(sensor, 'signal', { from: previous, to: body.level });
    },
    assign(sensor, body) {
      requireState(sensor.phase === 'awaiting_assignment', '目前沒有等待分派的工單。');
      requireState(workers.includes(body.worker), '請選擇模擬技師。', 400);
      sensor.worker = body.worker;
      sensor.phase = 'assigned';
      record(sensor, 'assign', { worker: sensor.worker });
    },
    claim(sensor, body) {
      requireState(sensor.phase === 'assigned' && body.worker === sensor.worker, '請由被分派的技師接取。');
      sensor.phase = 'in_progress';
      record(sensor, 'claim', { worker: sensor.worker });
    },
    draft(sensor, body) {
      requireState(sensor.phase === 'in_progress' && body.worker === sensor.worker, '請由目前處理人編輯。');
      requireState(typeof body.text === 'string' && body.text.length <= 2000, '處理紀錄最多 2000 字。', 400);
      sensor.draft = body.text;
    },
    submit(sensor, body) {
      requireState(typeof body.text === 'string' && body.text.trim(), '請先填寫處理紀錄。', 400);
      actions.draft(sensor, body);
      sensor.phase = 'in_review';
      sensor.reviewNote = '';
      record(sensor, 'submit', { level: sensor.level, text: sensor.draft });
    },
    reject(sensor, body) {
      requireState(sensor.phase === 'in_review', '目前沒有待覆核的工單。');
      requireState(typeof body.note === 'string' && body.note.trim() && body.note.length <= 500, '請輸入退回原因，最多 500 字。', 400);
      sensor.phase = 'in_progress';
      sensor.reviewNote = body.note;
      record(sensor, 'reject', { note: body.note });
    },
    approve(sensor) {
      requireState(sensor.phase === 'in_review', '目前沒有待覆核的工單。');
      record(sensor, 'approve', { level: sensor.level, text: sensor.draft });
      record(sensor, 'clear', { equipmentId: equipment.id, sensorId: sensor.id, from: sensor.level, to: null });
      sensor.phase = 'done';
      sensor.level = null;
    },
  };

  router.use(json({ limit: '8kb' }), (_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  router.post('/sessions', (_req, res) => {
    for (const [id, session] of sessions) {
      if (session.expires <= Date.now()) sessions.delete(id);
    }
    if (sessions.size >= 150) return res.status(503).json({ message: '模擬工作階段已滿，請稍後再試。' });
    const id = randomUUID();
    const session = {
      expires: Date.now() + sessionLifetime,
      sensors: [newSensor('VOLTAGE', '電壓感測器'), newSensor('CURRENT', '電流感測器')],
    };
    sessions.set(id, session);
    res.status(201).json({ id, ...snapshot(session) });
  });
  router.use('/sessions/:id', (req, res, next) => {
    const session = sessions.get(req.params.id);
    if (!session || session.expires <= Date.now()) return res.status(404).json({ message: '模擬工作階段已結束，請重新開啟。' });
    res.locals.demoSession = session;
    next();
  });
  router.get('/sessions/:id', (_req, res) => res.json(snapshot(res.locals.demoSession)));
  router.post('/sessions/:id/sensors/:sensor/:action', (req, res) => {
    const session = res.locals.demoSession;
    const sensor = session.sensors.find(item => item.id === req.params.sensor);
    const action = req.params.action;
    if (!sensor || !Object.hasOwn(actions, action)) return res.status(404).json({ message: '找不到感測器或操作。' });
    const body = req.body ?? {};
    try {
      if (action === 'signal' && sensor.signals.has(body.eventId)) {
        requireState(sensor.signals.get(body.eventId) === body.level, '事件編號已用於不同燈號。');
        return res.json(snapshot(session));
      }
      requireState(body.revision === sensor.revision, '案件已更新，請確認最新版本後再操作。');
      actions[action](sensor, body);
      if (action === 'signal') {
        if (sensor.signals.size >= 500) sensor.signals.delete(sensor.signals.keys().next().value);
        sensor.signals.set(body.eventId, body.level);
      }
      sensor.revision++;
      updateOrders(sensor);
      return res.json(snapshot(session));
    } catch (error) {
      if (!error.status) throw error;
      return res.status(error.status).json({ message: error.message, ...snapshot(session) });
    }
  });
  return router;
}
