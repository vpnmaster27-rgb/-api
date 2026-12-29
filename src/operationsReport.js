import { taskDeadlineAt } from './taskDates.js';

const positive = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : null);
export function summarize(kind, p, id, assets = []) {
  const done = p.status === 'done' || p.mobileStatus === 'done';
  const created = positive(p.createdAt);
  const at = positive(p.completedAt);
  const scheduled = p.startAt || p.startDate;
  const scheduledAt =
    typeof scheduled === 'string' && /^\d{4}[-/]\d{2}[-/]\d{2}$/.test(scheduled)
      ? Date.parse(scheduled.replaceAll('/', '-') + 'T00:00:00+08:00')
      : positive(scheduled);
  const paused = Number(p.pausedMs) || 0;
  const start = positive(p.acceptedAt);
  return {
    kind,
    id: String(id),
    title: p.title || p.item || id,
    category: p.category,
    building: p.building || p.propertyName,
    site: p.facilityId || p.routineFacilityId || p.propertyId || null,
    assets: [...new Set([...assets, ...(Array.isArray(p.assetIds) ? p.assetIds : []), p.assetId].filter(Boolean))],
    person: p.assignedTo || p.technicianName,
    done,
    status: kind==='maintenance'&&!done&&p.status==='vendor'?'vendor':p.sensorCase?.phase || p.mobileStatus || p.status,
    date: kind === 'maintenance' ? scheduledAt || created : created || positive(p.sensorCase?.startedAt),
    created,
    acceptedAt: start,
    at,
    due: kind === 'maintenance' ? taskDeadlineAt(p) : positive(p.dueAt),
    elapsed: start && at >= start ? Math.max(0, at - start - paused) : null,
    transfers: p.transferCount ?? (p.transferredAt ? 1 : 0),
  };
}
export function stats(rows, now = Date.now()) {
  const timed = rows.filter((r) => r.done && r.elapsed !== null);
  const due = rows.filter((r) => r.due && r.due <= now);
  return {
    total: rows.length,
    completed: rows.filter((r) => r.done).length,
    late: due.filter((r) => !r.done).length,
    due: due.length,
    onTime: due.filter((r) => r.done && r.at && r.at <= r.due).length,
    missingDue: rows.filter((r) => !r.due).length,
    hours: timed.reduce((n, r) => n + r.elapsed, 0) / 3600000,
    workCount: timed.length,
    transfers: rows.reduce((n, r) => n + r.transfers, 0),
  };
}
// Match the App clock. Only a claim starts work. A submission pauses it until
// rejection or a higher lamp sends the same case back for more work.
function sensorTiming(events, end) {
  let acceptedAt = null, submittedAt = null, pausedMs = 0;
  for (const event of events) {
    const at = positive(event.at);
    if (!at) continue;
    if (event.type === 'claim') acceptedAt ??= at;
    if (!acceptedAt || at < acceptedAt) continue;
    if (event.type === 'submit') submittedAt ??= at;
    if (submittedAt && (event.type === 'reject' ||
        (event.type === 'signal' && event.from !== event.to))) {
      pausedMs += Math.max(0, at - submittedAt);
      submittedAt = null;
    }
    if (event.type === 'clear' || event.type === 'maintenance_closed') break;
  }
  if (submittedAt && end) pausedMs += Math.max(0, end.at - submittedAt);
  return { acceptedAt, pausedMs };
}

