import * as S from './signal.js';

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
const dist = (m) => (m < 1000 ? `${Math.max(0, Math.round(m / 10) * 10)}m` : `${(m / 1000).toFixed(1)}km`);
const say = (t = '') => { $('msg').textContent = t; };

// ---------- 저장되는 값 ----------
let pins = db.get('pins', []);                 // 내가 추가한 횡단보도 [{id, p}]
let recs = db.get('recs', {});                 // 직접 잰 신호 {id: [기록]}
const skip = new Set(db.get('skip', []));      // 경로에서 뺀 곳
const force = new Set(db.get('force', []));    // 경로에 넣은 곳
let opt = db.get('opt', { key: '', proxy: '' });
let body = db.get('body', null);               // {sex: 'm'|'f', cm}
let pace = S.paces(body?.sex, body?.cm || 168), speed = pace.walk; // speed: 안내 중 GPS로 다듬는 평소 걸음

let nodes = [], me = null, from = null, to = null, route = null, picked = null;
let nav = false, follow = false, progress = 0, last = null, off = 0, busy = 0;

// ---------- 지도 ----------
const map = new maplibregl.Map({
  container: 'map', style: 'https://tiles.openfreemap.org/styles/bright',
  center: [127.7, 36.2], zoom: 6.4, attributionControl: false, dragRotate: false, pitchWithRotate: false,
});
map.addControl(new maplibregl.AttributionControl({ compact: true }), 'bottom-left');
map.touchZoomRotate.disableRotation();
map.on('dragstart', () => setFollow(false));
map.on('load', () => {
  document.querySelector('.maplibregl-ctrl-attrib')?.classList.remove('maplibregl-compact-show'); // 저작자 표시는 i 버튼으로 접어 둡니다
  // 상호·지명은 한글을 먼저 씁니다
  for (const l of map.getStyle().layers)
    if (l.layout?.['text-field'] && JSON.stringify(l.layout['text-field']).includes('name'))
      map.setLayoutProperty(l.id, 'text-field', ['coalesce', ['get', 'name:ko'], ['get', 'name']]);
  const empty = { type: 'FeatureCollection', features: [] };
  map.addSource('route', { type: 'geojson', data: empty });
  map.addSource('cross', { type: 'geojson', data: empty });
  map.addLayer({ id: 'route-edge', type: 'line', source: 'route', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#fff', 'line-width': 11 } });
  map.addLayer({ id: 'route', type: 'line', source: 'route', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#1b4dff', 'line-width': 7 } });
  map.addLayer({ id: 'cross', type: 'circle', source: 'cross', minzoom: 14, paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 14, 3, 17, 8], 'circle-color': ['case', ['get', 'has'], '#1b4dff', '#fff'], 'circle-stroke-color': '#111', 'circle-stroke-width': 2.5 } });
  drawNodes(); drawRoute();
});
map.on('click', (e) => {
  if (e.originalEvent.target.closest?.('.sig')) return;
  const b = 14, hit = map.getLayer('cross') && map.queryRenderedFeatures([[e.point.x - b, e.point.y - b], [e.point.x + b, e.point.y + b]], { layers: ['cross'] })[0];
  if (hit) return pick({ id: hit.properties.id, p: hit.geometry.coordinates.map((v) => +v.toFixed(5)), cross: true });
  if (!nav) pick({ p: [+e.lngLat.lng.toFixed(5), +e.lngLat.lat.toFixed(5)] });
});

const all = () => [...new Map([...nodes, ...extra].map((p) => ({ id: S.idOf(p), p })).concat(pins).map((x) => [x.id, x])).values()];
const drawNodes = () => map.getSource('cross')?.setData({ type: 'FeatureCollection', features: all().map((x) => ({ type: 'Feature', properties: { id: x.id, has: !!(recs[x.id] || shared[x.id]) }, geometry: { type: 'Point', coordinates: x.p } })) });
const drawRoute = () => map.getSource('route')?.setData(route ? { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: route.coords } } : { type: 'FeatureCollection', features: [] });
fetch('data/crossings.json').then((r) => r.json()).then((d) => { nodes = d; findExtra(); drawNodes(); if (route) refreshCrossings(); }).catch(() => say('횡단보도 자료를 불러오지 못했어요.'));

const dot = (cls) => { const e = document.createElement('div'); e.className = cls; return e; };
const meMark = new maplibregl.Marker({ element: dot('me') });
const pickMark = new maplibregl.Marker({ color: '#111' }), ping = new maplibregl.Marker({ element: dot('ping') });
const toMark = new maplibregl.Marker({ color: '#111' }), fromMark = new maplibregl.Marker({ color: '#1b4dff', scale: 0.8 });

// ---------- 검색 (Nominatim: 자동완성 금지 정책이라 확인을 눌렀을 때만 부릅니다) ----------
function showPlaces(list) {
  $('found').innerHTML = list.map((x) => `<li><button type="button">${esc(x.name)}<small>${esc(x.sub)}</small></button></li>`).join('');
  $('found').querySelectorAll('button').forEach((b, i) => (b.onclick = () => { stopSuggest(); $('found').innerHTML = ''; $('q').value = list[i].name; say(''); setTo(list[i].p); }));
}
$('search').onsubmit = async (e) => {
  e.preventDefault(); $('q').blur(); stopSuggest();
  const q = $('q').value.trim(); if (!q) return;
  say('찾고 있어요…');
  try {
    const c = me || map.getCenter().toArray(), u = new URLSearchParams({ q, format: 'jsonv2', limit: 6, countrycodes: 'kr', 'accept-language': 'ko' });
    if (map.getZoom() > 9) u.set('viewbox', [c[0] - 0.3, c[1] + 0.3, c[0] + 0.3, c[1] - 0.3].map((v) => v.toFixed(1)).join());
    const r = await get('https://nominatim.openstreetmap.org/search?' + u);
    say(r.length ? '' : '찾는 곳이 없어요. 다른 이름으로 찾거나 지도를 눌러 고르세요.');
    showPlaces(r.map((x) => ({ name: x.name || x.display_name.split(',')[0], sub: x.display_name.split(', ').slice(1, -2).reverse().join(' '), p: [+x.lon, +x.lat] })));
  } catch { say('검색 서버가 응답하지 않아요. 잠시 뒤 다시 하거나 지도를 눌러 고르세요.'); }
};
// 자동완성 (Photon: 입력 중 검색을 허용하는 공용 서버). 입력이 멈추면 부르고, 늦게 온 이전 답은 버립니다
let typing = 0, wait = null;
const known = new Map();
const stopSuggest = () => { typing++; clearTimeout(wait); };
$('q').oninput = () => {
  stopSuggest(); $('found').innerHTML = '';
  const q = $('q').value.trim(), n = typing; if (q.length < 2) return;
  if (known.has(q)) return showPlaces(known.get(q));
  wait = setTimeout(async () => {
    const [lon, lat] = me || from || map.getCenter().toArray(), u = new URLSearchParams({ q, limit: 15, bbox: '124.5,33,131,38.7' });
    if (me || from || map.getZoom() > 9) { u.set('lon', lon.toFixed(1)); u.set('lat', lat.toFixed(1)); } // 대략적인 위치만 보냅니다
    const r = await get('https://photon.komoot.io/api/?' + u).then((d) => S.places(d, q)).catch(() => null); // 실패해도 확인을 눌러 검색할 수 있습니다
    if (r) known.set(q, r);
    if (r && n === typing) showPlaces(r);
  }, 300);
};
$('search').onkeydown = $('found').onkeydown = (e) => { // 위아래 화살표로 고르기
  if (e.isComposing || !/^Arrow(Up|Down)$/.test(e.key)) return;
  const list = [$('q'), ...$('found').querySelectorAll('button')], i = list.indexOf(document.activeElement);
  if (i >= 0 && list.length > 1) { e.preventDefault(); list[Math.max(0, Math.min(list.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))].focus(); }
};
async function get(url, body) {
  const r = await fetch(url, { signal: AbortSignal.timeout(15e3), ...(body && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }) });
  if (!r.ok) throw new Error(r.status);
  return r.json();
}

