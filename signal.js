// 신호 계산만 담당합니다. DOM·네트워크를 쓰지 않으므로 node로 바로 시험할 수 있습니다.
// 시간: epoch ms, 길이: 초, 거리: m, 좌표: [lon, lat] (WGS84)

export const NEED = 10;        // 건너기 시작하려면 초록불이 최소 이만큼 남아야 합니다 (초)
const RUN_LIMIT = 500;         // 이보다 멀면 뛰라고 하지 않습니다 (m)
const SHORT_WAIT = 15;         // 이만큼만 기다리면 되면 서두르라고 하지 않습니다 (초)
const DAY = 864e5, KST = 9 * 36e5;
const SLOT = 90 * 60e3;        // 잰 시각에서 ±90분 안에서만 그 값을 씁니다. 시간대별로 신호 계획이 바뀝니다
const mod = (a, n) => ((a % n) + n) % n;

// ---------- 걸음 속도 ----------
// 성별('m'|'f')과 키(cm)로 어림한 속도(m/s). 개인차가 크므로 안내용 근삿값입니다.
//  걷기: 키 × 0.78~0.79. 172cm 남성 1.34, 160cm 여성 1.26
//        (Bohannon 1997 편안한 걸음 평균 1.27~1.46 m/s. 바깥에서는 조금 느리다고 보고 아래쪽에 맞춤)
//  빨리: 걷기 × 1.35 (같은 논문의 최대 걸음 평균 1.75~2.53 m/s보다 낮아 이어서 걸을 수 있는 정도)
//  뛰기: 키 × 1.5(남) / 1.4(여). 가벼운 조깅 시속 8~9km를 가정한 값으로, 문헌 근거는 없습니다
export function paces(sex, cm) {
  const h = cm / 100, walk = h * (sex === 'f' ? 0.79 : 0.78);
  return { walk, fast: walk * 1.35, run: h * (sex === 'f' ? 1.4 : 1.5) };
}

// 지금 어떻게 가면 되는지: go 건널 수 있음 / hold 앞에서 기다림 / walk 걷기 / fast 빨리 걷기 / run 뛰기 / miss 뛰어도 못 잡음 / slow 서두를 필요 없음
export function advise(p, left, pace) {
  if (!p.state) return null;
  if (left < 15) return p.wait === 0 && p.open ? 'go' : 'hold'; // 도착할 때 초록불이어도 지금 빨간불이면 기다립니다
  if (p.wait === 0) return 'walk';
  if (p.wait != null && p.wait <= SHORT_WAIT) return 'slow';
  if (!p.hurry || p.hurry > pace.run) return 'miss';
  if (p.hurry <= pace.fast) return 'fast';
  return left <= RUN_LIMIT ? 'run' : 'slow';
}

// ---------- 신호 상태 ----------
// sig = {on, end, green?, red?, err?, after?} : 지금 색(on=초록), 그 색이 끝나는 시각, 초록·빨강 길이
// after = 한 주기에 초록불이 두 번이면, 지금 색 다음부터 차례대로 [길이...] (색은 번갈아 바뀜)

export function stateAt(sig, t) {
  if (!sig) return null;
  if (t < sig.end) return { on: sig.on, left: (sig.end - t) / 1000 };
  if (sig.after) {
    let e = mod((t - sig.end) / 1000, sig.after.reduce((a, b) => a + b, 0));
    for (const [i, len] of sig.after.entries()) { if (e < len) return { on: (i % 2 === 0) !== sig.on, left: len - e }; e -= len; }
  }
  if (!sig.green || !sig.red) return null;            // 주기를 모르면 다음 색부터는 말하지 않습니다
  const c = sig.green + sig.red, e = mod((t - sig.end) / 1000, c);
  const first = sig.on ? sig.red : sig.green;
  return e < first ? { on: !sig.on, left: first - e } : { on: sig.on, left: c - e };
}

// 초록불 s가 끝나고 다음 초록불까지(초). 모르면 null
const turnOn = (sig, s, t) => (sig.after ? s.left + stateAt(sig, t + s.left * 1000 + 1).left : sig.red ? s.left + sig.red : null);

