import * as S from './signal.js';
import { map, ready, placeAt, around, named, nearby, setBase, showBase } from './map.js';

const SHARE = ''; // 공유 서버(worker/share.js) 주소. 비어 있으면 공유 기능이 보이지 않습니다
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
// 같은 github.io 주소의 다른 프로젝트와 저장 공간을 함께 쓰므로 이름 앞에 구분자를 붙입니다
const db = {
  get: (k, d) => { try { return JSON.parse(localStorage.getItem('walk-signal.' + k)) ?? d; } catch { return d; } },
  set: (k, v) => { try { localStorage.setItem('walk-signal.' + k, JSON.stringify(v)); return true; } catch { return false; } },
};
const clock = (s) => (s = Math.max(0, Math.ceil(s)), s < 60 ? `${s}` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`);
const span = (s) => (s = Math.max(0, Math.round(s)), s < 60 ? `${s}초` : s % 60 ? `${Math.floor(s / 60)}분 ${s % 60}초` : `${s / 60}분`);
const mins = (s) => { const m = Math.max(1, Math.round(s / 60)); return m < 60 ? `${m}분` : `${Math.floor(m / 60)}시간${m % 60 ? ` ${m % 60}분` : ''}`; };
const dist = (m) => (m < 1000 ? `${Math.max(0, Math.round(m / 10) * 10)}m` : `${(m / 1000).toFixed(1)}km`);
const say = (t = '') => { $('msg').textContent = t; };

// ---------- 저장되는 값 ----------
let pins = db.get('pins', []);                 // 내가 추가한 횡단보도 [{id, p}]
let recs = db.get('recs', {});                 // 직접 잰 신호 {id: [기록]}
const skip = new Set(db.get('skip', []));      // 경로에서 뺀 곳
const force = new Set(db.get('force', []));    // 경로에 넣은 곳
let saved = db.get('saved', []);               // 저장한 장소 [{name, sub, p, tag: '집'|'회사'|없음}]
// TMAP 약관: 받은 자료는 저장한 뒤 24시간까지만 쓸 수 있습니다. tm = 받은 시각, via = TMAP에서 온 것('pos' 이름·위치, 'name' 이름, 없으면 주소만)
const fresh = (x) => !x.tm || Date.now() - x.tm < 864e5;
let recent = db.get('recent', []).filter(fresh); db.set('recent', recent); // 최근에 고른 장소
let opt = { key: '', proxy: '', tmap: '', vworld: '', ...db.get('opt', {}) };
let flat = db.get('flat', false), voice = db.get('voice', true); // 계단 피하기, 음성 안내
let body = db.get('body', null);               // {sex: 'm'|'f', cm}
let pace = S.paces(body?.sex, body?.cm || 168), speed = pace.walk; // speed: 안내 중 GPS로 다듬는 평소 걸음

let nodes = [], me = null, picked = null;
let from = null, to = null, via = null;        // 장소 {name?, addr?, near?, p}. from이 없으면 현재 위치에서 출발
let routes = [], route = null;                 // 비교하는 길들과 지금 고른 길
let nav = false, follow = false, progress = 0, last = null, off = 0, busy = 0, arrived = null;
const org = () => from?.p || me;
const titleOf = (x) => x.name || x.addr || (x.near ? `${x.near} 근처` : '선택한 위치');
const mode = (k, on) => document.body.classList.toggle(k, on); // finding 찾기 / plan 길찾기 / nav 안내 / aiming 지도에서 고르기

// ---------- 지도 ----------
const none = { type: 'FeatureCollection', features: [] };
const line = (c) => (c?.length > 1 ? { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: c } } : none);
map.on('dragstart', () => setFollow(false));
ready.then(() => {
  const draw = (w, h, f) => { const c = document.createElement('canvas'); c.width = w; c.height = h; const g = c.getContext('2d'); f(g); return g.getImageData(0, 0, w, h); };
  const lamp = (edge, bg) => draw(44, 60, (g) => { // 신호등 모양: 신호 시간을 알면 파란 테두리
    g.fillStyle = edge; g.beginPath(); g.roundRect(0, 0, 44, 60, 14); g.fill(); g.fillStyle = bg; g.beginPath(); g.roundRect(5, 5, 34, 50, 10); g.fill();
    for (const [y, c] of [[19, '#ff6b5e'], [41, '#37d67a']]) { g.fillStyle = c; g.beginPath(); g.arc(22, y, 8.5, 0, 7); g.fill(); }
  });
  map.addImage('lamp', lamp('#fff', '#3b3f47'), { pixelRatio: 2 }); map.addImage('lamp-on', lamp('#1b4dff', '#22252b'), { pixelRatio: 2 });
  map.addImage('chev', draw(24, 24, (g) => { g.strokeStyle = '#fff'; g.lineWidth = 4; g.lineCap = g.lineJoin = 'round'; g.beginPath(); g.moveTo(8, 5); g.lineTo(16, 12); g.lineTo(8, 19); g.stroke(); }), { pixelRatio: 2 });
  for (const s of ['alts', 'route', 'done', 'cross', 'acc']) map.addSource(s, { type: 'geojson', data: none, ...(s === 'cross' && { attribution: '신호 횡단보도 <a href="https://www.data.go.kr/data/15028201/standard.do" target="_blank" rel="noopener">공공데이터포털</a> · <a href="https://data.seoul.go.kr/dataList/OA-22906/F/1/datasetView.do" target="_blank" rel="noopener">서울특별시</a> · 신호 시간표 <a href="https://t-data.seoul.go.kr/dataprovide/trafficdataviewfile.do?data_id=10382" target="_blank" rel="noopener">서울특별시 T-Data</a>(CC BY)' }) });
  const under = map.getStyle().layers.find((l) => l.id === 'house')?.id, w = (a, b) => ['interpolate', ['linear'], ['zoom'], 12, a, 18, b], round = { 'line-cap': 'round', 'line-join': 'round' };
  map.addLayer({ id: 'acc', type: 'fill', source: 'acc', paint: { 'fill-color': '#1b4dff', 'fill-opacity': 0.12 } }, under);
  map.addLayer({ id: 'alts-edge', type: 'line', source: 'alts', layout: round, paint: { 'line-color': '#fff', 'line-width': w(7, 14) } }, under);
  map.addLayer({ id: 'alts', type: 'line', source: 'alts', layout: round, paint: { 'line-color': '#9aa6c4', 'line-width': w(4, 9) } }, under);
  map.addLayer({ id: 'done', type: 'line', source: 'done', layout: round, paint: { 'line-color': '#a9afba', 'line-width': w(5, 11) } }, under);
  map.addLayer({ id: 'route-edge', type: 'line', source: 'route', layout: round, paint: { 'line-color': '#0a2ea8', 'line-width': w(7, 16) } }, under);
  map.addLayer({ id: 'route', type: 'line', source: 'route', layout: round, paint: { 'line-color': '#2f66ff', 'line-width': w(5, 12) } }, under);
  map.addLayer({ id: 'chev', type: 'symbol', source: 'route', minzoom: 14, layout: { 'symbol-placement': 'line', 'symbol-spacing': 70, 'icon-image': 'chev', 'icon-allow-overlap': true, 'icon-ignore-placement': true, 'icon-size': w(0.6, 1) } }, under);
  map.addLayer({ id: 'cross', type: 'symbol', source: 'cross', minzoom: 15, layout: { 'icon-image': ['case', ['get', 'has'], 'lamp-on', 'lamp'], 'icon-size': ['interpolate', ['linear'], ['zoom'], 15, 0.42, 18, 0.85], 'icon-allow-overlap': true } });
  drawNodes(); drawRoute(); if (opt.vworld) setBase(opt.vworld);
});
map.on('click', (e) => {
  if (aim || e.originalEvent.target.closest?.('.sig')) return;
  const b = 14, box = [[e.point.x - b, e.point.y - b], [e.point.x + b, e.point.y + b]], at = (l) => map.getLayer(l) && map.queryRenderedFeatures(box, { layers: [l] })[0];
  const hit = at('cross');
  if (hit) return pick({ id: hit.properties.id, p: hit.geometry.coordinates.map((v) => +v.toFixed(5)), cross: true });
  if (nav) return;
  const alt = at('alts'); if (alt) return choosePath(routes[alt.properties.i]);
  // 이름이 있는 곳을 누르면 그 장소, 아니면 누른 바로 그 자리
  pick(placeAt(e.point) || { p: [+e.lngLat.lng.toFixed(6), +e.lngLat.lat.toFixed(6)] });
});
map.on('error', (e) => { console.warn('지도:', e.error?.message || e); if (!map.isStyleLoaded() && /style|Failed to fetch/i.test(e.error?.message || '')) say('지도를 불러오지 못했어요. 인터넷 연결을 확인하고 새로고침하세요.'); });

const all = () => [...new Map([...nodes, ...extra].map((p) => ({ id: S.idOf(p), p: [p[0], p[1]] })).concat(pins).map((x) => [x.id, x])).values()];
const drawNodes = () => map.getSource('cross')?.setData({ type: 'FeatureCollection', features: all().map((x) => ({ type: 'Feature', properties: { id: x.id, has: !!(recs[x.id] || shared[x.id] || clocks?.at?.[x.id] !== undefined) }, geometry: { type: 'Point', coordinates: x.p } })) });
function drawRoute() {
  if (!map.getSource('route')) return;
  const [a, b] = route ? S.split(route, nav ? progress : 0) : [];
  map.getSource('done').setData(line(a)); map.getSource('route').setData(line(b));
  map.getSource('alts').setData({ type: 'FeatureCollection', features: nav ? [] : routes.flatMap((r, i) => (r === route ? [] : [{ ...line(r.coords), properties: { i } }])) });
}
// cycles: 공공데이터(전국횡단보도표준데이터)의 [경도, 위도, 건너는 도로 이름, 초록, 빨강]. 길이가 빈 곳은 앞의 셋만 있습니다.
// 켜지는 시각은 없어서 예측에는 쓰지 않고, 잴 때 미리 채워 줍니다. OSM에 없는 횡단보도(20m 안에 없음)는 위치도 더합니다
let cycles = [];
const cycleAt = (p) => cycles.filter((c) => c[3] && Math.abs(c[1] - p[1]) < 3e-4).map((c) => [S.meters(p, c), c]).filter(([d]) => d <= 20).sort((a, b) => a[0] - b[0])[0]?.[1];
Promise.all(['crossings', 'cycles', 'seoul'].map((f) => fetch(`data/${f}.json`).then((r) => r.json()).catch(() => null))).then(([d, c, seoul]) => {
  if (!d) say('횡단보도 자료를 불러오지 못했어요.');
  cycles = c || []; nodes = S.join(S.join(d || [], seoul || []), cycles); findExtra(); drawNodes(); if (route) refreshCrossings();
});

const dot = (cls, html = '') => { const e = document.createElement('div'); e.className = cls; e.innerHTML = html; return e; };
const PIN = '<svg viewBox="0 0 34 44"><path d="M17 43S32 27 32 16.5a15 15 0 1 0-30 0C2 27 17 43 17 43z"/><circle cx="17" cy="16.5" r="6"/></svg>';
const meMark = new maplibregl.Marker({ element: dot('me'), rotationAlignment: 'map' });
const pickMark = new maplibregl.Marker({ element: dot('pin', PIN + '<b></b>'), anchor: 'bottom' }), ping = new maplibregl.Marker({ element: dot('ping') });
const toMark = new maplibregl.Marker({ element: dot('flag end', '<b>도착</b>'), anchor: 'bottom' }), fromMark = new maplibregl.Marker({ element: dot('flag', '<b>출발</b>'), anchor: 'bottom' }), viaMark = new maplibregl.Marker({ element: dot('flag', '<b>경유</b>'), anchor: 'bottom' });

async function get(url, body, head) {
  const r = await fetch(url, { signal: AbortSignal.timeout(15e3), headers: { ...head, ...(body && { 'Content-Type': 'application/json' }) }, ...(body && { method: 'POST', body: JSON.stringify(body) }) });
  if (!r.ok) throw new Error(r.status);
  return r.json();
}

// TMAP 인증키를 넣으면 길찾기·장소 검색·주소를 TMAP에서 받고, 실패하면 아래의 공용 서버로 돌아갑니다
let tmapOff = false;                           // 키가 틀렸거나 하루 사용량이 끝나면 설정을 다시 저장할 때까지 쓰지 않습니다
const useTmap = () => !!opt.tmap && !tmapOff;
async function tmap(path, q, body) {
  const r = await fetch(`https://apis.openapi.sk.com/tmap/${path}?` + new URLSearchParams({ version: 1, ...q }), { signal: AbortSignal.timeout(10e3), headers: { appKey: opt.tmap, ...(body && { 'Content-Type': 'application/json' }) }, ...(body && { method: 'POST', body: JSON.stringify(body) }) });
  if ([401, 403, 429].includes(r.status)) { tmapOff = true; warn(r.status === 429 ? '오늘 쓸 수 있는 TMAP 사용량이 끝났어요. 기본 길찾기로 계속해요.' : 'TMAP 인증키가 맞지 않아요. 설정에서 확인하세요. 우선 기본 길찾기로 계속해요.'); }
  if (!r.ok) throw new Error(r.status);
  return r.status === 204 ? null : r.json();   // 204: 결과 없음
}
function warn(t) { say(t); setTimeout(() => $('msg').textContent === t && say(''), 8000); }
const tmapFind = (q) => { const [lon, lat] = org() || map.getCenter().toArray(); return tmap('pois', { searchKeyword: q, count: 12, reqCoordType: 'WGS84GEO', resCoordType: 'WGS84GEO', centerLon: lon.toFixed(2), centerLat: lat.toFixed(2) }).then((d) => S.tmapPlaces(d).map((x) => ({ ...x, tm: Date.now(), via: 'pos' }))); };

