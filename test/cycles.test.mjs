import test from 'node:test';
import assert from 'node:assert/strict';
import { parse, clean } from '../tools/import_cycles.mjs';

const csv = '횡단보도관리번호,위도,경도,녹색신호시간,적색신호시간,비고,보행자신호등유무\r\n1,37.5,127.0,28,122,"가, 나",Y\r\n2,35.1,128.0,,,,N\r\n3,34.7,127.7,30,100,\r\n4,34.7,127.7,25,90,\r\n5,34.8,127.7,30,100,\r\n6,34.8,127.7,30,100,\r\n7,37.6,127.1,0,0,,Y\r\n8,0,0,30,100,,Y\r\n';
test('신호 길이 가져오기: 신호등 없는 곳·틀린 좌표·서로 다른 중복을 버리고, 길이가 없으면 위치만 남긴다', () => {
  const { list, count } = clean(parse(new TextEncoder().encode(csv)));
  assert.deepEqual(list, [[127.7, 34.8, 30, 100], [127, 37.5, 28, 122], [127.1, 37.6]]);
  assert.deepEqual(count, { 전체: 8, 신호등없음: 1, 좌표오류: 1, 좌표중복: 2, 저장: 3, 길이있음: 2 });
});
test('신호 길이 가져오기: JSON도 읽고, 열이 없으면 알려 준다', () => {
  assert.equal(clean(parse(new TextEncoder().encode(JSON.stringify({ records: [{ 위도: '37.5', 경도: '127', 녹색신호시간: '28', 적색신호시간: '50' }] })))).list.length, 1);
  assert.throws(() => clean([{ 위도: 1, 경도: 1 }]), /열을 찾지 못했습니다/);
});
