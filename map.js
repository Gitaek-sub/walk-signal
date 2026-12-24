// 지도 바탕과 장소 표시만 담당합니다. 길·신호 표시는 app.js가 그 위에 얹습니다.
//  바탕: OpenFreeMap(OSM) 벡터 지도를 걷기에 맞게 다시 칠합니다
//  장소: OSM(역·학교·관공서·공원) + Overture Maps(음식점·가게·병의원). 둘 다 키가 필요 없습니다
import { meters } from './signal.js';

const STYLE = 'https://tiles.openfreemap.org/styles/bright';
const OVERTURE = 'https://overturemaps-extras-us-west-2.s3.us-west-2.amazonaws.com/';
const KO = ['coalesce', ['get', 'name:ko'], ['get', 'name']];

// 묶음: [색, 아이콘(지도에 들어 있는 그림), 이름]
const KIND = {
  food: ['#d9480f', 'restaurant', '음식점'], cafe: ['#8a5a2b', 'cafe', '카페'], bar: ['#a61e8a', 'bar', '술집'],
  shop: ['#1864ab', 'shop', '가게'], store: ['#1864ab', 'grocery', '편의점·마트'], bank: ['#2b7a3d', 'bank', '금융'],
  health: ['#c2255c', 'hospital', '병의원'], pharm: ['#c2255c', 'pharmacy', '약국'], stay: ['#6741d9', 'lodging', '숙박'],
  school: ['#52606d', 'school', '학교·학원'], public: ['#52606d', 'town_hall', '공공기관'], art: ['#0b7285', 'museum', '문화·관광'],
  park: ['#2b7a3d', 'park', '공원'], play: ['#0b7285', 'stadium', '운동·여가'], faith: ['#52606d', 'place_of_worship', '종교'],
  wc: ['#52606d', 'toilets', '화장실'], rail: ['#1b4dff', 'railway', '역'], bus: ['#1971c2', 'bus', '버스정류장'], etc: ['#6b7280', 'circle', '장소'],
};
// OSM 분류 → 묶음
const OSM = {
  food: ['restaurant', 'fast_food'], cafe: ['cafe', 'bakery', 'ice_cream'], bar: ['bar', 'beer', 'alcohol_shop'],
  shop: ['shop', 'clothing_store', 'hairdresser', 'laundry', 'music', 'car', 'bicycle', 'gift', 'butcher'], store: ['grocery'], bank: ['bank'],
  health: ['hospital', 'doctors', 'dentist', 'clinic', 'veterinary'], pharm: ['pharmacy'], stay: ['lodging', 'campsite'],
  school: ['school', 'college', 'library'], public: ['town_hall', 'police', 'fire_station', 'post', 'embassy', 'prison'],
  art: ['museum', 'art_gallery', 'attraction', 'theatre', 'cinema', 'castle', 'monument', 'zoo', 'aquarium', 'information', 'amusement_park'],
  park: ['park', 'garden', 'playground', 'picnic_site', 'dog_park'], play: ['stadium', 'pitch', 'golf', 'swimming', 'soccer', 'baseball', 'tennis', 'basketball'],
  faith: ['place_of_worship', 'cemetery'], wc: ['toilets'], rail: ['railway', 'rail', 'airport', 'ferry_terminal', 'harbor'], bus: ['bus'],
};
const SHOPS = ['food', 'cafe', 'bar', 'shop', 'store', 'stay'].flatMap((k) => OSM[k]);          // Overture를 받으면 OSM 쪽에서는 뺍니다
const HIDE = ['parking', 'parking_garage', 'waste_basket', 'gate', 'bollard', 'lift_gate', 'toll_booth', 'telephone', 'bicycle_parking', 'atm', 'recycling', 'basin', 'office', 'cycle_barrier', 'bicycle_rental', 'swimming_pool', 'sports_centre']; // 걷는 데 쓸모가 적거나 이름이 없는 것
const osmIcon = ['match', ['get', 'class'], ...Object.entries(OSM).flatMap(([k, v]) => [v, 'p-' + k]), 'p-etc'];
const osmColor = ['match', ['get', 'class'], ...Object.entries(OSM).flatMap(([k, v]) => [v, KIND[k][0]]), KIND.etc[0]];