// ---------- 위치 ----------
let watching = null;
// 거부된 상태에서는 브라우저가 권한 창을 다시 띄우지 않으므로, 어디서 켜는지 환경별로 알려 줍니다
const UA = navigator.userAgent;
const DENIED = (/KAKAOTALK|NAVER\(|Instagram|FBA[NV]|; wv\)|Claude\//.test(UA) ? '위치를 이 앱 안의 창에서는 쓸 수 없어요. 사파리나 크롬에서 이 주소를 직접 열어 주세요.'
  : '위치 권한이 꺼져 있어서 권한 창이 뜨지 않아요. ' + (/iPhone|iPad/.test(UA) ? '아이폰 설정 → 개인정보 보호 및 보안 → 위치 서비스 → 사용 중인 브라우저를 “앱을 사용하는 동안”으로 바꾸고 새로고침하세요.'
  : '주소창 왼쪽 아이콘에서 위치를 허용하고 새로고침하세요.' + (/Macintosh/.test(UA) ? ' 맥은 시스템 설정 → 개인정보 보호 및 보안 → 위치 서비스에서 브라우저도 켜야 해요.' : ''))) + ' 지도에서 지금 있는 곳을 누르고 ‘출발지로’를 골라도 돼요.';
const lift = () => (innerWidth < 800 ? [0, -$('sheet').offsetHeight / 2 + 30] : [200, 0]); // 시트에 가리지 않는 가운데
function locate() {
  setFollow(true);
  if (me) {
    map.easeTo({ center: me, zoom: Math.max(map.getZoom(), 16), duration: 300, offset: lift() });
    if (watching != null) return; // 권한이 꺼져 추적이 멈췄다면 아래에서 다시 시작합니다
  }
  if (!navigator.geolocation) return say('이 브라우저에서는 위치를 쓸 수 없어요. 지도를 눌러 출발지를 고르세요.');
  // 누를 때마다 지금 상태를 보여 줍니다. 아무 변화가 없으면 버튼이 고장 난 것처럼 보입니다
  $('sheet').scrollTop = 0; say('위치를 찾고 있어요… 권한을 물으면 허용해 주세요.');
  if (watching != null) return;
  watching = navigator.geolocation.watchPosition(onFix, (e) => {
    if (e.code !== 1) return say(me ? '위치 신호가 약해요. 마지막 위치로 계산하고 있어요.' : '위치가 아직 안 잡혀요. 계속 찾고 있으니 창가나 바깥에서 기다려 보세요.'); // 끊겨도 계속 지켜봅니다
    navigator.geolocation.clearWatch(watching); watching = null; setFollow(false); say(DENIED);
  }, { enableHighAccuracy: true, maximumAge: 2000, timeout: 20e3 });
}
function setFollow(v) { follow = v; $('locate').classList.toggle('on', v); }
$('locate').onclick = locate;

