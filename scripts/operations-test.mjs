// PGlite runs in memory. No connection to the configured PostgreSQL service.
import assert from 'node:assert/strict';
import { readFile, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
const require = createRequire(
  process.env.OPS_QA_ROOT ? path.join(process.env.OPS_QA_ROOT, 'test.js') : import.meta.url
);
const { PGlite } = require('@electric-sql/pglite');
const db = new PGlite();
process.env.DATABASE_URL = 'postgres://localhost:1/isolated';
process.env.TASK_LOG_DIR = await mkdtemp(path.join(tmpdir(), 'dispatch-test-'));
const { pool } = await import('../src/db.js');
const query = async (sql, values = []) => db.query(sql, values);
pool.query = query;
pool.connect = async () => ({ query, release() {} });
await db.exec(
  'CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role; CREATE TABLE emergency_tasks(id uuid PRIMARY KEY,payload jsonb,status text,revision int,updated_at bigint); CREATE TABLE app_sessions(token_hash text,user_id bigint,last_active_at timestamptz,created_at timestamptz default now())'
);
for (const file of [
  'schema',
  'asset-master',
  'repair-tasks',
  'work-timing',
  'read-cache',
  'operations',
  'operations',
])
  await db.exec(await readFile(new URL('../sql/' + file + '.sql', import.meta.url), 'utf8'));
await db.exec(
  "ALTER TABLE users ADD COLUMN role text; INSERT INTO users(account,username,password,supervisor) VALUES(101,'主任','test',true),(102,'人員','test',false),(103,'主管','test',true); UPDATE users SET role='管理員' WHERE account=101"
);
const { createApp } = await import('../src/app.js');
const server = createApp().listen(0, '127.0.0.1');
await new Promise((resolve) => server.once('listening', resolve));
const base = 'http://127.0.0.1:' + server.address().port;
let token;
async function call(p, body, status = 200) {
  const res = await fetch(base + '/api/' + p, {
    method: body ? 'POST' : 'GET',
    body: body ? JSON.stringify(body) : undefined,
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
  });
  const data = await res.json();
  assert.equal(res.status, status, p + ' ' + JSON.stringify(data).slice(0, 160));
  return data;
}
try {
  const ops = (p, ...args) => call('operations/' + p, ...args);
  token = (await call('login', { account: 101, password: 'test' })).token;
  for (const name of ['大樓甲', '大樓乙']) await ops('master/facilities', { external_code: name, name });
  const [site, other] = (await ops('master')).facilities;
  const facility_id = site.id;
  await ops('master/floors', { facility_id, name: '5F' });
  const floor_id = (await ops('master')).floors[0].id;
  await ops('master/spaces', { facility_id, floor_id, name: '機房' });
  const spaceId = (await ops('directory')).spaces[0].id;
  const posting = { account: 101, facility_id, kind: '主要', starts: '2026-01-01' };
  await ops('master/postings', posting);
  await ops('master/postings', { ...posting, facility_id: other.id }, 409);
  await ops('master/postings', { ...posting, facility_id: other.id, kind: '支援' });
  const [assignment] = (await ops('master')).postings.filter((x) => x.kind === '支援');
  await ops('master/postings', { ...assignment, ends: '2026-06-01' });
  await ops('master/postings', { ...assignment, ends: '2026-12-20' }, 409);
  const link = { entity: '建物', local_id: site.id, origin: '範例', external_id: 'B123' };
  await ops('master/links', link);
  await ops('master/links', { ...link, local_id: other.id }, 409);
  for (const version of ['1', '2'])
    await ops('master/sops', { facility_id, code: 'S1', version, title: '流程', url: 'https://example.org/file' });
  assert.equal((await ops('directory')).sops.length, 1);
  const {
    rows: [asset],
  } = await db.query(
    `WITH cat AS (
    INSERT INTO asset_categories(facility_id,name,source_data,import_id) SELECT facility_id,'類別','{}',import_id FROM asset_spaces WHERE id=$1 RETURNING *)
    INSERT INTO assets(facility_id,source_key,name,space_id,category_id,source_row,source_data,import_id)
    SELECT facility_id,'demo','空調',$1,id,1,'{}',import_id FROM cat RETURNING id`,
    [spaceId]
  );
  const id = 'repair-' + randomUUID();
  const task = {
    id,
    source: 'android',
    title: '漏水',
    category: '機電類',
    item: '其他',
    description: 'test',
    date: '2026/01/01',
    assignedToId: 101,
    assetId: asset.id,
    facilityId: site.id,
    floorId: floor_id,
    spaceId,
    operationAt: Date.now() - 60000,
  };
  await call('repairs', { ...task, facilityId: other.id }, 409);
  const saved = await call('repairs', task, 201);
  assert.equal(saved.task.spaceName, '機房');
  assert.equal(saved.task.applicableSops[0].version, '2');
  const status = 'repairs/' + id + '/status';
  const accept = {
    status: 'waiting_upload',
    revision: 1,
    opId: randomUUID(),
    operationAt: task.operationAt + 2000,
  };
  const accepted = (await call(status, accept)).task;
  assert.equal(accepted.acceptedAt, accept.operationAt);
  await call(status, accept);
  await call(status, { ...accept, opId: randomUUID() }, 409);
  await call(status, { status: 'arrived', revision: 2 }, 400);
  await call(status, { status: 'parts', revision: 2, operationAt: task.operationAt + 5000 });
  await call(status, { status: 'waiting_upload', revision: 3, operationAt: task.operationAt + 15000 });
  const completed = (await call(status, { status: 'done', revision: 4, operationAt: task.operationAt + 20000 })).task;
  assert.equal(completed.acceptedAt, accept.operationAt);
  assert.equal(completed.pausedMs, 10000);
  const jpeg = await sharp({ create: { width: 32, height: 32, channels: 3, background: 'red' } })
    .jpeg()
    .toBuffer();
  const body = { stage: '完工', photo: 'data:image/jpeg;base64,' + jpeg.toString('base64'), id: randomUUID() };
  await ops('files/' + id, body);
  await ops('files/' + id, body);
  const history = await ops('history/repair/' + id);
  assert.equal(history.files.length, 1);
  assert.match((await ops('file/' + body.id + '?preview=1')).uri, /^data:image/);
  assert.deepEqual(
    history.events.map((e) => e.action),
    ['建單', '接單', '暫停', '恢復', '完工', '完工照片']
  );
  const legacy = {
    ...task,
    source: undefined,
    id: 'repair-old',
    facilityId: null,
    floorId: null,
    spaceId: null,
    assetId: null,
  };
  await call('repairs', legacy, 201);
  await db.exec(
    `INSERT INTO work_orders VALUES('w1','{"title":"維護","status":"done"}',1); INSERT INTO emergency_tasks(id,payload) VALUES(gen_random_uuid(),'{"title":"警報","id":"partner-1","source":"partner","severity":"RED","status":"todo","assignedToId":101}')`
  );
  const report = await ops('report');
  const repaired = report.rows.find((r) => r.id === id);
  assert.equal(repaired.acceptedAt, accept.operationAt);
  assert.equal(repaired.elapsed, 8000);
  assert.equal(report.summary.hours, 8000 / 3600000);
  for (const path of ['emergencies', 'web/emergencies']) {
    const partner = (await call(path)).tasks.find((t) => t.id === 'partner-1');
    assert.ok(partner && !partner.severity && !partner.sensorLevel && !partner.sensorTest);
  }
  assert.equal(report.rows.length, 4);
  const manual = { ...task, title: '緊急通報', id: randomUUID(), severity: 'RED', sensorTest: true };
  const emergency = (await call('emergencies/manual', manual, 201)).task;
  assert.equal(emergency.source, 'manual');
  assert.ok(!emergency.severity && !emergency.sensorTest);
  assert.equal((await call('emergencies/manual', manual, 201)).task.id, emergency.id);
  assert.equal((await call('emergencies')).tasks.filter((t) => t.source === 'manual').length, 1);
  assert.equal((await call('web/emergencies')).tasks.filter((t) => t.source === 'manual').length, 0);
  await call('emergencies/' + emergency.id + '/status', { revision: 1, status: 'waiting_upload' });
  await call('emergencies/' + emergency.id + '/status', { revision: 2, status: 'done' });
  assert.equal((await ops('history/manual/' + manual.id)).events.length, 3);
  assert.equal((await ops('report?kind=manual')).summary.completed, 1);
  assert.equal((await ops('asset/' + asset.id)).length, 2);
  assert.equal((await ops('report?asset=' + asset.id)).rows.length, 2);
  for (const sensorLevel of ['RED', 'FLASHING_RED', 'YELLOW']) {
    await db.query('INSERT INTO emergency_tasks(id,payload) VALUES(gen_random_uuid(),$1)', [
      JSON.stringify({
        sensorLevel,
        sensorTest: true,
        sensorVisible: sensorLevel === 'RED',
        sensorId: '1',
        sensorCase: {
          phase: 'review',
          history: [
            { type: 'signal', cycle: 1, at: 1000, to: 'YELLOW' },
            { type: 'assign', cycle: 1, at: 1100 },
            { type: 'claim', cycle: 1, at: 1200 },
            { type: 'submit', cycle: 1, at: 1600 },
            { type: 'reject', cycle: 1, at: 2000, note: '需補照片' },
            { type: 'submit', cycle: 1, at: 2200 },
            { type: 'ignored', cycle: 1, at: 2300, to: 'YELLOW' },
            { type: 'signal', cycle: 1, at: 2500, from: 'YELLOW', to: 'RED' },
            { type: 'submit', cycle: 1, at: 2700 },
            { type: 'clear', cycle: 1, at: 3000 },
            { type: 'signal', cycle: 2, at: 4000 },
          ],
        },
      }),
    ]);
  }
  const closedAt=Date.now()-1000;
  await db.query('INSERT INTO emergency_tasks(id,payload) VALUES(gen_random_uuid(),$1)',[
    JSON.stringify({sensorLevel:'YELLOW',sensorTest:true,sensorVisible:false,sensorId:'closed',
      equipmentId:'TPE-STATION',sensorCase:{phase:'done',history:[
        {type:'signal',cycle:1,from:null,to:'RED',at:closedAt-2000},
        {type:'claim',cycle:1,account:101,at:closedAt-1000},
        {type:'maintenance_closed',cycle:1,level:'MAINTENANCE',at:closedAt,occurredAt:closedAt-50}
      ]}})
  ]);
  const personal=await call('emergencies/sensor-completions');
  assert.equal(personal.sensors.length,1);
  assert.equal(personal.sensors[0].history.at(-1).type,'maintenance_closed');
  const web=await call('web/emergencies');
  assert.equal(web.completedSensorTasks[0].maintenanceAt,closedAt-50);
  assert.equal(web.completedSensorTasks[0].approvedAt,null);
  const alarms = (await ops('report?kind=emergency')).rows.filter((r) => r.cycle);
  assert.equal(alarms.length, 3);
  const maintenance=alarms.find(a=>a.title.includes('closed'));
  assert.equal(maintenance.elapsed,1000);
  assert.equal(maintenance.done,true);
  assert.deepEqual((await ops('report?kind=beacon')).rows, alarms);
  assert.deepEqual((await ops('report?kind=partner')).rows.map((r) => r.title), ['警報']);
  assert.deepEqual((await call('web/emergencies')).sensorTasks.map((t) => t.level), ['RED']);
  assert.equal(alarms.find((a) => a.acceptedAt===1200).alarmDuration, 2000);
  assert.equal(alarms.find((a) => a.at===3000).acceptedAt, 1200);
  assert.equal(alarms.find((a) => a.at===3000).elapsed, 800);
  assert.equal(alarms.find((a) => !a.done).acceptedAt, null);
  const events = (await ops('history/emergency/' + alarms.find(a=>a.at===3000).id + '?cycle=1')).events;
  assert.equal(events.find(e=>e.action==='reject').detail.reason, '需補照片');
  token = (await call('login', { account: 103, password: 'test' })).token;
  assert.equal((await ops('master')).editable, false);
  assert.equal((await ops('report?kind=manual')).rows.length, 1);
  await ops('history/repair/' + id);
  for (const section of ['postings', 'facilities', 'floors', 'spaces', 'links', 'sops'])
    await ops('master/' + section, {}, 403);
  token = (await call('login', { account: 102, password: 'test' })).token;
  await ops('report', undefined, 403);
  await ops('file/' + body.id, undefined, 403);
  await db.exec('UPDATE users SET supervisor=false WHERE account=101');
  const admin = await call('login', { account: 101, password: 'test' });
  token = admin.token;
  assert.ok(admin.isAdmin && !admin.supervisor && (await ops('master')).editable);
  console.log('Operations integration passed');
  if (process.env.OPS_UI_TEST) await (await import(process.env.OPS_UI_TEST)).test(base, require);
} finally {
  server.close();
  await db.close();
  await pool.end();
}