// from에 출발해 dist를 speed로 걸을 때 도착 시점의 신호와, max 이하로 서두르면 잡을 수 있는 초록불(hurry = 필요한 최소 속도)
// open = 지금 켜진 초록불이 도착할 때까지 이어짐, next = 지금부터 다음 초록불이 켜질 때까지(초)
export function plan(sig, from, dist, speed, max) {
  const arrive = from + (dist / speed) * 1000, s = arrive > sig.until ? null : stateAt(sig, arrive); // until: 시간대가 바뀌면 신호 계획도 바뀝니다
  if (!s) return { arrive, state: null, wait: null };
  const slack = sig.err || 0, now = stateAt(sig, from);
  const open = now.on && from + now.left * 1000 > arrive, next = now.on ? turnOn(sig, now, from) : now.left;
  const need = Math.min(NEED, (sig.green || NEED * 2) / 2);
  const ok = (t) => { const x = stateAt(sig, t); return x?.on && x.left >= need + slack; };
  if (ok(arrive)) return { arrive, state: s, wait: 0, open, next };
  const wait = s.on ? turnOn(sig, s, arrive) : s.left;
  let hurry = null;
  for (let t = arrive - 1000; dist / ((t - from) / 1000) <= max && t > from; t -= 1000)
    if (ok(t)) { hurry = dist / ((t - from) / 1000); break; }
  return { arrive, state: s, wait, hurry, open, next };
}

// ---------- 직접 잰 신호 ----------
// rec = {anchor: 초록불이 켜진 시각, green, red, cycErr: 주기 1회당 오차(초), days: 다른 날에도 맞은 횟수}

const dayNo = (t) => Math.floor((t + KST) / DAY);
const weekend = (t) => [0, 6].includes(new Date(t + KST).getUTCDay());
const todGap = (a, b) => { const d = mod(a - b, DAY); return Math.min(d, DAY - d); };

export const findRecord = (recs, t) => (recs || [])
  .filter((r) => weekend(r.anchor) === weekend(t) && todGap(r.anchor, t) <= SLOT)
  .sort((a, b) => todGap(a.anchor, t) - todGap(b.anchor, t))[0] || null;

// 다른 날에는 "신호 계획이 매일 같은 시각에 같은 위상으로 돈다"고 가정합니다.
// 가정이 맞는지는 다른 날 다시 눌렀을 때(days) 드러나므로, 그 전까지는 verified=false 입니다.
export function fromRecord(rec, t) {
  if (!rec) return null;
  const days = dayNo(t) - dayNo(rec.anchor), a = rec.anchor + days * DAY, c = rec.green + rec.red;
  const e = mod((t - a) / 1000, c), on = e < rec.green;
  const err = 1 + (Math.abs(t - a) / 1000 / c) * rec.cycErr;
  return {
    on, end: t + (on ? rec.green - e : c - e) * 1000, green: rec.green, red: rec.red, err,
    days, verified: days === 0 || rec.days > 0, stale: err > Math.min(12, rec.green / 2),
  };
}

// ---------- 서울시 기록으로 만든 시간표 ----------
// table = [평일, 주말], 각각 [[시작 분, 끝 분, 주기, 위상, 초록 길이]...]. 한 주기에 두 번 켜지면 뒤에 위상과 초록 길이가 하나 더. 만드는 법은 tools/seoul_timetable.mjs
// 공휴일에 어느 시간표로 도는지는 확인하지 못했으므로 쓰지 않습니다
const HOLIDAYS = new Set('2026-12-25 2027-01-01 2027-02-08 2027-02-09 2027-03-01 2027-05-03 2027-05-05 2027-05-13 2027-07-19 2027-08-16 2027-09-14 2027-09-15 2027-09-16 2027-10-04 2027-10-11 2027-12-27'.split(' '));
export function fromTable(table, t) {
  if (!table || HOLIDAYS.has(new Date(t + KST).toISOString().slice(0, 10))) return null;
  const s = mod(t + KST, DAY) / 1000, row = table[+weekend(t)].find((r) => s >= r[0] * 60 && s < r[1] * 60);
  if (!row) return null;
  const [, end, c, phase, green, phase2, green2] = row, e = mod(s - phase, c), until = t + (end * 60 - s) * 1000;
  if (phase2 === undefined) { const on = e < green; return { on, end: t + (on ? green - e : c - e) * 1000, green, red: c - green, err: 2, until }; }
  const gap = mod(phase2 - phase, c), len = [green, gap - green, green2, c - gap - green2]; let i = 0, left = len[0] - e;
  while (left <= 0) left += len[++i];
  return { on: i % 2 === 0, end: t + left * 1000, green: Math.min(green, green2), err: 2, until, after: [1, 2, 3, 4].map((k) => len[(i + k) % 4]) };
}

// ---------- 여럿이 잰 신호 ----------
// rows = [{u: 기기 구분, anchor, green, red, cycErr}] (이 휴대폰 시계 기준)

// 두 기록이 같은 신호인지: true 맞음 / false 어긋남 / null 비교할 수 없음.
// 잰 때가 멀면 주기 오차가 쌓여 우연히 맞을 수 있으므로, 쌓인 오차가 8초를 넘으면 판단하지 않습니다
export function same(a, b) {
  if (a.cycErr > b.cycErr) [a, b] = [b, a];
  if (weekend(a.anchor) !== weekend(b.anchor) || todGap(a.anchor, b.anchor) > SLOT) return null;
  const c = a.green + a.red;
  if (Math.abs(a.green - b.green) > 2 || Math.abs(c - b.green - b.red) > 2) return false;
  const el = (mod(b.anchor - a.anchor + DAY / 2, DAY) - DAY / 2) / 1000, n = Math.round(el / c);
  return Math.abs(n) * a.cycErr > 8 ? null : Math.abs(el - n * c) <= 4;
}

