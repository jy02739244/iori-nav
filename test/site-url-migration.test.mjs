import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './helpers/bookmark-sync-fixture.mjs';
import { limitD1Queries } from './helpers/sync-chrome-fixture.mjs';
import { SCHEMA_VERSION, PREVIOUS_SCHEMA_VERSION } from '../functions/constants.js';
import { findSitesByUrlKeys } from '../functions/lib/site-url.js';
import { onRequestPost as importSites } from '../functions/api/config/import.js';

const marker = `schema_migrated_${SCHEMA_VERSION}`;
const previous = `schema_migrated_${PREVIOUS_SCHEMA_VERSION}`;

function oldDatabase(t, count) {
  const f = fixture();
  t.after(() => f.db.close());
  f.kv.set(previous, 'true');
  f.db.exec(`DROP TRIGGER trg_sites_clear_stale_url_key;
    DROP INDEX idx_sites_url_key;
    ALTER TABLE sites DROP COLUMN url_key;
    INSERT INTO category (id, catelog) VALUES (1, '默认');`);
  f.db.prepare(`WITH RECURSIVE nums(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM nums WHERE n < ?)
    INSERT INTO sites (name, url, catelog_id, catelog_name)
    SELECT '旧书签', 'https://EXAMPLE.com:443/path/../' || n, 1, '默认' FROM nums`).run(count);
  return f;
}

test('大库跨请求回填，保留业务查询额度且不重复释放已写入的非标准网址键', async t => {
  const { db, env, kv } = oldDatabase(t, 22000);
  const queries = limitD1Queries(env.NAV_DB);
  const errors = t.mock.method(console, 'error', () => {});
  let filled = 0;
  for (let i = 0; i < 30 && !kv.has(marker); i++) {
    const { ensureSchemaReady } = await import(`../functions/lib/schema-migration.js?large=${i}`);
    queries.reset();
    await ensureSchemaReady(env);
    assert.ok(queries.count <= 25, `迁移占用 ${queries.count} 次查询`);
    assert.equal(errors.mock.callCount(), 0);
    const current = db.prepare('SELECT COUNT(url_key) AS n FROM sites').get().n;
    assert.ok(current > filled || current === 22000);
    filled = current;
    if (i === 0) {
      assert.ok(filled < 22000);
      assert.equal(kv.has(marker), false);
      assert.equal(kv.get(previous), 'true');
      assert.throws(() => db.exec('UPDATE category SET parent_id = 1 WHERE id = 1'), /category_cycle_guard/);
      const key = 'https://example.com/22000';
      assert.equal((await findSitesByUrlKeys(env.NAV_DB, [key])).get(key)[0].id, 22000);
      db.exec(`CREATE TRIGGER forbid_reset BEFORE UPDATE OF url_key ON sites
        WHEN OLD.url_key IS NOT NULL AND NEW.url_key IS NULL BEGIN SELECT RAISE(ABORT, 'reset'); END`);
    }
  }
  assert.equal(kv.get(marker), 'true');
  assert.equal(kv.has(previous), false);
  assert.equal(filled, 22000);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sites WHERE url_key != ? || id').get('https://example.com/').n, 0);
});

test('覆盖导入分块查询之间回填网址键，同一书签只计一次', async t => {
  const { db, env } = oldDatabase(t, 3001);
  const { ensureSchemaReady } = await import('../functions/lib/schema-migration.js?import-race');
  await ensureSchemaReady(env);
  const url = 'https://example.com/3001';
  const prepare = env.NAV_DB.prepare;
  const batches = [];
  env.NAV_DB.prepare = sql => {
    const statement = prepare(sql);
    if (sql.includes('url_key IN (')) {
      const all = statement.all;
      statement.all = async () => {
        const rows = await all();
        batches.push(rows.results.map(row => row.id));
        if (batches.length === 1) await ensureSchemaReady(env);
        return rows;
      };
    }
    return statement;
  };
  // 规范化后的键跨过 1.5 MB 的 JSON 分块边界，最后一条落在第二块。
  const sites = Array.from({ length: 801 }, (_, i) => ({
    name: '导入书签', url: i < 800 ? `https://new.example/${i}/`.padEnd(1900, 'x') : url, catelog_id: 1,
  }));
  const request = new Request('https://nav.example/api/config/import', {
    method: 'POST', headers: { Cookie: 'admin_session=admin', 'Content-Type': 'application/json' },
    body: JSON.stringify({ category: [{ id: 1, catelog: '默认' }], sites, override: true }),
  });
  const response = await importSites({ env, request });
  assert.deepEqual(batches, [[3001], [3001]]);
  assert.equal(response.status, 201);
  assert.match((await response.json()).message, /新增 800 个 更新 1 个/);
  assert.deepEqual(db.prepare('SELECT id, name FROM sites WHERE url_key=?').all(url).map(row => [row.id, row.name]),
    [[3001, '导入书签']]);
});

