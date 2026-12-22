import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../worker/seoul.js';

const env = { TDATA_KEY: 'k', ALLOW_ORIGIN: 'https://me.github.io' };
const call = (q, origin = env.ALLOW_ORIGIN) => worker.fetch(new Request('https://w/' + q, { headers: { Origin: origin } }), env);

test('다른 출처·잘못된 번호는 막고, 보행신호만 넘기며, 5초 안에는 다시 부르지 않는다', async () => {
  let n = 0;
  globalThis.fetch = async (u) => { n++; assert.match(u, /itstId=20386/); return Response.json([{ itstId: '20386', trsmUtcTime: 1, nePdsgStatNm: 'stop-And-Remain', nePdsgRmdrCs: 414, seStsgRmdrCs: 354, ntPdsgStatNm: null }]); };
  assert.equal((await call('?itstId=20386', 'https://evil.com')).status, 403);
  assert.equal((await call('?itstId=1;drop')).status, 400);
  assert.deepEqual(await (await call('?itstId=20386')).json(), { itstId: '20386', trsmUtcTime: 1, nePdsgStatNm: 'stop-And-Remain', nePdsgRmdrCs: 414 });
  await call('?itstId=20386'); assert.equal(n, 1);
  globalThis.fetch = async () => { throw new Error('https://x?apikey=k'); };
  const r = await call('?itstId=1'); assert.equal(r.status, 502); assert.ok(!(await r.text()).includes('apikey'));
});