// ---------- 찾기 ----------
let field = null, items = [];                  // 어느 칸을 채우는 중인지: null(그냥 찾기) | from | to | 집 | 회사
const HOLD = { from: '출발지 검색', to: '도착지 검색', 집: '집 주소나 건물 이름', 회사: '회사 주소나 건물 이름' };
function openFind(f = null) {
  field = f; if (aim) endAim(); mode('finding', true);
  $('q').value = ''; $('q').placeholder = HOLD[f] || '장소, 주소 검색'; startList(); if (document.activeElement !== $('q')) $('q').focus();
}
function closeFind() { stopSuggest(); field = null; mode('finding', false); $('q').value = ''; $('q').placeholder = '장소, 주소 검색'; $('q').blur(); $('found').innerHTML = ''; }
$('q').onfocus = $('q').onclick = () => { if (!document.body.classList.contains('finding')) openFind(); };
$('back').onclick = closeFind;
$('clear').onclick = () => { $('q').value = ''; $('q').oninput(); $('q').focus(); };

const row = (x) => `<li><button type="button" data-i="${items.push(x) - 1}"><span>${esc(titleOf(x))}<small>${esc(x.sub)}</small></span>${org() ? `<em>${dist(S.meters(org(), x.p))}</em>` : ''}</button></li>`;
const group = (title, xs, foot = '') => (xs.length ? `<section>${title && `<h3>${title}</h3>`}<ul>${xs.map(row).join('')}</ul>${foot}</section>` : '');
const NEAR = [['store', '편의점'], ['cafe', '카페'], ['food', '음식점'], ['pharm', '약국'], ['wc', '화장실'], ['rail', '지하철역'], ['bank', '은행'], ['health', '병의원']];
function startList() { // 아무것도 적지 않았을 때: 바로 고를 수 있는 곳들
  items = []; recent = recent.filter(fresh);
  const tag = (t) => { const x = saved.find((v) => v.tag === t); return `<button type="button" data-tag="${t}">${t}<small>${x ? esc(x.name) : '등록하기'}</small></button>`; };
  const ends = field === 'from' || field === 'to';
  $('found').innerHTML = `<div class="quick">${ends ? '<button type="button" data-do="here">현재 위치</button>' : ''}<button type="button" data-do="aim">지도에서 고르기</button>${field && !ends ? '' : tag('집') + tag('회사')}</div>`
    + (field && !ends ? '' : `<section><h3>가까운 곳</h3><div class="quick">${NEAR.map(([k, w]) => `<button type="button" data-near="${k}">${w}</button>`).join('')}</div></section>`) + group('저장한 곳', saved.filter((x) => !x.tag)) + group('최근에 찾은 곳', recent, '<button type="button" class="plain" data-do="forget">최근 기록 지우기</button>');
}
function showPlaces(list, note = '') { items = []; $('found').innerHTML = (note && `<p class="note" role="status">${note}</p>`) + group('', list); }
$('found').onclick = (e) => {
  const b = e.target.closest('button'); if (!b) return;
  const { i, tag, near, do: what } = b.dataset;
  if (near) findNear(near);
  else if (i) choose(items[i]);
  else if (tag) { const x = saved.find((v) => v.tag === tag); if (x) choose(x); else openFind(tag); }
  else if (what === 'aim') startAim(field);
  else if (what === 'forget') { recent = []; db.set('recent', recent); startList(); }
  else if (what === 'here') { const f = field; closeFind(); if (f === 'from') setFrom(null); else if (me) setTo({ name: '현재 위치', p: me }); else { say('현재 위치를 아직 몰라요. 위치가 잡히면 다시 골라 주세요.'); locate(); } }
};
async function findNear(kind) { // 장소 자료는 화면에 보이는 만큼만 받으므로, 출발할 곳을 화면에 놓고 찾습니다
  const c = org() || map.getCenter().toArray(), n = ++typing, w = NEAR.find(([k]) => k === kind)[1];
  if (!org() && map.getZoom() < 13) return showPlaces([], '현재 위치를 아직 몰라요. 지도를 찾을 동네로 옮긴 뒤 다시 누르세요.');
  showPlaces([], '찾고 있어요…'); setFollow(false); map.jumpTo({ center: c, zoom: 15.2 });
  let list = [], was = -1;
  for (let i = 0; i < 10; i++) { // 받는 대로 다시 세다가 더 늘지 않으면 끝냅니다. 최대 6초
    await new Promise((ok) => setTimeout(ok, 600)); if (n !== typing) return;
    list = nearby(kind, c); if (list.length && list.length === was) break; was = list.length;
  }
  showPlaces(list, list.length ? `가까운 ${w}` : `지도 자료에 가까운 ${w} 정보가 없어요.`);
}
const keep = (x) => ({ name: titleOf(x), sub: x.sub || [x.kind, x.name && x.addr, x.area].filter(Boolean).join(' · '), p: x.p, ...(x.tm && { tm: x.tm, via: x.via }) });
const isAt = (x) => (y) => S.idOf(y.p) === S.idOf(x.p);
function remember(x) { recent = [keep(x), ...recent.filter((y) => !isAt(x)(y))].slice(0, 12); db.set('recent', recent); }
const osmAt = (p) => get(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=18&accept-language=ko&lon=${p[0]}&lat=${p[1]}`);
async function store(x, tag) {
  if (x.tm) { // 오래 두는 곳에는 TMAP 자료 대신 OSM의 주소와 위치를 적습니다
    const was = x, r = await osmAt(x.p).catch(() => null), a = r && S.address(r, x.p); if (!a) return say('저장하지 못했어요. 잠시 뒤 다시 하세요.');
    x = { name: (!x.via && x.name) || a.addr || a.area, sub: a.area, p: x.via === 'pos' ? [+r.lon, +r.lat] : x.p };
    if (picked === was) pick(x); say('TMAP에서 찾은 곳은 하루만 보관할 수 있어서, 지도 자료의 주소로 저장했어요.');
  }
  saved = [...saved.filter((y) => !isAt(x)(y) && !(tag && y.tag === tag)), { ...keep(x), ...(tag && { tag }) }]; if (!db.set('saved', saved)) say('이 브라우저에는 저장할 수 없어요.');
  render();
}
function choose(x) {
  const f = field; closeFind(); remember(x);
  if (f === 'from') setFrom(x); else if (f === 'to') setTo(x);
  else { if (f) store(x, f); pick(x, true); }
}

// 확인을 누르면 Nominatim(자동완성 금지 정책), 입력하는 동안에는 Photon(허용하는 공용 서버)에 묻습니다
$('search').onsubmit = async (e) => {
  e.preventDefault(); $('q').blur(); stopSuggest();
  const q = $('q').value.trim(), n = typing; if (!q) return;
  const here = named(q); showPlaces(here, '찾고 있어요…');
  try {
    const c = org() || map.getCenter().toArray(), u = new URLSearchParams({ q, format: 'jsonv2', limit: 8, countrycodes: 'kr', 'accept-language': 'ko' });
    if (org() || map.getZoom() > 9) u.set('viewbox', [c[0] - 0.3, c[1] + 0.3, c[0] + 0.3, c[1] - 0.3].map((v) => v.toFixed(1)).join()); // 대략적인 위치만 보냅니다
    const r = (useTmap() && await tmapFind(q).catch(() => null)) || (await get('https://nominatim.openstreetmap.org/search?' + u)).map((x) => ({ name: x.name || x.display_name.split(',')[0], sub: x.display_name.split(', ').slice(1, -2).reverse().join(' '), p: [+x.lon, +x.lat] }));
    if (n === typing) showPlaces(merge(here, r), here.length + r.length ? '' : '찾는 곳이 없어요. 다른 이름으로 찾거나 지도에서 고르세요.');
  } catch { if (n === typing) showPlaces(here, '검색 서버가 응답하지 않아요. 잠시 뒤 다시 하거나 지도에서 고르세요.'); }
};
const merge = (a, b) => [...a, ...b.filter((y) => !a.some((x) => x.name === y.name && S.meters(x.p, y.p) < 150))].slice(0, 12);
let typing = 0, wait = null;
const known = new Map();
const stopSuggest = () => { typing++; clearTimeout(wait); };
$('q').oninput = () => { // 입력이 멈추면 부르고, 늦게 온 이전 답은 버립니다
  stopSuggest();
  const q = $('q').value.trim(), n = typing; if (!q) return startList();
  const here = named(q); showPlaces(merge(here, known.get(q) || [])); // 지도에 받아 둔 가게 이름은 바로 찾습니다
  if (q.length < 2 || known.has(q)) return;
  wait = setTimeout(async () => {
    const [lon, lat] = org() || map.getCenter().toArray(), u = new URLSearchParams({ q, limit: 15, bbox: '124.5,33,131,38.7' });
    if (org() || map.getZoom() > 9) { u.set('lon', lon.toFixed(1)); u.set('lat', lat.toFixed(1)); } // 대략적인 위치만 보냅니다
    const r = (useTmap() && await tmapFind(q).catch(() => null)) || await get('https://photon.komoot.io/api/?' + u).then((d) => S.places(d, q)).catch(() => null); // 실패해도 확인을 눌러 검색할 수 있습니다
    if (r) known.set(q, r);
    if (n === typing) showPlaces(merge(here, r || []), here.length || r?.length ? '' : '자동완성에 없어요. 키보드의 검색을 누르면 더 넓게 찾아요.');
  }, 300);
};
$('search').onkeydown = $('found').onkeydown = (e) => { // 위아래 화살표로 고르기, Esc로 닫기
  if (e.isComposing) return;
  if (e.key === 'Escape') return closeFind();
  if (!/^Arrow(Up|Down)$/.test(e.key)) return;
  const list = [$('q'), ...$('found').querySelectorAll('button')], i = list.indexOf(document.activeElement);
  if (i >= 0 && list.length > 1) { e.preventDefault(); list[Math.max(0, Math.min(list.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))].focus(); }
};

// ---------- 위치 ----------
let watching = null;
// 거부된 상태에서는 브라우저가 권한 창을 다시 띄우지 않으므로, 어디서 켜는지 환경별로 알려 줍니다
const UA = navigator.userAgent;
const DENIED = (/KAKAOTALK|NAVER\(|Instagram|FBA[NV]|; wv\)|Claude\//.test(UA) ? '위치를 이 앱 안의 창에서는 쓸 수 없어요. 사파리나 크롬에서 이 주소를 직접 열어 주세요.'
  : '위치 권한이 꺼져 있어서 권한 창이 뜨지 않아요. ' + (/iPhone|iPad/.test(UA) ? '아이폰 설정 → 개인정보 보호 및 보안 → 위치 서비스 → 사용 중인 브라우저를 “앱을 사용하는 동안”으로 바꾸고 새로고침하세요.'
  : '주소창 왼쪽 아이콘에서 위치를 허용하고 새로고침하세요.' + (/Macintosh/.test(UA) ? ' 맥은 시스템 설정 → 개인정보 보호 및 보안 → 위치 서비스에서 브라우저도 켜야 해요.' : ''))) + ' 출발지를 직접 골라도 돼요.';
const wide = () => innerWidth >= 800;
const lift = () => (wide() ? [200, 0] : [0, -$('sheet').offsetHeight / 2 + 30]); // 시트에 가리지 않는 가운데
function locate() {
  setFollow(true);
  if (me) {
    map.easeTo({ center: me, zoom: Math.max(map.getZoom(), 16), duration: 300, offset: lift() });
    if (watching != null || sim) return; // 권한이 꺼져 추적이 멈췄다면 아래에서 다시 시작합니다
  }
  if (!navigator.geolocation) return say('이 브라우저에서는 위치를 쓸 수 없어요. 출발지를 직접 고르세요.');
  // 누를 때마다 지금 상태를 보여 줍니다. 아무 변화가 없으면 버튼이 고장 난 것처럼 보입니다
  $('sheet').scrollTop = 0; say('위치를 찾고 있어요… 권한을 물으면 허용해 주세요.');
  if (watching != null) return;
  watching = navigator.geolocation.watchPosition((p) => onFix(p), (e) => {
    if (sim) return;
    if (e.code !== 1) return say(me ? '위치 신호가 약해요. 마지막 위치로 계산하고 있어요.' : '위치가 아직 안 잡혀요. 계속 찾고 있으니 창가나 바깥에서 기다려 보세요.'); // 끊겨도 계속 지켜봅니다
    navigator.geolocation.clearWatch(watching); watching = null; setFollow(false); say(DENIED); render();
  }, { enableHighAccuracy: true, maximumAge: 2000, timeout: 20e3 });
}
function setFollow(v) { follow = v; $('locate').classList.toggle('on', v); }
$('locate').onclick = () => { if (!window.DeviceOrientationEvent?.requestPermission) askCompass(); locate(); };

// 휴대폰이 향한 쪽. 아이폰은 누르는 순간에 바로 물어봐야 허용 창이 뜹니다
let compass = false;
function askCompass() {
  if (compass || !window.DeviceOrientationEvent) return;
  const on = () => { compass = true; addEventListener('ondeviceorientationabsolute' in window ? 'deviceorientationabsolute' : 'deviceorientation', (e) => {
    const h = e.webkitCompassHeading ?? (e.absolute && e.alpha != null ? 360 - e.alpha : null);
    if (h != null && !sim) { meMark.getElement().classList.add('faced'); meMark.setRotation(h); }
  }); };
  if (DeviceOrientationEvent.requestPermission) DeviceOrientationEvent.requestPermission().then((r) => r === 'granted' && on()).catch(() => {}); else on();
}
function drawMe(acc) {
  if (!me) { meMark.remove(); map.getSource('acc')?.setData(none); return; }
  meMark.setLngLat(me).addTo(map);
  const r = acc > 15 ? Math.min(acc, 300) : 0, k = 111194.93; // 위치 오차 범위
  map.getSource('acc')?.setData(r ? { type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [Array.from({ length: 41 }, (_, i) => [me[0] + (r * Math.cos(i * Math.PI / 20)) / (k * Math.cos(me[1] * Math.PI / 180)), me[1] + (r * Math.sin(i * Math.PI / 20)) / k])] } } : none);
}
function onFix(pos, fake) {
  if (sim && !fake) { sim.real = pos; return; }                    // 미리 보기 중에는 실제 위치를 따로 둡니다
  const { coords: c, timestamp } = pos, first = !me; me = [c.longitude, c.latitude];
  drawMe(c.accuracy);
  if ($('msg').textContent.startsWith('위치') || $('msg').textContent.startsWith('현재 위치')) say('');
  if (first) keepAwake();
  if (first && to && !from && !route) makeRoute();
  // 지나온 곳 주변만 봐서, 같은 길을 되돌아오는 경로에서도 위치가 튀지 않게 합니다
  if (route && !from) {
    const q = S.project(route.coords, route.cum, me, progress - 40, progress + 300);
    if (q.d <= Math.max(40, c.accuracy)) {
      off = 0;
      if (nav && !sim && last && timestamp - last.t >= 5000) {
        const v = (q.along - last.a) / ((timestamp - last.t) / 1000);
        if (v > pace.walk * 0.7 && v < pace.walk * 1.25) speed += (v - speed) * 0.3; // 멈추거나 서두르는 동안은 평소 걸음으로 치지 않습니다
        last = { t: timestamp, a: q.along };
      }
      last ||= { t: timestamp, a: q.along };
      progress = q.along;
      if (via && nav && S.meters(me, S.along(route, S.project(route.coords, route.cum, via.p).along)) < 25) { via = null; viaMark.remove(); if (!sim) saveTrip(); talk('경유지예요. 계속 안내할게요'); }
      if (nav) { drawRoute(); if (route.length - progress < 20) return arrive(); }
    } else if (nav && !sim && c.accuracy < 40 && ++off >= 4) { off = 0; say('경로를 벗어나서 다시 찾고 있어요.'); talk('경로를 벗어나서 다시 찾고 있어요'); makeRoute(true); }
  }
  render();
  if (!follow) return;
  // 안내 중에는 가는 방향이 위로 오게 돌립니다. 멀리 있으면 바로 옮깁니다(애니메이션은 다음 위치 신호에 끊겨 확대가 덜 된 채 멈출 수 있습니다)
  const far = first || map.getZoom() < 15, [x, y] = lift();
  map.easeTo({ center: me, zoom: nav ? Math.max(map.getZoom(), 17) : far ? 16.5 : map.getZoom(), ...(nav && route && { bearing: S.bearing(S.along(route, progress), S.along(route, progress + 25)) }), duration: far ? 0 : 800, offset: [x, nav && !wide() ? innerHeight / 2 - $('sheet').offsetHeight - 70 : y] }); // 안내 중에는 앞길이 더 보이게 아래쪽에 둡니다
}

// ---------- 출발지·도착지 ----------
// 휴대폰은 뒤에 둔 웹페이지를 자주 지웁니다. 가던 길을 이 기기에 3시간 동안만 적어 두고, 다시 열면 이어 갈 수 있게 합니다
const saveTrip = () => { if (!sim) db.set('trip', to ? { to: keep(to), from: from && keep(from), via: via && keep(via), nav, t: Date.now() } : null); };
let trip = db.get('trip'), goOn = false; if (!trip?.to || Date.now() - trip.t > 108e5) trip = null;
function resume() { // 음성과 나침반은 누르는 순간에 켜야 아이폰이 막지 않습니다
  const x = trip; trip = null; from = x.from; via = x.via; goOn = x.nav; if (from) fromMark.setLngLat(from.p).addTo(map); if (via) viaMark.setLngLat(via.p).addTo(map);
  if (goOn) { askCompass(); talk('가던 길을 다시 찾을게요'); } setTo(x.to);
}
function setVia(x) { via = x; if (x) viaMark.setLngLat(x.p).addTo(map); else viaMark.remove(); plan(); }
function setTo(x) { to = x; toMark.setLngLat(x.p).addTo(map); plan(); }
function setFrom(x) { from = x; if (x) fromMark.setLngLat(x.p).addTo(map); else fromMark.remove(); plan(); }
function plan() {
  closePlace(); arrived = trip = null; mode('plan', true); setSnap('half'); saveTrip();
  if (to && org()) return makeRoute();
  busy++; route = null; routes = []; drawRoute(); render();
  if (!to) return say('도착지를 고르세요. 위 칸에서 검색하거나 지도를 누르면 돼요.');
  say('현재 위치를 확인하고 있어요.'); locate(); setFollow(false); map.easeTo({ center: to.p, zoom: Math.max(map.getZoom(), 15), offset: lift() });
}
function leave() { stopNav(); goOn = false; busy++; routes = []; route = to = from = via = arrived = null; saveTrip(); toMark.remove(); fromMark.remove(); viaMark.remove(); mode('plan', false); drawRoute(); say(''); render(); }
$('end').onclick = leave;
$('endA').onclick = () => openFind('from'); $('endB').onclick = () => openFind('to');
$('swap').onclick = () => {
  if (!to) return;
  const a = from || (me && { name: '현재 위치', p: me }); if (!a) return say('출발지를 먼저 고르세요.');
  from = to; to = a; fromMark.setLngLat(from.p).addTo(map); toMark.setLngLat(to.p).addTo(map); plan();
};

// 지도를 움직여 가운데 핀으로 고르기
let aim = null;
function startAim(f) {
  closeFind(); closePlace(); aim = f || 'pick'; mode('aiming', true); picked = { p: org() || map.getCenter().toArray(), aim: true }; setSnap('half'); render();
  if (map.getZoom() < 15) map.jumpTo({ center: picked.p, zoom: 16, offset: lift() });
  const [x, y] = lift(); Object.assign($('aim').style, { left: innerWidth / 2 + x + 'px', top: innerHeight / 2 + y + 'px' }); aimAt();
}
function endAim() { aim = null; mode('aiming', false); picked = null; }
function aimAt() {
  if (!aim) return;
  const p = map.unproject([parseFloat($('aim').style.left), parseFloat($('aim').style.top)]);
  picked = { p: [+p.lng.toFixed(6), +p.lat.toFixed(6)], aim: true }; lookUp(picked); render();
}
map.on('movestart', () => aim && mode('moving', true)); map.on('moveend', () => { mode('moving', false); aimAt(); });

// ---------- 경로 (Valhalla, OpenStreetMap 보행망) ----------
const V = 'https://valhalla1.openstreetmap.de/', ll = ([lon, lat]) => ({ lat, lon });
function shape(kind, parts, turns) { // 경유지가 있으면 구간이 둘. at = 구간마다 첫 점의 번호
  const coords = [], at = parts.map((e) => { const c = S.decode(e), i = Math.max(0, coords.length - 1); coords.push(...(coords.length ? c.slice(1) : c)); return i; }), cum = S.cumulative(coords);
  return { kind, parts, at, coords, cum, length: cum.at(-1), uses: Array(coords.length).fill('road'), turns: turns(coords, cum, at), cross: [], steps: [] };
}
const word = (a) => a?.find((n) => !/^\d+$/.test(n)); // "종로", "6"처럼 노선 번호가 섞여 옵니다
const fromTrip = (kind) => ({ legs }) => shape(kind, legs.map((l) => l.shape), (c, cum, at) => legs.flatMap((l, k) => l.maneuvers.slice(0, -1).map((m) => ({ along: cum[at[k] + m.begin_shape_index], name: word(m.street_names) }))));
async function osrm(a, b) { // Valhalla가 멈췄을 때 쓰는 예비 서버. 보도·횡단보도 구분은 없습니다
  const { routes: [r] } = await get(`https://routing.openstreetmap.de/routed-foot/route/v1/foot/${[a, ...(via ? [via.p] : []), b].join(';')}?steps=true&geometries=polyline6&overview=full`);
  return shape('추천', [r.geometry], (c, cum) => r.legs.flatMap((l) => l.steps).filter((s) => s.maneuver.type !== 'arrive').map((s) => ({ along: S.project(c, cum, s.maneuver.location).along, name: s.name })));
}
async function tmapWalk(kind, searchOption, a, b) { // 0 추천, 4 큰길 우선, 10 최단, 30 최단 + 계단 제외
  const t = S.tmapRoute(await tmap('routes/pedestrian', {}, { startX: a[0], startY: a[1], endX: b[0], endY: b[1], startName: encodeURIComponent('출발'), endName: encodeURIComponent('도착'), reqCoordType: 'WGS84GEO', resCoordType: 'WGS84GEO', searchOption }));
  const cum = S.cumulative(t.coords); if (!(cum.at(-1) > 0)) throw new Error('빈 응답');
  return { ...t, kind, cum, length: cum.at(-1), turns: t.turns.map((x) => ({ along: cum[x.i], name: x.name })), cross: [], steps: [], traced: 'ok' };
}
async function trace(r) { // 구간별 보도·횡단보도·차도 구분. 실패해도 길안내는 되고, 횡단보도 자동 찾기만 빠집니다
  if (r.traced) return;
  r.names = Array(r.uses.length).fill(''); let ok = true;
  for (const [k, part] of r.parts.entries()) {
    const t = await get(V + 'trace_attributes', { encoded_polyline: part, shape_match: 'edge_walk', costing: 'pedestrian', filters: { attributes: ['edge.use', 'edge.names', 'edge.begin_shape_index', 'edge.end_shape_index'], action: 'include' } }).catch(() => null);
    t?.edges.forEach((e) => { const a = r.at[k] + e.begin_shape_index, b = r.at[k] + e.end_shape_index; r.uses.fill(e.use, a, b); r.names.fill(e.names?.[0] || '', a, b); });
    ok &&= !!t;
  }
  r.traced = ok ? 'ok' : 'fail';
}
async function makeRoute(keepNav) {
  const a = org(); if (!a || !to) return;
  const mine = ++busy, b = to.p, stale = () => mine !== busy;
  if (S.meters(a, b) < 15) return say('출발지와 도착지가 거의 같은 곳이에요.');
  if (!keepNav) { route = null; routes = []; drawRoute(); say('걷는 길을 찾고 있어요…'); render(); }
  const ask = (o, more) => get(V + 'route', { locations: [ll(a), ...(via ? [ll(via.p)] : []), ll(b)], costing: 'pedestrian', costing_options: { pedestrian: { walking_speed: 4.5, ...(flat && { step_penalty: 900 }), ...o } }, units: 'kilometers', ...more });
  let list = useTmap() && !via && await tmapWalk('추천', flat ? 30 : 0, a, b).then((r) => [r]).catch(() => null);
  if (!list) try { const d = await ask({}, keepNav || via ? {} : { alternates: 2 }); list = [fromTrip('추천')(d.trip), ...(d.alternates || []).map((x) => fromTrip('다른 길')(x.trip))]; }
  catch { list = await osrm(a, b).then((r) => [r]).catch(() => null); }
  if (stale()) return;
  if (!list?.[0]?.length) return say('걷는 길을 찾지 못했어요. 잠시 뒤 다시 하거나 가까운 다른 곳을 골라 보세요.');
  routes = list.filter((r) => r.length < list[0].length * 1.4); route = routes[0]; progress = 0; last = null; off = 0; told.clear(); if (!$('msg').textContent.startsWith('TMAP') && !$('msg').textContent.startsWith('오늘')) say('');
  settle(route); drawRoute(); render(); if (!keepNav) fit();
  if (goOn) { goOn = false; if (canNav()) { begin('안내를 이어서 할게요. ' + S.phrase(route.steps[0]).say); locate(); } }
  // 공용 서버라서 하나씩 차례로 묻습니다: 고른 길의 횡단보도 → 최단 거리 → 나머지 길
  await trace(route); if (stale()) return;
  refreshCrossings();
  if (route.traced === 'fail') say('횡단보도를 자동으로 찾지 못했어요. 지도에서 직접 넣으세요.');
  if (keepNav) return;
  if (route.walks) {
    for (const [kind, o] of flat ? [] : [['최단 거리', 10], ['큰길 위주', 4]]) {
      const r = await tmapWalk(kind, o, a, b).catch(() => null); if (stale()) return;
      if (r && routes.every((x) => Math.abs(x.length - r.length) > r.length * 0.02)) { settle(r); routes = [...routes, r]; drawRoute(); render(); }
    }
    return sync();
  }
  const short = await ask({ shortest: true }).then((d) => fromTrip('최단 거리')(d.trip)).catch(() => null); if (stale()) return;
  if (short && short.length < Math.min(...routes.map((r) => r.length)) * 0.97) { routes = [routes[0], short, ...routes.slice(1)].slice(0, 3); drawRoute(); }
  routes.filter((r) => r.kind === '다른 길').forEach((r, i) => { if (i) r.kind += ` ${i + 1}`; });
  for (const r of routes) { await trace(r); if (stale()) return; settle(r); }
  render(); sync();
}
const fit = () => map.fitBounds(route.coords.reduce((b, c) => b.extend(c), new maplibregl.LngLatBounds(route.coords[0], route.coords[0])), { bearing: 0, padding: wide() ? { top: 60, bottom: 60, left: 450, right: 60 } : { top: 170, bottom: innerHeight * 0.46 + 20, left: 50, right: 50 }, maxZoom: 17 }) && setFollow(false);
function choosePath(r) { if (!r || r === route) return; route = r; progress = 0; last = null; told.clear(); refreshCrossings(); drawRoute(); fit(); }
$('cards').onclick = (e) => { const b = e.target.closest('[data-r]'); if (b) choosePath(routes[b.dataset.r]); else if (e.target.closest('#flat')) { flat = !flat; db.set('flat', flat); makeRoute(); } };
function settle(r) { r.cross = S.crossingsOn(r, [...nodes, ...extra], pins, skip, r.walks ? new Set([...force, ...S.matched(r.walks, all())]) : force);
  r.steps = S.steps(r);
  for (const s of r.steps) { const x = s.id && r.cross.find((c) => c.id === s.id); if (x) { x.along = s.along; x.end = s.end; } } // 신호 점은 도로 한가운데에 있기도 해서, 멈춰 서는 곳(건너기 시작하는 곳)까지의 거리로 셉니다
}
const passed = (s) => progress > Math.max(s.along + 5, s.kind === 'cross' ? s.end - 3 : 0); // 횡단보도는 다 건널 때까지 지나지 않은 것으로 봅니다(앞에서 기다릴 때 위치가 흔들려도 유지)
function refreshCrossings() { routes.forEach(settle); if (route && !routes.includes(route)) settle(route); render(); poll(); sync(); }