// 지금 쓸 묶음을 고릅니다: 두 기기 이상이 맞은 묶음 → 최근 값. weak = 아직 믿기 이른 값(점선)
export function agreed(rows, t) {
  const pool = (rows || []).filter((r) => weekend(r.anchor) === weekend(t) && todGap(r.anchor, t) <= SLOT);
  if (!pool.length) return null;
  const best = pool.map((b) => {
    const list = pool.filter((x) => x === b || same(b, x));
    return { list, devs: new Set(list.map((x) => x.u)).size, last: Math.max(...list.map((x) => x.anchor)) };
  }).sort((a, b) => (b.devs > 1) - (a.devs > 1) || b.last - a.last || b.devs - a.devs)[0];
  const rec = [...best.list].sort((a, b) => fromRecord(a, t).err - fromRecord(b, t).err || b.anchor - a.anchor)[0];
  const clash = pool.some((x) => x.anchor > best.last && same(rec, x) === false); // 더 최근 값이 어긋나면 신호가 바뀌었을 수 있습니다
  const sig = fromRecord({ ...rec, days: new Set(best.list.map((x) => dayNo(x.anchor))).size - 1 }, t);
  return { sig, devs: best.devs, clash, weak: best.devs < 2 || clash || !sig.verified || t - best.last > 30 * DAY };
}

// 신호가 바뀌는 순간의 탭을 모아 초록·빨강 길이를 얻습니다
export function tap(draft, on, t) {
  const last = draft.taps.at(-1), d = { ...draft, taps: [...draft.taps, { on, t }].slice(-20) };
  const gap = last && (t - last.t) / 1000;
  if (last && last.on !== on && gap >= 3 && gap < 300) d[last.on ? 'green' : 'red'] = Math.round(gap);
  return d;
}

// 저장: 같은 시간대 기록이 있으면 위상을 다시 맞추고, 주기 오차를 줄입니다
export function save(recs, draft) {
  const last = draft.taps.at(-1), { green, red } = draft;
  if (!last || !(green >= 3) || !(red >= 3)) return null;
  const anchor = last.on ? last.t : last.t - green * 1000;
  const old = findRecord(recs, anchor), rec = { anchor, green, red, cycErr: 1, days: 0, taps: draft.taps }; // 탭 두 번 + 반올림 ≈ 1초
  if (old && old.green === green && old.red === red) {
    const days = dayNo(anchor) - dayNo(old.anchor);
    const el = (anchor - old.anchor - days * DAY) / 1000, c = green + red;
    const n = Math.round(el / c), off = el - n * c;
    if (days) rec.days = Math.abs(off) <= 4 ? old.days + 1 : 0;
    else rec.days = old.days;
    rec.cycErr = old.cycErr;
    // 같은 날 다시 누른 경우: 몇 번째 주기인지 분명할 때만 주기를 고칩니다
    if (!days && n >= 1 && n * old.cycErr < c / 4 && Math.abs(off) <= n * old.cycErr + 2) {
      const cyc = el / n, err = Math.min(old.cycErr, 1 / n);
      const c2 = Math.abs(cyc - Math.round(cyc)) <= err ? Math.round(cyc) : cyc;
      rec.red = +(red + c2 - c).toFixed(2);
      rec.cycErr = err;
    }
  }
  return [...(recs || []).filter((r) => r !== old), rec];
}

// ---------- 실시간 API 응답 ----------
const DIR = { nt: 0, ne: 45, et: 90, se: 135, st: 180, sw: 225, wt: 270, nw: 315 };
const kstTime = (s) => { // "20261208151832" 또는 "2026-12-08 15:18:32"
  const m = String(s ?? '').replace(/\D/g, '').match(/^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)/);
  return m ? Date.UTC(m[1], m[2] - 1, m[3], m[4], m[5], m[6]) - KST : NaN;
};

// 방향별 보행신호만 꺼냅니다. 못 쓰는 값은 null로 남겨 "방향이 있었다"는 사실은 보존합니다.
function pedestrian(row, stat, rem, perSec, stamp, now) {
  const age = now - stamp;
  if (!(age < 60e3 && age > -10e3)) return {};        // 멈춘 장비의 오래된 값
  const out = {};
  for (const k in DIR) {
    const name = row[k + stat], raw = row[k + rem];
    if (!name) continue;
    const on = /Movement-Allowed$/i.test(name) ? true : /^stop-And-Remain$/i.test(name) ? false : null;
    const left = raw === '' || raw == null ? NaN : Number(raw) / perSec, end = stamp + left * 1000;
    // 36001(모름)·255000(모름) 제외. 바뀌는 순간에는 색과 잔여시간이 어긋나 2초 미만도 버립니다
    out[k] = on === null || !(left >= 2 && left < 255) || end - now < 1000 ? null : { on, end };
  }
  return out;
}