// Overture 분류(예: "food_and_drink","restaurant",…가 글자로 들어 있음) → 묶음. 위에서부터 먼저 맞는 것
const TAX = [
  ['cafe', 'non_alcoholic_beverage_venue'], ['cafe', 'cafe'], ['cafe', 'bakery'], ['bar', 'alcoholic_beverage_venue'], ['food', 'food_and_drink'],
  ['store', 'convenience_store'], ['store', 'food_and_beverage_store'], ['pharm', 'pharmacy'], ['shop', 'shopping'], ['bank', 'financial_service'],
  ['health', 'health_care'], ['stay', 'lodging'], ['school', 'education'], ['public', 'community_and_government'],
  ['art', 'arts_and_entertainment'], ['art', 'cultural_and_historic'], ['play', 'sports_and_recreation'],
];
const has = (w) => ['in', `"${w}"`, ['coalesce', ['get', 'taxonomy'], '']];
const byTax = (f) => ['case', ...TAX.flatMap(([k, w]) => [has(w), f(k)]), f('etc')];
// OSM이 잘 갖춘 것은 두 번 나오지 않게 Overture에서 뺍니다
const OSM_HAS = ['government_office', 'hospital', 'park', 'place_of_worship', 'elementary_school', 'middle_school', 'high_school', 'college_university', 'library', 'museum', 'stadium_arena', 'police_station', 'fire_station', 'post_office', 'train_station', 'bus_station', 'parking'];
const NAMES = { convenience_store: '편의점', coffee_shop: '카페', cafe: '카페', restaurant: '음식점', casual_eatery: '음식점', fast_food_restaurant: '패스트푸드', bakery: '빵집', bar: '술집', pharmacy: '약국', hotel: '호텔', dental_clinic: '치과', bank_or_credit_union: '은행', gym: '헬스장', shopping_mall: '쇼핑몰', supermarket: '마트', gas_station: '주유소', subway: '지하철역', station: '기차역', subway_entrance: '지하철 출구', bus_stop: '버스정류장', bus_station: '버스터미널', school: '학교', kindergarten: '유치원', university: '대학교', police: '경찰서', townhall: '관공서', post_office: '우체국', hospital: '병원', library: '도서관', park: '공원', museum: '박물관', toilets: '화장실' };

const last = (() => { try { return JSON.parse(localStorage.getItem('walk-signal.cam')); } catch { return null; } })(); // 마지막으로 보던 곳
export const map = new maplibregl.Map({
  container: 'map', center: last?.c || [127.7, 36.2], zoom: last?.z || 6.4, maxZoom: 20, attributionControl: false,
  dragRotate: false, pitchWithRotate: false, localIdeographFontFamily: '"Pretendard Variable",Pretendard,"Apple SD Gothic Neo","Noto Sans KR",sans-serif',
});
map.setStyle(STYLE, { transformStyle: (_, next) => tune(next) });
map.touchZoomRotate.disableRotation();
map.addControl(new maplibregl.AttributionControl({ compact: true }), 'bottom-left');
map.on('moveend', () => { try { localStorage.setItem('walk-signal.cam', JSON.stringify({ c: map.getCenter().toArray().map((v) => +v.toFixed(5)), z: +map.getZoom().toFixed(2) })); } catch { /* 저장 못 해도 됩니다 */ } });