// ---------- 안내 ----------
let lock = null;
const keepAwake = async () => { try { if ((nav || (me && mine().length)) && (!lock || lock.released)) lock = await navigator.wakeLock?.request('screen'); } catch { /* 절전 모드 등: 화면 유지 없이 계속 */ } };
document.addEventListener('visibilitychange', () => { if (!document.hidden) { keepAwake(); poll(); } });
const told = new Map();                        // 안내 지점(10m 단위) → 어디까지 말했는지. 신호 정보가 바뀌면 단계를 새로 만들므로 위치로 기억합니다
function talk(t) {
  if (!voice || !window.speechSynthesis) return;
  const u = new SpeechSynthesisUtterance(t); u.lang = 'ko-KR'; u.voice = speechSynthesis.getVoices().find((v) => /^ko/.test(v.lang)) || null;
  speechSynthesis.cancel(); speechSynthesis.speak(u);
}
const markOf = (s) => (s.mark ??= around(S.along(route, s.along), 35)?.name); // 가까운 가게·건물 이름. 지도 자료를 받은 뒤에 채워집니다
function announce(t) { // 60m 앞과 15m 앞에서 한 번씩, 긴 직진은 처음에 한 번 말합니다
  const s = route.steps.find((x) => !passed(x) && x.kind !== 'start'); if (!s) return;
  const k = Math.round(s.along / 10), d = s.along - progress, stage = d < 15 ? 2 : d < 60 ? 1 : d > 120 ? 0 : -1;
  const x = s.id && route.cross.find((c) => c.id === s.id), g = x && signalOf(x.id, t), now = g?.sig && S.stateAt(g.sig, t);
  const p = now && S.plan(g.sig, t, Math.max(0, d), speed, pace.run), go = !!p?.state && S.advise(p, d, pace) === 'go', note = g?.weak ? '검증 전 예측이에요. ' : '', green = note + '지금 초록불일 시간이에요. 신호를 확인하고 건너세요';
  if (stage === 2 && told.get(k) >= 2) { // 앞에서 기다리는 중(3): 초록불이 켜지면 한 번 더 말합니다
    if (go && told.get(k) === 3) { told.set(k, 2); talk(green); } else if (now && !now.on) told.set(k, 3);
    return;
  }
  if (stage < 0 || (told.get(k) ?? -1) >= stage) return;
  told.set(k, stage);
  const { say: act } = S.phrase(s, markOf(s)), m = Math.round(d / 10) * 10;
  if (stage === 0) return talk(`${m}미터 직진하세요`);
  if (stage === 1) return talk(`${m}미터 앞, ${act}. ${p?.state ? note + guide({ ...x, left: d, later: false }, p)[0] : ''}`);
  if (now && !go) told.set(k, 3);
  talk(!now ? act : go ? green : note + (now.on ? '초록불이 곧 끝날 시간이에요. 다음 신호에 건너세요' : `${Math.ceil(now.left)}초 뒤 초록불이에요`));
}
const canNav = () => !!me && !sim && (!from || S.meters(me, from.p) < 60); // 지금 서 있는 곳에서 출발하는 길인지
function begin(first) { nav = true; saveTrip(); showBase(false); last = null; told.clear(); mode('nav', true); setSnap('half'); setFollow(true); talk(first); keepAwake(); drawRoute(); render(); }
$('go').onclick = () => { // 음성·나침반·화면 유지는 누르는 순간 바로 불러야 아이폰이 막지 않습니다
  if (nav) { const back = !!sim; stopNav(); render(); if (back) fit(); return; }
  if (!canNav()) return preview();
  askCompass(); from = null; fromMark.remove(); begin('안내를 시작해요. ' + S.phrase(route.steps[0]).say); locate();
};
$('demo').onclick = () => preview();
// 미리 걸어보기: 실제 위치 대신 경로를 따라 움직입니다. 걸음 속도·저장·공유에는 영향을 주지 않습니다
const FAST = 6;
let sim = null;
function preview() {
  sim = { real: null, was: me, from, via, at: 0 }; from = null; progress = 0; fromMark.remove();
  sim.id = setInterval(() => { sim.at += pace.walk * FAST * 0.5; const [longitude, latitude] = S.along(route, sim.at); onFix({ coords: { longitude, latitude, accuracy: 5 }, timestamp: Date.now() }, true); }, 500);
  begin('미리 보기를 시작해요. ' + S.phrase(route.steps[0]).say);
}
function stopNav() {
  if (!nav) return;
  nav = false; saveTrip(); showBase(true); mode('nav', false); window.speechSynthesis?.cancel(); map.easeTo({ bearing: 0, duration: 300 });
  if (sim) { clearInterval(sim.id); const { real, was } = sim; from = sim.from; via = sim.via; if (via) viaMark.setLngLat(via.p).addTo(map); sim = null; progress = 0; me = was; if (from) fromMark.setLngLat(from.p).addTo(map); if (real) onFix(real); else drawMe(); }
  setFollow(false); drawRoute();
}
function arrive() {
  const fake = !!sim, len = route.length; stopNav(); talk(fake ? '미리 보기가 끝났어요' : '목적지에 도착했어요');
  arrived = { fake, len }; if (!fake) db.set('trip', null); render(); if (fake) fit();
}
$('voice').onclick = () => { voice = !voice; db.set('voice', voice); if (voice) talk('음성 안내를 켰어요'); else window.speechSynthesis?.cancel(); render(); };

