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
export async function report(c, q) {
  const rows = [];
  const from = q.from ? Date.parse(q.from + 'T00:00:00+08:00') : 0;
  const to = q.to ? Date.parse(q.to + 'T00:00:00+08:00') + 86400000 : Infinity;
  const missing = [];
  const source = ['beacon', 'partner'].includes(q.kind) ? 'emergency' : q.kind;
  for (const [kind, table] of Object.entries({
    repair: 'repair_tasks',
    maintenance: 'work_orders',
    manual: 'manual_emergencies',
    emergency: 'emergency_tasks',
  })) {
    if (source && source !== kind) continue;
    if (kind === 'emergency' && !(await c.query("SELECT to_regclass('public.emergency_tasks') AS name"))[0].name) {
      missing.push(kind);
      continue;
    }
    const links =
      kind === 'maintenance'
        ? 'ARRAY(SELECT asset_id FROM public.work_order_assets WHERE work_order_id=t.id)'
        : 'ARRAY[]::uuid[]';
    const found = await c.query(
      `SELECT id,${links} AS assets, payload::jsonb - ARRAY['photo','images','description','timeline','notes','equipment','attachments']::text[] AS p FROM public.${table} t ${kind === 'emergency' ? `WHERE payload->>'sensorTest' IS DISTINCT FROM 'true' OR payload->>'sensorLevel'='YELLOW'` : ''}`
    );
    for (const { id, p, assets } of found) {
      if (kind === 'emergency' && p.sensorTest === true) {
        if (q.kind !== 'partner' && !q.asset && (!q.site || p.facilityId === q.site)) rows.push(...sensorCycles(p, id));
        continue;
      }
      if (q.kind === 'beacon') continue;
      const r = summarize(kind, p, id, assets);
      if ((q.site && r.site !== q.site) || (q.asset && !r.assets.includes(q.asset))) continue;
      rows.push(r);
    }
  }
  const selected = rows
    .filter((r) => (!q.from && !q.to) || (r.date && r.date >= from && r.date < to))
    .sort((a, b) => b.date - a.date);
  return { rows: selected, summary: stats(selected), missing, undated: rows.filter((r) => !r.date).length };
}
