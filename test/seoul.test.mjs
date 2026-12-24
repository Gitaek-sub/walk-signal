import test from 'node:test';
import assert from 'node:assert/strict';
import { heading, shapes, build } from '../tools/import_seoul.mjs';

const box = (L, W, deg) => { const a = deg * Math.PI / 180; return [[0, 0], [L, 0], [L, W], [0, W]].map(([u, v]) => [u * Math.sin(a) + v * Math.cos(a), u * Math.cos(a) - v * Math.sin(a)]); };
test('서울 횡단보도 방향: 긴 쪽이 건너는 방향이고, 정사각형에 가까우면 모른다고 한다', () => {
  for (const d of [0, 37, 90, 135]) assert.ok(Math.min(Math.abs(heading(box(16, 6, d)) - d), 180 - Math.abs(heading(box(16, 6, d)) - d)) <= 1, String(d));
  assert.equal(heading(box(7, 6, 20)), null);
});
test('서울 횡단보도: shp·dbf를 읽어 관리번호로 잇고, 보행등이 있는 곳만 담는다', () => {
  // 열 하나(MGRNU 13자)짜리 dbf 두 줄과 다각형 두 개
  const dbf = Buffer.alloc(65 + 28, 32); dbf.fill(0, 0, 64); dbf.writeUInt32LE(2, 4); dbf.writeUInt16LE(65, 8); dbf.writeUInt16LE(14, 10); dbf.write('MGRNU', 32, 'latin1'); dbf[48] = 13; dbf[64] = 13; dbf.write('06-0000000001', 66, 'latin1'); dbf.write('06-0000000002', 80, 'latin1');
  const poly = (pts) => { const b = Buffer.alloc(56 + 16 * pts.length); b.writeInt32BE((b.length - 8) / 2, 4); b.writeInt32LE(5, 8); b.writeInt32LE(1, 44); b.writeInt32LE(pts.length, 48); pts.forEach(([x, y], j) => { b.writeDoubleLE(x, 56 + 16 * j); b.writeDoubleLE(y, 64 + 16 * j); }); return b; };
  const s = shapes(Buffer.concat([Buffer.alloc(100), poly(box(16, 6, 90)), poly(box(16, 6, 0))]), dbf);
  const row = (n, on, 경도 = '127.0') => ({ 횡단보도관리번호: n, 보행등유무: on, 경도, 위도: '37.5' });
  const { list, count } = build([row('06-0000000001', 'Y'), row('06-0000000002', 'N', '127.1'), row('없는 번호', 'Y', '127.2'), row('06-0000000002', 'Y', '0')], s);
  assert.deepEqual(list, [[127, 37.5, 90], [127.2, 37.5]]); assert.deepEqual(count, { 전체: 4, 보행등없음: 1, 좌표오류: 1, 저장: 2, 방향있음: 1 });
});
