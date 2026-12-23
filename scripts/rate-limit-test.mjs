import assert from 'node:assert/strict';
import { once } from 'node:events';

process.env.DATABASE_URL = 'postgres://localhost:1/unused';
process.env.TAIPEI_BEACON_URL_SHA256 = '0'.repeat(64);
process.env.RENDER = 'true';
const { createApp } = await import('../src/app.js');
const server = createApp().listen(0, '127.0.0.1');
await once(server, 'listening');
const base = 'http://127.0.0.1:' + server.address().port + '/api/';
const status = 'sensors/DEMO-01';
const action = status + '/voltage/assign';
async function hit(path, ip = '192.0.2.1', method = 'GET', extra = {}) {
  const response = await fetch(base + path, { method, headers: {
    'cf-ray': 'local-test', 'cf-connecting-ip': ip, ...extra,
  }});
  await response.text();
  return response;
}
async function check(path, method, limit, allowed) {
  for (let n = 0; n < limit; n++) assert.equal((await hit(path, undefined, method)).status, allowed);
  const denied = await hit(path, undefined, method);
  assert.equal(denied.status, 429);
  assert.ok(Number(denied.headers.get('retry-after')) > 0);
}
try {
  await check(status, 'GET', 120, 401);
  assert.equal((await hit(status + '/?a=1', undefined, 'HEAD')).status, 429);
  assert.equal((await hit(status, '192.0.2.2')).status, 401);
  await check('beacon/taipei/invalid', 'POST', 240, 401);
  await check('login', 'POST', 10, 400);
  // Login consumed 11 general requests (including the rejected login).
  await check(action, 'POST', 3000 - 11, 401);
  assert.equal((await hit(action, '192.0.2.2', 'POST')).status, 401);
  const fallback = { 'x-forwarded-for': '198.51.100.1, 192.0.2.1' };
  assert.equal((await hit(status, 'invalid', 'GET', fallback)).status, 429);
  process.env.RENDER = 'false';
  for (const [ip, left] of [['192.0.2.1',119], ['192.0.2.2',118]]) {
    const r = await hit(status, ip, 'GET', fallback);
    assert.ok(r.headers.get('ratelimit').includes('r=' + left + ';'));
  }
  console.log('PASS status, beacon, login, general, Retry-After, proxy and local isolation');
} finally {
  server.close();
  server.closeAllConnections();
}
