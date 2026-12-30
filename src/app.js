import {invalidateReport} from './operationsReport.js';
import 'dotenv/config';
import {createOperationsRouter} from './routes/operations.js';
import express from 'express';
import cors from 'cors';
import { isIP } from 'node:net';
import { ipKeyGenerator, rateLimit } from 'express-rate-limit';
import { authorizePlatform,accessRouter } from './routes/access.js';
import { authRouter } from './routes/auth.js';
import { requireSession } from './authSessions.js';
import { listToday } from './todayDispatch.js';
import { usersRouter } from './routes/users.js';
import { systemRouter } from './routes/system.js';
import { tasksRouter } from './routes/tasks.js';
import { repairsRouter } from './routes/repairs.js';
import { emergenciesRouter } from './routes/emergencies.js';
import { sensorsRouter } from './routes/sensors.js';
import { workTimingRouter } from './routes/workTiming.js';
import { createSensorDemoRouter } from './routes/sensorDemo.js';
import { beaconReceiver } from './routes/taipeiBeacon.js';
import { healthCheck, withDispatchTransaction } from './db.js';
import { createMaintenanceRouter } from './routes/maintenanceMaster.js';

// Only Render's public ingress sits behind Cloudflare. Do not trust arbitrary
// leftmost X-Forwarded-For entries or enable proxy trust on local servers.
function rateKey(req) {
  if (process.env.RENDER === 'true') {
    const edgeIp = req.get('cf-connecting-ip')?.trim();
    if (req.get('cf-ray') && isIP(edgeIp)) return ipKeyGenerator(edgeIp);
    const lastHop = req.get('x-forwarded-for')?.split(',').pop().trim();
    if (isIP(lastHop)) return ipKeyGenerator(lastHop);
  }
  return ipKeyGenerator(req.socket.remoteAddress);
}

function quota(windowMs, limit, options = {}) {
  return rateLimit({
    windowMs, limit, keyGenerator: rateKey,
    standardHeaders: 'draft-8', legacyHeaders: false, ...options,
  });
}

export function createApp() {
  const app = express();

  app.disable('x-powered-by');
  // Keep bursts from the notifier separate from App logins and polling.
  app.post('/api/beacon/taipei/:token',
    (_req,res,next)=>{res.once('finish',()=>{if(res.statusCode<400)invalidateReport();});next();},
    quota(60000, 240),
    express.json({ limit: '16kb' }), beaconReceiver(withDispatchTransaction));

  // The current complete maintenance dataset is about 1 MB with COBie details.
  app.use(express.json({ limit: '2mb' }));

  // 派工 APP（React Native / 網頁版）跨域呼叫用
  const allowed = (process.env.CORS_ORIGIN ?? '*').trim();
  app.use(
    cors({
      origin: allowed === '*' ? '*' : allowed.split(',').map((s) => s.trim()),
      exposedHeaders: ['ETag', 'RateLimit', 'RateLimit-Policy', 'Retry-After'],
    }),
  );

  // Only the equipment overview has an independent polling budget.
  const general = quota(15 * 60000, 3000);
  const sensorStatus = quota(60000, 120);
  app.use('/api', (req, res, next) => {
    if(!['GET','HEAD','OPTIONS'].includes(req.method)&&/^\/(web\/tasks|web\/repairs|web\/emergencies|emergencies|repairs|tasks|operations|work-times|sensors|sensor-demo|beacon)/.test(req.path)){
      res.once('finish',()=>{if(res.statusCode<400)invalidateReport();});
    }
    const statusRead = (req.method === 'GET' || req.method === 'HEAD') &&
      /^\/sensors\/[^/]+\/?$/i.test(req.path);
    return (statusRead ? sensorStatus : general)(req, res, next);
  });

  app.get('/api/health', async (_req, res, next) => {
    try {
      const result = await healthCheck();
      res.json({ status: 'ok', database: result,commit:process.env.RENDER_GIT_COMMIT||'local' });
    } catch (err) {
      next(err);
    }
  });

  // 技師名冊資料來源（只讀 public.users）與校時端點。
  // 前端會以伺服器時間判斷每日 09:00 的同步，因此排在登入／註冊用的嚴格限流之前，
  // 但仍受上方 /api 的整體限流保護。
  app.use('/api',authorizePlatform,accessRouter);
  app.use('/api/operations',createOperationsRouter());
  app.use('/api', systemRouter);
  app.use('/api/web/maintenance', createMaintenanceRouter());
  app.get('/api/today-dispatch/:kind',requireSession,listToday);
  app.use('/api', usersRouter);
  app.use('/api', tasksRouter);
  app.use('/api', repairsRouter);
  app.use('/api', emergenciesRouter);
  app.use('/api', sensorsRouter);
  app.use('/api', workTimingRouter);
  app.use('/api/sensor-demo', createSensorDemoRouter());

  app.use(
    '/api',
    quota(60000, 10, {
      skip: (req) => ['/health','/session/resume','/session/logout','/devices/bind'].includes(req.path),
    }),
  );

  app.use('/api', authRouter);

  // 404
  app.use((_req, res) => {
    res.status(404).json({ error: 'not_found', message: '找不到此端點' });
  });

  // 統一錯誤處理：對外只回通用訊息，細節留在伺服器日誌
  app.use((err, _req, res, _next) => {
    if (err?.status === 403) return res.status(403).json({message:err.message});
    if (err?.status === 409) return res.status(409).json({ error: 'task_conflict', message: err.message });
    if (err?.type === 'entity.too.large') return res.status(413).json({message:'檔案過大，請縮小照片或分批匯入表單。'});
    if (err?.type === 'entity.parse.failed') {
      return res.status(400).json({ error: 'invalid_json', message: '請求內容不是合法的 JSON' });
    }

    console.error('[api-error]', err);
    return res.status(500).json({ error: 'internal_error', message: '伺服器發生錯誤' });
  });

  return app;
}
