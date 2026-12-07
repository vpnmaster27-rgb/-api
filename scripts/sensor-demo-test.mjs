import assert from 'node:assert/strict';
import { once } from 'node:events';
import express from 'express';
import { createSensorDemoRouter } from '../src/routes/sensorDemo.js';

let server;
let origin = process.argv[2];
if (!origin) {
  const app = express();
  app.use('/api/sensor-demo', createSensorDemoRouter());
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  origin = `http://127.0.0.1:${server.address().port}`;
}
const base = origin + '/api/sensor-demo/sessions';

async function request(url, body, expected = 200) {
  const response = await fetch(url, {
    ...(body && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(75000),
  });
  assert.equal(response.status, expected, await response.clone().text());
  return response.json();
}

try {
  let state = await request(base, {}, 201);
  const session = base + '/' + state.id;
  const sensor = id => state.sensors.find(item => item.id === id);
  const post = async (id, action, fields = {}, expected = 200) => {
    const next = await request(`${session}/sensors/${id}/${action}`, { revision: sensor(id).revision, ...fields }, expected);
    if (expected === 200) state = next;
    return next;
  };
  const voltage = 'VOLTAGE';
  const current = 'CURRENT';
  assert.equal(state.sensors.flatMap(item => item.orders).length, 6);
  assert(state.sensors.flatMap(item => item.orders).every(order => !order.visible && order.status === 'idle' && !order.worker));
  await post(voltage, 'claim', { worker: state.workers[0] }, 409);
  await post(voltage, 'signal', { level: 'YELLOW', eventId: 'voltage-yellow' });
  const revision = sensor(voltage).revision;
  await post(voltage, 'signal', { level: 'YELLOW', eventId: 'voltage-yellow', revision: 0 });
  assert.equal(sensor(voltage).revision, revision);
  const worker = state.workers[0];
  await post(voltage, 'assign', { worker });
  assert(sensor(voltage).orders.every(order => order.status === 'assigned' && order.worker === worker));
  await post(voltage, 'claim', { worker: state.workers[1] }, 409);
  await post(voltage, 'claim', { worker });
  assert(sensor(voltage).orders.every(order => order.status === 'in_progress'));
  const draft = '檢查供電及接點';
  await post(voltage, 'draft', { worker, text: draft });
  await post(voltage, 'signal', { level: 'FLASHING_RED', eventId: 'voltage-flashing' });
  assert.deepEqual(sensor(voltage).orders.filter(order => order.visible).map(order => order.level), ['FLASHING_RED']);
  assert.equal(sensor(voltage).draft, draft);
  await post(voltage, 'submit', { worker, text: draft });
  const approvalRevision = sensor(voltage).revision;
  await post(voltage, 'signal', { level: 'RED', eventId: 'voltage-red' });
  await post(voltage, 'approve', { revision: approvalRevision }, 409);
  assert.equal(sensor(voltage).draft, draft);
  await post(voltage, 'submit', { worker, text: draft });
  await post(voltage, 'reject', { note: '請重新確認電壓' });
  assert.equal(sensor(voltage).draft, draft);
  await post(voltage, 'submit', { worker, text: draft });
  await post(current, 'signal', { level: 'RED', eventId: 'current-red' });
  const currentBeforeApproval = structuredClone(sensor(current));
  await post(voltage, 'approve');
  assert(sensor(voltage).orders.every(order => order.status === 'done' && !order.visible));
  assert.deepEqual(sensor(current), currentBeforeApproval);
  assert.deepEqual(state.activeLights, [{ id: current, level: 'RED' }]);
  assert.equal(sensor(voltage).history.at(-1).sensorId, voltage);
  await post(voltage, 'signal', { level: 'YELLOW', eventId: 'voltage-second-cycle' });
  assert.equal(sensor(voltage).cycle, 2);
  assert.equal(sensor(voltage).draft, '');
  assert.equal(sensor(voltage).worker, null);
  assert.equal(sensor(voltage).orders.length, 3);
  assert(sensor(voltage).history.some(event => event.action === 'clear' && event.cycle === 1));
  console.log('PASS: six prebuilt orders, manual assignment, grouped claim, draft and review on level change, per-sensor clearance and reuse.');
} finally {
  if (server) await new Promise(resolve => server.close(resolve));
}
