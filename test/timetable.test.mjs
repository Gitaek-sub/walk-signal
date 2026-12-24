import test from 'node:test';
import assert from 'node:assert/strict';
import { changes } from '../tools/seoul_changes.mjs';
import { fit, table, place, check } from '../tools/seoul_timetable.mjs';
import { guess, wrong } from '../tools/seoul_verify.mjs';
import * as S from '../signal.js';

const KST = 9 * 36e5, noon = Date.parse('2026-12-22T00:00:00Z') - KST; // 화요일 한국 자정
const beat = (c, p, g, from = 0, to = 86400) => { const a = [], b = []; for (let s = p; s < to; s += c) if (s >= from) { a.push(s); b.push(s + g); } return [a, b]; };

test('신호 기록: 흩어진 묶음을 시간순으로 이어 바뀐 시각을 뽑고, 가로지르는 차와 겹치면 표시한다', async () => {
  const row = (s, on, left, car = 'stop-And-Remain') => `x,${noon + s * 1000},7,${on ? 'permissive-Movement-Allowed' : 'stop-And-Remain'},${left},${car}`;
  const span = (a, b, on, end) => Array.from({ length: b - a }, (_, i) => row(a + i, on, (end - a - i) * 10));
  const head = '\uFEFFDATA_ID,TRSM_UTC_TIME,ITST_ID,NT_PDSG_STAT_NM,NT_PDSG_RMDR_CS,ET_STSG_STAT_NM';
  // 100초에 켜져 130초에 꺼짐. 130~140초 기록이 비어도 남은 시간으로 130초를 압니다
  const r = await changes([head, ...span(140, 200, false, 210), ...span(60, 100, false, 100), ...span(100, 125, true, 130)]);
  assert.equal(r.date, '2026-12-22'); assert.deepEqual(r.sig['7 NT'], [[99.5], [130], 0]);
  const bad = await changes([head, row(10, false, 10), row(11, true, 300, 'protected-Movement-Allowed'), row(12, true, 290)]);
  assert.equal(bad.sig['7 NT'][2], 0.5);
  await assert.rejects(changes(['a,b,c', '1,2,3']));
});

test('시간표: 두 날의 기록에서 주기·위상·초록 길이를 찾고, 들쭉날쭉하면 버린다', () => {
  const [a, b] = beat(140, 33, 31, 36000, 37800), odd = a.filter((_, i) => i % 5 !== 3); // 군데군데 빠진 날
  assert.deepEqual(fit([[a, b], [a, b]]), [140, 33, 31]);
  assert.deepEqual(fit([[odd, b], [a.slice(0, 6), b.slice(0, 6)]]), [140, 33, 31]);
  assert.equal(fit([[a, b]]), null);                                                        // 하루로는 믿지 않음
  assert.equal(fit([[a, b], [a.map((s, i) => s + (i % 3) * 9), b]]), null);
  assert.equal(fit([[a, b], [a, b], [a, b], [a, b], [a.map((s) => s + 20), b.map((s) => s + 20)]]), null); // 하루라도 어긋나면 버림
});

test('시간표: 계획이 바뀌는 때는 비우고, 이어지는 칸은 합친다', () => {
  const t = table([beat(140, 33, 31), null, beat(140, 33, 31)]); assert.equal(t.length, 1); assert.deepEqual(t[0].slice(2), [140, 33, 31]);
  assert.deepEqual(table([beat(140, 33, 31)]), []);
  const [x, y] = [beat(140, 33, 31, 0, 43200), beat(120, 10, 40, 43200)], d = [[...x[0], ...y[0]], [...x[1], ...y[1]]];
  const two = table([d, d]); assert.deepEqual(two.map((r) => r[2]), [140, 120]); assert.ok(two[0][1] <= 720 && two[1][0] >= 720);
});

test('시간표: N 보행 신호는 서쪽 횡단보도에 놓고, 건너는 방향이 다르면 놓지 않는다', () => {
  const c = [127, 37.5], at = (x, y, h) => [c[0] + x / 88300, c[1] + y / 110990, h];
  const west = at(-20, 0, 2), east = at(20, 0, 2), north = at(0, 20, 90);
  assert.deepEqual(place(c, 'NT', [west, east, north]), [west]); assert.deepEqual(place(c, 'ET', [west, east, north]), [north]);
  assert.deepEqual(place(c, 'NT', [at(-20, 0, 90)]), []);
});

