import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../worker/share.js';
import * as S from '../signal.js';
import { d1 } from './d1.mjs';

const env = { DB: d1(), ALLOW_ORIGIN: 'https://me.github.io' };
const call = (q, init = {}, origin = env.ALLOW_ORIGIN) => worker.fetch(new Request('https://w/' + q, { ...init, headers: { Origin: origin, 'CF-Connecting-IP': init.ip || String(Math.random()) } }), env);
const dev = (n) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const id = '37.50000,127.00000', now = () => Date.now();
const post = (o, ip) => call('', { method: 'POST', ip, body: JSON.stringify({ id, dev: dev(1), sent: now(), anchor: now() - 60e3, green: 30, red: 60, cyc: 1, ...o }) });
const rows = async () => (await (await call('?tiles=3750_12700')).json()).rows;

test('서버: 저장·시계 보정·바꿔 넣기·지우기, 기기 번호는 내보내지 않음', async () => {
  const skew = 45 * 60e3, t = now(); // 45분 빠른 휴대폰
  assert.equal((await post({ sent: t + skew, anchor: t + skew - 60e3 })).status, 200);
  let r = await rows(); assert.equal(r.length, 1); assert.ok(Math.abs(r[0][2] - (t - 60e3)) < 1000);
  await post({ green: 31 }); r = await rows(); assert.deepEqual([r.length, r[0][3]], [1, 31]);
  await post({ dev: dev(2) }); r = await rows(); assert.deepEqual(r.map((x) => x[1]).sort(), [0, 1]);
  const raw = await (await call('?tiles=3750_12700')).text(); assert.ok(!/00000000-|[0-9a-f]{64}/.test(raw));
  await post({ del: true, dev: dev(3) }); assert.equal((await rows()).length, 2); // 남의 값은 못 지웁니다
  await post({ del: true, dev: dev(2) }); await post({ del: true }); assert.equal((await rows()).length, 0);
});

test('서버: 잘못된 값·다른 출처·과한 요청을 막음', async () => {
  for (const bad of [{ green: 1 }, { green: null }, { red: 601 }, { cyc: 0 }, { cyc: 2 }, { anchor: now() + 60e3 }, { anchor: now() - 2 * 864e5 }, { sent: 'x' }, { id: '10.00000,127.00000' }, { id: "37.5' OR 1=1" }, { dev: 'x' }, { dev: undefined }])
    assert.equal((await post(bad)).status, 400, JSON.stringify(bad));
  assert.equal((await call('', { method: 'POST', body: '{' })).status, 400);
  assert.equal((await call('?tiles=1;drop')).status, 400);
  assert.equal((await call('?tiles=' + Array.from({ length: 31 }, (_, i) => `37${10 + i}_12700`))).status, 400);
  assert.equal((await call('?tiles=3750_12700', {}, 'https://evil.com')).status, 403);
  assert.equal((await call('', { method: 'PUT' })).status, 405);
  let last; for (let i = 0; i < 31; i++) last = await post({ green: 1 }, 'one'); assert.equal(last.status, 429);
  for (let i = 0; i < 101; i++) last = await post({ dev: dev(9), id: `37.5${String(i).padStart(4, '0')},127.10000` }); assert.equal(last.status, 429);
});

const T = Date.UTC(2026, 11, 22, 1); // 화요일 10:00 KST
const rec = (u, ago, o = {}) => ({ u, anchor: T - ago * 1000, green: 30, red: 60, cycErr: 1, ...o });
test('합의: 두 기기가 맞아야 믿고, 혼자·반대 신호·먼 시각은 믿지 않음', () => {
  const w = (...r) => { const x = S.agreed(r, T); return [x.devs, x.weak]; };
  assert.equal(S.agreed([], T), null);
  assert.deepEqual(w(rec(0, 60)), [1, true], '오늘 잰 값이라도 한 대뿐');
  assert.deepEqual(w(rec(0, 60), rec(0, 240)), [1, true], '같은 기기가 두 번');
  assert.deepEqual(w(rec(0, 60), rec(1, 242)), [2, false]);
  assert.deepEqual(w(rec(0, 60), rec(1, 60 + 45)), [1, true], '위상이 반대');
  assert.deepEqual(w(rec(0, 60), rec(1, 150, { green: 40, red: 50 })), [1, true], '초록 길이가 다름');
  assert.deepEqual(w(rec(0, 60), rec(1, 60 + 90 * 20)), [1, true], '오차가 쌓여 비교할 수 없음');
  assert.deepEqual(w(rec(0, 150), rec(1, 240), rec(2, 60 + 45)), [2, true], '더 최근 값이 어긋남');
  assert.equal(S.agreed([rec(0, 6 * 3600)], T), null);
});
test('합의: 다른 날끼리만 맞고 하루뿐이면 검증 전, 이틀 이상 맞으면 믿음, 30일이 지나면 다시 검증 전', () => {
  const D = 86400, w = (...r) => S.agreed(r, T).weak;
  assert.equal(w(rec(0, D), rec(1, D + 90)), true);
  assert.equal(w(rec(0, D), rec(1, 3 * D)), true, '토요일 값은 평일 값과 섞지 않음');
  assert.equal(w(rec(0, D), rec(1, 5 * D + 90)), false);
  assert.equal(w(rec(0, 35 * D), rec(1, 36 * D)), true);
  const x = S.agreed([rec(0, 900), rec(1, 900 + 90, { cycErr: 0.1 })], T); assert.ok(x.sig.err < 3, '오차가 작은 기록을 씀');
});
