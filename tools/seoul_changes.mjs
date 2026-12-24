// 서울 T-Data "신호제어기 신호 및 잔여시간 정보"(data_id 10382, CC BY) 하루치에서 보행 신호가 바뀐 시각만 뽑습니다.
// unzip -p signalPhaseTimeFusion_20261222.zip | node tools/seoul_changes.mjs > 20261222.json
// 결과: {date, sig: {"교차로번호 방향": [[초록 켜진 시각...], [초록 꺼진 시각...], 겹침]}} (한국 시각 자정부터 센 초)
// 겹침 = 보행 초록불일 때 그 횡단보도를 가로지르는 직진 차량도 초록이던 비율. 크면 방향이 잘못 적힌 신호입니다
import { createInterface } from 'node:readline';
const DAY = 86400, KST = 9 * 3600, GAP = 3; // 앞뒤 기록이 3초 안이면 그 가운데를 바뀐 시각으로 봅니다(오차 1.5초 이하). 더 비었으면 앞 기록의 남은 시간으로 셉니다
const DIRS = ['NT', 'NE', 'ET', 'SE', 'ST', 'SW', 'WT', 'NW'];
const color = (s) => (s === 'stop-And-Remain' ? 0 : s.endsWith('Movement-Allowed') ? 1 : null); // 꺼짐·점검 등은 모름

export async function changes(lines) {
  // 기록은 1분쯤 되는 묶음으로 흩어져 있어서, 같은 색이 이어진 토막 [처음, 끝, 색, 남은 시간으로 센 끝]을 모두 모은 뒤 시간순으로 잇습니다
  const runs = new Map(), sig = {}; let cols, it, at, midnight, rows = 0;
  for await (const line of lines) {
    const v = line.split(',');
    if (!cols) {
      const head = v.map((x) => x.replace(/^\uFEFF|"/g, '')); it = head.indexOf('ITST_ID'); at = head.indexOf('TRSM_UTC_TIME');
      cols = head.flatMap((k, i) => (k.endsWith('_PDSG_STAT_NM') ? [[k.slice(0, 2), i, head.indexOf(k.replace('STAT_NM', 'RMDR_CS')), [2, 6].map((n) => head.indexOf(DIRS[(DIRS.indexOf(k.slice(0, 2)) + n) % 8] + '_STSG_STAT_NM')).filter((x) => x >= 0)]] : []));
      if (it < 0 || at < 0 || !cols.length) throw new Error('열 이름이 달라요: ' + head.slice(0, 12));
      continue;
    }
    if (++rows % 1e7 === 0) console.error(`[INFO] ${rows / 1e6}백만 줄`);
    const t = +v[at] / 1000; if (!(t > 1e9)) continue;
    midnight ??= Math.floor((t + KST) / DAY) * DAY - KST;
    for (const [d, i, j, cars] of cols) {
      if (!v[i]) continue;
      const k = v[it] + ' ' + d, on = color(v[i]), left = v[j] / 10, end = left > 0 && left < 300 ? t + left : NaN; // 36001 = 모름
      let list = runs.get(k); if (!list) runs.set(k, (list = Object.assign([], { green: 0, clash: 0 })));
      if (on) { list.green++; if (cars.some((c) => v[c]?.endsWith('Movement-Allowed'))) list.clash++; }
      const p = list.at(-1);
      if (p && p[2] === on && t >= p[1] && t - p[1] <= GAP) { p[1] = t; p[3] = end; } else list.push([t, t, on, end]);
    }
  }
  if (midnight === undefined) throw new Error('읽은 줄이 없어요');
  for (const [k, list] of runs) {
    const out = [[], []]; let p;
    for (const r of list.sort((a, b) => a[0] - b[0])) {
      if (p && r[2] !== null && p[2] !== null && r[2] !== p[2]) {
        const when = r[0] - p[1] <= GAP ? (p[1] + r[0]) / 2 : p[3] <= r[0] + 1 ? p[3] : NaN;
        if (when) out[r[2] ? 0 : 1].push(+(when - midnight).toFixed(1));
      }
      if (!p || r[1] > p[1]) p = r;
    }
    if (out[0].length) sig[k] = [...out, +(list.clash / list.green || 0).toFixed(3)];
  }
  return { date: new Date((midnight + KST) * 1000).toISOString().slice(0, 10), rows, sig };
}
if (process.argv[1]?.endsWith('seoul_changes.mjs')) {
  const r = await changes(createInterface({ input: process.stdin, crlfDelay: Infinity }));
  console.error('[INFO]', { 날짜: r.date, 줄: r.rows, 신호: Object.keys(r.sig).length }); console.log(JSON.stringify(r));
}