// ---------- 색과 글자 ----------
const PAINT = [ // [층 이름, 속성, 값]
  [/^background$/, 'background-color', '#f4f3f0'], [/^landuse-(residential|suburb|commercial)$/, 'fill-opacity', 0],
  [/^building$/, 'fill-color', '#e6e3dd'], [/^building-top$/, 'fill-color', '#ebe8e3'], [/^building-top$/, 'fill-outline-color', '#cfcac2'],
  [/^water$/, 'fill-color', '#a5d2f3'], [/^waterway/, 'line-color', '#a5d2f3'],
  [/^park$/, 'fill-color', '#c7e6b5'], [/^park$/, 'fill-opacity', 0.6], [/^landcover-grass/, 'fill-color', '#d3ebc4'],
  [/^landuse-school$/, 'fill-color', '#efeadf'], [/^landuse-hospital$/, 'fill-color', '#f8e6ea'],
  [/minor-casing$/, 'line-color', '#cbc7bf'], [/(secondary-tertiary|trunk-primary|primary|trunk|link)-casing$/, 'line-color', '#dcbc6a'],
  [/(secondary-tertiary|trunk-primary|highway-primary|highway-trunk|-link)$/, 'line-color', '#ffeeb4'], [/^(highway|bridge)-motorway$/, 'line-color', '#ffcf87'],
  [/^(highway|bridge)-path$/, 'line-color', '#b39b78'],
];
function tune(style) {
  for (const l of style.layers) {
    if (JSON.stringify(l.layout?.['text-field'] || '').includes('name')) l.layout['text-field'] = KO; // 상호·지명은 한글을 먼저 씁니다
    if (/^highway-name/.test(l.id)) { l.layout['text-size'] = ['interpolate', ['linear'], ['zoom'], 13, 11, 17, 13.5]; l.paint = { ...l.paint, 'text-color': '#5a5348', 'text-halo-color': '#fff', 'text-halo-width': 1.5 }; }
    for (const [re, k, v] of PAINT) if (re.test(l.id) && k.startsWith(l.type + '-')) (l.paint ||= {})[k] = v;
  }
  const at = style.layers.findIndex((l) => /^poi_/.test(l.id));
  style.layers = style.layers.filter((l) => !/^poi_/.test(l.id));
  style.layers.splice(at, 0, { id: 'house', type: 'symbol', source: 'openmaptiles', 'source-layer': 'housenumber', minzoom: 17.5, layout: { 'text-field': ['get', 'housenumber'], 'text-font': ['Noto Sans Regular'], 'text-size': 10.5 }, paint: { 'text-color': '#8b857a' } });
  return style;
}
const label = (icon, color, extra) => ({
  layout: { 'icon-image': icon, 'icon-size': 1, 'icon-padding': 1, 'text-field': KO, 'text-font': ['Noto Sans Regular'], 'text-size': 12.5, 'text-max-width': 8, 'text-variable-anchor': ['top', 'right', 'left', 'bottom'], 'text-radial-offset': 0.95, 'text-justify': 'auto', 'text-optional': true, 'text-padding': 1, ...extra },
  paint: { 'text-color': color, 'text-halo-color': '#fff', 'text-halo-width': 1.6 },
});
// 지도에 들어 있는 검은 아이콘을 흰색으로 바꿔 색 동그라미 위에 올립니다
function icons() {
  for (const [k, [color, art]] of Object.entries(KIND)) {
    const c = document.createElement('canvas'), n = (c.width = c.height = 40), g = c.getContext('2d', { willReadFrequently: true }), big = k === 'rail' || k === 'bus';
    g.fillStyle = '#fff'; g.beginPath(); if (big) g.roundRect(0, 0, n, n, 11); else g.arc(20, 20, 20, 0, 7); g.fill();
    g.fillStyle = color; g.beginPath(); if (big) g.roundRect(3, 3, n - 6, n - 6, 9); else g.arc(20, 20, 17, 0, 7); g.fill();
    const src = k !== 'etc' && map.getImage(art)?.data;
    if (src) {
      const t = document.createElement('canvas'); t.width = src.width; t.height = src.height;
      const d = new ImageData(src.width, src.height);
      for (let i = 0; i < src.data.length; i += 4) { d.data[i] = d.data[i + 1] = d.data[i + 2] = 255; d.data[i + 3] = src.data[i + 3] * (1 - src.data[i] / 255); }
      t.getContext('2d').putImageData(d, 0, 0);
      const s = 30 / Math.max(src.width, src.height); g.drawImage(t, 20 - (src.width * s) / 2, 20 - (src.height * s) / 2, src.width * s, src.height * s);
    } else { g.fillStyle = '#fff'; g.beginPath(); g.arc(20, 20, 6, 0, 7); g.fill(); }
    if (!map.hasImage('p-' + k)) map.addImage('p-' + k, g.getImageData(0, 0, n, n), { pixelRatio: 2 });
  }
}

