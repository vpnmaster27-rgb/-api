import { stationPoint, stationLevel, isWaterPoint } from './taipeiBeacon.js';
import { repairError } from './repairTasks.js';

const origin = 'https://taipei-station-beacon.skhb-6200.chatgpt.site';
const fail = message => repairError(422, message);
const unavailable = '無法確認烽火台已轉綠，工單仍待覆核。請確認燈號後重試。';
const changed = '烽火台燈號已變動，未執行消燈。請確認該點位最新狀態後再覆核。';

// Only a validated, locked-in review may invoke this client. Never send the
// control credential on reads, redirects or to a request-provided destination.
export async function clearStationLamp({sensor, level, occurredAt}, {
  request = fetch, token = process.env.TAIPEI_BEACON_CONTROL_KEY,
} = {}) {
  if (!stationPoint(sensor)) fail('無法識別烽火台點位。');
  const signal = AbortSignal.timeout(12000);
  const actions = [];
  async function read() {
    let lamp;
    try {
      const response = await request(origin + '/api/lamps', {
        signal, redirect:'error', cache:'no-store', headers:{'Cache-Control':'no-cache'},
      });
      if (response.ok) lamp = (await response.json())?.lamps?.[sensor];
    } catch { fail(unavailable); }
    if (!lamp || typeof lamp.lamp !== 'string') fail(unavailable);
    return lamp;
  }
  async function control(action) {
    if (!token?.trim()) fail('尚未設定烽火台控制金鑰，請聯絡管理員。');
    let response;
    try {
      response = await request(origin + '/api/control', {
        method:'POST', redirect:'error', signal,
        headers:{Authorization:'Bearer ' + token.trim(), 'Content-Type':'application/json'},
        body:JSON.stringify({key:sensor, action}),
      });
      await response.body?.cancel();
    } catch { fail(unavailable); }
    if ([401,403].includes(response.status)) fail('烽火台控制金鑰驗證失敗，請聯絡管理員。');
    if (response.status === 409) fail('烽火台目前無法解除此燈號，請確認保養或水質複核狀態。');
    if (!response.ok) fail(unavailable);
    actions.push(action);
  }

  let current = await read();
  if (current.lamp !== 'green' && (isWaterPoint(sensor) || current.source === 'water'))
    fail('水質異常須先在烽火台完成人工複核，轉綠後請再次覆核工單。');
  // A previous attempt may have reached the station but lost its response.
  if (current.lamp !== 'green') {
    if (current.lamp === 'maintenance') {
      if (level !== 'MAINTENANCE' || Number(current.at) > occurredAt) fail(changed);
      await control('maintenance-off');
      current = await read();
    }
    if (current.lamp !== 'green') {
      if (current.source === 'water')
        fail('水質異常須先在烽火台完成人工複核，轉綠後請再次覆核工單。');
      if (!stationLevel(current.lamp)) fail(changed);
      if (!actions.length && (stationLevel(current.lamp) !== level || Number(current.at) > occurredAt))
        fail(changed);
      if (actions.length && (current.lamp === 'maintenance' ||
          (current.source === 'manual' && Number(current.at) > occurredAt))) fail(changed);
      await control('clear');
      current = await read();
    }
  }
  if (current.lamp !== 'green') fail(unavailable);
  return {lamp:'green', actions, verifiedAt:Date.now()};
}
