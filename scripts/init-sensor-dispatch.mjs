import assert from 'node:assert/strict';
import sharp from 'sharp';
const photo='data:image/jpeg;base64,'+(await sharp({create:{width:16,height:16,channels:3,background:'white'}}).jpeg().toBuffer()).toString('base64');
import { withDispatchTransaction, shutdown } from '../src/db.js';
import { seedSensorDispatch, sensorAction, sensorOverview, testAccount } from '../src/sensorDispatch.js';

const rollback = new Error('Verification complete. Roll back test changes.');
try {
  await withDispatchTransaction(async conn => {
    await seedSensorDispatch(conn);
    const overview = await sensorOverview(conn);
    assert.equal(overview.sensors.flatMap(sensor => sensor.orders).length, 6);
    if (process.argv.includes('--seed')) {
      console.log('Six sensor test orders exist.');
      return;
    }
    const [operator] = await conn.query('SELECT id,account,username,supervisor,is_present,role FROM public.users WHERE account=$1', [testAccount]);
    let voltage = overview.sensors.find(sensor => sensor.sensorId === 'VOLTAGE');
    const post = async (action, fields = {}, order = null) => {
      voltage = await sensorAction(conn, 'VOLTAGE', action, { revision: voltage.revision, ...fields }, operator, order);
      return voltage;
    };
    const eventId = 'rollback-' + Date.now();
    await post('signal', { eventId, level: 'YELLOW' });
    const revision = voltage.revision;
    await post('signal', { eventId, level: 'YELLOW' });
    assert.equal(voltage.revision, revision);
    await post('assign', { account: testAccount });
    assert(voltage.orders.every(order => order.account === testAccount && order.status === 'todo'));
    await post('claim', {}, voltage.orders.find(order => order.visible).id);
    assert(voltage.orders.every(order => order.status === 'waiting_upload'));
    await post('draft', { text: 'rollback example' });
    await post('signal', { eventId: eventId + '-flash', level: 'FLASHING_RED' });
    assert.equal(voltage.draft, 'rollback example');
    assert.equal(voltage.orders.find(order => order.visible).level, 'FLASHING_RED');
    await post('submit', { text: voltage.draft, photo });
    await post('signal', { eventId: eventId + '-red', level: 'RED' });
    await assert.rejects(() => post('approve'), { status: 409 });
    await post('submit', { text: voltage.draft, photo });
    await sensorAction(conn, 'CURRENT', 'signal', { eventId, level: 'RED' }, operator);
    await post('approve');
    assert(voltage.orders.every(order => order.status === 'done' && !order.visible));
    assert.deepEqual((await sensorOverview(conn)).activeLights, [{ sensorId: 'CURRENT', level: 'RED' }]);
    throw rollback;
  });
} catch (error) {
  if (error !== rollback) throw error;
  console.log('PASS: grouped assignment and claim, duplicate event, draft retention, stale review, per-sensor clear. Rolled back.');
} finally {
  await shutdown();
}