// ---------- 장소 ----------
const notShop = ['!', ['in', ['get', 'class'], ['literal', HIDE]]];
let shops = false; // Overture를 받고 있는지
export const ready = new Promise((ok) => map.on('load', () => {
  document.querySelector('.maplibregl-ctrl-attrib')?.classList.remove('maplibregl-compact-show'); // 저작자 표시는 i 버튼으로 접어 둡니다
  icons();
  const before = map.getStyle().layers.find((l) => l.id === 'house')?.id, next = map.getStyle().layers[map.getStyle().layers.findIndex((l) => l.id === before) + 1]?.id;
  const osm = { type: 'symbol', source: 'openmaptiles', 'source-layer': 'poi' }, stop = ['in', ['get', 'class'], ['literal', OSM.bus]], train = ['in', ['get', 'class'], ['literal', OSM.rail]];
  map.addLayer({ id: 'poi', ...osm, minzoom: 14.5, filter: ['all', notShop, ['has', 'name'], ['!', stop], ['!', train], ['<=', ['coalesce', ['get', 'rank'], 99], ['step', ['zoom'], 6, 16, 20, 17, 999]]], ...label(osmIcon, osmColor, { 'symbol-sort-key': ['coalesce', ['get', 'rank'], 99] }) }, next);
  map.addLayer({ id: 'bus', ...osm, minzoom: 16.5, filter: stop, ...label('p-bus', KIND.bus[0], { 'icon-size': 0.8, 'text-size': 11.5 }) }, next);
  map.addLayer({ id: 'rail', ...osm, minzoom: 12, filter: ['all', train, ['any', ['!=', ['get', 'subclass'], 'subway_entrance'], ['>=', ['zoom'], 16]]], ...label('p-rail', KIND.rail[0], { 'text-size': 13.5, 'text-font': ['Noto Sans Bold'] }) }, next);
  overture().catch(() => { /* 못 받으면 OSM 장소만 보입니다 */ });
  ok();
}));
async function overture() {
  // 판이 매달 바뀌고 옛 판은 지워지므로, 지금 있는 판 이름을 물어봅니다
  const list = await fetch(OVERTURE + '?prefix=tiles/&delimiter=/', { signal: AbortSignal.timeout(10e3) }).then((r) => r.text());
  const rel = [...list.matchAll(/tiles\/(\d{4}-\d\d-\d\d\.\d+)\//g)].map((m) => m[1]).sort().at(-1);
  if (!rel) return;
  const p = new pmtiles.Protocol(); maplibregl.addProtocol('pmtiles', p.tile);
  map.addSource('places', { type: 'vector', url: `pmtiles://${OVERTURE}tiles/${rel}/places.pmtiles`, attribution: '장소 © <a href="https://overturemaps.org" target="_blank" rel="noopener">Overture Maps Foundation</a>' });
  const seen = ['step', ['zoom'], 0.95, 16, 0.85, 17, 0.6, 18, 0.45]; // 멀리서는 확실한 곳만 보입니다
  map.addLayer({ id: 'shops', type: 'symbol', source: 'places', 'source-layer': 'place', minzoom: 15,
    filter: ['all', ['has', '@name'], ['>=', ['get', 'confidence'], seen], ['!=', ['get', 'operating_status'], 'permanently_closed'], ...OSM_HAS.map((w) => ['!', has(w)])],
    ...label(byTax((k) => 'p-' + k), byTax((k) => KIND[k][0]), { 'text-field': ['let', 'n', ['get', '@name'], ['let', 'i', ['index-of', ' / ', ['var', 'n']], ['case', ['>', ['var', 'i'], 0], ['slice', ['var', 'n'], 0, ['var', 'i']], ['var', 'n']]]], 'symbol-sort-key': ['-', 0, ['get', 'confidence']] }) }, 'poi');
  shops = true; map.setFilter('poi', ['all', map.getFilter('poi'), ['!', ['in', ['get', 'class'], ['literal', SHOPS]]]]);
}
const LAYERS = ['rail', 'bus', 'poi', 'shops'];
const groupOf = (q) => TAX.find(([, w]) => (q.taxonomy || '').includes(`"${w}"`))?.[0] || Object.keys(OSM).find((k) => OSM[k].includes(q.class)) || 'etc';
function read(f) { // 지도 자료 → {name, kind, p, addr}
  const q = f.properties, name = (q['@name'] || q['name:ko'] || q.name || '').split(' / ')[0]; if (!name) return null;
  let addr = ''; try { addr = JSON.parse(q.addresses)[0].freeform || ''; if (!/[가-힣]/.test(addr)) addr = ''; } catch { /* 주소가 없는 자료 */ }
  const exit = q.subclass === 'subway_entrance';
  return { name: exit && /^\d+(-\d+)?$/.test(name) ? name + '번 출구' : name, kind: NAMES[q.basic_category || q.subclass] || NAMES[q.class] || KIND[groupOf(q)][2], group: groupOf(q), addr, sure: q.confidence ?? 0.9, p: f.geometry.coordinates.map((v) => +v.toFixed(6)) };
}
const px = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
export function placeAt(pt) { // 누른 자리의 장소. 이름 글자를 눌러도 잡힙니다
  const layers = LAYERS.filter((l) => map.getLayer(l)); if (!layers.length) return null;
  const b = 12, near = (box) => map.queryRenderedFeatures(box, { layers }).map(read).filter(Boolean).sort((x, y) => px(map.project(x.p), pt) - px(map.project(y.p), pt))[0];
  return near(pt) || near([[pt.x - b, pt.y - b], [pt.x + b, pt.y + b]]) || null;
}
// 길을 말할 때 쓸 만한, 받아 둔 장소 중 가장 가까운 곳
const cache = {};
function loaded(sure = 0.7) {
  if (Date.now() - cache[sure]?.t < 4000) return cache[sure].v;
  const f = [...(shops ? map.querySourceFeatures('places', { sourceLayer: 'place', filter: ['>=', ['get', 'confidence'], sure] }) : []), ...(map.getSource('openmaptiles') ? map.querySourceFeatures('openmaptiles', { sourceLayer: 'poi', filter: ['all', notShop, ['has', 'name']] }) : [])];
  return (cache[sure] = { t: Date.now(), v: f.filter((x) => x.geometry.type === 'Point').map(read).filter((x) => x && x.group !== 'etc' && /[가-힣A-Za-z]/.test(x.name) && x.name.length < 20) }).v;
}
export function around(p, r = 60) {
  let best = null;
  for (const x of loaded()) {
    if (!/[가-힣]/.test(x.name)) continue; // 음성으로도 읽으므로 한글 이름만
    if (Math.abs(x.p[1] - p[1]) > r / 1e5 || Math.abs(x.p[0] - p[0]) > r / 8e4) continue;
    const d = meters(p, x.p), score = d + (1 - x.sure) * 40 - (/rail|store|bank|school|public/.test(x.group) ? 12 : 0); // 눈에 잘 띄는 곳을 조금 더 쳐 줍니다
    if (d <= r && (!best || score < best.score)) best = { ...x, d, score };
  }
  return best;
}
// 받아 둔 장소를 종류로 찾습니다. 화장실은 이름이 없는 곳이 많아 따로 봅니다
export function nearby(kind, c) {
  delete cache[0.45]; // 지도를 막 옮긴 뒤라 새로 읽습니다
  const wc = kind === 'wc' && map.getSource('openmaptiles') ? map.querySourceFeatures('openmaptiles', { sourceLayer: 'poi', filter: ['==', ['get', 'class'], 'toilets'] }).filter((f) => f.geometry.type === 'Point').map((f) => read(f) || { name: '화장실', p: f.geometry.coordinates.map((v) => +v.toFixed(6)) }) : null, seen = [];
  return (wc || loaded(0.45).filter((x) => x.group === kind && (kind !== 'store' || x.kind === '편의점'))).map((x) => ({ ...x, d: meters(c, x.p) })).sort((a, b) => a.d - b.d)
    .filter((x) => !seen.some((y) => y.name === x.name && meters(x.p, y.p) < (kind === 'rail' ? 500 : 20)) && seen.push(x)).slice(0, 15)
    .map(({ name, kind: k, addr, p }) => ({ name, kind: k, addr, p, sub: [k !== name && k, addr].filter(Boolean).join(' · ') || (around(p, 80) ? around(p, 80).name + ' 근처' : '') }));
}
// 받아 둔 장소를 이름으로 찾습니다 (자동완성 서버에 없는 가게)
export function named(q) {
  const k = q.replace(/\s/g, '').toLowerCase(), c = map.getCenter().toArray(), seen = [];
  if (k.length < 2) return [];
  return loaded(0.45).map((x) => ({ ...x, n: x.name.replace(/\s/g, '').toLowerCase(), d: meters(c, x.p) })).filter((x) => x.n.includes(k))
    .sort((a, b) => (b.n === k) - (a.n === k) || b.n.startsWith(k) - a.n.startsWith(k) || a.d - b.d).filter((x) => !seen.some((y) => y.n === x.n && meters(x.p, y.p) < 150) && seen.push(x)).slice(0, 5)
    .map(({ name, kind, addr, p }) => ({ name, kind, addr, p, sub: [kind, addr].filter(Boolean).join(' · ') }));
}

// ---------- 브이월드 배경지도 (인증키를 넣은 경우) ----------
// 틀린 키에도 200과 오류 문서가 오므로, 그림이 오는지 한 장 받아 보고 바꿉니다. 바뀌면 true
export async function setBase(key) {
  await ready;
  if (map.getLayer('vworld')) { map.removeLayer('vworld'); map.removeSource('vworld'); labels(true); }
  if (!key) return true;
  const url = (z, y, x) => `https://api.vworld.kr/req/wmts/1.0.0/${encodeURIComponent(key)}/Base/${z}/${y}/${x}.png`;
  const ok = await fetch(url(7, 50, 109), { signal: AbortSignal.timeout(10e3) }).then((r) => r.ok && /^image/.test(r.headers.get('content-type'))).catch(() => false);
  if (!ok) return false;
  map.addSource('vworld', { type: 'raster', tiles: [url('{z}', '{y}', '{x}')], tileSize: 256, minzoom: 6, maxzoom: 19, attribution: '배경지도 © 국토교통부 브이월드' });
  map.addLayer({ id: 'vworld', type: 'raster', source: 'vworld' }, map.getLayer('acc') ? 'acc' : 'house');
  labels(false); return true;
}
// 브이월드 그림에는 도로·동네 이름이 이미 있으므로 바탕의 이름을 숨깁니다
const labels = (on) => map.getStyle().layers.filter((l) => l.type === 'symbol' && l.source === 'openmaptiles' && !LAYERS.includes(l.id)).forEach((l) => map.setLayoutProperty(l.id, 'visibility', on ? 'visible' : 'none'));
// 안내 중에는 지도가 돌아가 그림 속 글자가 뒤집히므로 벡터 지도로 보여 줍니다
export function showBase(on) { if (map.getLayer('vworld')) { map.setLayoutProperty('vworld', 'visibility', on ? 'visible' : 'none'); labels(!on); } }
