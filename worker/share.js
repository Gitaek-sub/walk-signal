// 잰 신호 시간을 함께 쓰는 저장소 (Cloudflare Workers + D1, 무료 요금제)
// 바인딩: DB (D1 데이터베이스), 환경변수: ALLOW_ORIGIN (예: https://아이디.github.io)
// 저장하는 값: 횡단보도 위치, 초록불이 켜진 시각(서버 시각 기준 epoch ms), 초록·빨강 길이(초), 주기 오차(초), 기기 번호의 해시
// 기기 번호는 브라우저가 만든 무작위 값이고, 해시도 밖으로 내보내지 않습니다. 90일이 지난 값은 지웁니다.
// 값끼리 맞는지는 여기서 판단하지 않고 앱(signal.js의 agreed)이 판단합니다.
const DAY = 864e5, KEEP = 90 * DAY, SAME = 90 * 60e3;
const MAX_TILES = 30, MAX_ROWS = 2000, PER_DEVICE = 100, PER_IP = 30; // 기기는 하루, IP는 1분 기준
const ID = /^(\d\d\.\d{5}),(\d{3}\.\d{5})$/, DEV = /^[0-9a-f-]{36}$/;

const tileOf = (lat, lon) => Math.floor(lat * 100) + '_' + Math.floor(lon * 100); // 약 1km 칸
const between = (v, a, b) => Number.isFinite(v) && v >= a && v <= b;

let ready = null;
const setup = (db) => (ready ||= db.batch([
  db.prepare('CREATE TABLE IF NOT EXISTS rec (tile TEXT NOT NULL, id TEXT NOT NULL, dev TEXT NOT NULL, anchor INTEGER NOT NULL, green REAL NOT NULL, red REAL NOT NULL, cyc REAL NOT NULL, at INTEGER NOT NULL)'),
  db.prepare('CREATE INDEX IF NOT EXISTS rec_tile ON rec (tile, anchor)'),
  db.prepare('CREATE INDEX IF NOT EXISTS rec_dev ON rec (dev, at)'),
  db.prepare('CREATE INDEX IF NOT EXISTS rec_at ON rec (at)'),
]).catch((e) => { ready = null; throw e; }));

// ponytail: 인스턴스 메모리로만 세므로 대략적인 제한입니다. 악용이 보이면 Cloudflare 속도 제한 규칙을 씁니다
const hits = new Map();
function tooMany(ip, now) {
  if (hits.size > 5000) hits.clear();
  const h = hits.get(ip);
  if (!h || now - h.t > 60e3) { hits.set(ip, { t: now, n: 1 }); return false; }
  return ++h.n > PER_IP;
}
const hash = async (s) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))].map((b) => b.toString(16).padStart(2, '0')).join('');

async function read(url, db, now) {
  const tiles = [...new Set((url.searchParams.get('tiles') || '').split(','))];
  if (tiles.length > MAX_TILES || !tiles.every((t) => /^\d{4}_\d{5}$/.test(t))) return [{ error: 'tiles' }, 400];
  const { results } = await db.prepare(`SELECT id, dev, anchor, green, red, cyc FROM rec WHERE tile IN (${tiles.map(() => '?').join()}) AND anchor > ? ORDER BY anchor DESC LIMIT ${MAX_ROWS}`).bind(...tiles, now - KEEP).all();
  // 기기 대신 "이 횡단보도에서 몇 번째 기기"인지만 알려 줍니다
  const seen = {}, rows = results.map((r) => {
    const d = (seen[r.id] ||= []); let u = d.indexOf(r.dev); if (u < 0) u = d.push(r.dev) - 1;
    return [r.id, u, r.anchor, r.green, r.red, r.cyc];
  });
  return [{ now, rows }];
}

async function write(req, db, now) {
  if (tooMany(req.headers.get('CF-Connecting-IP') || '', now)) return [{ error: 'busy' }, 429];
  const text = await req.text(); let b;
  try { b = text.length < 1000 ? JSON.parse(text) : null; } catch { b = null; }
  const m = typeof b?.id === 'string' && ID.exec(b.id);
  if (!m || !between(+m[1], 33, 38.7) || !between(+m[2], 124.5, 131) || !DEV.test(b.dev)) return [{ error: 'input' }, 400];
  const dev = await hash(b.dev);
  if (b.del === true) { await db.prepare('DELETE FROM rec WHERE dev = ? AND id = ?').bind(dev, b.id).run(); return [{ ok: true }]; }
  // sent = 보낸 순간의 휴대폰 시각. 서버 시각과의 차이만큼 옮겨 휴대폰 시계 오차를 없앱니다
  const anchor = Math.round(b.anchor + now - b.sent);
  if (![b.anchor, b.sent].every(Number.isFinite) || !between(anchor, now - DAY, now + 5000) || !between(b.green, 3, 300) || !between(b.red, 3, 600) || !between(b.cyc, 0.001, 1)) return [{ error: 'input' }, 400];
  const used = await db.prepare('SELECT COUNT(*) AS n FROM rec WHERE dev = ? AND at > ?').bind(dev, now - DAY).first('n');
  if (used >= PER_DEVICE) return [{ error: 'busy' }, 429];
  await db.batch([
    db.prepare('DELETE FROM rec WHERE at < ?').bind(now - KEEP),
    db.prepare('DELETE FROM rec WHERE dev = ? AND id = ? AND anchor BETWEEN ? AND ?').bind(dev, b.id, anchor - SAME, anchor + SAME), // 같은 때 다시 잰 값은 바꿔 넣습니다
    db.prepare('INSERT INTO rec (tile, id, dev, anchor, green, red, cyc, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').bind(tileOf(+m[1], +m[2]), b.id, dev, anchor, b.green, b.red, b.cyc, now),
  ]);
  return [{ ok: true }];
}

export default {
  async fetch(req, env) {
    // now가 들어 있으므로 응답을 저장해 두면 안 됩니다
    const headers = { 'Access-Control-Allow-Origin': env.ALLOW_ORIGIN, Vary: 'Origin', 'Content-Type': 'application/json', 'Cache-Control': 'no-store' };
    const reply = (body, status = 200) => new Response(JSON.stringify(body), { status, headers });
    if (req.headers.get('Origin') !== env.ALLOW_ORIGIN) return reply({ error: 'origin' }, 403);
    if (req.method !== 'GET' && req.method !== 'POST') return reply({ error: 'method' }, 405);
    try {
      const now = Date.now(); // 시계 보정에 쓰므로 DB를 부르기 전에 잽니다
      await setup(env.DB);
      return reply(...(req.method === 'GET' ? await read(new URL(req.url), env.DB, now) : await write(req, env.DB, now)));
    } catch (e) { console.error(e); return reply({ error: 'server' }, 500); }
  },
};
