// 실행: node --test
import test from 'node:test';
import assert from 'node:assert/strict';
import * as S from '../signal.js';

const T = Date.parse('2026-01-05T08:00:00+09:00'); // 월요일
const MIN = 60e3, DAY = 864e5;
const near = (a, b, e = 0.01) => assert.ok(Math.abs(a - b) <= e, `${a} ≉ ${b}`);

test('주기를 알면 다음 색까지 이어서 계산하고, 모르면 침묵한다', () => {
  const sig = { on: false, end: T + 40e3, green: 30, red: 90 };
  assert.deepEqual(S.stateAt(sig, T), { on: false, left: 40 });
  assert.deepEqual(S.stateAt(sig, T + 40e3), { on: true, left: 30 });
  assert.deepEqual(S.stateAt(sig, T + 70e3), { on: false, left: 90 });
  assert.deepEqual(S.stateAt(sig, T + 160e3), { on: true, left: 30 });
  assert.equal(S.stateAt({ on: false, end: T + 40e3 }, T + 41e3), null);
});

test('도착 예측: 그대로 / 대기 / 서두르기', () => {
  const sig = { on: false, end: T + 100e3, green: 30, red: 90 }; // 초록 100~130초
  assert.equal(S.plan(sig, T, 110, 1, 2.6).wait, 0);
  const late = S.plan(sig, T, 140, 1, 2.6);                         // 140초 도착 → 빨강 80초 남음
  near(late.wait, 80); near(late.hurry, 140 / 120);            // 초록이 10초 남는 120초에 맞춤
  near(S.plan(sig, T, 125, 1, 2.6).wait, 95);                       // 초록 5초 남음 → 다음 초록
  assert.equal(S.plan(sig, T, 140, 1, 1.1).hurry, null);          // 낼 수 있는 속도를 넘으면 권하지 않음
  assert.equal(S.plan({ on: true, end: T + 20e3 }, T, 100, 1, 2.6).state, null);
});

test('성별·키로 걷기 < 빨리 걷기 < 뛰기, 상황에 맞는 하나만 안내한다', () => {
  const m = S.paces('m', 172), f = S.paces('f', 160);
  near(m.walk, 1.34); near(f.walk, 1.26); near(m.run * 3.6, 9.3, 0.05); near(f.run * 3.6, 8.1, 0.05);
  for (const [s, h] of [['m', 100], ['m', 220], ['f', 100], ['f', 220]]) { const p = S.paces(s, h); assert.ok(p.walk < p.fast && p.fast < p.run); }
  const act = (left, green, wait = 65) => { // 초록이 지금부터 green초 뒤에 끝나는 신호
    const p = S.plan({ on: true, end: T + green * 1e3, green: 25, red: wait }, T, left, m.walk, m.run); return S.advise(p, left, m);
  };
  assert.equal(act(20, 26), 'walk');              // 15초 도착, 11초 남음
  assert.equal(act(134, 95), 'fast');             // 100초 도착 → 85초 안에 가야 함(1.58)
  assert.equal(act(134, 70), 'run');              // 60초 안(2.23)
  assert.equal(act(134, 50), 'miss');             // 40초 안(3.35) → 뛰어도 못 잡음
  assert.equal(act(600, 280, 300), 'slow');       // 뛰면 되지만 500m를 넘음
  assert.equal(act(10, 25), 'go'); assert.equal(act(10, 5), 'hold');
  const soon = S.plan({ on: false, end: T + 105e3, green: 25, red: 65 }, T, 134, m.walk, m.run);
  assert.equal(S.advise(soon, 134, m), 'slow');   // 5초만 기다리면 되므로 서두르지 않음
  // 같은 신호라도 걷는 위치에 따라 안내가 바뀜: 뛰기 → (뛰어서 가까워지면) 걷기
  const sig = { on: true, end: T + 70e3, green: 25, red: 65 }, at = (sec, left) => S.advise(S.plan(sig, T + sec * 1e3, left, m.walk, m.run), left, m);
  assert.equal(at(0, 134), 'run'); assert.equal(at(45, 134 - 45 * m.run), 'walk'); assert.equal(at(15, 134), 'miss');
  assert.equal(S.advise({ state: null }, 50, m), null);
});

test('탭으로 재기: 초록 → 빨강 → 초록', () => {
  let d = { taps: [] };
  d = S.tap(d, true, T); d = S.tap(d, false, T + 25.3e3); d = S.tap(d, true, T + 120.2e3);
  assert.equal(d.green, 25); assert.equal(d.red, 95);
  const s = S.fromRecord(S.save([], d)[0], T + 130.2e3);
  assert.equal(s.on, true); near(s.end - (T + 130.2e3), 15e3, 1); assert.equal(s.verified, true);
});