test('시간표로 지금 색과 남은 시간을 셈하고, 시간대가 끝난 뒤와 공휴일에는 말하지 않는다', () => {
  const tab = [[[600, 660, 140, 33, 31]], []], ten = noon + 10 * 36e5; // 36000초 = 140 × 257 + 20 → 위상 33까지 13초
  const s = S.fromTable(tab, ten);
  assert.equal(s.on, false); assert.equal(s.end - ten, 13e3); assert.equal(s.red, 109);
  assert.deepEqual([S.fromTable(tab, ten + 14e3).on, S.stateAt(s, ten + 14e3).on], [true, true]);
  assert.equal(S.fromTable(tab, ten - 1000), null); assert.equal(S.fromTable(tab, ten + 4 * 864e5), null);
  assert.equal(S.plan(s, ten, 70 * 60, 1, 3).state, null);                         // 70분 뒤는 시간표 밖
  assert.ok(S.plan(s, ten, 60, 1, 3).state);
  assert.equal(S.fromTable([[[0, 1440, 140, 33, 31]], []], Date.parse('2026-12-25T03:00:00Z')), null);
});

test('검증: 3초 늦게 켜진 날은 치우침 3초, 같은 색 비율은 그만큼 낮아진다', () => {
  const rows = [[600, 660, 120, 10, 30]], same = check(rows, beat(120, 10, 30)), late = check(rows, beat(120, 13, 30));
  assert.deepEqual([...new Set(same.on)], [0]); assert.equal(same.sec[0], same.sec[1]); assert.equal(same.on.length, 30);
  assert.deepEqual([...new Set(late.on)], [3]); assert.deepEqual([...new Set(late.off)], [3]);
  assert.ok(Math.abs(late.sec[0] / late.sec[1] - 114 / 120) < 0.01);
});

test('한 주기에 초록불이 두 번: 시간표를 찾고, 다음 색과 기다리는 시간을 차례대로 셈한다', () => {
  const [a, b] = [beat(160, 20, 36, 36000, 37800), beat(160, 70, 36, 36000, 37800)], two = [[...a[0], ...b[0]].sort((x, y) => x - y), [...a[1], ...b[1]].sort((x, y) => x - y)], some = [two[0].filter((_, i) => i % 3), two[1].filter((_, i) => i % 4)];
  assert.deepEqual(fit([two, some]), [160, 20, 36, 70, 36]);
  const g = beat(150, 33, 30, 36000, 37800), pick = (...n) => [n.map((i) => g[0][i]), n.map((i) => g[1][i])];
  assert.deepEqual(fit([pick(0, 3, 7), pick(2, 7), pick(1, 6, 10)]), [150, 33, 30]);         // 드문 기록에서도 약수(75, 50)가 아닌 150
  const tab = [[[600, 660, 160, 20, 36, 70, 36]], []], ten = noon + 36000e3, s = S.fromTable(tab, ten); // 36000 = 160 × 225 → 위상 20까지 20초
  assert.deepEqual([s.on, s.end - ten, s.after], [false, 20e3, [36, 14, 36, 74]]);
  for (let u = 0; u < 400; u += 7) { const x = S.stateAt(s, ten + u * 1e3), y = S.stateAt(S.fromTable(tab, ten + u * 1e3), ten + u * 1e3); assert.equal(x.on, y.on, u); assert.ok(Math.abs(x.left - y.left) < 1e-6, u); }
  const p = S.plan(s, ten, 54, 1, 1); assert.equal(p.state.on, true); assert.ok(Math.abs(p.wait - 16) < 0.1); // 첫 초록이 2초 남아 못 건너지만, 14초 뒤 다시 켜집니다
});

test('원본과 견주기: 바뀌는 순간은 세지 않고, 초록 예측이 5% 넘게 빨강이면 뺀다', () => {
  const one = [600, 660, 160, 20, 36], two = [...one, 70, 36];
  assert.deepEqual([36000 + 21, 36000 + 30, 36000 + 80].map((s) => guess(one, s)), [null, 1, 0]); assert.equal(guess(two, 36000 + 80), 1);
  assert.deepEqual([wrong([95, 5, 900, 0]), wrong([90, 10, 900, 0]), wrong([95, 0, 900, 30]), wrong([20, 0, 900, 0])], [false, true, true, null]);
});
