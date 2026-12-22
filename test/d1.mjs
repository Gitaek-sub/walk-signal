// 시험용: node:sqlite를 Cloudflare D1처럼 부를 수 있게 감쌉니다 (쓰는 기능만)
import { DatabaseSync } from 'node:sqlite';
export function d1() {
  const db = new DatabaseSync(':memory:');
  const prepare = (sql) => {
    let args = [];
    const all = () => ({ results: db.prepare(sql).all(...args) });
    return { bind(...a) { args = a; return this; }, all: async () => all(), first: async (k) => { const r = all().results[0]; return k ? r?.[k] : r ?? null; }, run: async () => db.prepare(sql).run(...args), go: () => db.prepare(sql).run(...args) };
  };
  return { prepare, batch: async (list) => { db.exec('BEGIN'); try { const r = list.map((s) => s.go()); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; } } };
}