function onFix({ coords: c, timestamp }) {
  const first = !me; me = [c.longitude, c.latitude];
  meMark.setLngLat(me).addTo(map);
  if ($('msg').textContent.startsWith('위치')) say('');
  render(); if (first) keepAwake();
  if (follow) { // 멀리 있으면 바로 옮깁니다. 애니메이션은 다음 위치 신호에 끊겨 확대가 덜 된 채 멈출 수 있습니다
    const far = first || map.getZoom() < 15;
    map.easeTo({ center: me, zoom: far || nav ? Math.max(map.getZoom(), 16.5) : map.getZoom(), duration: far ? 0 : 800, offset: lift() });
  }
  if (first && to && !from && !route) makeRoute();
  if (!route || from) return;
  // 지나온 곳 주변만 봐서, 같은 길을 되돌아오는 경로에서도 위치가 튀지 않게 합니다
  const q = S.project(route.coords, route.cum, me, progress - 40, progress + 300);
  if (q.d <= Math.max(40, c.accuracy)) {
    off = 0;
    if (nav && last && timestamp - last.t >= 5000) {
      const v = (q.along - last.a) / ((timestamp - last.t) / 1000);
      if (v > pace.walk * 0.7 && v < pace.walk * 1.25) speed += (v - speed) * 0.3; // 멈추거나 서두르는 동안은 평소 걸음으로 치지 않습니다
      last = { t: timestamp, a: q.along };
    }
    last ||= { t: timestamp, a: q.along };
    progress = q.along;
    if (nav && route.length - progress < 20) { stopNav(); say('목적지에 도착했어요.'); }
  } else if (nav && c.accuracy < 40 && ++off >= 4) { off = 0; say('경로를 벗어나서 다시 찾고 있어요.'); makeRoute(true); }
}