test('한 번 누르고 길이를 직접 입력해도 된다. 빨강 탭이면 거꾸로 맞춘다', () => {
  const [r] = S.save([], { taps: [{ on: false, t: T }], green: 25, red: 90 });
  const s = S.fromRecord(r, T + 1000);
  assert.equal(s.on, false); near((s.end - T) / 1000, 90);
  assert.equal(S.save([], { taps: [], green: 25, red: 90 }), null);
  assert.equal(S.save([], { taps: [{ on: true, t: T }], green: 25 }), null);
});

test('같은 날 다시 누르면 주기가 정밀해지고, 안 누르면 오차가 커져 멈춘다', () => {
  let recs = S.save([], { taps: [{ on: true, t: T }], green: 25, red: 95 });          // 추정 120, 실제 121
  assert.equal(S.fromRecord(recs[0], T + 10 * MIN).stale, false);
  assert.equal(S.fromRecord(recs[0], T + 80 * MIN).stale, true);
  recs = S.save(recs, { taps: [{ on: true, t: T + 5 * 121e3 }], green: 25, red: 95 });
  assert.equal(recs.length, 1); assert.equal(recs[0].red, 96); near(recs[0].cycErr, 0.2);
});

test('다른 날은 검증 전으로 표시하고, 맞으면 검증·어긋나면 초기화한다', () => {
  const recs = S.save([], { taps: [{ on: true, t: T }], green: 25, red: 95 });
  assert.equal(S.fromRecord(recs[0], T + DAY).verified, false);
  const ok = S.save(recs, { taps: [{ on: true, t: T + DAY + 240e3 + 2e3 }], green: 25, red: 95 });
  assert.equal(ok[0].days, 1); assert.equal(S.fromRecord(ok[0], T + 2 * DAY).verified, true);
  const bad = S.save(ok, { taps: [{ on: true, t: T + 2 * DAY + 60e3 }], green: 25, red: 95 });
  assert.equal(bad[0].days, 0);
});

test('다른 시간대·주말에는 쓰지 않는다', () => {
  const recs = S.save([], { taps: [{ on: true, t: T }], green: 25, red: 95 });
  assert.ok(S.findRecord(recs, T + 80 * MIN));
  assert.equal(S.findRecord(recs, T + 3 * 60 * MIN), null);
  assert.equal(S.findRecord(recs, T + 5 * DAY), null); // 토요일
});

test('서울 응답: 공식 명세 샘플(nePdsg 414 = 41.4초)', () => {
  const t = 1790571447594, row = { trsmUtcTime: t, nePdsgStatNm: 'stop-And-Remain', nePdsgRmdrCs: 414, seStsgStatNm: 'protected-Movement-Allowed', seStsgRmdrCs: 354 };
  const d = S.parseSeoul(row, t + 2000);
  assert.deepEqual(Object.keys(d), ['ne']); // 차량 신호는 무시
  assert.equal(d.ne.on, false); near((d.ne.end - t) / 1000, 41.4);
  assert.deepEqual(S.parseSeoul(row, t + 61e3), {});
  assert.equal(S.parseSeoul({ ...row, nePdsgRmdrCs: 36001 }, t).ne, null);
  assert.equal(S.parseSeoul({ ...row, nePdsgRmdrCs: 5 }, t).ne, null);
  assert.equal(S.parseSeoul({ ...row, nePdsgRmdrCs: null }, t).ne, null);
});

test('전국 응답: 울산은 1/1000초, 빈 값·모르는 지역은 버린다', () => {
  const now = Date.parse('2026-12-08T15:18:34+09:00');
  const row = { stdgCd: '3100000000', totDt: '20261208151832', ntPdsgSttsNm: 'stop-And-Remain', ntPdsgRmndCs: '25000', etPdsgSttsNm: '', etPdsgRmndCs: '' };
  const d = S.parseNational(row, now);
  assert.deepEqual(Object.keys(d), ['nt']); near((d.nt.end - now) / 1000, 23);
  assert.equal(S.parseNational({ ...row, ntPdsgRmndCs: '255000' }, now).nt, null);
  assert.deepEqual(S.parseNational({ ...row, stdgCd: '5000000000' }, now), {});
});