// 서울 T-Data: 0.1초 단위
export const parseSeoul = (row, now) =>
  pedestrian(row, 'PdsgStatNm', 'PdsgRmdrCs', 10, Number(row.trsmUtcTime), now);

// 전국 통합: 명세는 모두 "센티초"지만 울산은 1/1000초, 서울은 1/10초로 옵니다. 모르는 지역은 쓰지 않습니다
export function parseNational(row, now) {
  const perSec = { 31: 1000, 11: 10 }[String(row.stdgCd).slice(0, 2)];
  return perSec ? pedestrian(row, 'PdsgSttsNm', 'PdsgRmndCs', perSec, kstTime(row.totDt), now) : {};
}

const angle = (a, b) => Math.abs(mod(a - b + 180, 360) - 180);

// 여러 방향 중 내가 건널 횡단보도의 신호를 고릅니다. 확신할 수 없으면 null (잘못된 초록불이 가장 위험)
// 서울 방향 코드 = 교차로 중심에서 본 횡단보도 방위 + 90°. 공식 문서가 아닌 공개 실측 기록에 근거한 추정입니다.
export function pickDirection(dirs, center, crossing, walk, seoul) {
  const keys = Object.keys(dirs), v = Object.values(dirs);
  if (!keys.length) return null;
  if (v.every((x) => x && x.on === v[0].on && Math.abs(x.end - v[0].end) <= 1500)) return { ...v[0], sure: true };
  if (!seoul || meters(center, crossing) < 8) return null;
  let want = mod(bearing(center, crossing) + 90, 360);
  if (walk != null) {
    const w = angle(walk, want) > 90 ? mod(walk + 180, 360) : walk;
    if (angle(w, want) > 45) return null;
    want = w;
  }
  const k = keys.sort((a, b) => angle(DIR[a], want) - angle(DIR[b], want))[0];
  return angle(DIR[k], want) <= 45 && dirs[k] ? { ...dirs[k], sure: false } : null;
}

// ---------- 경로와 횡단보도 ----------
const RAD = Math.PI / 180, R = 6371008.8;
const xy = (p, o) => [(p[0] - o[0]) * RAD * R * Math.cos(o[1] * RAD), (p[1] - o[1]) * RAD * R];
export const meters = (a, b) => Math.hypot(...xy(b, a));
export const bearing = (a, b) => { const [x, y] = xy(b, a); return mod(Math.atan2(x, y) / RAD, 360); };

export function decode(str) { // Valhalla polyline6
  const out = []; let i = 0, la = 0, lo = 0;
  const next = () => { let r = 0, s = 0, b; do { b = str.charCodeAt(i++) - 63; r |= (b & 31) << s; s += 5; } while (b >= 32); return r & 1 ? ~(r >> 1) : r >> 1; };
  while (i < str.length) { la += next(); lo += next(); out.push([lo / 1e6, la / 1e6]); }
  return out;
}
export const cumulative = (c) => c.reduce((a, p, i) => (a.push(i ? a[i - 1] + meters(c[i - 1], p) : 0), a), []);

// 점 p에서 가장 가까운 경로 위치 {d: 떨어진 거리, along: 출발점부터 거리, i: 구간 번호}
export function project(coords, cum, p, min = 0, max = Infinity) {
  let best = { d: Infinity, along: 0, i: 0 };
  for (let i = 0; i < coords.length - 1; i++) {
    if (cum[i + 1] < min || cum[i] > max) continue;
    const a = xy(coords[i], p), b = xy(coords[i + 1], p), v = [b[0] - a[0], b[1] - a[1]];
    const L = v[0] ** 2 + v[1] ** 2, u = L ? Math.max(0, Math.min(1, -(a[0] * v[0] + a[1] * v[1]) / L)) : 0;
    const d = Math.hypot(a[0] + u * v[0], a[1] + u * v[1]);
    if (d < best.d) best = { d, along: cum[i] + u * (cum[i + 1] - cum[i]), i };
  }
  return best;
}

const ON_FOOT = new Set(['pedestrian_crossing', 'footway', 'sidewalk', 'pedestrian', 'path', 'cycleway', 'steps']);

const pointAt = (coords, cum, a) => {
  let i = cum.findIndex((v) => v >= a); if (i < 0) i = cum.length - 1; if (i < 1) return coords[0];
  const u = Math.max(0, Math.min(1, (a - cum[i - 1]) / (cum[i] - cum[i - 1] || 1)));
  return [0, 1].map((k) => coords[i - 1][k] + u * (coords[i][k] - coords[i - 1][k]));
};

