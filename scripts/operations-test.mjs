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
  'CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role; CREATE TABLE app_sessions(token_hash text,user_id bigint,last_active_at timestamptz,created_at timestamptz default now())'
);
for (const file of [
  'schema',
  'asset-master',
  'repair-tasks',
  'work-timing',
  'staff-schedules',
  'maintenance-master',
  'routine-forms',
  'routine-forms',
  'read-cache',
  'operations',
  'operations',
])
  await db.exec(await readFile(new URL('../sql/' + file + '.sql', import.meta.url), 'utf8'));
await db.exec(
  "ALTER TABLE mechanical_work_orders DISABLE TRIGGER initialize_emergency_dispatch; ALTER TABLE users ADD COLUMN role text, ADD COLUMN is_present boolean DEFAULT true, ADD COLUMN must_change_password boolean DEFAULT false; INSERT INTO users(account,username,password,supervisor) VALUES(101,'主任','test',true),(102,'人員','test',false),(103,'主管','test',true); UPDATE users SET role='管理員' WHERE account=101"
);
await db.exec('CREATE SCHEMA IF NOT EXISTS dispatch_private');
await db.exec(await readFile(new URL('../sql/group-permissions.sql',import.meta.url),'utf8'));
await db.exec(`INSERT INTO dispatch_private.group_permissions(group_label,sort_order,can_app,can_web)
  VALUES('總管理員',1,true,true),('主任',2,true,true),('機電工程師',3,true,false);
  UPDATE users SET group_label=CASE account WHEN 101 THEN '總管理員' WHEN 103 THEN '主任' ELSE '機電工程師' END`);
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
  await db.exec("INSERT INTO asset_facilities(id,name,external_code) VALUES('p7','摩天大樓','p7')");
  assert.equal((await call('users/app')).users.length,3);
  await db.exec("DELETE FROM asset_facilities WHERE id='p7'");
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
    `INSERT INTO mechanical_work_orders(maintenance_id,maintenance_payload,maintenance_updated_at) VALUES('w1','{"title":"維護","status":"done"}',1); INSERT INTO mechanical_work_orders(emergency_id,external_event_id,category,location,severity,occurred_at,revision,updated_at,payload) VALUES(gen_random_uuid(),gen_random_uuid()::text,$$test$$,$$test$$,$$RED$$,now(),1,1,'{"title":"警報","id":"partner-1","source":"partner","severity":"RED","status":"todo","assignedToId":101}')`
  );
  await query("UPDATE mechanical_work_orders SET payload=jsonb_set(payload,'{createdAt}',to_jsonb($1::bigint)) WHERE payload->>'id'='partner-1'",[Date.now()]);
  const report = await ops('report');
  const repaired = report.rows.find((r) => r.id === id);
  assert.equal(repaired.acceptedAt, accept.operationAt);
  assert.equal(repaired.elapsed, 8000);
  assert.equal(report.summary.hours, 8000 / 3600000);
  for (const path of ['emergencies', 'web/emergencies']) {
    const partner = (await call(path)).tasks.find((t) => t.id === 'partner-1');
    assert.ok(partner && !partner.severity && !partner.sensorLevel && !partner.sensorTest);
  }
  assert.equal(report.rows.length, 3); // undated orders are outside the month
  assert.match(report.month,/^\d{4}-\d{2}$/);
  await ops('report?month=2026-13',undefined,400);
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
    await db.query('INSERT INTO mechanical_work_orders(emergency_id,external_event_id,category,location,severity,occurred_at,revision,updated_at,payload) VALUES(gen_random_uuid(),gen_random_uuid()::text,$$test$$,$$test$$,$$RED$$,now(),1,1,$1)', [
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
  await db.query('INSERT INTO mechanical_work_orders(emergency_id,external_event_id,category,location,severity,occurred_at,revision,updated_at,payload) VALUES(gen_random_uuid(),gen_random_uuid()::text,$$test$$,$$test$$,$$RED$$,now(),1,1,$1)',[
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
  (await import('../src/operationsReport.js')).invalidateReport(); // direct fixture inserts bypass Express
  const thisMonth=(await ops('report?kind=emergency')).rows.filter(r=>r.cycle);
  const oldMonth=(await ops('report?kind=emergency&month=1970-01')).rows.filter(r=>r.cycle);
  assert.equal(thisMonth.length,1);assert.equal(oldMonth.length,2);
  const alarms=[...thisMonth,...oldMonth];
  assert.equal(alarms.length, 3);
  const maintenance=alarms.find(a=>a.title.includes('closed'));
  assert.equal(maintenance.elapsed,1000);
  assert.equal(maintenance.done,true);
  assert.deepEqual((await ops('report?kind=beacon')).rows, thisMonth);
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

  const webBody={id:'repair-web-'+randomUUID(),facilityId:facility_id,category:'機電類',title:'Web 叫修',item:'插座',description:'測試',assignedToId:102,date:'2026/12/29'};
  for(let i=0;i<2;i++)assert.equal((await call('web/repairs',webBody,201)).task.id,webBody.id);
  assert.equal((await call('web/repairs')).tasks.filter(x=>x.id===webBody.id).length,1);
  assert.equal((await call('repairs')).tasks.some(x=>x.id===webBody.id),false);
  const adminToken=token;
  token=(await call('login',{account:102,password:'test'})).token;
  const repair=(await call('repairs')).tasks.find(x=>x.id===webBody.id);
  assert.equal(repair.source,'web');
  await call('repairs/'+repair.id+'/status',{revision:1,status:'waiting_upload'});
  await call('repairs/'+repair.id+'/status',{revision:2,status:'done'});
  token=adminToken;
  assert.equal((await ops('report?kind=repair')).rows.filter(x=>x.id===repair.id&&x.done).length,1);
  assert.equal((await call('web/repairs')).tasks.find(x=>x.id===repair.id).status,'done');
  assert.equal((await query('select count(*)::int n from mechanical_work_orders where maintenance_id=$1',[repair.id])).rows[0].n,0);
  {
  await ops('master/postings',{...posting,account:102});
  await ops('master/postings',{...posting,account:103,facility_id:other.id});
  token=(await call('login',{account:102,password:'test'})).token;
  assert.deepEqual((await call('users/app')).users.map(p=>p.account),[101,102]);
  assert.equal((await fetch(base+'/api/tasks/app')).status,401);
  const order={id:'qa-order',title:'保養項目',propertyId:facility_id,cycle:'月',assignedAccount:102,assignedToId:102,
    technicianId:2,assignedTo:'人員',status:'progress',mobileStatus:'todo',mobileDispatchDate:'2026-01-01',startAt:Date.now(),lastModifiedAt:100};
  for(const o of [order,{...order,id:'not-mine',assignedAccount:103,assignedToId:103,assignedTo:'主管',propertyId:other.id}])
    await query('INSERT INTO mechanical_work_orders(maintenance_id,maintenance_payload,maintenance_updated_at) VALUES($1,$2,1)',[o.id,JSON.stringify(o)]);
  assert.deepEqual((await call('tasks/app')).tasks.map(x=>x.id),[order.id]);
  const record={id:randomUUID(),taskId:order.id,account:102,startedAt:Date.now(),completedAt:null,status:'waiting_upload',revision:1,baseVersion:100,clientModifiedAt:1};
  const accepted=await call('work-times/sync',{records:[record]});
  assert.deepEqual(accepted.rejections,[]);
  const version=accepted.acknowledgements[0].lastModifiedAt;
  assert.ok(version>100);
  const stale=await fetch(base+'/api/web/tasks/'+order.id,{method:'PUT',headers:{'Content-Type':'application/json',Authorization:'Bearer '+adminToken},
    body:JSON.stringify({...order,baseVersion:100,clientModifiedAt:Date.now()+100000000})});
  assert.equal(stale.status,409);
  const transfer='tasks/'+order.id+'/transfer';
  await call(transfer,{account:103,baseVersion:version},403);
  const moved=(await call(transfer,{account:101,baseVersion:version})).task;
  assert.equal(moved.mobileStatus,'todo');
  assert.equal(moved.timingId,null);
  assert.equal((await query('SELECT status FROM task_work_times WHERE id=$1',[record.id])).rows[0].status,'transferred');
  assert.equal((await call('tasks/app')).tasks.length,0);
  await call(transfer,{account:102,baseVersion:moved.lastModifiedAt},403);
  token=adminToken;
  assert.equal((await call('tasks/app')).tasks[0].assignedAccount,101);
  const tid=randomUUID();
  await query("INSERT INTO routine_templates(id,facility_id,name,cycle,people,manual_minutes) VALUES($1,$2,$3,'月',1,30)",[tid,facility_id,order.title]);
  await query("INSERT INTO routine_forms VALUES($1,'v1',$2)",[tid,JSON.stringify([{id:'q1',method:'文字'}])]);
  const fill=async(version,value)=>{
    const sent=await fetch(base+'/api/tasks/'+order.id+'/form',{method:'PUT',headers:{'Content-Type':'application/vnd.dispatch.form+json',Authorization:'Bearer '+token},
      body:JSON.stringify({version,answers:{q1:value}})});
    assert.equal(sent.status,200,await sent.text());
  };
  await fill('v1','初次');await fill('v1','修改');await fill('v1','修改');
  const template=(await call('web/maintenance/routines')).find(t=>t.id===tid);
  const renamed=await fetch(base+'/api/web/maintenance/routines/'+tid,{method:'PATCH',headers:{'Content-Type':'application/json',Authorization:'Bearer '+adminToken},
    body:JSON.stringify({...template,name:'保養改名',formVersion:'v1'})});
  assert.equal(renamed.status,200,await renamed.text());
  assert.equal((await call('tasks/app')).tasks[0].routineForm.version,'v1');
  await query("UPDATE routine_forms SET version='v2' WHERE template_id=$1",[tid]);
  await fill('v2','新版');
  const timeline=(await call('tasks/app')).tasks[0].timeline;
  assert.deepEqual(timeline.slice(-3).map(e=>e.text.split('：').pop()),['首次填答','重新填答','補作答']);
  const changes=await ops('history/maintenance/'+order.id);
  assert.deepEqual(changes.events.filter(e=>e.action.endsWith('答')).map(e=>e.action),['首次填答','重新填答','補作答']);
  const first=await fetch(base+'/api/web/tasks/'+order.id,{method:'PUT',headers:{'Content-Type':'application/json',Authorization:'Bearer '+adminToken},
    body:JSON.stringify({...moved,baseVersion:moved.lastModifiedAt,notes:'先送達',clientModifiedAt:1})});
  assert.equal(first.status,200);
  const newer=(await first.json()).task;
  const late={...record,id:randomUUID(),account:101,baseVersion:moved.lastModifiedAt,clientModifiedAt:Date.now()+86400000};
  const failed=await call('work-times/sync',{records:[late]});
  assert.equal(failed.rejections[0].status,409);
  const retry={...late,baseVersion:newer.lastModifiedAt};
  const ok=await call('work-times/sync',{records:[retry]});
  assert.equal(ok.rejections.length,0);
  const done={...retry,baseVersion:ok.acknowledgements[0].lastModifiedAt,status:'done',revision:2,completedAt:Date.now()};
  assert.equal((await call('work-times/sync',{records:[done]})).rejections.length,0);
  const finished=(await call('tasks/app')).tasks.find(x=>x.id===order.id);
  assert.equal(finished.status,'done');
  assert.equal(finished.timeline.filter(x=>x.formVersion).length,3);
  await call(transfer,{account:102,baseVersion:finished.lastModifiedAt},409);
  const batch={...order,id:'batch1',title:'排程批次',mobileDispatchDate:undefined};
  const saved=await call('tasks/sync',{tasks:[batch]});
  assert.equal(saved.saved,1);
  const updated=await call('tasks/sync',{tasks:[{...batch,title:'新版'}],baseVersions:saved.versions});
  assert.equal(updated.saved,1);
  const conflict=await call('tasks/sync',{deletedIds:[batch.id],baseVersions:saved.versions});
  assert.equal(conflict.deleted,0);
  assert.equal(conflict.conflicts.length,1);
  assert.equal((await call('tasks/sync',{deletedIds:[batch.id],baseVersions:updated.versions})).deleted,1);
  const {importForms}=await import('../src/routineForms.js');
  const {listRoutines}=await import('../src/routes/maintenanceMaster.js');
  const conn={query:async(sql,args)=>(await query(sql,args)).rows};
  const space=(await ops('directory')).spaces.find(s=>s.id===spaceId);
  const another=randomUUID();
  await query("INSERT INTO routine_templates(id,facility_id,name,cycle,people,manual_minutes) VALUES($1,$2,'其他工項','月',1,30)",[another,facility_id]);
  const input=names=>({errors:[],rows:names.map(([name,label])=>({at:2,fields:[name,'空間',space.name,label,'文字','','']}))});
  const importBatch=async parsed=>{
    const plan=await importForms(conn,facility_id,parsed,listRoutines);
    return importForms(conn,facility_id,parsed,listRoutines,plan.token);
  };
  await assert.rejects(importBatch(input([['還沒建立','測試']])),/未匯入/);
  assert.equal((await importBatch(input([['保養改名','題目一'],['其他工項','原題']]))).count,2);
  assert.equal((await importBatch(input([['保養改名','改成新題目']]))).count,1);
  const imported=(await query('SELECT * FROM routine_forms')).rows;
  assert.equal(imported.length,2);
  assert.equal(imported.find(f=>f.template_id===tid).questions[0].label,'改成新題目');
  assert.equal(imported.find(f=>f.template_id===another).questions[0].label,'原題');
  assert.equal((await call('tasks/app')).tasks.find(x=>x.id===order.id).routineForm.version,'v2');
  await call('password/change',{password:'test',confirmation:'test'},400);
  await db.exec("INSERT INTO users(account,username,password,group_label) VALUES(999001,'測試改密碼','temp','機電工程師')");
  token=(await call('login',{account:999001,password:'temp'})).token;
  await call('password/change',{password:'999001',confirmation:'999001'},400);
  assert.ok((await call('password/change',{password:'next',confirmation:'next'})).token);
  token=adminToken;
  await call('today-dispatch/maintenance',undefined,403);
  await db.exec("UPDATE users SET supervisor=true WHERE account=101; UPDATE users SET role='機電' WHERE account=102");
  const {taipeiDateKey}=await import('../src/taskDates.js');
  const date=taipeiDateKey(), handoff={todayDispatch:true,date,baseVersion:100,account:101};
  const midnight=Date.parse(date+'T00:00:00+08:00');
  const early={...order,startAt:midnight+9*3600000,dispatchTime:'08:00',
    mobileDispatchDate:taipeiDateKey(midnight-1),mobileDispatchedAt:midnight-6*3600000};
  for(const o of [{...early,id:'qa-today',formData:{secret:1},assignedBy:'主任',transferredAt:Date.now()},
    {...early,id:'qa-unassigned',mobileStatus:'unassigned',status:'pending',assignmentSource:'automatic_supervisor'},
    {...early,id:'qa-active',mobileStatus:'waiting_upload',acceptedAt:Date.now()},
    {...early,id:'qa-preview',mobileDispatchDate:undefined,mobileDispatchedAt:undefined,autoAssignment:{preview:true}},
    {...order,id:'qa-undated',startAt:undefined,mobileDispatchDate:undefined,mobileDispatchedAt:Date.now()},
    {...order,id:'qa-future',startAt:midnight+86400000,mobileDispatchDate:date},
    {...order,id:'qa-old',startAt:midnight-1,mobileDispatchDate:date},
    {...order,id:'qa-other-site',mobileDispatchDate:date,propertyId:other.id}]){
    await query('INSERT INTO mechanical_work_orders(maintenance_id,maintenance_payload,maintenance_updated_at) VALUES($1,$2,1)',[o.id,JSON.stringify(o)]);
  }
  const list=await call('today-dispatch/maintenance');
  assert.deepEqual(list.tasks.map(t=>t.id).sort(),['qa-active','qa-order','qa-preview','qa-today','qa-unassigned']);
  const byId=id=>list.tasks.find(t=>t.id===id);
  assert.equal(byId('qa-today').at,midnight+8*3600000);
  for(const id of ['qa-today','qa-active','qa-unassigned'])assert.equal(byId(id).canTransfer,true);
  assert.equal(byId('qa-order').canTransfer,false); // completed earlier in this test
  assert.equal(byId('qa-preview').canTransfer,false);
  assert.equal(byId('qa-preview').account,null);
  assert.ok(!JSON.stringify(list).includes('secret'));
  assert.ok(!list.candidates.some(p=>p.account===103));
  await call('tasks/qa-future/transfer',handoff,409);
  await call('tasks/qa-old/transfer',handoff,409);
  await call('tasks/qa-undated/transfer',handoff,409);
  await call('tasks/qa-preview/transfer',handoff,409);
  await call('tasks/qa-other-site/transfer',handoff,403);
  await call('tasks/qa-today/transfer',{...handoff,date:'2000-01-01'},409);
  await call('tasks/qa-today/transfer',handoff);
  await call('tasks/qa-today/transfer',handoff,409);
  const reassigned=(await call('today-dispatch/maintenance')).tasks.filter(t=>t.id==='qa-today');
  assert.equal(reassigned.length,1);
  assert.equal(reassigned[0].account,101);
  const rid='repair-web-'+randomUUID();
  await call('web/repairs',{...webBody,id:rid},201);
  const repairs=(await call('today-dispatch/repair')).tasks;
  assert.equal(repairs.find(t=>t.id===repair.id).canTransfer,false);
  const r=repairs.find(t=>t.id===rid);
  await call('repairs/'+rid+'/transfer',{...handoff,revision:r.revision});
  await call('repairs/'+rid+'/transfer',{...handoff,revision:r.revision},409);
  const reported=(await call('emergencies/manual',{...manual,id:randomUUID()},201)).task;
  const alerts=(await call('today-dispatch/emergency')).tasks;
  assert.equal(alerts.find(t=>t.id===emergency.id).canTransfer,false);
  assert.ok(alerts.some(t=>t.id===reported.id));
  await call('emergencies/'+reported.id+'/transfer',{...handoff,account:102,revision:reported.revision});
  await db.exec("UPDATE users SET supervisor=false WHERE account=101; UPDATE users SET role=null WHERE account=102");
  }
  {
  // Same text ID across groups/kinds must not make a different order appear in the App.
  const legacy = await query("SELECT to_regclass('public.work_orders') a,to_regclass('public.repair_tasks') b,to_regclass('public.emergency_tasks') c,to_regclass('public.manual_emergencies') d");
  assert.ok(Object.values(legacy.rows[0]).every(value=>value===null));
  const {createReadCache}=await import('../src/readCache.js');
  const cache=createReadCache(),conn={query:async(...args)=>(await query(...args)).rows};
  const key=randomUUID();
  for (const group of ['mechanical','security','cleaning']){
    await query(`INSERT INTO public.${group}_work_orders(maintenance_id,maintenance_payload,maintenance_updated_at,remarks) VALUES($1,$2,1,'private')`,[key,JSON.stringify({group})]);
  }
  await query("INSERT INTO public.mechanical_work_orders(repair_id,payload,revision,updated_at) VALUES($1,'{}',1,2)",[key]);
  const read=async source=>(await cache.rows(conn,source)).filter(x=>x.id===key);
  const [item]=await read('work_orders');
  assert.equal(JSON.parse(item.payload).group,'mechanical');
  assert.equal(item.remarks,undefined);
  assert.equal((await read('repair_tasks')).length,1);
  await query("DELETE FROM public.mechanical_work_orders WHERE repair_id=$1",[key]);
  assert.equal((await read('repair_tasks')).length,0);
  assert.equal((await read('work_orders')).length,1);
  }
  console.log('Operations integration passed');
  if(process.env.OPS_UI_TEST){
    // Keep the UI test's login quota independent of the API test's repeated account switches.
    const uiServer=createApp().listen(0,'127.0.0.1');
    await new Promise(resolve=>uiServer.once('listening',resolve));
    try{await (await import(process.env.OPS_UI_TEST)).test('http://127.0.0.1:'+uiServer.address().port, require);}
    finally{uiServer.close();}
  }
} finally {
  server.close();
  await db.close();
  await pool.end();
}