test('整页无效或重复的网址也推进游标，失败页回滚后可继续', async t => {
  const { db, env, kv } = oldDatabase(t, 12001);
  db.exec(`UPDATE sites SET url = CASE WHEN id % 2 = 0 THEN '无效' ELSE 'https://EXAMPLE.com/1' END WHERE id <= 12000;
    CREATE TRIGGER fail_last BEFORE UPDATE OF url_key ON sites WHEN NEW.id = 12001
    BEGIN SELECT RAISE(ABORT, 'last_page_failed'); END`);
  const errors = t.mock.method(console, 'error', () => {});
  t.mock.method(console, 'warn', () => {});
  const { ensureSchemaReady } = await import('../functions/lib/schema-migration.js?duplicates');
  for (let i = 0; i < 20 && !errors.mock.callCount(); i++) await ensureSchemaReady(env);
  assert.match(errors.mock.calls[0].arguments[1].message, /last_page_failed/);
  assert.equal(kv.has(marker), false);
  db.exec('DROP TRIGGER fail_last');
  const { ensureSchemaReady: resume } = await import('../functions/lib/schema-migration.js?resume-duplicates');
  await resume(env);
  assert.equal(kv.get(marker), 'true');
  assert.deepEqual(db.prepare('SELECT id FROM sites WHERE url_key IS NOT NULL ORDER BY id').all().map(row => row.id), [1, 12001]);
});

test('两个实例交错回填时，延迟提交的第一页不能覆盖较新的进度', async t => {
  const { db, env, kv } = oldDatabase(t, 7001);
  const slow = await import('../functions/lib/schema-migration.js?slow');
  const fast = await import('../functions/lib/schema-migration.js?fast');
  const errors = t.mock.method(console, 'error', () => {});
  const cursor = () => db.prepare('SELECT value FROM settings WHERE key = ?')
    .get(`schema_site_url_key_cursor_${SCHEMA_VERSION}`)?.value;
  let advanced;
  const delayedDb = {
    ...env.NAV_DB,
    async batch(statements) {
      // 慢实例已读第一页，先让另一个实例从相同游标完成一轮回填。
      if (!advanced && cursor() === '0') {
        await fast.ensureSchemaReady(env);
        advanced = cursor();
      }
      return env.NAV_DB.batch(statements);
    },
  };
  await slow.ensureSchemaReady({ ...env, NAV_DB: delayedDb });
  assert.ok(Number(advanced) > 1000);
  assert.equal(cursor(), advanced);
  assert.equal(kv.has(marker), false);
  for (let i = 0; i < 5 && !kv.has(marker); i++) await slow.ensureSchemaReady(env);
  assert.equal(errors.mock.callCount(), 0);
  assert.equal(kv.get(marker), 'true');
  assert.equal(db.prepare('SELECT COUNT(url_key) AS n FROM sites').get().n, 7001);
});

test('迁移时忽略其他版本的游标，修复用网址原文预填的唯一键并保留原文', async t => {
  const { db, env, kv } = fixture();
  t.after(() => db.close());
  kv.set(previous, 'true');
  db.exec("INSERT INTO category (id, catelog) VALUES (1, '默认')");
  db.prepare("INSERT INTO settings (key, value) VALUES (?, '2')")
    .run(`schema_site_url_key_cursor_${PREVIOUS_SCHEMA_VERSION}`);
  const urls = ['https://doc.example/path///', 'https://EXAMPLE.COM:443/Docs', 'https://example.com/路径/?#'];
  const keys = ['https://doc.example/path', 'https://example.com/Docs', 'https://example.com/%E8%B7%AF%E5%BE%84?#'];
  const add = db.prepare('INSERT INTO sites (name, url, url_key, catelog_id) VALUES (?, ?, ?, 1)');
  for (const url of urls) add.run('旧书签', url, url);
  const { ensureSchemaReady } = await import('../functions/lib/schema-migration.js?raw-keys');
  await ensureSchemaReady(env);
  assert.equal(kv.get(marker), 'true');
  assert.deepEqual(db.prepare('SELECT url, url_key FROM sites ORDER BY id').all().map(Object.values),
    urls.map((url, index) => [url, keys[index]]));
  const matches = await findSitesByUrlKeys(env.NAV_DB, keys);
  assert.deepEqual(keys.map(key => matches.get(key)?.[0]?.url), urls);
});
