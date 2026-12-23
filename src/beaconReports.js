import { stationPoint } from './taipeiBeacon.js';
// Old lamp orders may have only a generated title. A free-form title or
// category mentioning the equipment is insufficient to classify a repair.
export function isBeaconTask(task) {
  if (task?.sensorTest === true || (task?.sensorCase && task?.sensorId)) return true;
  if (['manual','partner'].includes(task?.source) || /^(?:manual|repair)-/.test(String(task?.id))) return false;
  return /^(?:【測試】|【台北車站】)?烽火台(?:黃燈|紅燈|閃紅燈|維修燈|保養燈)/.test(task?.title || '');
}

const timestamp = value => {
  if (value == null || value === '') return null;
  const time = typeof value === 'number' ? value : /^\d+$/.test(value) ? Number(value) : Date.parse(value);
  return Number.isFinite(time) && time > 0 ? time : null;
};

// Operational display only. Keep the original history for reports and event deduplication.
export function completedBeaconReports(tasks,now=Date.now()) {
  return summarizeBeaconReports(tasks).filter(({closedAt})=>{
    if(!closedAt||closedAt>now)return false;
    const offset=8*3600000;
    const expires=new Date(closedAt+offset);
    const month=expires.getUTCMonth();
    expires.setUTCFullYear(expires.getUTCFullYear()+2);
    if(expires.getUTCMonth()!==month)expires.setUTCDate(0);
    return now<expires.getTime()-offset;
  }).sort((a,b)=>b.closedAt-a.closedAt).map(report=>({
    ...report,timeline:report.timeline.map(({type,at,level,from,occurredAt})=>({type,at,level,from,occurredAt}))
  }));
}

// Three lamp-specific tasks share one history. Report each actual incident cycle once.
export function summarizeBeaconReports(tasks,people=[]) {
  const names=new Map(people.map(p=>[String(p.account),p.username]));
  const groups = new Map();
  const legacy = new Map();
  for (const task of tasks.filter(isBeaconTask)) {
    if (!task.sensorCase && task.id != null) {
      const id = `legacy:${task.id}`;
      legacy.set(id, { id, title: task.title || '烽火台歷史任務', equipmentId: task.equipmentId ?? null, sensorId: task.sensorId ?? null,
        cycle: null, isTest: task.sensorTest === true && !task.stationBeacon || String(task.title || '').startsWith('【測試】'), historyAvailable: false,
        receivedAt: null, initialLevel: null, approvedAt: null, durationMs: null, timeline: [] });
    }
    const equipmentId = String(task.equipmentId || '未記錄設備');
    const sensorId = String(task.sensorId || '未記錄感測器');
    for (const event of Array.isArray(task.sensorCase?.history) ? task.sensorCase.history : []) {
      if (!['signal','assign','claim','submit','reject','clear','maintenance_closed'].includes(event.type)) continue;
      const cycle = Number(event.cycle), at = timestamp(event.at);
      if (!Number.isInteger(cycle) || cycle < 1 || at == null) continue;
      const key = JSON.stringify([equipmentId, sensorId, cycle]);
      if (!groups.has(key)) groups.set(key, { equipmentId, sensorId, cycle, isTest: task.sensorTest === true && !task.stationBeacon, events: new Map() });
      const group = groups.get(key);
      group.events.set(JSON.stringify(event), { ...event, at });
    }
  }
  const reports = [...groups.entries()].map(([id, group]) => {
    const events = [...group.events.values()].sort((a, b) => a.at - b.at);
    const first = events.find(event => event.type === 'signal' && event.from == null);
    const timeline = [];
    let level = null;
    for (const event of events) {
      if (event.type === 'signal') {
        if (event.from === event.to) continue;
        level = event.to;
        timeline.push({ type: event === first ? 'received' : 'light_changed', at: event.at, from: event.from ?? null, level });
      } else if (event.type === 'maintenance_closed') {
        timeline.push({type:'maintenance_closed', at:event.at, occurredAt:event.occurredAt,
          from:event.from, level:'MAINTENANCE'});
      } else if(event.type==='assign'||event.type==='claim') {
        timeline.push({type:event.type==='assign'?'assigned':'claimed',at:event.at,level,
          handler:names.get(String(event.account))||null,operator:event.by||null});
      } else {
        const type = { submit: 'submitted', reject: 'review_rejected', clear: 'review_approved' }[event.type];
        timeline.push({ type, at: event.at, level: event.level ?? level, reviewer: event.by || null });
        if (event.type === 'clear') level = null;
      }
    }
    const approvals = timeline.filter(event => event.type === 'review_approved');
    const approvedAt = approvals.at(-1)?.at ?? null;
    const maintenance = timeline.find(e=>e.type==='maintenance_closed');
    const closedAt = maintenance?.at ?? approvedAt;
    const receivedAt = first?.at ?? null;
    return {
      id, equipmentId: group.equipmentId, sensorId: group.sensorId, cycle: group.cycle, isTest: group.isTest,
      title: `烽火台｜${group.equipmentId}｜${({ VOLTAGE: '電壓感測器', CURRENT: '電流感測器' })[group.sensorId] || stationPoint(group.sensorId) || group.sensorId}｜第 ${group.cycle} 次事件`,
      receivedAt, initialLevel: first?.to ?? null, approvedAt, closedAt, maintenanceAt:maintenance?.occurredAt ?? maintenance?.at ?? null,
      durationMs: receivedAt != null && closedAt != null && closedAt >= receivedAt ? closedAt - receivedAt : null,
      timeline,
    };
  });
  return [...reports, ...legacy.values()].sort((a, b) => (b.receivedAt ?? 0) - (a.receivedAt ?? 0) || a.id.localeCompare(b.id));
}