// nodes: 신호 횡단보도 [lon,lat], pins: 내가 추가한 {id,p}, skip: 내가 뺀 id, force: 내가 넣은 id
//  확정: 경로가 보행로·횡단보도로 그 점을 지남
//  추정(guess): 보도가 지도에 없어 차도 중심선으로 안내될 때, 곧게 지나는 교차로의 옆쪽 횡단보도
// 차도를 "따라" 걸으며 지나는 점은 그 차도를 가로지르는 횡단보도이므로 넣지 않습니다.
export function crossingsOn(route, nodes, pins = [], skip = new Set(), force = new Set()) {
  const { coords, cum, uses, names } = route, found = [];
  const lons = coords.map((c) => c[0]), lats = coords.map((c) => c[1]), m = 1e-3;
  const box = [Math.min(...lons) - m, Math.min(...lats) - m, Math.max(...lons) + m, Math.max(...lats) + m];
  const add = (id, p, mine, over) => { // over: 공공데이터에 적힌, 건너는 도로 이름(글자) 또는 건너는 방향(각도). OSM 점은 undefined
    if (p[0] < box[0] || p[0] > box[2] || p[1] < box[1] || p[1] > box[3]) return;
    const q = project(coords, cum, p); if (q.d > (force.has(id) ? 80 : 30)) return; // 직접 지정한 곳은 넓은 도로를 고려해 더 멀어도 받습니다
    // 점의 바로 앞뒤 구간이 보행로인지 봅니다
    const along = (i) => { const t = angle(bearing(coords[i], coords[i + 1]), over); return Math.min(t, 180 - t) <= 30; }, known = typeof over === 'number'; // 걷는 쪽과 건너는 쪽이 나란한지
    const segs = q.d > (known ? 15 : 5) ? [] : [q.i - 1, q.i, q.i + 1].filter((i) => i >= 0 && i < coords.length - 1 && cum[i] <= q.along + 1 && cum[i + 1] >= q.along - 1);
    const foot = segs.filter((i) => (over === undefined ? ON_FOOT.has(uses[i]) : uses[i] === 'pedestrian_crossing' && (!known || along(i)))); // 공공데이터는 10m쯤 어긋나므로 횡단보도 구간 위일 때만 확실하다고 봅니다. 방향까지 맞으면 15m까지 받습니다
    const i = foot[0] ?? q.i;
    // 걷는 길 자체를 가로지르는 횡단보도는 건널 곳이 아닙니다. 방향을 알면 걷는 쪽과 나란한지, 이름만 알면 걷는 길과 다른 도로인지 봅니다
    const walked = names?.[q.i]?.replace(/\s/g, '');
    const aside = over === undefined || (known ? along(q.i) : !!over && !!walked && over !== walked);
    found.push({ id, p: [p[0], p[1]], along: q.along, d: q.d, road: !ON_FOOT.has(uses[q.i]), aside, pub: over !== undefined, mine, foot: foot.length > 0, part: foot.length < segs.length, walk: foot.length ? bearing(coords[i], coords[i + 1]) : null });
  };
  pins.forEach((x) => add(x.id, x.p, true));
  nodes.forEach((p) => add(idOf(p), p, false, p[2]));
  const straight = (a) => a > 12 && a < cum.at(-1) - 12 && angle(bearing(pointAt(coords, cum, a - 15), pointAt(coords, cum, a)), bearing(pointAt(coords, cum, a), pointAt(coords, cum, a + 15))) < 35;

  const hit = found.filter((x) => !skip.has(x.id) && (x.mine || force.has(x.id) || x.foot)).map((x) => ({ ...x, guess: x.foot && x.part && !x.mine && !force.has(x.id) }))
    .sort((a, b) => a.along - b.along);
  // 중앙분리대가 있는 도로는 한 횡단보도가 점 두 개로 나뉘어 있습니다. 같은 방향으로 이어지면 하나로 봅니다
  for (let i = hit.length - 1; i > 0; i--) {
    const x = hit[i], y = hit[i - 1];
    if (!x.mine && !y.mine && x.foot && y.foot && x.along - y.along < 25 && angle(x.walk, y.walk) < 30) hit.splice(x.d + 5 < y.d ? i - 1 : i, 1); // 나란한 횡단보도가 둘이면 훨씬 가까운 쪽
  }
  const side = found.filter((x) => !x.foot && x.road && x.aside && x.d > 5 && !skip.has(x.id) && straight(x.along)
    && !found.some((y) => y.d <= 5 && Math.abs(y.along - x.along) < 6)).sort((a, b) => a.d - b.d);
  // 사용자가 한쪽을 "안 건넘"으로 뺐다면 같은 교차로의 반대쪽도 다시 추정하지 않습니다
  const no = found.filter((x) => skip.has(x.id));
  for (const x of side) if (![...hit, ...no].some((y) => Math.abs(y.along - x.along) < 25))
    hit.push({ ...x, guess: true, walk: bearing(pointAt(coords, cum, x.along - 5), pointAt(coords, cum, x.along + 5)) });
  const out = hit.sort((a, b) => a.along - b.along);
  out.beside = found.filter((x) => x.pub && !skip.has(x.id) && !out.some((y) => y.id === x.id)).length; // 길 옆에 있지만 건너는지 알 수 없는 곳의 수
  return out;
}
export const idOf = (p) => p[1].toFixed(5) + ',' + p[0].toFixed(5);

