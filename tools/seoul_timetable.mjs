// 여러 날의 신호 기록(tools/seoul_changes.mjs의 결과)을 횡단보도별 시간표로 만듭니다.
// node tools/seoul_timetable.mjs v2xCrossroadMapInformation.csv 20261221.json 20261222.json ... → data/clock.json
// 서울 신호는 자정을 기준으로 정해진 주기로 돕니다: 초록이 켜지는 시각 = 위상 + 주기 × n
// 다음으로 tools/seoul_verify.mjs로 원본과 견주어, 초록이라고 했는데 빨강인 시간대를 뺍니다
// 끝에 --check 20261223.json을 붙이면 파일을 쓰지 않고, 그날 실제 기록과 얼마나 맞는지 셉니다. 시간표에 넣지 않은 날로 하세요
// 평일끼리, 주말끼리 두 날 이상에서 주기·위상·초록 길이가 같은 시간대만 남깁니다. 감응식이거나 날마다 다른 곳은 버립니다.
import { readFileSync, writeFileSync } from 'node:fs';
import { parse } from './import_cycles.mjs';
import { meters, bearing, idOf, join } from '../signal.js';
const SLOT = 600, SLOTS = 86400 / SLOT, SIDE = 600; // 10분 칸마다 앞뒤 10분을 더해 30분을 봅니다
const DIR = { NT: 0, NE: 45, ET: 90, SE: 135, ST: 180, SW: 225, WT: 270, NW: 315 };
const mod = (a, n) => ((a % n) + n) % n, turn = (a, b, n) => Math.abs(mod(a - b + n / 2, n) - n / 2), mid = (a) => [...a].sort((x, y) => x - y)[a.length >> 1];

