import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { SCHEMA_VERSION, PREVIOUS_SCHEMA_VERSION } from '../functions/constants.js';
import { consumeRateLimit } from '../functions/lib/rate-limit.js';

for (const existing of [false, true]) {
  test(existing ? 'v12 升级创建限流表，重复迁移保留额度和业务数据' : '全新数据库迁移后可以限流', async t => {
    const sqlite = new DatabaseSync(':memory:');
    t.after(() => sqlite.close());
    const kv = new Map();
    if (existing) {
      sqlite.exec(readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));
      sqlite.exec("DROP TABLE rate_limits; INSERT INTO category (id, catelog) VALUES (1, '保留分类')");
      kv.set(`schema_migrated_${PREVIOUS_SCHEMA_VERSION}`, 'true');
    }
    const env = {
      NAV_AUTH: {
        async get(key) { return kv.get(key) ?? null; },
        async put(key, value) { kv.set(key, value); },
        async delete(key) { kv.delete(key); },
      },
      NAV_DB: {
        prepare(sql) {
          const statement = (params = []) => ({
            bind: (...values) => statement(values),
            async first() { return sqlite.prepare(sql).get(...params) ?? null; },
            async all() { return { results: sqlite.prepare(sql).all(...params) }; },
            async run() { return { meta: { changes: sqlite.prepare(sql).run(...params).changes } }; },
          });
          return statement();
        },
        async batch(statements) {
          sqlite.exec('BEGIN');
          try {
            const results = [];
            for (const statement of statements) results.push(await statement.run());
            sqlite.exec('COMMIT');
            return results;
          } catch (error) {
            sqlite.exec('ROLLBACK');
            throw error;
          }
        },
      },
    };
    const migrate = async suffix => {
      const { ensureSchemaReady } = await import(`../functions/lib/schema-migration.js?rate-test=${existing}-${suffix}`);
      await ensureSchemaReady(env);
      assert.equal(kv.get(`schema_migrated_${SCHEMA_VERSION}`), 'true');
    };
    await migrate('first');
    assert.equal(kv.has(`schema_migrated_${PREVIOUS_SCHEMA_VERSION}`), false);
    assert.ok(sqlite.prepare("SELECT name FROM sqlite_master WHERE name = 'idx_rate_limits_expires_at'").get());
    const grant = await consumeRateLimit(env, 'login_test', 5, 600);
    assert.equal(grant.allowed, true);
    kv.delete(`schema_migrated_${SCHEMA_VERSION}`);
    await migrate('repeat');
    assert.equal(sqlite.prepare('SELECT window_id FROM rate_limits').get().window_id, grant.windowId);
    if (existing) assert.equal(sqlite.prepare('SELECT catelog FROM category WHERE id = 1').get().catelog, '保留分类');
    await migrate('cached');
  });
}