// 두 자료의 횡단보도 위치를 합칩니다. more의 점은 base의 점이 약 20m 안에 없을 때만 더합니다
// 더한 점은 [경도, 위도, 건너는 도로 이름 또는 방향]입니다. 셋째 값이 있는지로 공공데이터인지 구분합니다
export function join(base, more) {
  const cell = (p, dx = 0, dy = 0) => `${Math.floor(p[0] / 3e-4) + dx},${Math.floor(p[1] / 3e-4) + dy}`, grid = new Map(); // 한 칸 약 26 × 33m: 이웃 칸까지 보면 20m 안의 점이 모두 있습니다
  if (more.length) for (const p of base) grid.set(cell(p), [...(grid.get(cell(p)) || []), p]);
  const near = (p) => [-1, 0, 1].some((dx) => [-1, 0, 1].some((dy) => grid.get(cell(p, dx, dy))?.some((q) => meters(p, q) <= 20)));
  return [...base, ...more.filter((p) => !near(p)).map((p) => [p[0], p[1], p[2] ?? ''])];
}

// ---------- 검색 자동완성 ----------
// Photon 응답 → [{name, sub, p}]. 장소 → 도로 → 버스정류장 순서.
// 같은 역은 승강장·출입구별로, 같은 도로는 구간별로 여러 번 나오므로 하나로 묶습니다 (장소·정류장 400m, 도로는 같은 도시)
export function places(json, q = '', max = 6) {
  const out = [];
  for (const { properties: a, geometry: g } of json.features || []) {
    if (a.countrycode !== 'KR' || !a.name) continue;
    const rank = a.osm_value === 'bus_stop' ? 2 : a.osm_key === 'highway' ? 1 : 0;
    if (out.some((x) => x.name === a.name && (rank === 1 && x.rank === 1 ? x.city === a.city : meters(x.p, g.coordinates) < 400))) continue;
    const kind = rank === 2 ? '버스정류장' : rank === 1 ? '도로' : /^(station|stop|halt)$/.test(a.osm_value) ? '역' : '';
    out.push({ name: a.name, rank, city: a.city, p: g.coordinates, sub: [kind, [...new Set([a.state, a.city, a.district, a.street])].filter(Boolean).join(' ')].filter(Boolean).join(' · ') });
  }
  const order = (x) => (x.name === q ? -1 : x.rank); // 입력과 이름이 똑같으면 종류와 관계없이 맨 위
  return out.sort((a, b) => order(a) - order(b)).slice(0, max);
}

// ---------- 주소 ----------
// Nominatim 역지오코딩 응답 → {addr: '현무2길 11 부근', area: '전주시 완산구 경원동3가'}
// 가장 가까운 번지가 떨어진 곳일 때가 많아서, 누른 자리에서 25m 넘게 떨어졌으면 '부근'을 붙입니다
export function address(r, p) {
  const a = r?.address; if (!a) return null;
  const road = a.road || a.pedestrian || a.footway || '', no = road && a.house_number ? ' ' + a.house_number : '';
  const area = [a.city || a.town || a.county || a.province || a.state, a.borough || a.city_district, a.quarter || a.suburb || a.neighbourhood || a.village || a.hamlet];
  const far = meters([+r.lon, +r.lat], p) > 25;
  return { addr: road ? road + no + (no && far ? ' 부근' : '') : '', area: [...new Set(area)].filter(Boolean).join(' ') };
}