test('방향 고르기: 모두 같으면 확정, 서울은 +90° 추정, 그 밖은 침묵', () => {
  const c = [127, 37.5], west = [126.9997, 37.5];
  const a = { on: true, end: 9e3 }, b = { on: false, end: 50e3 };
  assert.equal(S.pickDirection({ nt: a, st: { ...a } }, c, west, 0, false).sure, true);
  assert.equal(S.pickDirection({ nt: a, et: b }, c, west, 180, true).on, true); // 서쪽 갈래 → 북
  assert.equal(S.pickDirection({ nt: a, et: b }, c, west, 180, true).sure, false);
  assert.equal(S.pickDirection({ nt: a, et: b }, c, west, 180, false), null);
  assert.equal(S.pickDirection({ nt: a, et: b }, c, west, 90, true), null);     // 갈래와 나란히 걷는 경우
  assert.equal(S.pickDirection({ nt: null, et: b }, c, west, 0, true), null);   // 내 방향 값이 버려진 경우
});

test('차도를 따라 걸으며 지나는 점은 제외, 건널 때만 포함, 내가 추가한 곳은 항상 포함', () => {
  const coords = [[127, 37.5], [127.001, 37.5], [127.002, 37.5]], cum = S.cumulative(coords);
  const route = { coords, cum, uses: ['road', 'pedestrian_crossing'] };
  const along = [127.0005, 37.5], across = [127.0014, 37.5], across2 = [127.0015, 37.5], far = [127.0015, 37.501];
  const r = S.crossingsOn(route, [along, across, across2, far]);
  assert.deepEqual(r.map((x) => x.p), [across]);
  const pin = { id: 'x', p: [127.0004, 37.5001] };
  assert.equal(S.crossingsOn(route, [], [pin])[0].id, 'x');
  assert.equal(S.crossingsOn(route, [across], [], new Set([S.idOf(across)])).length, 0);
  assert.equal(S.crossingsOn(route, [along], [], new Set(), new Set([S.idOf(along)])).length, 1);
});

test('차도 중심선 안내: 곧게 지나는 교차로의 옆 횡단보도는 추정, 꺾거나 빼면 제외', () => {
  const dx = 1 / 88e3, dy = 1 / 111e3; // 약 1m
  const line = [[127, 37.5], [127 + 100 * dx, 37.5], [127 + 200 * dx, 37.5]];
  const mk = (coords, use = 'road') => ({ coords, cum: S.cumulative(coords), uses: coords.map(() => use) });
  const on = [127 + 100 * dx, 37.5], left = [127 + 112 * dx, 37.5 + 12 * dy], right = [127 + 113 * dx, 37.5 - 15 * dy];
  const r = S.crossingsOn(mk(line), [on, left, right]);
  assert.deepEqual(r.map((h) => [h.p, h.guess]), [[left, true]]);          // 내가 걷는 차도의 횡단보도(on)는 제외, 한쪽만
  assert.equal(S.crossingsOn(mk(line), [on, left, right], [], new Set([S.idOf(left)])).length, 0);
  assert.deepEqual(S.crossingsOn(mk(line), [left, right], [], new Set(), new Set([S.idOf(right)])).map((h) => [h.p, h.guess]), [[right, false]]);
  assert.equal(S.crossingsOn(mk(line, 'footway'), [left]).length, 0);      // 보도가 그려진 곳은 추정하지 않음
  const wide = [127 + 100 * dx, 37.5 + 60 * dy];                                  // 직접 지정하면 80m까지
  assert.equal(S.crossingsOn(mk(line), [], [{ id: 'w', p: wide }]).length, 0);
  assert.equal(S.crossingsOn(mk(line), [], [{ id: 'w', p: wide }], new Set(), new Set(['w'])).length, 1);
  const turn = [[127, 37.5], [127 + 112 * dx, 37.5], [127 + 112 * dx, 37.5 - 100 * dy]];
  assert.equal(S.crossingsOn(mk(turn), [left]).length, 0);
  const half = { ...mk([[127, 37.5], on, [127 + 100 * dx, 37.5 + 80 * dy]]), uses: ['pedestrian_crossing', 'road'] };
  assert.deepEqual(S.crossingsOn(half, [on]).map((h) => h.guess), [true]);
});

