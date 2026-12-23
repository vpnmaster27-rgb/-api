// Keys are opaque. Water quality keys differ from point codes, and HVAC
// equipment shares point codes across five distinct units.
export const stationEquipment = 'TPE-STATION';
const waterPoints = new Map([
  ['ph','pH'], ['chlorine','自由有效餘氯'], ['endpoint','末端餘氯'],
  ['coliform','大腸桿菌群'], ['ecoli','大腸桿菌'],
]);
export const isWaterPoint = key => waterPoints.has(key);
const points = new Map([
  ['5-1','火警盤'], ['5-2','消防泵'], ['4-1','瓦斯探測器'], ['4-2','餐飲區 CO'],
  ['3-1','配電盤'], ['3-2','電力'], ['8-1','公共區 CO₂'], ['8-2','餐飲後場 PM₂.₅'],
  ['1-1','給水泵'], ['1-2','RF 水塔液位'], ['6-1','CAM-G01 大廳出入口'],
  ['6-2','賣場人流密度'], ['6-3','電梯廳候梯'], ...waterPoints,
]);
for (const unit of ['b3-01','b3-02','2f-01','2f-02','2f-03']) {
  for (const [index, label] of ['冰水主機電流','冷凝器溫差','蒸發器溫差'].entries()) {
    points.set('2-' + (index + 1) + '@' + unit, unit.toUpperCase() + ' · ' + label);
  }
}
export const stationPoint = key => points.get(key);
const lights = new Map([
  ['yellow','YELLOW'], ['flashRed','FLASHING_RED'], ['red','RED'], ['maintenance','MAINTENANCE'],
]);

export const stationLevel = light => lights.get(light);

export function parseBeaconEvent(body) {
  if (body?.site !== '台北車站' || typeof body.to !== 'string' || !body.to)
    return {error:'invalid_event'};
  const level = lights.get(body.to);
  if (!level) return {ignored:'unhandled_light'};
  if (!stationPoint(body.key)) return {error:'unknown_point'};
  const at = typeof body.at === 'string' ? Date.parse(body.at) : NaN;
  if (typeof body.eventId !== 'string' || !/^[\w-]{1,80}$/.test(body.eventId) ||
      typeof body.test !== 'boolean' || typeof body.source !== 'string' ||
      !/^[\w-]{1,48}$/.test(body.source) || !Number.isFinite(at) || at > Date.now() + 300000)
    return {error:'invalid_event'};
  if (body.test || body.source === 'test') return {ignored:'test',level};
  if (body.source === 'simulation') return {ignored:'simulation',level};
  return {sensor:body.key, eventId:body.eventId, level, occurredAt:at, source:body.source};
}