// ---------- 길 순서 ----------
// 경로 서버의 회전 안내는 보도 모서리마다 6~20m로 잘게 끊기고 문장도 어색해서, 좌표의 방향만 보고 다시 만듭니다.
//  - 30m 안에 몰린 꺾임은 하나로 합치고, 앞뒤 15m의 방향 차이가 35°보다 작으면 직진으로 보고 뺍니다
//  - 횡단보도와 계단은 따로 한 단계로 두고, 바로 앞뒤의 꺾임은 그 단계에 붙입니다 (오른쪽 횡단보도 건너기 → 건넌 뒤 좌회전)
// r = {coords, cum, uses, length, turns: [{along, name}], cross} → [{along, kind, side?, then?, name?, id?, end?}]
const side = (a) => (Math.abs(a) < 35 ? null : Math.abs(a) > 145 ? 'back' : (Math.abs(a) < 60 ? 'slight-' : '') + (a < 0 ? 'left' : 'right'));
function runs(r, kind) { // 같은 종류가 이어지는 토막 [{a, b}] (m)
  const out = [];
  for (let i = 0; i < r.cum.length - 1; i++) {
    if (r.uses[i] !== kind) continue;
    const a = r.cum[i], b = r.cum[i + 1], g = out.at(-1);
    if (g && a - g.b < 12) g.b = b; else out.push({ a, b });
  }
  return out;
}
export function steps(r) {
  const L = r.length, at = (a) => pointAt(r.coords, r.cum, Math.max(0, Math.min(L, a)));
  const turn = (p, q, s, t) => mod(bearing(at(s), at(t)) - bearing(at(p), at(q)) + 180, 360) - 180;
  const X = runs(r, 'pedestrian_crossing').filter((x) => x.b - x.a >= 3).map((x) => ({ ...x, kind: 'cross' }));
  for (const c of r.cross || []) { // 신호가 있는 횡단보도. 보도 자료에 없는 곳(추정·직접 추가)도 한 단계로 넣습니다
    const x = X.find((v) => c.along >= v.a - 12 && c.along <= v.b + 12);
    if (x) x.id ??= c.id; else X.push({ a: Math.max(0, c.along - 6), b: Math.min(L, c.along + 6), kind: 'cross', id: c.id });
  }
  X.push(...runs(r, 'steps').map((x) => ({ ...x, kind: 'stairs' })));
  X.sort((p, q) => p.a - q.a);

  const G = [];
  for (const t of r.turns) {
    if (t.along < 8 || t.along > L - 8) continue;
    const g = G.at(-1);
    if (g && t.along - g.a < 30 && !X.some((x) => g.b <= x.a + 4 && t.along >= x.b - 4)) { g.b = t.along; g.name = t.name; }
    else G.push({ a: t.along, b: t.along, name: t.name });
  }
  const out = [];
  G.forEach((g, i) => {
    const s = side(turn(Math.max(G[i - 1]?.b ?? 0, g.a - 15), g.a, g.b, Math.min(G[i + 1]?.a ?? L, g.b + 15)));
    const x = X.map((v) => [Math.min(Math.abs(g.a - v.a), Math.abs(g.a - v.b)), v]).filter(([d]) => d <= 12).sort((p, q) => p[0] - q[0])[0]?.[1];
    if (x) { if (Math.abs(g.a - x.a) <= Math.abs(g.a - x.b)) x.side = s; else { x.then = s; x.name = g.name; } } // 건너기 직전·직후의 꺾임
    else if (s && !X.some((v) => g.a > v.a && g.a < v.b)) out.push({ along: g.a, kind: s, name: g.name });
  });
  for (const { a, b, ...x } of X) out.push({ along: a, end: b, ...x });
  out.sort((p, q) => p.along - q.along);
  const dir = ['북', '북동', '동', '남동', '남', '남서', '서', '북서'][Math.round(bearing(at(0), at(Math.min(L, 30))) / 45) % 8];
  return [{ along: 0, kind: 'start', dir, name: r.turns.find((t) => t.along < 30 && t.name)?.name }, ...out, { along: L, kind: 'end' }];
}
// 단계 → 화면 문구(main, sub)와 말할 문장(say). mark = 가까운 장소 이름
const ACT = { left: '좌회전', right: '우회전', 'slight-left': '왼쪽 길로', 'slight-right': '오른쪽 길로', back: '뒤로 돌기' };
const DO = { left: '좌회전하세요', right: '우회전하세요', 'slight-left': '왼쪽 길로 가세요', 'slight-right': '오른쪽 길로 가세요', back: '뒤로 돌아가세요' };
export function phrase(s, mark) {
  const sub = (...a) => a.filter(Boolean).join(' · '), by = mark && `${mark} 앞`;
  if (s.kind === 'start') return { main: '출발', sub: `${s.name ? s.name + ' 따라 ' : ''}${s.dir}쪽으로`, say: `${s.dir}쪽으로 출발하세요` };
  if (s.kind === 'end') return { main: '도착', sub: '', say: '목적지예요' };
  if (s.kind === 'cross' || s.kind === 'stairs') {
    const w = s.kind === 'cross' ? '횡단보도' : '계단', way = /left/.test(s.side) ? '왼쪽 ' : /right/.test(s.side) ? '오른쪽 ' : '';
    return { main: `${way}${w}${s.kind === 'cross' ? ' 건너기' : ' 이용'}`, sub: sub(s.then && `${s.kind === 'cross' ? '건넌' : '지난'} 뒤 ${ACT[s.then]}`, by), say: `${way}${w}${s.kind === 'cross' ? '를 건너세요' : '을 이용하세요'}` };
  }
  return { main: ACT[s.kind], sub: sub(by, s.name), say: `${by ? by + '에서 ' : ''}${DO[s.kind]}` };
}
// 지나온 길과 남은 길로 나눕니다
export function split(r, along) {
  const i = r.cum.findIndex((v) => v > along), p = pointAt(r.coords, r.cum, along);
  return i < 1 ? [[], r.coords] : [[...r.coords.slice(0, i), p], [p, ...r.coords.slice(i)]];
}
export const along = (r, a) => pointAt(r.coords, r.cum, Math.max(0, Math.min(r.length, a)));

