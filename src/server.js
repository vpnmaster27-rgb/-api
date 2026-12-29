import 'dotenv/config';
import { once } from 'node:events';
if(process.env.RENDER_GIT_COMMIT)await import('../scripts/check-release.mjs');

const { createApp } = await import('./app.js');
const { shutdown, healthCheck } = await import('./db.js');
const { startDailyTaskDispatch } = await import('./dailyTaskDispatch.js');
const { startRosterRotationWatch } = await import('./rosterRotationWatch.js');
const { startPushNotifications } = await import('./pushNotifications.js');
const { startTaskLogSync } = await import('./taskLogSync.js');

const PORT = Number.parseInt(process.env.PORT ?? '3000', 10);

try {
  await healthCheck();
  console.log('[dispatch-api] Supabase PostgreSQL 連線正常');
} catch (error) {
  console.error('[dispatch-api] 無法連線到 PostgreSQL', error?.message || error);
  process.exit(1);
}

const app = createApp();
// Each worker runs immediately. Only the process that owns the port may start them.
let server;
try {
  server = app.listen(PORT, '0.0.0.0');
  await once(server, 'listening');
} catch (error) {
  if (error.code === 'EADDRINUSE') {
    console.error(`[dispatch-api] 連接埠 ${PORT} 已被使用。若派工 API 已開啟，請保留原視窗，不必重複啟動。`);
  } else {
    console.error('[dispatch-api] 無法啟動服務', error.message);
  }
  await shutdown();
  process.exit(1);
}
console.log(`[dispatch-api] 已啟動，健康檢查 http://localhost:${server.address().port}/api/health`);

const stopDailyTaskDispatch = startDailyTaskDispatch();
const stopRosterRotationWatch = startRosterRotationWatch();
const stopPushNotifications = startPushNotifications();
const stopTaskLogSync = startTaskLogSync();

async function stop(signal) {
  console.log(`\n[dispatch-api] 收到 ${signal}，正在關閉…`);
  server.close(async () => {
    stopDailyTaskDispatch();
    stopRosterRotationWatch();
    stopPushNotifications();
    stopTaskLogSync();
    await shutdown();
    process.exit(0);
  });
  // 避免連線卡住無法結束
  setTimeout(() => process.exit(1), 5000).unref();
}

process.on('SIGINT', () => void stop('SIGINT'));
process.on('SIGTERM', () => void stop('SIGTERM'));
