// data/clock.json의 예측을 원본 기록과 1초마다 견주고, 자주 틀리는 줄(시간대)을 뺍니다.
// 버튼을 눌러야 켜지는 신호처럼 어떤 날에는 초록불이 빠지는 곳을 걸러 냅니다.
// 1) 날마다: unzip -p signalPhaseTimeFusion_20261222.zip | node tools/seoul_verify.mjs > v22.json
// 2) 모아서: node tools/seoul_verify.mjs --drop v21.json v22.json ... → data/clock.json을 고쳐 씁니다
import { readFileSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
const FILE = new URL('../data/clock.json', import.meta.url), DAY = 86400, KST = 9 * 3600, EDGE = 3; // 바뀌는 순간의 앞뒤 3초는 세지 않습니다
const mod = (a, n) => ((a % n) + n) % n, gap = (a, c) => Math.abs(mod(a + c / 2, c) - c / 2);
const color = (s) => (s === 'stop-And-Remain' ? 0 : s.endsWith('Movement-Allowed') ? 1 : null);

// 줄 [시작 분, 끝 분, 주기, 위상, 초록(, 위상, 초록)]의 s초 예측: 1 초록, 0 빨강, null 바뀌는 순간 가까이
export function guess(row, s) {
  const c = row[2], p = row.length > 5 ? [[row[3], row[4]], [row[5], row[6]]] : [[row[3], row[4]]];
  if (p.some(([a, g]) => gap(s - a, c) <= EDGE || gap(s - a - g, c) <= EDGE)) return null;
  return p.some(([a, g]) => mod(s - a, c) < g) ? 1 : 0;
}
// n = [초록→초록, 초록→빨강, 빨강→빨강, 빨강→초록] (예측→실제). 초록 예측이 5% 넘게 빨강이거나, 빨강 예측이 2% 넘게 초록이면 틀린 줄. 견준 것이 적으면(초록 60초 미만) 모름
export const wrong = ([gg, gr, rr, rg]) => (gg + gr < 60 ? null : gr > (gg + gr) * 0.05 || rg > (rr + rg) * 0.02);

if (process.argv[1]?.endsWith('seoul_verify.mjs')) {
  const clock = JSON.parse(readFileSync(FILE, 'utf8')), args = process.argv.slice(2);
  if (args[0] === '--drop') {
    const sum = {}, count = { 맞음: 0, 틀림: 0, 모름: 0 };
    for (const f of args.slice(1)) for (const [k, n] of Object.entries(JSON.parse(readFileSync(f, 'utf8')).rows)) n.forEach((x, i) => { (sum[k] ||= [0, 0, 0, 0])[i] += x; });
    clock.tables = clock.tables.map((t, i) => t.map((rows, rest) => rows.filter((r) => {
      const w = wrong(sum[[i, rest, r[0]].join()] || [0, 0, 0, 0]); count[w === null ? '모름' : w ? '틀림' : '맞음']++; return w === false; // 확인하지 못한 줄도 뺍니다
    })));
    for (const [id, i] of Object.entries(clock.at)) if (!clock.tables[i].flat().length) delete clock.at[id];
    writeFileSync(FILE, JSON.stringify(clock)); console.error('[INFO]', { ...count, 횡단보도: Object.keys(clock.at).length });
  } else {
    const index = new Map(clock.sig.map((k, i) => [k, i])), rows = {}; let cols, it, at, midnight, rest;
    for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
      const v = line.split(',');
      if (!cols) { const h = v.map((x) => x.replace(/^\uFEFF|"/g, '')); it = h.indexOf('ITST_ID'); at = h.indexOf('TRSM_UTC_TIME'); cols = h.flatMap((k, i) => (k.endsWith('_PDSG_STAT_NM') ? [[k.slice(0, 2), i]] : [])); if (it < 0 || at < 0 || !cols.length) throw new Error('열 이름이 달라요'); continue; }
      const t = +v[at] / 1000; if (!(t > 1e9)) continue;
      if (midnight === undefined) { midnight = Math.floor((t + KST) / DAY) * DAY - KST; rest = +[0, 6].includes(new Date((midnight + KST) * 1000).getUTCDay()); }
      const s = t - midnight;
      for (const [d, c] of cols) {
        const real = v[c] ? color(v[c]) : null, i = real === null ? undefined : index.get(v[it] + ' ' + d); if (i === undefined) continue;
        const row = clock.tables[i][rest].find((r) => s >= r[0] * 60 && s < r[1] * 60), g = row ? guess(row, s) : null; if (g === null) continue;
        (rows[[i, rest, row[0]].join()] ||= [0, 0, 0, 0])[g ? (real ? 0 : 1) : real ? 3 : 2]++;
      }
    }
    const all = Object.values(rows).reduce((a, n) => a.map((x, i) => x + n[i]), [0, 0, 0, 0]);
    console.error('[INFO]', new Date((midnight + KST) * 1000).toISOString().slice(0, 10), { '색이 같음 %': +(100 * (all[0] + all[2]) / all.reduce((a, b) => a + b)).toFixed(2), '초록이라 했는데 빨강 %': +(100 * all[1] / (all[0] + all[1])).toFixed(2), '빨강이라 했는데 초록 %': +(100 * all[3] / (all[2] + all[3])).toFixed(2) });
    console.log(JSON.stringify({ rows }));
  }
}
