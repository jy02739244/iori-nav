import { DatabaseSync } from 'node:sqlite';
import { DB_SCHEMA } from '../../functions/constants.js';

// 限流 SQL 始终执行真实 SQLite，其余业务查询保留调用方已有的夹具。
export function createRateLimitDb(t, businessDb) {
  const sqlite = new DatabaseSync(':memory:');
  t.after(() => sqlite.close());
  for (const sql of DB_SCHEMA.split(';').filter(sql => sql.includes('rate_limits'))) sqlite.exec(sql);
  let now = 1000;
  sqlite.function('unixepoch', () => now);
  return {
    sqlite,
    setTime(value) { now = value; },
    prepare(sql) {
      if (businessDb && !sql.includes('rate_limits')) return businessDb.prepare(sql);
      const statement = (params = []) => ({
        bind: (...values) => statement(values),
        async first() { return sqlite.prepare(sql).get(...params) ?? null; },
        async all() { return { results: sqlite.prepare(sql).all(...params) }; },
        async run() { return { meta: { changes: sqlite.prepare(sql).run(...params).changes } }; },
      });
      return statement();
    },
  };
}