// 주기 c로 접었을 때 4초 안에 가장 많이 모이는 자리
function peak(starts, c) {
  const r = starts.map((s) => mod(s, c)).sort((x, y) => x - y), n = r.length; let best = [0, 0];
  for (let i = 0, j = 0; i < n; i++) { while (j < i + n && r[j % n] + (j >= n ? c : 0) - r[i] <= 4) j++; if (j - i > best[0]) best = [j - i, i]; }
  const [k, i] = best; return mod(mid(Array.from({ length: k }, (_, q) => r[(i + q) % n] + (i + q >= n ? c : 0))), c);
}
// 그 시간대의 [주기, 위상, 초록 길이] 또는 한 주기에 두 번 켜지면 [주기, 위상, 초록, 위상, 초록]. 규칙적이지 않으면 null
// days = 날마다 [켜진 시각들, 꺼진 시각들]. 기록이 군데군데 빠져 있어서 여러 날을 모아 봅니다. 서울의 주기는 5초 단위입니다(찾은 주기의 99.9%)
// 주기의 약수로도 맞아 보이므로 긴 주기부터 봅니다. 두 배 주기가 우연히 맞으려면 켜진 시각이 모두 짝수 번째여야 합니다
export function fit(days) {
  const all = days.flatMap(([s]) => s);
  for (const twice of [false, true]) {
    if (all.length < (twice ? 12 : 8)) return null;
    for (let c = 300; c >= 40; c -= 5) {
      const near = (p) => (s) => turn(s, p, c) <= 2, p = [peak(all, c)], hits = all.filter(near(p[0])).length;
      if (hits < all.length * (twice ? 0.3 : 0.9)) continue;
      if (twice) {
        const rest = all.filter((s) => turn(s, p[0], c) > 4); if (rest.length < all.length * 0.2) continue;
        p.push(peak(rest, c)); p.sort((x, y) => x - y);
      }
      const ok = (s) => p.some((x) => near(x)(s)), n = days.map(([s]) => s.filter(ok).length), sum = n.reduce((x, y) => x + y, 0);
      if (sum < all.length * 0.9 || sum - Math.max(...n) < 3 || days.some(([s], i) => s.length > 1 && n[i] < s.length * 0.8)) continue; // 한 날을 빼도 셋 이상, 어긋나는 날이 없을 때만
      const out = [c];
      for (const [i, x] of p.entries()) {
        const room = twice ? mod(p[1 - i] - x, c) : c, g = days.flatMap(([s, e]) => s.filter(near(x)).map((t) => e.find((y) => y > t) - t)).filter((v) => v < room), green = mid(g); // 꺼진 때를 놓치면 다음 초록까지 이어져 보입니다
        if (g.length < (twice ? 3 : 5) || !(green >= 5) || g.filter((v) => Math.abs(v - green) <= 2).length < g.length * 0.8) break;
        out.push(x, green);
      }
      if (out.length === p.length * 2 + 1) return out;
    }
  }
  return null;
}
// 날들 → [[시작 분, 끝 분, 주기, 위상, 초록(, 위상, 초록)]...]
export function table(days) {
  const out = [];
  for (let i = 0; i < SLOTS; i++) {
    const a = i * SLOT - SIDE, b = (i + 1) * SLOT + SIDE, part = days.filter(Boolean).map(([s, e]) => [s.filter((x) => x >= a && x < b), e.filter((x) => x >= a && x < b + 300)]).filter(([s]) => s.length), at = (i * SLOT) / 60;
    const all = part.flatMap(([s]) => s); if (!all.some((x) => x < i * SLOT + 300) || !all.some((x) => x > (i + 1) * SLOT - 300)) continue; // 칸의 한쪽이 비면 쓰지 않습니다
    const v = fit(part), p = out.at(-1); if (!v) continue;
    const row = v.map((x, k) => (k % 2 ? Math.round(x) % v[0] : Math.round(x)));
    if (p && p[1] === at && p.length === row.length + 2 && row.every((x, k) => turn(x, p[k + 2], k ? row[0] : 1e6) <= (k ? 2 : 0))) p[1] = at + SLOT / 60; else out.push([at, at + SLOT / 60, ...row]);
  }
  return out;
}
// 방향 코드 → 횡단보도: 'N' 보행 신호는 북쪽에서 오는 차와 함께 켜지고, 그 차의 오른쪽인 서쪽 횡단보도에 있습니다.
// 차량 신호와 맞대어 확인한 규칙입니다: 직진이 가로지르는데 함께 초록인 경우 0.6%, 맞은편 좌회전이 가로지르는데 함께 초록인 경우 1.3%
// codes = 이 교차로에 있는 보행 신호 방향 모두
export function place(center, code, points, codes = []) {
  const side = mod(DIR[code] - 90, 360), all = points.map((p) => ({ p, d: meters(center, p), off: turn(bearing(center, p), side, 360), skew: typeof p[2] === 'number' ? turn(p[2], DIR[code], 180) : null }));
  let near = all.filter(({ d, off, skew }) => d >= 6 && d <= 55 && (skew === null ? off <= 35 : skew <= 35 && off <= 60)); // 건너는 방향까지 맞으면 비스듬한 교차로도 받습니다
  if (!near.length && !codes.includes(Object.keys(DIR).find((k) => DIR[k] === mod(DIR[code] + 180, 360)))) near = all.filter(({ d, skew }) => d < 12 && skew !== null && skew <= 25); // 교차로 가운데에 하나만 있는 횡단보도
  return near.sort((x, y) => x.d - y.d).filter(({ d }, i, v) => d - v[0].d <= 15).map(({ p }) => p); // 중앙분리대에서 나뉜 점은 둘 다
}
// 시간표의 예측과 그날 실제 기록: 초록이 켜지고 꺼진 시각의 차이(초, +면 실제가 늦음), 1초마다 본 색이 같은 비율
export function check(rows, [starts, ends]) {
  const on = [], off = [], sec = [0, 0], all = [...starts.map((s) => [s, 1]), ...ends.map((s) => [s, 0])].sort((a, b) => a[0] - b[0]);
  const gap = (t, p, c) => mod(t - p + c / 2, c) - c / 2, row = (t) => rows.find((x) => t >= x[0] * 60 && t < x[1] * 60);
  all.forEach(([t, green], i) => {
    const x = row(t), e = all[i + 1]?.[0]; if (!x) return;
    const p = x.length > 5 ? [[x[3], x[4]], [x[5], x[6]]] : [[x[3], x[4]]];
    (green ? on : off).push(p.map(([a, g]) => gap(t, a + (green ? 0 : g), x[2])).sort((a, b) => Math.abs(a) - Math.abs(b))[0]);
    if (e - t < x[2]) for (let u = Math.ceil(t); u < e; u++) { sec[1]++; if ((p.some(([a, g]) => mod(u - a, x[2]) < g) ? 1 : 0) === green) sec[0]++; }
  });
  return { on, off, sec };
}