test('자동완성: 가까운 같은 이름은 하나로, 다른 나라는 빼고, 버스정류장은 뒤로', () => {
  const f = (name, lon, osm_value = 'cafe', countrycode = 'KR', osm_key) => ({ properties: { name, osm_value, osm_key, countrycode, city: '서울특별시', district: '가동' }, geometry: { coordinates: [lon, 37.5] } });
  const r = S.places({ features: [f('역', 127, 'bus_stop'), f('가', 127, 'station'), f('가', 127.001, 'stop'), f('가', 127.1), f('나', 127, 'cafe', 'JP'), f('길', 127, 'primary', 'KR', 'highway'), f('길', 127.2, 'primary', 'KR', 'highway')] });
  assert.deepEqual(r.map((x) => [x.name, x.p[0]]), [['가', 127], ['가', 127.1], ['길', 127], ['역', 127]]);
  assert.equal(S.places({ features: [f('가나', 127), f('가', 127, 'bus_stop')] }, '가')[0].name, '가');
  assert.equal(r[0].sub, '역 · 서울특별시 가동'); assert.deepEqual(S.places({}), []);
});

// 동쪽 x m, 북쪽 y m 꺾은선으로 경로를 만듭니다
const go = (pts, uses, turns, cross = []) => {
  const coords = pts.map(([x, y]) => [127 + x / (111194.93 * Math.cos(36 * Math.PI / 180)), 36 + y / 111194.93]), cum = S.cumulative(coords);
  return { coords, cum, uses, length: cum.at(-1), turns: turns.map(([i, name]) => ({ along: cum[i], name })), cross: cross.map(([a, id]) => ({ along: a, id })) };
};
const kinds = (r) => S.steps(r).map((s) => [s.kind, s.side, s.then].filter(Boolean).join('/'));

test('길 순서: 잘게 끊긴 꺾임은 합치고, 제자리로 돌아오는 지그재그는 안내하지 않는다', () => {
  // 동쪽 100m → 북쪽 6m → 동쪽 100m: 보도가 살짝 어긋난 곳일 뿐 직진
  assert.deepEqual(kinds(go([[0, 0], [100, 0], [100, 6], [200, 6]], ['footway', 'footway', 'footway'], [[1], [2]])), ['start', 'end']);
  // 동쪽 100m → 12m씩 두 번 꺾여 북쪽으로: 좌회전 하나, 이름은 마지막 길
  const r = go([[0, 0], [100, 0], [108, 8], [108, 120]], ['footway', 'footway', 'footway'], [[1, '가길'], [2, '나길']]);
  assert.deepEqual(kinds(r), ['start', 'left', 'end']);
  assert.equal(S.phrase(S.steps(r)[1], '우체국').sub, '우체국 앞 · 나길');
  assert.equal(S.phrase(S.steps(r)[1], '우체국').say, '우체국 앞에서 좌회전하세요');
  assert.equal(S.steps(r)[0].dir, '동');
  // 멀리 떨어진 꺾임은 따로
  assert.deepEqual(kinds(go([[0, 0], [100, 0], [100, 100], [200, 100]], ['footway', 'footway', 'footway'], [[1], [2]])), ['start', 'left', 'right', 'end']);
});

test('길 순서: 횡단보도는 한 단계로 두고 바로 앞뒤의 꺾임을 붙인다', () => {
  const pts = [[0, 0], [100, 0], [100, 15], [40, 15]], uses = ['footway', 'pedestrian_crossing', 'footway'];
  const r = go(pts, uses, [[1], [2]], [[107, 'a']]);
  assert.deepEqual(kinds(r), ['start', 'cross/left/left', 'end']);
  assert.equal(S.steps(r)[1].id, 'a');
  assert.equal(S.phrase(S.steps(r)[1]).main, '왼쪽 횡단보도 건너기');
  assert.equal(S.phrase(S.steps(r)[1]).sub, '건넌 뒤 좌회전');
  // 보도 자료가 없어도 신호 횡단보도는 단계가 되고, 계단도 단계가 된다
  assert.deepEqual(kinds(go([[0, 0], [100, 0], [110, 0], [200, 0]], ['road', 'steps', 'road'], [], [[50, 'b']])), ['start', 'cross', 'stairs', 'end']);
});

test('지나온 길과 남은 길을 나눈다', () => {
  const r = go([[0, 0], [100, 0], [200, 0]], ['road', 'road'], []);
  const [a, b] = S.split(r, 50);
  assert.equal(a.length, 2); assert.equal(b.length, 3); assert.deepEqual(a[1], b[0]);
  assert.equal(S.split(r, 0)[1].length, 3);
});