// ---------- 경로 (Valhalla, OpenStreetMap 보행망) ----------
function setTo(p) { to = p; toMark.setLngLat(p).addTo(map); closePlace(); if (!from && !me) { say('현재 위치를 확인하고 있어요.'); locate(); map.easeTo({ center: p, zoom: 15 }); } else makeRoute(); }
function setFrom(p) { from = p; fromMark.setLngLat(p).addTo(map); closePlace(); if (to) makeRoute(); else say('이제 목적지를 검색하거나 지도에서 고르세요.'); }

async function makeRoute(keepNav) {
  const a = from || me; if (!a || !to) return;
  const mine = ++busy; if (!keepNav) say('걷는 길을 찾고 있어요…');
  try {
    const base = 'https://valhalla1.openstreetmap.de/', ll = ([lon, lat]) => ({ lat, lon });
    const { trip } = await get(base + 'route', { locations: [ll(a), ll(to)], costing: 'pedestrian', costing_options: { pedestrian: { walking_speed: 4.5 } }, language: 'ko-KR', units: 'kilometers' });
    const leg = trip.legs[0], coords = S.decode(leg.shape), cum = S.cumulative(coords), uses = Array(coords.length).fill('road');
    // 구간별 보도·횡단보도·차도 구분. 실패해도 길안내는 되고, 횡단보도 자동 찾기만 빠집니다
    const t = await get(base + 'trace_attributes', { encoded_polyline: leg.shape, shape_match: 'edge_walk', costing: 'pedestrian', filters: { attributes: ['edge.use', 'edge.begin_shape_index', 'edge.end_shape_index'], action: 'include' } }).catch(() => null);
    if (mine !== busy) return;
    t?.edges.forEach((e) => uses.fill(e.use, e.begin_shape_index, e.end_shape_index));
    route = { coords, cum, uses, length: cum.at(-1), turns: leg.maneuvers.map((m) => ({ along: cum[m.begin_shape_index], text: m.instruction, type: m.type })) };
    progress = 0; last = null; say(t ? '' : '횡단보도를 자동으로 찾지 못했어요. 지도에서 직접 넣으세요.');
    $('trip').hidden = false; drawRoute(); refreshCrossings();
    if (!keepNav) { setFollow(false); map.fitBounds(coords.reduce((b, c) => b.extend(c), new maplibregl.LngLatBounds(coords[0], coords[0])), { padding: innerWidth < 800 ? { top: 100, bottom: $('sheet').offsetHeight + 30, left: 40, right: 40 } : { top: 60, bottom: 60, left: 450, right: 60 }, maxZoom: 17 }); }
  } catch { if (mine === busy) say('걷는 길을 찾지 못했어요. 잠시 뒤 다시 해 보세요.'); }
}
function refreshCrossings() {
  route.cross = S.crossingsOn(route, [...nodes, ...extra], pins, skip, force); render(); poll(); sync();
}
$('end').onclick = () => { stopNav(); busy++; route = to = from = null; toMark.remove(); fromMark.remove(); $('trip').hidden = true; drawRoute(); say(''); render(); };

