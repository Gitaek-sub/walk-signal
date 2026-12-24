// 서울 열린데이터광장의 횡단보도 자료 두 개로 data/seoul.json을 만듭니다. 원본은 고치지 않습니다.
//   위치·보행등: 서울특별시 자치구 횡단보도 정보(CSV)  https://data.seoul.go.kr/dataList/OA-22906/S/1/datasetView.do
//   도형:        서울시 교통안전시설물 횡단보도 정보     https://data.seoul.go.kr/dataList/OA-15554/S/1/datasetView.do (압축 안의 A004_A.shp, A004_A.dbf. 좌표계 EPSG:5186, 단위 m)
//   node tools/import_seoul.mjs 횡단보도정보.csv A004_A.shp A004_A.dbf
// 결과: [경도, 위도, 건너는 방향(북쪽 기준 0~179도)]. 보행등이 있는 곳만 담고, 도형이 없거나 정사각형에 가까워 방향이 뚜렷하지 않으면 방향을 뺍니다
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { parse } from './import_cycles.mjs';

// 관리번호 → 다각형 꼭짓점. dbf의 n번째 줄과 shp의 n번째 도형이 짝입니다
export function shapes(shp, dbf) {
  const name = (r) => dbf.toString('latin1', head + r * size + 1 + at, head + r * size + 1 + at + len).trim();
  const head = dbf.readUInt16LE(8), size = dbf.readUInt16LE(10), out = new Map(); let at = 0, len = 0;
  for (let k = 32; k < head - 1; k += 32) { len = dbf[k + 16]; if (dbf.toString('latin1', k, k + 11).split('\0')[0] === 'MGRNU') break; at += len; len = 0; }
  if (!len) throw new Error('dbf에 MGRNU(관리번호) 열이 없습니다');
  for (let p = 100, r = 0; p < shp.length; r++) {
    const c = p + 8; p = c + shp.readInt32BE(p + 4) * 2;
    if (shp.readInt32LE(c) !== 5) continue; // 5 = 다각형
    const parts = shp.readInt32LE(c + 36), n = shp.readInt32LE(c + 40), q = c + 44 + 4 * parts;
    out.set(name(r), Array.from({ length: n }, (_, j) => [shp.readDoubleLE(q + 16 * j), shp.readDoubleLE(q + 16 * j + 8)]));
  }
  return out;
}
// 넓이가 가장 작은 직사각형의 긴 쪽 방향. 긴 쪽이 짧은 쪽의 1.3배가 안 되면 null
export function heading(pts) {
  let best = null;
  for (let d = 0; d < 180; d++) {
    const s = Math.sin(d * Math.PI / 180), c = Math.cos(d * Math.PI / 180), u = pts.map(([x, y]) => x * s + y * c), v = pts.map(([x, y]) => x * c - y * s);
    const L = Math.max(...u) - Math.min(...u), W = Math.max(...v) - Math.min(...v);
    if (L >= W && (!best || L * W < best.area)) best = { area: L * W, d, L, W };
  }
  return best && best.L >= best.W * 1.3 ? best.d : null;
}
export function build(rows, shape) {
  const seen = new Map(), count = { 전체: rows.length, 보행등없음: 0, 좌표오류: 0, 저장: 0, 방향있음: 0 };
  for (const r of rows) {
    if (r.보행등유무 !== 'Y') { count.보행등없음++; continue; }
    const p = [+(+r.경도).toFixed(5), +(+r.위도).toFixed(5)];
    if (!(p[0] > 126.7 && p[0] < 127.3 && p[1] > 37.4 && p[1] < 37.75)) { count.좌표오류++; continue; }
    const g = shape.get(r.횡단보도관리번호), h = g ? heading(g) : null;
    seen.set(p.join(), h === null ? p : [...p, h]);
  }
  const list = [...seen.values()].sort((a, b) => a[1] - b[1] || a[0] - b[0]);
  return { list, count: { ...count, 저장: list.length, 방향있음: list.filter((x) => x.length > 2).length } };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [csv, shp, dbf] = process.argv.slice(2);
  if (!dbf) { console.error('사용법: node tools/import_seoul.mjs 횡단보도정보.csv A004_A.shp A004_A.dbf'); process.exit(1); }
  const { list, count } = build(parse(readFileSync(csv)), shapes(readFileSync(shp), readFileSync(dbf)));
  writeFileSync(new URL('../data/seoul.json', import.meta.url), '[\n' + list.map((v) => JSON.stringify(v)).join(',\n') + '\n]\n');
  console.log('[INFO]', count);
}