test('주소: 떨어진 번지에는 부근을 붙이고, 도로가 없으면 동네만 쓴다', () => {
  const r = { lat: '35.8201470', lon: '127.1497320', address: { house_number: '11', road: '현무2길', quarter: '경원동3가', borough: '완산구', city: '전주시' } };
  assert.deepEqual(S.address(r, [127.1489, 35.8202]), { addr: '현무2길 11 부근', area: '전주시 완산구 경원동3가' });
  assert.equal(S.address(r, [127.14974, 35.82015]).addr, '현무2길 11');
  assert.deepEqual(S.address({ lat: '35', lon: '127', address: { village: '가리', county: '나군' } }, [127, 35]), { addr: '', area: '나군 가리' });
  assert.equal(S.address({ error: 'x' }, [127, 35]), null);
});

test('TMAP 보행자 경로: 횡단보도·계단·거리 이름을 읽고 가까운 신호와 짝짓는다', () => {
  const pt = (c, turnType, pointType = 'GP') => ({ geometry: { type: 'Point', coordinates: c }, properties: { turnType, pointType } });
  const ln = (cs, o) => ({ geometry: { type: 'LineString', coordinates: cs }, properties: { distance: 20, ...o } });
  const A = [127, 37], B = [127, 37.001], C = [127.0002, 37.001], D = [127.0002, 37.002], F = [127.0002, 37.0021];
  const r = S.tmapRoute({ features: [pt(A, 200, 'SP'), ln([A, B], { name: '가로', facilityType: '11', facilityName: '' }), pt(B, 213), ln([B, C], { name: '나로', facilityType: '15' }),
    pt(C, 12), ln([C, D], { name: '다로', facilityType: '17', facilityName: '일반보행자도로' }), ln([D, F], { facilityType: '17', facilityName: '계단' }), pt(F, 201, 'EP')] });
  assert.deepEqual(r.coords, [A, B, C, D, F]);
  assert.deepEqual(r.uses, ['sidewalk', 'pedestrian_crossing', 'sidewalk', 'steps', 'steps']);
  assert.deepEqual(r.turns.slice(0, 2), [{ i: 1, name: '나로' }, { i: 2, name: '다로' }]);
  assert.deepEqual(S.matched(r.walks, [{ id: 'far', p: [127.0001, 37.0013] }, { id: 'near', p: [127.0001, 37.0011] }]), ['near']);
  assert.deepEqual(S.matched(r.walks, [{ id: 'far', p: [127.0001, 37.002] }]), []);
});

test('TMAP 장소·주소: 보행자 입구 좌표를 먼저 쓰고, 빈 응답도 견딘다', () => {
  const [x] = S.tmapPlaces({ searchPoiInfo: { pois: { poi: [{ name: '시청', pnsLat: '37.1', pnsLon: '127.1', noorLat: '37.2', noorLon: '127.2', middleBizName: '공공', newAddressList: { newAddress: [{ fullAddressRoad: '서울 중구 세종대로 110' }] } }, { name: '좌표 없음' }] } } });
  assert.deepEqual(x, { name: '시청', p: [127.1, 37.1], sub: '공공 · 서울 중구 세종대로 110' });
  assert.deepEqual(S.tmapPlaces(null), []);
  assert.deepEqual(S.tmapAddress({ addressInfo: { city_do: '서울시', gu_gun: '마포구', eup_myun: '', legalDong: '상수동', roadName: '강남대로', buildingIndex: '11-11', buildingName: '' } }), { addr: '강남대로 11-11', area: '서울시 마포구 상수동', name: '' });
  assert.equal(S.tmapAddress(null), null);
});

test('횡단보도 자료 합치기: 20m 안에 이미 있으면 더하지 않는다', () => {
  assert.deepEqual(S.join([[127, 37]], [[127.0001, 37.0001, '가로', 30, 100], [127.001, 37, '가로', 25, 90], [127.002, 37, '']]), [[127, 37], [127.001, 37, '가로'], [127.002, 37, '']]);
  assert.deepEqual(S.join([[127, 37]], []), [[127, 37]]);
  assert.equal(S.join([[127, 37]], [[127, 37.00027]]).length, 2); // 30m 떨어진 횡단보도는 다른 곳
  assert.equal(S.join([[127.00019, 37]], [[127.00021, 37]]).length, 1); // 칸이 갈려도 2m 거리면 같은 곳
});

