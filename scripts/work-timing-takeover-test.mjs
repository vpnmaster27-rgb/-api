import 'dotenv/config';
import { randomBytes, createHash } from 'node:crypto';
import pg from 'pg';
import { createApp } from '../src/app.js';

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
const app = createApp();
let server;
const sessions = [];
const TERM = 'takeover-e2e';
const TASK_A = `${TERM}-task-a`; // 指派給林冠伸，由主管接手
const TASK_B = `${TERM}-task-b`; // 指派給林冠伸，由非主管帳號嘗試
const RECORDS = [`${TERM}-r1`, `${TERM}-r2`];

async function issue(account) {
  const token = randomBytes(32).toString('base64url');
  const hash = createHash('sha256').update(token).digest('hex');
  const user = (await pool.query('SELECT id, account, username, supervisor FROM public.users WHERE account=$1', [account])).rows[0];
  if (!user) throw new Error(`找不到帳號 ${account}`);
  await pool.query('INSERT INTO public.app_sessions(token_hash,user_id,last_active_at) VALUES($1,$2,NOW())', [hash, user.id]);
  sessions.push(hash);
  return { token, user };
}

const sync = async (token, record) => {
  const response = await fetch('http://127.0.0.1:3999/api/work-times/sync', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ records: [record] }),
  });
  return { status: response.status, body: await response.json().catch(() => null) };
};

const record = (id, taskId, account) => ({ id, taskId, title: '水電度數紀錄表', account, revision: 1, status: 'waiting_upload', startedAt: Date.now(), completedAt: null });

const seedTask = (id) => pool.query('INSERT INTO public.mechanical_work_orders(maintenance_id,maintenance_payload,maintenance_updated_at) VALUES ($1,$2,$3)', [id, JSON.stringify({
  id, title: '水電度數紀錄表', propertyName: '摩天大樓', status: 'pending', mobileStatus: 'todo',
  assignedTo: '林冠伸', assignedToId: 113046, technicianName: '林冠伸', technicianId: 2,
  mobileDispatchDate: '2026-11-24', startAt: 1795482000000, dueAt: Date.parse('2026-12-01T15:59:59Z'),
  timeline: [{ time: Date.parse('2026-11-25T07:27:42Z'), text: '依115年草案重新建立，分派給 林冠伸' }],
}), Date.now()]);

try {
  await seedTask(TASK_A);
  await seedTask(TASK_B);
  await new Promise((resolve) => { server = app.listen(3999, resolve); });

  const supervisor = await issue(115070); // 顧元翔（主管）
  const staff = await issue(113046);      // 林冠伸（非主管），但兩張都不是他的任務? 是他是負責人
  const otherStaff = await issue(101057); // 賴界岑（非主管，兩張都不是他的）

  const a = await sync(supervisor.token, record(RECORDS[0], TASK_A, 115070));
  console.log('[A] 主管接取別人的任務 →', a.status, JSON.stringify(a.body));
  const afterA = JSON.parse((await pool.query('SELECT maintenance_payload AS payload FROM public.mechanical_work_orders WHERE maintenance_id=$1', [TASK_A])).rows[0].payload);
  console.log('    任務改派給:', afterA.assignedTo, `(${afterA.assignedToId})`, '| 原負責人:', afterA.transferredFrom, '| 來源:', afterA.assignmentSource);
  console.log('    狀態:', afterA.status, '/', afterA.mobileStatus, '| acceptedAt 有值:', Boolean(afterA.acceptedAt));
  console.log('    軌跡:', (afterA.timeline || []).map((e) => e.text).join(' ｜ '));

  const b = await sync(otherStaff.token, record(RECORDS[1], TASK_B, 101057));
  console.log('\n[B] 非主管接取別人的任務 →', b.status, JSON.stringify(b.body));
  const afterB = JSON.parse((await pool.query('SELECT maintenance_payload AS payload FROM public.mechanical_work_orders WHERE maintenance_id=$1', [TASK_B])).rows[0].payload);
  console.log('    任務是否被動過:', JSON.stringify({ assignedTo: afterB.assignedTo, assignedAccount: afterB.assignedAccount, status: afterB.status }));

  const stored = (await pool.query('SELECT id, task_id, account, status FROM public.task_work_times WHERE id = ANY($1)', [RECORDS])).rows;
  console.log('\n工時記錄落地:', JSON.stringify(stored));
} catch (error) {
  console.error('FAILED:', error?.stack || error);
  process.exitCode = 1;
} finally {
  if (server) await new Promise((r) => server.close(r));
  await pool.query('DELETE FROM public.task_work_times WHERE id = ANY($1)', [RECORDS]).catch(() => {});
  await pool.query('DELETE FROM public.mechanical_work_orders WHERE maintenance_id = ANY($1)', [[TASK_A, TASK_B]]).catch(() => {});
  for (const hash of sessions) await pool.query('DELETE FROM public.app_sessions WHERE token_hash=$1', [hash]).catch(() => {});
  const left = (await pool.query('SELECT COUNT(*)::int AS n FROM public.mechanical_work_orders WHERE maintenance_id = ANY($1)', [[TASK_A, TASK_B]]).catch(() => ({ rows: [{ n: -1 }] }))).rows[0].n;
  console.log('\n清理後剩餘測試工單 =', left);
  await pool.end().catch(() => {});
}