// ---------- TMAP (인증키를 넣은 경우) ----------
// 응답 형식: https://tmapapi.tmapmobility.com/webservice/docs/tmapRoutePedestrianDoc.html
// 보행자 경로 → {coords, uses, turns: [{i, name}], walks: 횡단보도 가운데 점}. facilityType 15 횡단보도, 17·20 계단 / turnType 211~217 횡단보도
export function tmapRoute(json) {
  const coords = [], uses = [], turns = [], walks = []; let turn = null;
  for (const { geometry: g, properties: a } of json?.features || []) {
    if (g.type === 'Point') { turn = { i: Math.max(0, coords.length - 1), name: '', type: +a.turnType }; if (coords.length) turns.push(turn); continue; }
    const f = +a.facilityType, name = a.facilityName || '';
    const cross = f === 15 || (turn?.type >= 211 && turn.type <= 217 && a.distance < 40);
    const use = cross ? 'pedestrian_crossing' : /계단/.test(name) || ([17, 20].includes(f) && !/보행자도로/.test(name)) ? 'steps' : 'sidewalk';
    if (turn && !turn.name) turn.name = a.name || '';
    const c = g.coordinates.map((p) => p.map(Number));
    for (const p of c) { const l = coords.at(-1); if (l && l[0] === p[0] && l[1] === p[1]) continue; if (l) uses.push(use); coords.push(p); }
    if (cross && c.length > 1) { const cum = cumulative(c); walks.push(pointAt(c, cum, cum.at(-1) / 2)); }
    turn = turn && { ...turn, type: 0 };
  }
  uses.push(uses.at(-1) || 'sidewalk');
  return { coords, uses, turns: turns.map(({ i, name }) => ({ i, name })), walks };
}
// TMAP과 우리 횡단보도 자료는 좌표가 조금 다르므로, 횡단보도마다 25m 안의 가장 가까운 신호를 짝지어 id를 돌려줍니다
// 공유 링크 "#to=위도,경도,이름" → {p, name}. 밖에서 온 값이라 우리나라 안의 좌표인지 봅니다. 아니면 null
export function linked(hash) {
  const m = /^#to=(\d{2}\.\d{1,8}),(\d{3}\.\d{1,8})(?:,(.*))?$/.exec(hash || ''); if (!m) return null;
  const lat = +m[1], lon = +m[2]; if (lat < 33 || lat > 38.7 || lon < 124.5 || lon > 132) return null;
  let name = ''; try { name = decodeURIComponent(m[3] || '').replace(/[\u0000-\u001f\u202a-\u202e\u2066-\u2069]/g, '').trim().slice(0, 40); } catch { /* 깨진 이름 */ }
  return { p: [lon, lat], ...(name && { name }) };
}
export const matched = (walks, list) => (walks || []).flatMap((w) => {
  const x = list.filter((v) => Math.abs(v.p[1] - w[1]) < 3e-4).map((v) => [meters(w, v.p), v.id]).sort((a, b) => a[0] - b[0])[0];
  return x && x[0] <= 25 ? [x[1]] : [];
});
export const tmapPlaces = (json) => (json?.searchPoiInfo?.pois?.poi || []).map((a) => {
  const pair = (k) => [+a[k + 'Lon'], +a[k + 'Lat']], road = [].concat(a.newAddressList?.newAddress || [])[0]?.fullAddressRoad;
  return { name: a.name, p: ['pns', 'front', 'noor'].map(pair).find(([x, y]) => x > 124 && y > 33), sub: [a.lowerBizName || a.middleBizName, road || [a.upperAddrName, a.middleAddrName, a.lowerAddrName, a.firstNo].filter(Boolean).join(' ')].filter(Boolean).join(' · ') };
}).filter((x) => x.p);
export function tmapAddress(json) {
  const a = json?.addressInfo; if (!a) return null;
  return { addr: [a.roadName, a.roadName && a.buildingIndex].filter(Boolean).join(' '), area: [a.city_do, a.gu_gun, a.eup_myun || a.legalDong].filter(Boolean).join(' '), name: a.buildingName || '' };
}
