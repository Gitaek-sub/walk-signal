// 서울 T-Data 중계 (Cloudflare Workers 무료 요금제). 서울 실시간 신호를 쓸 때만 필요합니다.
// T-Data는 CORS를 허용하지 않고 인증키도 숨겨야 해서 브라우저가 직접 부를 수 없습니다.
// 환경변수: TDATA_KEY (비밀), ALLOW_ORIGIN (예: https://아이디.github.io)
const API = 'https://t-data.seoul.go.kr/apig/apiman-gateway/tapi/v2xSignalPhaseTimingFusionCurrentInfo/1.0';
// ponytail: 인스턴스 메모리 캐시라 여러 인스턴스가 공유하지 못합니다. 이용자가 늘면 KV나 Durable Object로 바꿉니다
const cache = new Map();

export default {
  async fetch(req, env) {
    const headers = { 'Access-Control-Allow-Origin': env.ALLOW_ORIGIN, Vary: 'Origin', 'Content-Type': 'application/json' };
    const reply = (body, status = 200) => new Response(JSON.stringify(body), { status, headers });
    if (req.headers.get('Origin') !== env.ALLOW_ORIGIN) return reply({ error: 'origin' }, 403);
    const id = new URL(req.url).searchParams.get('itstId') || '';
    if (req.method !== 'GET' || !/^\d{1,6}$/.test(id)) return reply({ error: 'itstId' }, 400);
    const old = cache.get(id);
    if (old && Date.now() - old.t < 5000) return reply(old.row);
    try {
      const r = await fetch(`${API}?${new URLSearchParams({ apikey: env.TDATA_KEY, itstId: id, type: 'json', numOfRows: 1 })}`, { signal: AbortSignal.timeout(8000) });
      if (!r.ok) return reply({ error: 'upstream', status: r.status }, 502);
      const body = await r.json(), src = Array.isArray(body) ? body[0] : null;
      // 보행신호와 시각만 넘깁니다
      const row = src && Object.fromEntries(Object.entries(src).filter(([k, v]) => v != null && (/Pdsg/.test(k) || k === 'trsmUtcTime' || k === 'itstId')));
      if (cache.size > 500) cache.clear();
      cache.set(id, { t: Date.now(), row });
      return reply(row);
    } catch { return reply({ error: 'upstream' }, 502); } // 주소에 키가 있으므로 오류 내용은 내보내지 않습니다
  },
};
