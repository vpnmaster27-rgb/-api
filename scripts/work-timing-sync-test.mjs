import 'dotenv/config';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomBytes, createHash } from 'node:crypto';
import pg from 'pg';
import { createApp } from '../src/app.js';

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
const token = randomBytes(32).toString('base64url');
const tokenHash = createHash('sha256').update(token).digest('hex');
const OWNER_ACCOUNT = 112021; // 陳德銘
const HISTORICAL_TASK = 'auto-2026-2026-12-01-1qsfteu'; // 自動轉交主管：陳德銘 → 顧元翔（軌跡有他）
const FOREIGN_TASK = 'auto-2026-2026-11-30-grond6';     // 林玟憲的，軌跡沒有陳德銘
const LOCAL_TASK = 'repair-1799999999999';              // 本機叫修，work_orders 沒有這筆
const ids = ['e2e-historical', 'e2e-foreign', 'e2e-local'];
const logDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tasklog-e2e-'));
process.env.TASK_LOG_DIR = logDir;
let server;

const record = (id, taskId, extra = {}) => ({ id, taskId, title: 'E2E 測試', account: OWNER_ACCOUNT, revision: 1, status: 'done', startedAt: 1796000000000, completedAt: 1796000600000, ...extra });

try {
  const user = (await pool.query('SELECT id, account, username FROM public.users WHERE account=$1', [OWNER_ACCOUNT])).rows[0];
  console.log('測試帳號:', user);
  await pool.query('INSERT INTO public.app_sessions(token_hash,user_id,last_active_at) VALUES($1,$2,NOW())', [tokenHash, user.id]);

  const app = createApp();
  await new Promise((resolve) => { server = app.listen(3999, resolve); });
  console.log('本機 API 已啟動 (僅路由，未啟動每日派送)');

  const post = async (records) => {
    const response = await fetch('http://127.0.0.1:3999/api/work-times/sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ records }),
    });
    return { status: response.status, body: await response.json().catch(() => null) };
  };

  // 1) 混合批次：一筆別人的（應被隔離）＋一筆本機叫修（應寫入）
  const mixed = await post([record('e2e-foreign', FOREIGN_TASK), record('e2e-local', LOCAL_TASK)]);
  console.log('\n[1] 混合批次 status =', mixed.status);
  console.log('    acknowledgements =', JSON.stringify(mixed.body.acknowledgements));
  console.log('    rejections        =', JSON.stringify(mixed.body.rejections));

  // 2) 歷史紀錄：已改派但軌跡看得到他 → 應接受但標記 historical，且不改工單
  const before = (await pool.query('SELECT maintenance_payload AS payload FROM public.mechanical_work_orders WHERE maintenance_id=$1', [HISTORICAL_TASK])).rows[0]?.payload;
  const historical = await post([record('e2e-historical', HISTORICAL_TASK)]);
  console.log('\n[2] 歷史補傳 status =', historical.status, JSON.stringify(historical.body));
  const after = (await pool.query('SELECT maintenance_payload AS payload FROM public.mechanical_work_orders WHERE maintenance_id=$1', [HISTORICAL_TASK])).rows[0]?.payload;
  console.log('    工單 payload 未被改寫 =', before === after);

  // 3) 重送同一筆：應幂等 ack，且不會重複寫入 log
  const repeat = await post([record('e2e-local', LOCAL_TASK)]);
  console.log('\n[3] 重複送出 status =', repeat.status, 'rejections =', JSON.stringify(repeat.body.rejections));

  const rows = (await pool.query('SELECT id, task_id, account, status FROM public.task_work_times WHERE id = ANY($1)', [ids])).rows;
  console.log('\n落地的時間紀錄:', JSON.stringify(rows, null, 0));

  // 3.5) Web/App 直接用 PUT 回報完成：upsertTask 也要寫 log（僅建暫存工單，結束後刪除）
  const putTask = {
    id: 'log-e2e-temp', title: 'E2E 網頁完成', propertyName: '內湖科技園區 A 棟',
    status: 'done', mobileStatus: 'done', completedAt: 1796001000000, startedAt: 1796000000000,
    technicianName: '陳德銘', assignedTo: '陳德銘', assignedToId: 112021, assignedAccount: 112021,
  };
  const put = await fetch('http://127.0.0.1:3999/api/tasks/log-e2e-temp', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(putTask),
  });
  const putBody = await put.json().catch(() => null);
  console.log('\n[3.5] PUT 完成 status =', put.status, 'saved status =', putBody?.task?.status);
  // 再送一次同樣內容：不得重複寫 log
  await fetch('http://127.0.0.1:3999/api/tasks/log-e2e-temp', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(putTask) });

  // 4) 任務 log：等 fire-and-forget 的寫檔完成後檢查
  await new Promise((resolve) => setTimeout(resolve, 800));
  const walk = (dir, base = dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? walk(full, base) : [path.relative(base, full)];
  });
  const files = walk(logDir);
  console.log('\n[4] log 檔案:', JSON.stringify(files, null, 0));
  for (const relative of files) {
    console.log(`--- ${relative} ---`);
    console.log(fs.readFileSync(path.join(logDir, relative), 'utf8').trimEnd());
  }
} catch (error) {
  console.error('E2E_FAILED:', error?.stack || error);
  process.exitCode = 1;
} finally {
  if (server) await new Promise((resolve) => server.close(resolve));
  await pool.query('DELETE FROM public.task_work_times WHERE id = ANY($1)', [ids]).catch(() => {});
  await pool.query('DELETE FROM public.mechanical_work_orders WHERE maintenance_id = $1', ['log-e2e-temp']).catch(() => {});
  await pool.query('DELETE FROM public.app_sessions WHERE token_hash=$1', [tokenHash]).catch(() => {});
  const left = (await pool.query('SELECT COUNT(*)::int AS n FROM public.task_work_times WHERE id = ANY($1)', [ids]).catch(() => ({ rows: [{ n: -1 }] }))).rows[0].n;
  console.log('\n清理後剩餘測試列 =', left);
  fs.rmSync(logDir, { recursive: true, force: true });
  await pool.end().catch(() => {});
}