if (process.argv[1]?.endsWith('seoul_timetable.mjs')) {
  const args = process.argv.slice(2), test = args.includes('--check') && args.splice(args.indexOf('--check'), 2)[1], [map, ...files] = args, read = (f) => JSON.parse(readFileSync(f, 'utf8'));
  const days = files.map(read).map((d) => ({ ...d, rest: [0, 6].includes(new Date(d.date + 'T00:00Z').getUTCDay()) })), data = new URL('../data/', import.meta.url);
  const [osm, seoul] = ['crossings', 'seoul'].map((f) => read(new URL(f + '.json', data))), points = join(osm, seoul).map((p) => { // OSM 횡단보도에는 방향이 없어서, 바로 옆 서울시 자료의 방향을 빌립니다
    if (typeof p[2] === 'number') return p;
    const q = seoul.filter((x) => typeof x[2] === 'number' && Math.abs(x[1] - p[1]) < 2e-4 && Math.abs(x[0] - p[0]) < 2e-4).map((x) => [meters(p, x), x[2]]).sort((a, b) => a[0] - b[0]);
    return q[0]?.[0] < 12 && q.every(([d, h]) => d > q[0][0] + 8 || turn(h, q[0][1], 180) < 30) ? [p[0], p[1], q[0][1]] : p;
  });
  const center = new Map(parse(readFileSync(map)).map((r) => [r.ITST_ID, [+r.MAP_CTPT_INT_LOT, +r.MAP_CTPT_INT_LAT]]));
  const keys = [...new Set(days.flatMap((d) => Object.keys(d.sig)))], count = { 신호: keys.length, 위치없음: 0, 방향어긋남: 0, 규칙없음: 0, 횡단보도없음: 0, 신호사용: 0 };
  const tables = [], sig = [], at = {}, far = {}, real = test && read(test), sum = { on: [], off: [], sec: [0, 0] };
  for (const k of keys) {
    const [id, code] = k.split(' '), c = center.get(id); if (!c) { count.위치없음++; continue; }
    if (days.some((d) => d.sig[k]?.[2] > 0.05)) { count.방향어긋남++; continue; }
    const t = [false, true].map((rest) => table(days.filter((d) => d.rest === rest).map((d) => d.sig[k]))); if (!t[0].length && !t[1].length) { count.규칙없음++; continue; }
    if (test) { const x = real.sig[k] && check(t[+[0, 6].includes(new Date(real.date + 'T00:00Z').getUTCDay())], real.sig[k]); if (x) { sum.on.push(x.on); sum.off.push(x.off); sum.sec[0] += x.sec[0]; sum.sec[1] += x.sec[1]; } }
    const near = place(c, code, points.filter((p) => Math.abs(p[0] - c[0]) < 1e-3 && Math.abs(p[1] - c[1]) < 1e-3), keys.filter((x) => x.startsWith(id + ' ')).map((x) => x.split(' ')[1])); if (!near.length) { count.횡단보도없음++; continue; }
    count.신호사용++; tables.push(t); sig.push(k);
    for (const p of near) { // 두 교차로 사이라면 가까운 쪽. 한 교차로의 두 신호가 같은 횡단보도를 가리키면 어느 쪽인지 몰라 비웁니다
      const n = idOf(p), d = meters(c, p), was = far[n];
      if (was?.id === id) at[n] = null; else if (!was || d < was.d) { far[n] = { id, d }; at[n] = tables.length - 1; }
    }
  }
  for (const n in at) if (at[n] === null) delete at[n];
  if (test) {
    const pct = (a, n) => +(100 * a.filter((v) => Math.abs(v) <= n).length / a.length).toFixed(1), show = (a) => ({ 횟수: a.length, 치우침: mid(a), '±1초': pct(a, 1), '±2초': pct(a, 2), '±4초': pct(a, 4) });
    const bad = sum.on.filter((a) => a.length > 9).map((a) => pct(a, 4));
    console.error('[INFO]', real.date, { 켜짐: show(sum.on.flat()), 꺼짐: show(sum.off.flat()), 같은색: +(100 * sum.sec[0] / sum.sec[1]).toFixed(1), 견준신호: bad.length, '±4초가 절반도 안 맞는 신호': bad.filter((v) => v < 50).length });
  } else writeFileSync(new URL('clock.json', data), JSON.stringify({ days: days.map((d) => d.date), at, sig, tables }));
  console.error('[INFO]', { ...count, 횡단보도: Object.keys(at).length });
}