// Each physical point has three backing orders with the same event stream.
// Use a single stream and split it by alarm cycle, including completed cycles.
export function sensorCycles(p, id) {
  if (p.sensorLevel !== 'YELLOW') return [];
  const groups = new Map();
  for (const e of p.sensorCase?.history || []) {
    if (!groups.has(e.cycle)) groups.set(e.cycle, []);
    groups.get(e.cycle).push(e);
  }
  const result = [];
  for (const [cycle, events] of groups) {
    const start = events.find((e) => e.type === 'signal');
    if (!start) continue;
    const end = events.find((e) => e.type === 'clear' || e.type === 'maintenance_closed');
    const state = end ? 'done' : p.sensorCase.phase;
    const r = summarize(
      'emergency',
      {
        facilityId: p.facilityId,
        building: p.building,
        createdAt: start.at,
        ...sensorTiming(events, end),
        title: (p.stationBeacon ? '烽火台 ' : '測試烽火台 ') + p.sensorId + ' · 第 ' + cycle + ' 次',
        status: state,
        completedAt: end?.at,
        assignedTo: events.findLast((e) => e.type === 'submit')?.by,
      },
      id
    );
    result.push({
      ...r,
      cycle,
      alarmDuration: end ? end.at - start.at : null,
      rejected: events.filter((e) => e.type === 'reject').length,
    });
  }
  return result;
}
let current;
export function invalidateReport(){ current=undefined; }
function period(q) {
  const today=new Date(Date.now()+28800000).toISOString().slice(0,7);
  const month=q.month||q.from?.slice?.(0,7)||q.to?.slice?.(0,7)||today;
  const invalid=()=>{throw Object.assign(new Error('請選擇有效月份與日期範圍'),{status:400});};
  if(typeof month!=='string'||!/^[1-9][0-9]{3}-(0[1-9]|1[012])$/.test(month))invalid();
  const day=s=>{
    const t=Date.parse(s+'T00:00:00+08:00');
    if(!Number.isFinite(t)||new Date(t+28800000).toISOString().slice(0,10)!==s)invalid();
    return t;
  };
  const from=day(q.from||month+'-01');
  const to=q.to?day(q.to)+86400000:Date.UTC(Number(month.slice(0,4)),Number(month.slice(5)),1)-28800000;
  if(from>=to)invalid();
  return {month,from,to,cache:month===today&&!q.from&&!q.to};
}
// Bound both the row set and the sensor history sent over the DB connection.
// Keep an entire cycle when its first signal falls inside the selected month.
async function loadPeriod(c,{from,to}) {
  const rows=[];
  const missing = [];
  for (const [kind, table] of Object.entries({
    repair: 'repair_tasks',
    maintenance: 'work_orders',
    manual: 'manual_emergencies',
    emergency: 'emergency_tasks',
  })) {
    if (kind === 'emergency' && !(await c.query("SELECT to_regclass('public.emergency_tasks') AS name"))[0].name) {
      missing.push(kind);
      continue;
    }
    const links =
      kind === 'maintenance'
        ? 'ARRAY(SELECT asset_id FROM public.work_order_assets WHERE work_order_id=t.id)'
        : 'ARRAY[]::uuid[]';
    const epoch=expr=>`CASE WHEN (${expr}) ~ '^[0-9]{1,16}$' THEN nullif((${expr})::bigint,0) END`;
    const scheduled="coalesce(p->>'startAt',p->>'startDate')";
    const date=kind==='maintenance'?`coalesce(${epoch(scheduled)},
      CASE WHEN ${scheduled} ~ '^[1-9][0-9]{3}[-/](0[1-9]|1[012])[-/](0[1-9]|[12][0-9]|3[01])$'
        THEN extract(epoch FROM (to_date(replace(${scheduled},'/','-'),'YYYY-MM-DD')::timestamp AT TIME ZONE 'Asia/Taipei'))*1000 END,
      ${epoch("p->>'createdAt'")})`:`coalesce(${epoch("p->>'createdAt'")},${epoch("p#>>'{sensorCase,startedAt}'")})`;
    const sensor=kind==='emergency' ? `UNION ALL
      SELECT id,ARRAY[]::uuid[],jsonb_build_object('sensorTest',true,'sensorLevel','YELLOW',
        'sensorId',p->'sensorId','building',p->'building','facilityId',p->'facilityId','stationBeacon',p->'stationBeacon',
        'sensorCase',jsonb_build_object('phase',p#>'{sensorCase,phase}','history',events))
      FROM orders CROSS JOIN LATERAL (
        SELECT jsonb_agg(e ORDER BY pos) AS events FROM (
          SELECT e,pos, min(${epoch("e->>'at'")}) FILTER(WHERE e->>'type'='signal')
            OVER(PARTITION BY e->>'cycle') AS first_signal
          FROM jsonb_array_elements(p#>'{sensorCase,history}') WITH ORDINALITY h(e,pos)
        ) grouped WHERE first_signal >= $1 AND first_signal < $2
      ) filtered WHERE p->>'sensorTest'='true' AND p->>'sensorLevel'='YELLOW' AND events IS NOT NULL`:'';
    const found=await c.query(`WITH orders AS NOT MATERIALIZED (
      SELECT id,payload::jsonb AS p FROM public.${table}
    ) SELECT id,${links} AS assets,p - ARRAY['photo','images','description','timeline','notes','equipment','attachments']::text[] AS p
      FROM orders t WHERE ${kind==='emergency'?"p->>'sensorTest' IS DISTINCT FROM 'true' AND ":''}
      ${date} >= $1::bigint AND ${date} < $2::bigint ${sensor}`,[from,to]);
    for (const { id, p, assets } of found) {
      if (kind === 'emergency' && p.sensorTest === true) {
        rows.push(...sensorCycles(p,id));
        continue;
      }
      rows.push(summarize(kind,p,id,assets));
    }
  }
  return {rows,missing};
}
export async function report(c,q={}) {
  const range=period(q);
  if(range.cache && (current?.month!==range.month || current.until<=Date.now())){
    const entry={month:range.month,until:Date.now()+60000,promise:loadPeriod(c,range)};
    current=entry;
    entry.promise.catch(()=>{if(current===entry)invalidateReport();});
  }
  const {rows,missing}=await (range.cache?current.promise:loadPeriod(c,range));
  const selected=rows
    .filter(r=>r.date>=range.from&&r.date<range.to&&(!q.site||r.site===q.site)&&(!q.asset||r.assets.includes(q.asset))
      && (!q.kind || (q.kind==='beacon'?r.cycle!=null:q.kind==='partner'?r.kind==='emergency'&&r.cycle==null:q.kind===r.kind)))
    .sort((a, b) => b.date - a.date);
  return {month:range.month,rows:selected,summary:stats(selected),missing};
}