let lock = null;
const keepAwake = async () => { try { if ((nav || (me && mine().length)) && (!lock || lock.released)) lock = await navigator.wakeLock?.request('screen'); } catch { /* 절전 모드 등: 화면 유지 없이 계속 */ } };
document.addEventListener('visibilitychange', () => { if (!document.hidden) { keepAwake(); poll(); } });
function stopNav() { nav = false; document.body.classList.remove('nav'); }
$('go').onclick = () => {
  if (nav) { stopNav(); return render(); }
  if (from) { from = null; fromMark.remove(); if (me) makeRoute(true); }
  nav = true; last = null; document.body.classList.add('nav'); locate(); keepAwake(); render();
};
const setView = (v) => { document.body.dataset.view = v; db.set('view', v); $('view').querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', b.dataset.v === v)); size(); };
$('view').onclick = (e) => e.target.dataset.v && setView(e.target.dataset.v);
const size = () => document.documentElement.style.setProperty('--sheet', $('sheet').offsetHeight + 'px');
new ResizeObserver(size).observe($('sheet'));

// ---------- 지도에서 고른 곳 ----------
function pick(x) {
  // 누른 자리에 물결이 퍼지고, 빈 곳이면 핀이 꽂히고 횡단보도면 테두리가 남습니다
  ping.getElement().classList.toggle('keep', !!x.cross); ping.setLngLat(x.p).addTo(map);
  if (x.cross) pickMark.remove(); else pickMark.setLngLat(x.p).addTo(map);
  stopSuggest(); picked = x; $('found').innerHTML = ''; map.panTo(x.p, { offset: lift() }); render(); poll(); }
function closePlace() { picked = null; pickMark.remove(); ping.remove(); $('place').hidden = true; }
const saveSets = () => { db.set('skip', [...skip]); db.set('force', [...force]); };
function addPin(p) { const x = { id: S.idOf(p), p }; pins = [...pins.filter((y) => y.id !== x.id), x]; skip.delete(x.id); if (route) force.add(x.id); saveSets(); if (!db.set('pins', pins)) say('이 브라우저에는 저장할 수 없어요.'); drawNodes(); if (route) refreshCrossings(); pick({ ...x, cross: true }); }
function act(a, id) {
  const x = picked?.id === id ? picked : route?.cross.find((c) => c.id === id) || (id && { id, p: pointOf(id), cross: true });
  if (a === 'to') setTo(picked.p);
  else if (a === 'from') setFrom(picked.p);
  else if (a === 'pin') addPin(picked.p);
  else if (a === 'close') closePlace();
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
function findExtra() { const have = new Set(nodes.map(S.idOf)); extra = nodes.length ? Object.keys(shared).filter((id) => !have.has(id)).map(pointOf) : []; }
function wantTiles() {
  const w = new Set([...(route?.coords || []), ...Object.keys(recs).slice(0, 20).map(pointOf), ...(picked ? [picked.p] : []), ...(from || me ? [from || me] : [])].map(tileOf));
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
function signalOf(id, t) {
  const l = live[id], r = S.findRecord(recs[id], t), sig = S.fromRecord(r, t);
  // 실시간 값은 지금 색이 끝나는 시각만 알려 줍니다. 그 뒤는 배운 길이나 직접 잰 길이로 잇습니다
  const a = S.agreed(shared[id], t);
  const len = dur[id]?.green && dur[id]?.red ? dur[id] : r ? { green: r.green, red: r.red } : a && !a.weak && { green: a.sig.green, red: a.sig.red };
  if (l && t - l.t < 60e3 && (t < l.sig.end || len)) return { sig: { ...l.sig, ...len }, src: l.sure ? '실시간' : '실시간 · 방향 추정', weak: !l.sure };
  const pub = a && !a.sig.stale && { sig: a.sig, weak: a.weak, src: a.clash ? '사람마다 잰 값이 달라요' : `${a.devs}명이 ${a.weak ? '잰 값 · 검증 전' : `확인 · 오차 ±${Math.ceil(a.sig.err)}초`}` };
  if (pub && (!pub.weak || !sig || sig.stale) && !(sig?.verified && !sig.stale)) return pub;
  if (!sig) return { none: a ? '잰 시각과 많이 달라서 다시 맞춰야 해요' : recs[id]?.length || shared[id] ? '이 시간대는 아직 재지 않았어요' : '신호 정보가 없어요' };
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
    go: () => ['지금 초록불이에요', '좌우를 보고 건너세요'],
    hold: () => ['기다리세요', p.wait == null ? '곧 빨간불로 바뀌어요' : `${span(p.wait)} 뒤 초록불이에요`],
    walk: () => ['걸어가세요', green],
    fast: () => ['빨리 걸으세요', p.wait == null ? wait : `그냥 걸으면 ${wait}`],
    run: () => ['뛰세요', p.wait == null ? wait : `걸으면 ${wait}`],
    miss: () => ['뛰어도 못 잡아요', p.wait == null ? `천천히 가세요 · ${wait}` : `천천히 가세요 · 도착하면 ${wait}`],
    slow: () => ['천천히 걸어도 돼요', p.wait == null ? wait : `도착하면 ${wait}`],
  }[S.advise(p, x.left, pace)]();
}
function tile(x, p, extra = '') {
  const t = Date.now(), g = signalOf(x.id, t), s = g.sig && S.stateAt(g.sig, t);
  const name = (x.title || '횡단보도') + (x.guess ? ' (추정)' : '');
  if (x.guess) extra += `<button type="button" data-a="out" data-id="${esc(x.id)}">안 건넘</button>`;
  const btn = (a, w) => `<button type="button" data-a="${a}" data-id="${esc(x.id)}">${w}</button>`;
  if (!s) return `<li class="tile none"><div class="now"><span class="n">–</span></div><div class="big">${name}</div><div class="at">${esc(g.none || '다음 신호를 기다리고 있어요')}</div><div class="foot"><span></span>${btn('measure', '신호 재기')}${extra}</div></li>`;
  let head = name, sub = '';
  if (p?.state) [head, sub] = guide(x, p);
  else if (p) sub = '도착할 때의 신호는 아직 몰라요';
  return `<li class="tile ${s.on ? 'go' : 'stop'}${g.weak ? ' weak' : ''}"><div class="now"><span class="n">${clock(s.left)}</span><span class="w">${s.on ? '뒤 빨간불' : '뒤 초록불'}</span></div><div class="big">${head}</div><div class="at">${[sub, p && `${x.direct ? '약 ' : `${name} · `}${dist(x.left)} · 걸어서 ${span((p.arrive - t) / 1000)}`].filter(Boolean).join('<br>')}</div><div class="foot"><span>${esc(g.src)}</span>${btn('measure', '다시 맞추기')}${extra}</div></li>`;
}

// 경로 없이 횡단보도 하나만 볼 때: 직선거리의 1.2배를 걷는다고 봅니다
// ponytail: 실제 길과 다를 수 있어 화면에 '직선거리 기준'이라고 적습니다. 보행로 자료가 좋은 경로 API로 바꾸면 없앨 수 있습니다
function direct(x) {
  const here = from || me; if (!here) return tile(x);
  x = { ...x, left: S.meters(here, x.p) * 1.2, direct: true };
  if (x.left > 5000) return tile(x);
  const t = Date.now(), g = signalOf(x.id, t);
  return tile(x, g.sig ? S.plan(g.sig, t, x.left, speed, pace.run) : { arrive: t + (x.left / speed) * 1000, state: null });
}
// 추가했거나 잰 횡단보도. id가 곧 "위도,경도"입니다
const mine = () => [...new Set([...pins.map((x) => x.id), ...Object.keys(recs), ...(from || me ? Object.keys(shared) : [])])]
  .map((id) => ({ id, p: pointOf(id), cross: true, own: !!recs[id] || pins.some((x) => x.id === id) }))
  .map((x) => ({ ...x, far: from || me ? S.meters(from || me, x.p) : 0 })).filter((x) => x.far < (x.own ? 5000 : 500)).sort((a, b) => a.far - b.far).slice(0, 5);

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

function render() {
  const t = Date.now(); let list = [];
  if (route) {
    list = route.cross.filter((x) => x.along > progress - 10);
    // 앞 횡단보도에서 기다린 시간까지 더해 다음 횡단보도의 도착 시각을 구합니다
    let clk = t, at = progress, known = true, waits = 0;
    const html = list.map((x, i) => {
      x.title = `${i + 1}번째 횡단보도`; x.later = i > 0; x.left = Math.max(0, x.along - progress);
      const d = Math.max(0, x.along - at), g = signalOf(x.id, t);
      const p = g.sig ? S.plan(g.sig, clk, d, speed, pace.run) : { arrive: clk + (d / speed) * 1000, state: null, wait: null };
      clk = p.arrive + (p.wait || 0) * 1000; waits += p.wait || 0; at = Math.max(at, x.along); if (p.wait == null) known = false;
      return tile(x, p);
    }).join('');
    const left = route.length - progress, sec = left / speed + waits;
    put($('eta'), `${Math.max(1, Math.round(sec / 60))}분<small>${dist(left)}${list.length ? ` · 신호 ${list.length}곳${known ? ` · 대기 ${span(waits)} 포함` : ''}` : ''}</small>`);
    put($('tiles'), html);
    $('go').textContent = nav ? '안내 종료' : '안내 시작'; $('end').hidden = nav;
    $('more').textContent = list.length ? '' : '이 길에서 신호 횡단보도를 찾지 못했어요. 건너는 곳을 지도에서 눌러 추가하세요.';
    const next = route.turns.find((m) => m.along > progress + 5);
    $('turn').hidden = !nav || !next;
    if (next) { $('turnDist').textContent = dist(next.along - progress); $('turnText').textContent = next.text; }
  } else { $('turn').hidden = true; if (!picked) list = mine(); }
  $('mine').hidden = !!route || !!picked || !list.length;
  if (!$('mine').hidden) $('mineTitle').textContent = list.every((x) => x.own) ? '내 신호등' : '가까운 신호등';
  if (!$('mine').hidden) put($('own'), list.map((x) => direct({ ...x, title: '횡단보도' })).join(''));
  drawMarks([...list, ...(picked?.cross && !list.some((x) => x.id === picked.id) ? [picked] : [])]);

  $('place').hidden = !picked;
  if (picked) {
    const id = esc(picked.id), b = (a, w, c = '') => `<button type="button" class="${c}" data-a="${a}" data-id="${id}">${w}</button>`;
    if (!picked.cross) put($('place'), `<h2>여기를</h2><div class="row">${b('to', '목적지로', 'dark')}${b('from', '출발지로')}${b('pin', '신호등 추가')}${b('close', '취소')}</div>`);
    else {
      const on = route?.cross.some((x) => x.id === picked.id);
      put($('place'), `<ul>${direct({ ...picked, title: '고른 횡단보도' })}</ul><div class="row">${route ? (on ? b('out', '경로에서 빼기') : b('in', '여기로 건넘', 'dark')) : ''}${pins.some((x) => x.id === picked.id) ? b('unpin', '신호등 삭제') : ''}${b('close', '닫기')}</div>`);
    }
  }
}
setInterval(() => { if (!document.hidden) render(); }, 250);

// ---------- 신호 재기 ----------
let draft, target;
function openMeasure(x) {
  target = x; const r = S.findRecord(recs[x.id], Date.now());
  draft = { taps: [], green: r?.green, red: r?.red };
  $('inG').value = r ? Math.round(r.green) : ''; $('inR').value = r ? Math.round(r.red) : '';
  $('shareBox').hidden = !SHARE; $('share').checked = db.get('share', false);
  $('wipe').hidden = !recs[x.id]; $('since').textContent = r ? '바뀌는 순간에 한 번만 누르면 다시 맞춰져요.' : ''; $('measure').showModal();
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

$('opt').onclick = () => { $('key').value = opt.key; $('proxy').value = opt.proxy; $('settings').showModal(); };
$('saveOpt').onclick = () => {
  if (!$('proxy').reportValidity()) return;
  opt = { key: $('key').value.trim(), proxy: $('proxy').value.trim().replace(/\/$/, '') }; db.set('opt', opt); spots = null; spotsAt = 0; $('settings').close(); poll();
};

function askBody() { $('cm').value = body?.cm ?? ''; if (body) $('body').querySelector(`[value=${body.sex}]`).checked = true; $('body').showModal(); }
$('bodyForm').onsubmit = () => { // 빈칸·범위는 브라우저가 먼저 막습니다
  body = { sex: $('body').querySelector('[name=sex]:checked').value, cm: +$('cm').value }; db.set('body', body);
  pace = S.paces(body.sex, body.cm); speed = pace.walk; render(); locate(); // 저장을 누른 김에 위치 권한도 물어봅니다
};
$('editBody').onclick = () => { $('settings').close(); askBody(); };

setView(db.get('view', 'map')); render(); if (!body) askBody();
// 이미 위치를 허용한 사용자에게만 바로 위치를 씁니다
navigator.permissions?.query({ name: 'geolocation' }).then((p) => p.state === 'granted' && locate()).catch(() => {});
