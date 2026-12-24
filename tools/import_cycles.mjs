// 전국횡단보도표준데이터(https://www.data.go.kr/data/15028201/standard.do)에서 보행자 신호등이 있는 횡단보도를 뽑아 data/cycles.json을 만듭니다.
// 결과: [경도, 위도, 초록(초), 빨강(초)]. 길이가 비었거나 범위를 벗어났지만 신호등이 있다고 적힌 곳은 [경도, 위도]만 남깁니다.
//   node tools/import_cycles.mjs 받은파일.csv        (CSV·JSON 모두 가능, 원본은 고치지 않습니다)
// 거르는 기준: 우리나라 밖 좌표, 초록 5~120초·빨강 10~300초를 벗어난 길이, 같은 좌표에 서로 다른 값이 있는 곳
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export function parse(buf) {
  let text = new TextDecoder('utf-8').decode(buf);
  if (text.includes('\uFFFD')) text = new TextDecoder('euc-kr').decode(buf); // 공공데이터 CSV는 대개 EUC-KR입니다
  text = text.replace(/^\uFEFF/, '');
  if (/^\s*[[{]/.test(text)) { const d = JSON.parse(text); return d.records || d; }
  const rows = []; let row = [], cell = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) { if (c !== '"') cell += c; else if (text[i + 1] === '"') { cell += '"'; i++; } else quoted = false; }
    else if (c === '"') quoted = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n') { row.push(cell.replace(/\r$/, '')); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  const head = rows.shift().map((h) => h.trim());
  return rows.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i]])));
}
export function clean(rows) {
  const keys = Object.keys(rows[0] || {}), col = (re) => { const k = keys.find((x) => re.test(x)); if (!k) throw new Error(`열을 찾지 못했습니다: ${re} / 있는 열: ${keys.join(', ')}`); return k; };
  const [lon, lat, g, r] = [/경도/, /위도/, /녹색.*시간|초록.*시간/, /적색.*시간|빨간.*시간/].map(col), light = keys.find((x) => /보행.*등.*유무/.test(x));
  const seen = new Map(), count = { 전체: rows.length, 신호등없음: 0, 좌표오류: 0, 좌표중복: 0 };
  for (const x of rows) {
    const p = [+(+x[lon]).toFixed(5), +(+x[lat]).toFixed(5)], v = [+x[g], +x[r]], ok = v[0] >= 5 && v[0] <= 120 && v[1] >= 10 && v[1] <= 300;
    if (!ok && !(light && /^\s*(Y|1|유|있음)\s*$/i.test(x[light] ?? ''))) { count.신호등없음++; continue; }
    if (!(p[0] > 124.5 && p[0] < 132 && p[1] > 33 && p[1] < 38.7)) { count.좌표오류++; continue; }
    const row = ok ? [...p, ...v] : p, k = p.join(), old = seen.get(k);
    if (old === undefined) seen.set(k, row);
    else { count.좌표중복++; if (old && old.join() !== row.join()) seen.set(k, null); } // 값이 다르면 어느 쪽인지 알 수 없으므로 버립니다
  }
  const list = [...seen.values()].filter(Boolean).sort((a, b) => a[1] - b[1] || a[0] - b[0]);
  return { list, count: { ...count, 저장: list.length, 길이있음: list.filter((x) => x[2]).length } };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (!process.argv[2]) { console.error('사용법: node tools/import_cycles.mjs 받은파일.csv'); process.exit(1); }
  const { list, count } = clean(parse(readFileSync(process.argv[2])));
  writeFileSync(new URL('../data/cycles.json', import.meta.url), '[\n' + list.map((v) => JSON.stringify(v)).join(',\n') + '\n]\n');
  console.log('[INFO]', count);
}
