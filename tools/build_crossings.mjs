// OSM에서 전국의 "신호 있는 횡단보도" 좌표를 받아 data/crossings.json을 만듭니다.
// 사용: node tools/build_crossings.mjs [이미 받은 overpass.json]
// 필터: highway=crossing 이면서 crossing=traffic_signals 또는 crossing:signals=yes
// 범위: 위도 33.0~38.7, 경도 124.5~131.0 에서 일본(쓰시마·규슈·혼슈 서단)을 뺀 영역
import { readFileSync, writeFileSync } from 'node:fs';

const box = '(33,124.5,38.7,131)';
const query = `[out:json][timeout:250];(node["highway"="crossing"]["crossing"="traffic_signals"]${box};node["highway"="crossing"]["crossing:signals"="yes"]${box};);out skel qt;`;

async function download() {
  for (let i = 1; i <= 5; i++) {
    console.log(`[INFO] Overpass 요청 ${i}/5`);
    const r = await fetch('https://overpass-api.de/api/interpreter?data=' + encodeURIComponent(query), { headers: { 'User-Agent': 'crosswalk-timer/1.0' } });
    if (r.ok) return r.json();
    console.log(`[WARN] HTTP ${r.status}, 20초 뒤 재시도`);
    await new Promise((f) => setTimeout(f, 20e3));
  }
  throw new Error('Overpass 응답 없음');
}
const raw = process.argv[2] ? JSON.parse(readFileSync(process.argv[2], 'utf8')) : await download();
const inJapan = (x) => (x.lat < 34.95 && x.lon > 129.1);
const pts = [...new Map(raw.elements.filter((x) => !inJapan(x)).map((x) => [x.id, [+x.lon.toFixed(5), +x.lat.toFixed(5)]])).values()]
  .sort((a, b) => a[1] - b[1] || a[0] - b[0]);
if (pts.length < 10000) throw new Error(`결과가 너무 적어 저장하지 않습니다: ${pts.length}`);
writeFileSync(new URL('../data/crossings.json', import.meta.url), JSON.stringify(pts));
console.log(`[INFO] 전체 ${raw.elements.length} → 국내 ${pts.length}곳 저장`);