const setView = (v) => { document.body.dataset.view = v; db.set('view', v); $('view').querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', b.dataset.v === v)); size(); };
$('view').onclick = (e) => { if (e.target.dataset.v) { setView(e.target.dataset.v); $('sheet').scrollTop = 0; } };
$('path').onclick = (e) => { const b = e.target.closest('[data-s]'); if (b && !nav) map.easeTo({ center: S.along(route, route.steps[b.dataset.s].along), zoom: 18, offset: lift() }); };
const size = () => document.documentElement.style.setProperty('--sheet', $('sheet').offsetHeight + 'px');
new ResizeObserver(size).observe($('sheet'));
// 시트 손잡이: 끌거나 눌러서 접기(peek) / 보통(half) / 펼치기(full)
const setSnap = (v) => { $('sheet').style.height = ''; $('sheet').dataset.snap = v; };
{
  let y0 = null, h0, moved;
  const g = $('grab');
  g.onpointerdown = (e) => { y0 = e.clientY; h0 = $('sheet').offsetHeight; moved = 0; g.setPointerCapture(e.pointerId); };
  g.onpointermove = (e) => { if (y0 == null) return; moved = y0 - e.clientY; if (Math.abs(moved) > 5) { $('sheet').dataset.snap = 'drag'; $('sheet').style.height = Math.max(90, Math.min(innerHeight - 150, h0 + moved)) + 'px'; } };
  g.onpointerup = g.onpointercancel = () => {
    if (y0 == null) return; y0 = null;
    const h = $('sheet').offsetHeight;
    if (Math.abs(moved) <= 5) return;          // 누르기는 아래 onclick이 받습니다
    setSnap(moved < 0 && h < h0 - 40 ? (h0 > innerHeight * 0.6 && h > innerHeight * 0.35 ? 'half' : 'peek') : moved > 40 ? (h0 < 130 && h < innerHeight * 0.6 ? 'half' : 'full') : 'half');
  };
  g.onclick = () => { if (Math.abs(moved || 0) <= 5) setSnap($('sheet').dataset.snap === 'half' ? 'peek' : 'half'); moved = 0; };
}

// ---------- 지도에서 고른 곳 ----------
const asks = new Map();                        // 이미 물어본 주소
async function lookUp(x) { // 가까운 장소 이름은 지도 자료에서 바로, 주소는 서버에서 조금 뒤에 옵니다
  x.near = around(x.p, 80)?.name;
  const k = x.p.map((v) => v.toFixed(5)).join();
  if (!asks.has(k)) {
    await new Promise((ok) => setTimeout(ok, 300)); if (picked !== x && to !== x && from !== x) return;
    const r = (useTmap() && await tmap('geo/reversegeocoding', { lon: x.p[0], lat: x.p[1], coordType: 'WGS84GEO', addressType: 'A10' }).then((d) => ({ ...S.tmapAddress(d), tm: Date.now() })).catch(() => null))
      || await osmAt(x.p).then((d) => S.address(d, x.p)).catch(() => null);
    if (r) asks.set(k, r);
  }
  const r = asks.get(k); if (r?.tm) { x.tm ||= r.tm; if (!x.name && r.name) x.via = 'name'; }
  x.name ||= r?.name; x.addr ||= r?.addr; x.area = r?.area; x.asked = r ? '주소가 등록되지 않은 곳이에요' : '주소를 불러오지 못했어요'; if (picked === x) label(x); render();
}
const label = (x) => { pickMark.getElement().lastChild.textContent = titleOf(x); };
function pick(x, fly) {
  // 누른 자리에 물결이 퍼지고 핀이 꽂힙니다. 횡단보도면 테두리가 남습니다
  ping.getElement().classList.toggle('keep', !!x.cross); ping.setLngLat(x.p).addTo(map);
  picked = x; setSnap('half'); if (!x.cross && !x.asked && !(x.name && x.sub)) lookUp(x);
  if (x.cross) pickMark.remove(); else { label(x); pickMark.setLngLat(x.p).addTo(map); }
  render(); setFollow(false); size();
  if (fly) map.easeTo({ center: x.p, zoom: Math.max(map.getZoom(), 16.5), offset: lift(), duration: 500 }); else map.panTo(x.p, { offset: lift(), duration: 350 });
  poll();
}
function closePlace() { if (aim) endAim(); picked = null; pickMark.remove(); ping.remove(); }
const saveSets = () => { db.set('skip', [...skip]); db.set('force', [...force]); };
function addPin(p) { p = p.map((v) => +v.toFixed(5)); const x = { id: S.idOf(p), p }; pins = [...pins.filter((y) => y.id !== x.id), x]; skip.delete(x.id); if (route) force.add(x.id); saveSets(); if (!db.set('pins', pins)) say('이 브라우저에는 저장할 수 없어요.'); drawNodes(); if (route) refreshCrossings(); pick({ ...x, cross: true }); }
function act(a, id) {
  const x = picked?.id === id ? picked : route?.cross.find((c) => c.id === id) || (id && { id, p: pointOf(id), cross: true });
  if (a === 'to' || a === 'from') { const v = picked; if (!v.aim) remember(v); (a === 'to' ? setTo : setFrom)(v); }
  else if (a === 'via') setVia(picked);
  else if (a === 'unvia') setVia(null);
  else if (a === 'share') share(picked);
  else if (a === 'resume') resume();
  else if (a === 'forget') { trip = null; db.set('trip', null); }
  else if (a === 'aim') { const f = aim, v = { ...picked, aim: false }; endAim(); if (f === 'from') setFrom(v); else if (f === 'to') setTo(v); else { if (f !== 'pick') store(v, f); pick(v); } }
  else if (a === 'star') { if (saved.some(isAt(picked))) { saved = saved.filter((y) => !isAt(picked)(y)); db.set('saved', saved); } else store(picked); }
  else if (a === '집' || a === '회사') store(picked, a);
  else if (a === 'goto') setTo(saved[id]);
  else if (a === 'done') { if (arrived?.fake) arrived = null; else leave(); }
  else if (a === 'pin') addPin(picked.p);
  else if (a === 'close') { closePlace(); if (document.body.classList.contains('plan') && !to) leave(); }
  else if (a === 'measure') openMeasure(x);
  else if (a === 'show') pick({ id, p: x.p, cross: true });
  else {
    if (a === 'in') { skip.delete(id); force.add(id); }
    if (a === 'out') { force.delete(id); skip.add(id); }
    if (a === 'unpin') { pins = pins.filter((y) => y.id !== id); db.set('pins', pins); drawNodes(); closePlace(); }
    saveSets(); if (route) refreshCrossings();
    if (a === 'in' && !route.cross.some((c) => c.id === id)) say('경로에서 80m 넘게 떨어져 있어서 넣지 못했어요.');
  }
  render();
}
// 목적지 링크: 받은 사람이 열면 그 자리에 핀이 꽂힙니다. 내 위치는 넣지 않습니다. TMAP에서 받은 이름은 하루가 지나면 쓸 수 없어 빼고 보냅니다
function share(x) {
  const name = x.tm ? '' : (x.name || x.addr || '').slice(0, 40), url = `${location.origin}${location.pathname}#to=${x.p[1].toFixed(6)},${x.p[0].toFixed(6)}${name && ',' + encodeURIComponent(name)}`;
  if (navigator.share) return navigator.share({ title: name || '여기로 오세요', url }).catch(() => { /* 취소 */ });
  (navigator.clipboard?.writeText(url) ?? Promise.reject()).then(() => warn('목적지 링크를 복사했어요.'), () => prompt('이 주소를 복사하세요', url));
}
function openLink() {
  const x = S.linked(location.hash); if (!location.hash.startsWith('#to=')) return false;
  history.replaceState(null, '', location.pathname + location.search);
  if (!x) { warn('링크가 잘못됐어요. 보낸 사람에게 다시 받아 주세요.'); return false; }
  if (nav) stopNav(); closeFind(); pick(x, true); return true;
}
addEventListener('hashchange', openLink);
document.addEventListener('touchstart', () => {}, { passive: true }); // iOS Safari는 이것이 있어야 :active(눌림 모양)를 그립니다
document.addEventListener('click', (e) => { const b = e.target.closest('[data-a]'); if (b) act(b.dataset.a, b.dataset.id); });

// ---------- 함께 쓰기 ----------
// 받는 값은 약 1km 칸 단위로만 물어봅니다. 올리는 것은 "다른 사람과 함께 쓰기"를 켰을 때뿐입니다
let shared = {}, extra = [];                   // {id: [기록]}, 다른 사람이 추가한 횡단보도 위치
let out = db.get('out', []);                   // 아직 못 보낸 값
const sent = new Set(db.get('sent', []));      // 내가 올린 횡단보도
const tiles = {}, TILE_MS = 120e3;             // 칸: {t: 물어본 시각, rows}
const pointOf = (id) => id.split(',').map(Number).reverse();
const tileOf = (p) => Math.floor(p[1] * 100) + '_' + Math.floor(p[0] * 100); // worker/share.js와 같아야 합니다
function findExtra() { // 횡단보도 자료가 바뀌어 점이 옮겨져도, 재거나 경로에 넣어 둔 자리는 남깁니다
  const have = new Set([...nodes.map(S.idOf), ...pins.map((x) => x.id)]); extra = nodes.length ? [...new Set([...Object.keys(shared), ...Object.keys(recs), ...force])].filter((id) => !have.has(id)).map(pointOf) : [];
}
function wantTiles() {
  const w = new Set([...(route?.coords || []), ...Object.keys(recs).slice(0, 20).map(pointOf), ...(picked ? [picked.p] : []), ...(org() ? [org()] : [])].map(tileOf));
  if (map.getZoom() >= 14) { const b = map.getBounds(); for (let y = b.getSouth(); y < b.getNorth() + 0.01; y += 0.01) for (let x = b.getWest(); x < b.getEast() + 0.01; x += 0.01) w.add(tileOf([Math.min(x, b.getEast()), Math.min(y, b.getNorth())])); }
  return [...w].filter((k) => /^\d{4}_\d{5}$/.test(k));
}
async function sync() {
  if (!SHARE || document.hidden) return;
  flush();
  const t0 = Date.now(), want = wantTiles().filter((k) => !(t0 - tiles[k]?.t < TILE_MS)).slice(0, 30);
  if (!want.length) return;
  for (const k of want) tiles[k] = { ...tiles[k], t: t0 };
  try {
    const r = await fetch(`${SHARE}?tiles=${want}`, { signal: AbortSignal.timeout(10e3) }); if (!r.ok) throw r.status;
    const d = await r.json(), ahead = d.now - (t0 + Date.now()) / 2; // 서버 시계가 이 휴대폰보다 앞선 만큼
    for (const k of want) tiles[k].rows = [];
    for (const [id, u, anchor, green, red, cycErr] of d.rows) tiles[tileOf(pointOf(id))]?.rows?.push({ id, u, anchor: anchor - ahead, green, red, cycErr });
    const before = Object.keys(shared).sort().join(); shared = {};
    for (const k in tiles) for (const x of tiles[k].rows || []) (shared[x.id] ||= []).push(x);
    if (before !== Object.keys(shared).sort().join()) { findExtra(); drawNodes(); if (route) refreshCrossings(); }
  } catch { for (const k of want) tiles[k].t = t0 - TILE_MS + 30e3; } // 30초 뒤 다시. 그동안 받아 둔 값을 씁니다
}
setInterval(sync, 5000);
function send(x) { out = [...out.filter((y) => y.id !== x.id), x]; db.set('out', out); return flush(); }
let sending = false;
async function flush() { // 모두 보냈으면 true
  if (sending || !out.length) return !out.length;
  sending = true;
  try {
    let dev = db.get('dev'); if (!dev) db.set('dev', (dev = crypto.randomUUID()));
    while (out.length) {
      const x = out[0], r = await fetch(SHARE, { method: 'POST', body: JSON.stringify({ ...x, dev, sent: Date.now() }), signal: AbortSignal.timeout(10e3) });
      if (!r.ok && r.status !== 400) return false; // 나중에 다시 보냅니다. 400은 다시 보내도 거절되므로 버립니다
      if (r.ok) { if (x.del) sent.delete(x.id); else sent.add(x.id); db.set('sent', [...sent]); }
      out = out.filter((y) => y !== x); db.set('out', out);
      const k = tileOf(pointOf(x.id)); if (tiles[k]) tiles[k].t = 0; // 바로 다시 받습니다
      if (!r.ok) return false;
    }
    return true;
  } catch { return false; } finally { sending = false; }
}

// ---------- 신호: 실시간 → 내가 확인한 값 → 여럿이 확인한 값 → 검증 전인 값 → 없음 ----------
const live = {};    // id: {sig, sure, t}
const dur = {};     // id: {green, red} 실시간 값이 바뀌는 순간에 배운 길이
let clocks = null;  // 서울시 기록으로 만든 시간표 {at: {id: 번호}, tables}. 서울의 횡단보도를 처음 볼 때 받습니다
function tableOf(id) {
  const [lat, lon] = id.split(','); if (lat < 37.42 || lat > 37.71 || lon < 126.76 || lon > 127.19) return null;
  clocks ??= get('data/clock.json').then((d) => { clocks = d; drawNodes(); }).catch(() => { clocks = {}; });
  return clocks.tables?.[clocks.at[id]];
}
function signalOf(id, t) {
  const l = live[id], r = S.findRecord(recs[id], t), sig = S.fromRecord(r, t);
  // 실시간 값은 지금 색이 끝나는 시각만 알려 줍니다. 그 뒤는 배운 길이나 직접 잰 길이로 잇습니다
  const a = S.agreed(shared[id], t);
  const table = tableOf(id), tab = S.fromTable(table, t);
  const len = dur[id]?.green && dur[id]?.red ? dur[id] : r ? { green: r.green, red: r.red } : a && !a.weak ? { green: a.sig.green, red: a.sig.red } : tab && !tab.after && { green: tab.green, red: tab.red };
  if (l && t - l.t < 60e3 && (t < l.sig.end || len)) return { sig: { ...l.sig, ...len }, src: l.sure ? '실시간' : '실시간 · 방향 추정', weak: !l.sure };
  const pub = a && !a.sig.stale && { sig: a.sig, weak: a.weak, src: a.clash ? '사람마다 잰 값이 달라요' : `${a.devs}명이 ${a.weak ? '잰 값 · 검증 전' : `확인 · 오차 ±${Math.ceil(a.sig.err)}초`}` };
  if (pub && (!pub.weak || !sig || sig.stale) && !(sig?.verified && !sig.stale)) return pub;
  if (!sig || sig.stale) { // 직접 잰 값이 없을 때
    if (tab) return { sig: tab, src: '서울시 신호 기록으로 계산 · 검증 전', weak: true };
  }
  if (!sig) {
    const c = cycleAt(pointOf(id));
    return { none: a ? '잰 시각과 많이 달라서 다시 맞춰야 해요' : recs[id]?.length || shared[id] ? '이 시간대는 아직 재지 않았어요' : c ? `공공데이터에는 초록불 ${span(c[3])}, 빨간불 ${span(c[4])}로 적혀 있어요. 바뀌는 순간에 한 번만 누르면 예측할 수 있어요` : table ? '지금은 서울시 기록이 없는 시간대이거나 공휴일이라 예측하지 않아요' : '신호 정보가 없어요' };
  }
  if (sig.stale) return { none: '잰 시각과 많이 달라서 다시 맞춰야 해요' };
  const when = sig.days === 0 ? '오늘 잰 값' : sig.verified ? `다른 날 ${r.days}번 일치` : `${sig.days}일 전 잰 값 · 검증 전`;
  return { sig, src: sig.verified ? `${when} · 오차 ±${Math.ceil(sig.err)}초` : when, weak: !sig.verified };
}

const NAT = 'https://apis.data.go.kr/B551982/rti/';
async function national(op, extra = {}) {
  const out = [];
  for (let page = 1; page <= 10; page++) {
    const r = await get(NAT + op + '?' + new URLSearchParams({ serviceKey: opt.key, type: 'json', numOfRows: 1000, pageNo: page, ...extra }));
    const rows = [r.body?.items?.item ?? []].flat(); out.push(...rows);
    if (!rows.length || out.length >= Number(r.body.totalCount)) break;
  }
  return out;
}
let spots = null, spotsAt = 0;
async function intersections() { // 교차로 위치는 하루 한 번 바뀌므로 일주일 저장합니다
  if (spots) return spots;
  const c = db.get('spots');
  if (c && Date.now() - c.t < 7 * 864e5) return (spots = c.v);
  if (Date.now() - spotsAt < 60e3) return [];
  spotsAt = Date.now();
  const v = (await national('crsrd_map_info')).map((x) => [String(x.crsrdId), String(x.stdgCd), +x.mapCtptIntLot, +x.mapCtptIntLat]).filter((x) => x[2] && x[3]);
  if (v.length) { spots = v; db.set('spots', { t: Date.now(), v }); }
  return v;
}
const asked = {};
async function once(k, ms, f) { if (Date.now() - (asked[k] || 0) < ms) return null; asked[k] = Date.now(); return f(); }
function keepLive(x, s, dirs, now) {
  const got = S.pickDirection(dirs, [s[2], s[3]], x.p, x.walk, s[1].startsWith('11'));
  const old = live[x.id]?.sig;
  if (!got) return;
  if (old && old.on !== got.on && now - old.end < 8000 && now > old.end - 3000) // 막 바뀐 순간의 잔여시간 = 그 색의 전체 길이
    (dur[x.id] ||= {})[got.on ? 'green' : 'red'] = Math.round((got.end - old.end) / 1000);
  live[x.id] = { sig: { on: got.on, end: got.end }, sure: got.sure, t: now };
}
async function poll() {
  if (!opt.key || document.hidden) return;
  const now = Date.now(), want = [...(route?.cross || []).filter((x) => x.along > progress - 15), ...(picked?.cross ? [picked] : route ? [] : mine())]
    .filter((x) => { const l = live[x.id]; return !l || now - l.t > 30e3 || now > l.sig.end + 1000; });
  if (!want.length) return;
  try {
    const list = await intersections(), city = {};
    for (const x of want) {
      const s = list.map((v) => [S.meters([v[2], v[3]], x.p), v]).filter((v) => v[0] < 70).sort((a, b) => a[0] - b[0])[0]?.[1];
      if (!s) continue;
      if (s[1].startsWith('11') && opt.proxy) once('s' + s[0], 10e3, async () => { const row = await get(`${opt.proxy}?itstId=${s[0]}`); if (row) keepLive(x, s, S.parseSeoul(row, Date.now()), Date.now()); }).catch(() => {});
      else (city[s[1]] ||= []).push([x, s]);
    }
    for (const c in city) {
      const rows = await once(c, 15e3, () => national('tl_drct_info', { stdgCd: c }));
      if (rows) for (const [x, s] of city[c]) { const row = rows.find((r) => String(r.crsrdId) === s[0]); if (row) keepLive(x, s, S.parseNational(row, Date.now()), Date.now()); }
    }
  } catch { /* 실시간이 끊기면 직접 잰 값이나 '정보 없음'으로 보입니다 */ }
}
setInterval(poll, 3000);

// ---------- 화면 ----------
// 어떻게 가야 하는지를 가장 크게, 이유를 그 아래에 씁니다
function guide(x, p) {
  const wait = p.wait == null ? '도착할 때쯤 초록불이 끝나요' : `${span(p.wait)} 기다려요`, green = '도착하면 초록불이에요';
  if (x.later) return p.wait === 0 ? ['도착하면 초록불이에요', `${span(p.state.left)} 남아요`] : [p.wait == null ? wait : `도착하면 ${wait}`, ''];
  return {
    go: () => ['초록불일 시간이에요', '신호를 확인하고 건너세요'],
    hold: () => ['기다리세요', p.next == null ? '곧 빨간불로 바뀌어요' : `${span(p.next)} 뒤 초록불이에요`],
    walk: () => ['걸어가세요', green],
    fast: () => ['빨리 걸으세요', p.wait == null ? wait : `그냥 걸으면 ${wait}`],
    run: () => ['뛰세요', p.wait == null ? wait : `걸으면 ${wait}`],
    miss: () => ['뛰어도 못 잡아요', p.wait == null ? `천천히 가세요 · ${wait}` : `천천히 가세요 · 도착하면 ${wait}`],
    slow: () => ['천천히 걸어도 돼요', p.wait == null ? wait : `도착하면 ${wait}`],
  }[S.advise(p, x.left, pace)]();
}
function tile(x, p, extra = '') {
  const t = Date.now(), g = signalOf(x.id, t), s = g.sig && S.stateAt(g.sig, t);
  const name = (x.title || '횡단보도') + (x.guess ? ' <small>추정</small>' : '');
  if (x.guess) extra += `<button type="button" data-a="out" data-id="${esc(x.id)}">안 건넘</button>`;
  const btn = (a, w) => `<button type="button" data-a="${a}" data-id="${esc(x.id)}">${w}</button>`;
  if (!s) return `<li class="tile none"><div class="big">${name}</div><div class="at">${p && x.left != null ? `${dist(x.left)} · ` : ''}${esc(g.none || '다음 신호를 기다리고 있어요')}</div><div class="foot">${btn('measure', '신호 재기')}${extra}</div></li>`;
  let head = name, sub = '';
  if (p?.state) [head, sub] = guide(x, p);
  else if (p) sub = '도착할 때의 신호는 아직 몰라요';
  return `<li class="tile ${s.on ? 'go' : 'stop'}${g.weak ? ' weak' : ''}"><div class="now"><span class="n">${clock(s.left)}</span><span class="w">${s.on ? '뒤 빨간불' : '뒤 초록불'}</span></div><div class="big">${head}</div><div class="at">${[sub, p && `${x.direct ? '약 ' : `${name} · `}${dist(x.left)} · 걸어서 ${span((p.arrive - t) / 1000)}`].filter(Boolean).join('<br>')}</div><div class="foot"><span>${esc(g.src)}</span>${btn('measure', '다시 맞추기')}${extra}</div></li>`;
}

// 경로 없이 횡단보도 하나만 볼 때: 직선거리의 1.2배를 걷는다고 봅니다
// ponytail: 실제 길과 다를 수 있어 화면에 '직선거리 기준'이라고 적습니다. 보행로 자료가 좋은 경로 API로 바꾸면 없앨 수 있습니다
function direct(x) {
  const here = org(); if (!here) return tile(x);
  x = { ...x, left: Math.max(0, S.meters(here, x.p) - 8) * 1.2, direct: true }; // 8m: 도로 한가운데의 점에서 멈춰 서는 곳까지
  if (x.left > 5000) return tile(x);
  const t = Date.now(), g = signalOf(x.id, t);
  return tile(x, g.sig ? S.plan(g.sig, t, x.left, speed, pace.run) : { arrive: t + (x.left / speed) * 1000, state: null });
}
// 추가했거나 잰 횡단보도. id가 곧 "위도,경도"입니다
const mine = () => [...new Set([...pins.map((x) => x.id), ...Object.keys(recs), ...(org() ? Object.keys(shared) : [])])]
  .map((id) => ({ id, p: pointOf(id), cross: true, own: !!recs[id] || pins.some((x) => x.id === id) }))
  .map((x) => ({ ...x, far: org() ? S.meters(org(), x.p) : 0 })).filter((x) => x.far < (x.own ? 5000 : 500)).sort((a, b) => a.far - b.far).slice(0, 5);

const marks = new Map();
function drawMarks(list) {
  const t = Date.now(), seen = new Set();
  for (const x of list) {
    seen.add(x.id);
    let m = marks.get(x.id);
    if (!m) {
      const e = document.createElement('button'); e.type = 'button'; e.onclick = (v) => { v.stopPropagation(); act('show', x.id); };
      marks.set(x.id, (m = new maplibregl.Marker({ element: e }).setLngLat(x.p).addTo(map)));
    }
    const g = signalOf(x.id, t), s = g.sig && S.stateAt(g.sig, t), e = m.getElement();
    e.textContent = s ? clock(s.left) : '?';
    e.setAttribute('aria-label', s ? `${s.on ? '초록불' : '빨간불'} ${Math.ceil(s.left)}초 남음` : '신호 정보 없음');
    for (const c of ['go', 'stop', 'weak', 'sig']) e.classList.toggle(c, c === 'sig' || (!!s && (c === 'go' ? s.on : c === 'stop' ? !s.on : !!g.weak)));
  }
  for (const [id, m] of marks) if (!seen.has(id)) { m.remove(); marks.delete(id); }
}
// 바뀐 글자·속성만 고칩니다. 통째로 바꾸면 매초 버튼이 새로 생겨 누르는 중인 탭과 포커스가 사라집니다
function morph(a, b) {
  if (a.nodeName !== b.nodeName) return a.replaceWith(b);
  if (a.nodeType === 3) { if (a.data !== b.data) a.data = b.data; return; }
  for (const n of [...a.attributes]) if (!b.hasAttribute(n.name)) a.removeAttribute(n.name);
  for (const n of b.attributes) if (a.getAttribute(n.name) !== n.value) a.setAttribute(n.name, n.value);
  kids(a, b);
}
function kids(a, b) {
  const x = [...a.childNodes], y = [...b.childNodes];
  y.forEach((n, i) => (x[i] ? morph(x[i], n) : a.append(n)));
  x.slice(y.length).forEach((n) => n.remove());
}
const put = (el, h) => { if (el._h !== h) { el._h = h; const t = document.createElement('template'); t.innerHTML = h; kids(el, t.content); } };

// 앞 횡단보도에서 기다린 시간까지 더해 다음 횡단보도의 도착 시각과 전체 시간을 구합니다
function forecast(r, from, t) {
  const list = r.cross.filter((x) => Math.max(x.along + 10, (x.end || 0) - 3) > from), out = [];
  let clk = t, at = from, known = true, waits = 0;
  list.forEach((x, i) => {
    x.title = `${i + 1}번째 횡단보도`; x.later = i > 0; x.left = Math.max(0, x.along - from);
    const d = Math.max(0, x.along - at), g = signalOf(x.id, t);
    const p = g.sig ? S.plan(g.sig, clk, d, speed, pace.run) : { arrive: clk + (d / speed) * 1000, state: null, wait: null };
    clk = p.arrive + (p.wait || 0) * 1000; waits += p.wait || 0; at = Math.max(at, x.along); if (p.wait == null) known = false;
    out.push([x, p]);
  });
  return { list, out, known, waits, left: r.length - from, sec: (r.length - from) / speed + waits };
}
const ICON = { // 24×24 선 그림. 왼쪽은 오른쪽을 뒤집어 씁니다
  right: 'M6 21v-8a4 4 0 0 1 4-4h9M14 4l5 5-5 5', 'slight-right': 'M8 21v-6l9-9M10 6h7v7', back: 'M7 21V9a5 5 0 0 1 10 0v9M13 14l4 4 4-4',
  up: 'M12 21V4M5 11l7-7 7 7', cross: 'M5 6h14M5 12h14M5 18h14', stairs: 'M3 20h5v-5h5v-5h5V5h3', end: 'M12 21s7-7 7-12a7 7 0 1 0-14 0c0 5 7 12 7 12zM12 9h.01',
};
const icon = (k) => `<svg viewBox="0 0 24 24" class="ic${/left/.test(k) ? ' flip' : ''}${k === 'cross' ? ' zebra' : ''}"><path d="${ICON[k === 'start' ? 'up' : k.replace('left', 'right')]}"/></svg>`;
const btn = (a, w, c = '', id = '') => `<button type="button" class="${c}" data-a="${a}" data-id="${esc(id)}">${w}</button>`;

const road = (p) => `<a href="https://map.kakao.com/link/roadview/${p[1]},${p[0]}" target="_blank" rel="noopener">로드뷰</a>`; // 카카오맵이 새 창에서 열립니다
function card(x) { // 지도에서 고르거나 검색한 장소
  const here = org(), m = here && S.meters(here, x.p) * 1.3, far = m ? `<p class="far">${m > 3e4 ? `직선 ${dist(m / 1.3)}` : `걸어서 약 ${mins(m / speed)} · ${dist(m)}`}</p>` : '';
  const sub = [...new Set(x.name && x.sub ? [x.sub] : [x.kind, x.name && x.addr, (x.name || x.addr) && x.area, !x.name && x.addr && x.near && `${x.near} 근처`, !x.name && !x.addr && x.area])].filter(Boolean).join(' · ') || (x.asked || '주소를 찾고 있어요…');
  const head = `<div class="head"><div><h2>${esc(titleOf(x))}</h2><p class="sub">${esc(sub)}</p>${far}</div>`;
  if (x.aim) return `${head}</div><p class="hint">지도를 움직여서 핀을 맞추세요.</p><div class="row">${btn('close', '취소')}${btn('aim', aim === 'from' ? '여기서 출발' : aim === 'to' ? '여기로 도착' : aim === 'pick' ? '여기로 정하기' : `${aim}으로 저장`, 'main')}</div>`;
  const s = saved.find(isAt(x));
  return `${head}${btn('star', `<svg viewBox="0 0 24 24"><path d="M12 3.5l2.6 5.4 5.9.8-4.3 4.1 1 5.9L12 16.9l-5.2 2.8 1-5.9L3.500 9.700l5.900-.8z"/></svg>`, `round${s ? ' on' : ''}`).replace('data-a', `aria-label="저장" aria-pressed="${!!s}" data-a`)}${btn('close', '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>', 'round').replace('data-a', 'aria-label="닫기" data-a')}</div>
    ${s ? `<div class="tags">${btn('집', '집', s.tag === '집' ? 'on' : '')}${btn('회사', '회사', s.tag === '회사' ? 'on' : '')}<span>으로 지정하면 바로 길을 찾아요</span></div>` : ''}
    <div class="row">${btn('from', '출발')}${to && route && !via ? btn('via', '경유') : ''}${btn('to', '도착', 'main')}</div><div class="links">${x.via === 'pos' ? '' : btn('share', '링크 보내기')}${road(x.p)}</div>${x.name ? '' : btn('pin', '여기에 신호등이 있으면 추가하기', 'plain')}`;
}

function render() {
  const t = Date.now(), planning = document.body.classList.contains('plan'); let list = [];
  if (route) {
    const f = forecast(route, progress, t); list = f.list;
    put($('eta'), `<b>${mins(f.sec)}</b><small>${new Date(t + f.sec * 1000).toLocaleTimeString('ko-KR', { hour: 'numeric', minute: '2-digit' })} 도착 · ${dist(f.left)}${list.length ? `<br>신호 ${list.length}곳${f.known ? ` · 대기 ${span(f.waits)} 포함` : ' · 대기 시간 빼고'}` : ''}</small>`);
    put($('tiles'), f.out.map(([x, p]) => tile(x, p)).join(''));
    put($('cards'), nav ? '' : routes.map((r, i) => {
      const g = r === route ? f : forecast(r, 0, t);
      return `<button type="button" data-r="${i}" aria-pressed="${r === route}"><b>${r.kind}</b><strong>${mins(g.sec)}</strong><small>${dist(r.length)}${r.cross.length || r.traced === 'ok' ? (r.cross.length ? ` · 신호 ${r.cross.length}곳` : r.cross.beside ? ' · 신호 확인 필요' : ' · 신호 자료 없음') : ''}${r.uses.includes('steps') ? ' · 계단' : ''}</small></button>`;
    }).join('') + `<button type="button" id="flat" aria-pressed="${flat}">계단<br>피하기</button>`);
    $('go').textContent = nav ? (sim ? '미리 보기 끝내기' : '안내 종료') : canNav() ? '안내 시작' : '미리 걸어보기';
    $('demo').hidden = nav || !canNav(); $('by').hidden = !route.walks;
    $('more').textContent = !nav && route.cross.beside ? `이 길 가까이에 신호 횡단보도가 ${route.cross.beside}곳 더 있어요. 건너는 곳이면 지도에서 눌러 넣으세요.` : list.length || route.traced !== 'ok' ? '' : '지도 자료에 이 길의 신호등이 없어요. 실제로는 있을 수 있으니, 건너는 곳을 지도에서 눌러 추가하세요.';
    if ($('path').offsetParent) put($('path'), route.steps.map((s, i) => { const h = S.phrase(s, markOf(s)), n = route.steps[i + 1]; return `<li${nav && s.along <= progress && (!n || n.along > progress) ? ' class="on"' : ''}><button type="button" data-s="${i}">${icon(s.kind)}<span>${esc(h.main)}<small>${esc(h.sub)}</small></span>${n ? `<em>${dist(n.along - s.along)}</em>` : ''}</button></li>`; }).join(''));
    if (nav) {
      const i = route.steps.findIndex((s) => s.kind !== 'start' && !passed(s)), s = route.steps[i] || route.steps.at(-1), h = S.phrase(s, markOf(s)), n = route.steps[i + 1];
      put($('turnIcon'), icon(s.along - progress > 150 ? 'up' : s.kind)); $('turnDist').textContent = dist(Math.max(0, s.along - progress));
      $('turnText').textContent = s.along - progress > 150 ? '직진' : h.main; $('turnSub').textContent = s.along - progress > 150 ? `그다음 ${h.main}` : [h.sub, n && n.along - s.along < 60 && `그다음 ${S.phrase(n).main}`].filter(Boolean).join(' · ');
      announce(t);
    }
  } else if (!picked) list = planning ? [] : mine();
  $('turn').hidden = !nav; $('simNote').hidden = !sim; $('voice').setAttribute('aria-pressed', voice);
  $('endA').lastElementChild.textContent = from ? titleOf(from) : me ? '현재 위치' : watching != null ? '현재 위치 찾는 중…' : '출발지를 고르세요';
  $('endB').lastElementChild.textContent = to ? titleOf(to) : '도착지를 고르세요';
  $('trip').hidden = !route || !!picked || !!arrived;
  $('done').hidden = !arrived || !!picked;
  if (arrived) put($('done'), `<h2>${arrived.fake ? '미리 보기가 끝났어요' : '도착했어요'}</h2><p class="sub">${esc(to ? titleOf(to) : '')} · ${dist(arrived.len)}</p><div class="row">${btn('done', '확인', 'main')}</div>`);
  $('mine').hidden = !!route || !!picked || !list.length;
  if (!$('mine').hidden) { $('mineTitle').textContent = list.every((x) => x.own) ? '내 신호등' : '가까운 신호등'; put($('own'), list.map((x) => direct({ ...x, title: '횡단보도' })).join('')); }
  $('again').hidden = planning || !!picked || !trip;
  if (trip) put($('again'), `<h2>${esc(titleOf(trip.to))}까지 가던 길이 있어요</h2><div class="row">${btn('forget', '그만두기')}${btn('resume', trip.nav ? '안내 이어서 하기' : '이어서 가기', 'main')}</div>`);
  $('viaRow').hidden = !via || nav; if (via) $('viaRow').firstElementChild.textContent = `경유 · ${titleOf(via)}`;
  $('fast').hidden = planning || !!picked || !saved.length;
  if (!$('fast').hidden) put($('fast'), saved.map((x, i) => btn('goto', `${esc(x.tag || x.name)}<small>${me ? `약 ${mins(S.meters(me, x.p) * 1.3 / speed)}` : '길찾기'}</small>`, '', i)).join(''));
  drawMarks([...list, ...(picked?.cross && !list.some((x) => x.id === picked.id) ? [picked] : [])]);

  $('place').hidden = !picked;
  if (picked && !picked.cross) put($('place'), card(picked));
  else if (picked) {
    const id = picked.id, on = route?.cross.some((x) => x.id === id);
    put($('place'), `<ul>${direct({ ...picked, title: '고른 횡단보도' })}</ul><div class="row">${route ? (on ? btn('out', '경로에서 빼기', '', id) : btn('in', '여기로 건넘', 'main', id)) : ''}${pins.some((x) => x.id === id) ? btn('unpin', '신호등 삭제', '', id) : ''}${btn('close', '닫기', '', id)}</div><div class="links">${road(picked.p)}</div>`);
  }
}
setInterval(() => { if (!document.hidden) render(); }, 250);

// ---------- 신호 재기 ----------
let draft, target;
function openMeasure(x) {
  target = x; const r = S.findRecord(recs[x.id], Date.now());
  const c = !r && cycleAt(x.p);
  draft = { taps: [], green: r?.green ?? c?.[3], red: r?.red ?? c?.[4] };
  $('inG').value = draft.green ? Math.round(draft.green) : ''; $('inR').value = draft.red ? Math.round(draft.red) : '';
  $('shareBox').hidden = !SHARE; $('share').checked = db.get('share', false);
  $('wipe').hidden = !recs[x.id]; $('since').textContent = r ? '바뀌는 순간에 한 번만 누르면 다시 맞춰져요.' : c ? '공공데이터에 있는 길이를 넣어 뒀어요. 실제와 같으면 바뀌는 순간에 한 번만 누르세요.' : ''; $('measure').showModal();
}
const press = (on) => () => {
  const t = Date.now(), before = draft; draft = S.tap(draft, on, t);
  if (draft.green !== before.green) $('inG').value = Math.round(draft.green);
  if (draft.red !== before.red) $('inR').value = Math.round(draft.red);
  showSince();
};
$('tapG').onclick = press(true); $('tapR').onclick = press(false);
function showSince() { const l = draft?.taps.at(-1); if (l) $('since').textContent = `${l.on ? '초록불' : '빨간불'} 켜진 지 ${clock((Date.now() - l.t) / 1000)}${draft.green && draft.red ? ' · 저장할 수 있어요' : ''}`; }
setInterval(() => { if ($('measure').open) showSince(); }, 250);
// 화면의 반올림된 값을 그대로 두었다면 정밀하게 보정된 원래 값을 유지합니다
const typed = (el, v) => () => { draft[v] = el.value === '' ? undefined : +el.value; };
$('inG').oninput = typed($('inG'), 'green'); $('inR').oninput = typed($('inR'), 'red');
$('keep').onclick = () => {
  const r = S.save(recs[target.id], draft);
  if (!r) { $('since').textContent = draft.taps.length ? '초록불과 빨간불 길이가 모두 필요해요.' : '신호가 바뀌는 순간에 한 번은 눌러야 해요.'; return; }
  recs[target.id] = r; if (!db.set('recs', recs)) say('이 브라우저에는 저장할 수 없어서 창을 닫으면 사라져요.');
  $('measure').close(); drawNodes(); render();
  if (!SHARE) return;
  db.set('share', $('share').checked);
  if ($('share').checked) { const { anchor, green, red, cycErr } = r.at(-1); send({ id: target.id, anchor, green, red, cyc: cycErr }).then((ok) => { say(ok ? '저장하고 공유했어요.' : '저장했어요. 공유는 연결되면 다시 보낼게요.'); sync(); }); }
};
$('wipe').onclick = () => { // 공유한 값도 함께 지웁니다
  const id = target.id; delete recs[id]; db.set('recs', recs); $('measure').close(); drawNodes(); render();
  if (sent.has(id)) send({ id, del: true }).then((ok) => { say(ok ? '공유한 값도 지웠어요.' : '공유한 값은 연결되면 지울게요.'); sync(); });
  else { out = out.filter((x) => x.id !== id); db.set('out', out); }
};

$('opt').onclick = () => { for (const k of ['key', 'proxy', 'tmap', 'vworld']) $(k).value = opt[k]; $('settings').showModal(); };
$('saveOpt').onclick = () => {
  if (!$('proxy').reportValidity()) return;
  const old = opt.vworld;
  opt = { key: $('key').value.trim(), proxy: $('proxy').value.trim().replace(/\/$/, ''), tmap: $('tmap').value.trim(), vworld: $('vworld').value.trim() }; db.set('opt', opt); tmapOff = false;
  if (opt.vworld !== old) setBase(opt.vworld).then((ok) => { if (!ok) say('브이월드 인증키가 맞지 않아요. 키와 등록한 주소를 확인하세요.'); }); spots = null; spotsAt = 0; $('settings').close(); poll();
};

function askBody() { $('cm').value = body?.cm ?? ''; if (body) $('body').querySelector(`[value=${body.sex}]`).checked = true; $('body').showModal(); }
$('bodyForm').onsubmit = () => { // 빈칸·범위는 브라우저가 먼저 막습니다
  body = { sex: $('body').querySelector('[name=sex]:checked').value, cm: +$('cm').value }; db.set('body', body);
  pace = S.paces(body.sex, body.cm); speed = pace.walk; render(); locate(); // 저장을 누른 김에 위치 권한도 물어봅니다
};
$('editBody').onclick = () => { $('settings').close(); askBody(); };

setView(db.get('view', 'map')); render(); if (!body) askBody(); openLink();
// 길안내 앱이므로 거부된 상태가 아니면 열자마자 현재 위치를 찾습니다. 걸음 속도를 묻는 중이면 저장한 뒤에 찾습니다
if (body) (navigator.permissions?.query({ name: 'geolocation' }) ?? Promise.resolve({})).catch(() => ({})).then((p) => p.state !== 'denied' && !picked && !document.body.classList.contains('plan') && locate());