test('횡단보도 앞: 지금 빨간불이거나 도착 전에 초록불이 끝나면 건너라고 하지 않는다', () => {
  const m = S.paces('m', 172), at = (on, sec, left) => { const p = S.plan({ on, end: T + sec * 1e3, green: 25, red: 65 }, T, left, m.walk, m.run); return [S.advise(p, left, m), Math.round(p.next)]; };
  assert.deepEqual(at(false, 3, 10), ['hold', 3]);    // 10m 앞, 3초 뒤 초록불: 도착하면 초록불이지만 지금은 빨간불
  assert.deepEqual(at(true, 11, 14), ['hold', 76]);   // 14m 앞, 초록불 11초: 닿을 때쯤 끝남
  assert.deepEqual(at(true, 22, 14), ['go', 87]);     // 14m 앞, 초록불 22초
  assert.deepEqual(at(true, 24, 0), ['go', 89]);      // 정지선, 막 켜진 초록불
  assert.deepEqual(at(false, 1, 0), ['hold', 1]);     // 정지선, 아직 빨간불
});

test('공공데이터 횡단보도: 다른 도로를 건너는 곳만 추정으로 넣고, 걷는 길을 가로지르는 곳과 이름을 모르는 곳은 옆에 있다고만 센다', () => {
  // 중앙로를 따라 동쪽으로 400m. 옆으로 10m 떨어진 곳에 횡단보도 넷
  const r = { ...go([[0, 0], [200, 0], [400, 0]], ['road', 'road'], []), names: ['중앙 로', '중앙 로'] }, at = (x, y, name) => [...go([[0, 0], [x, y]], [], []).coords[1], name];
  const c = S.crossingsOn(r, [at(100, 10, '중앙로1길'), at(180, 10, '중앙로'), at(260, 10, ''), at(330, 2, '중앙로2길')]);
  assert.deepEqual(c.map((x) => [Math.round(x.along / 10), x.guess]), [[10, true]]);
  assert.equal(c.beside, 3);
  assert.equal(S.crossingsOn({ ...r, names: undefined }, [at(100, 10, '중앙로1길')]).length, 0); // 길 이름을 모르는 예비 서버
  assert.equal(S.crossingsOn(r, [at(180, 10, '중앙로')], [], new Set(), new Set([S.idOf(at(180, 10))])).length, 1); // 직접 넣으면 받음
});

test('방향을 아는 횡단보도: 걷는 쪽과 나란한 곳만 넣고, 횡단보도 구간에서는 15m까지 받는다', () => {
  const at = (x, y, h) => [...go([[0, 0], [x, y]], [], []).coords[1], h];
  const road = go([[0, 0], [200, 0], [400, 0]], ['road', 'road'], []); // 동쪽(90도)으로 걷기
  const c = S.crossingsOn(road, [at(100, 10, 85), at(200, 10, 0), at(300, 10, '')]);
  assert.deepEqual(c.map((x) => [Math.round(x.along / 10), x.guess]), [[10, true]]); assert.equal(c.beside, 2);
  const foot = go([[0, 0], [100, 0], [120, 0], [200, 0]], ['footway', 'pedestrian_crossing', 'footway'], []);
  assert.deepEqual(S.crossingsOn(foot, [at(110, 12, 92)]).map((x) => x.guess), [false]);
  assert.deepEqual(S.crossingsOn(foot, [at(108, -13, 90), at(110, 6, 90)]).map((x) => Math.round(x.d)), [6]); // 나란한 두 곳 중에서는 가까운 쪽 하나만
  assert.equal(S.crossingsOn(foot, [at(110, 12, 2)]).length, 0);
  assert.equal(S.crossingsOn(foot, [at(110, 12, '')]).length, 0);
  assert.deepEqual(S.join([], [[127, 37, 0], [127.01, 37]]).map((p) => p[2]), [0, '']); // 0도(남북)도 방향입니다
});

test('공유 링크: 좌표와 이름을 읽고, 이상한 값은 버린다', () => {
  assert.deepEqual(S.linked('#to=37.566300,126.977900,' + encodeURIComponent('서울시청, 앞')), { p: [126.9779, 37.5663], name: '서울시청, 앞' });
  assert.deepEqual(S.linked('#to=37.5663,126.9779'), { p: [126.9779, 37.5663] });
  assert.deepEqual(S.linked('#to=37.5663,126.9779,%E0%A4%A'), { p: [126.9779, 37.5663] });
  for (const h of ['', '#to=', '#to=1,2', '#to=48.85,122.35', '#to=37.5663,126.9779x', '#to=NaN,NaN']) assert.equal(S.linked(h), null, h);
  assert.equal(S.linked('#to=37.5,127.0,' + 'a'.repeat(99)).name.length, 40);
});
