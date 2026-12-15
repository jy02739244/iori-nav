import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture, pair, snapshot, preview, apply } from './helpers/bookmark-sync-fixture.mjs';
import { onRequestPost as create } from '../functions/api/config/index.js';
import { onRequestPut as edit } from '../functions/api/config/[id].js';
import { onRequestPut as approve } from '../functions/api/pending/[id].js';
import { onRequestPost as importSites } from '../functions/api/config/import.js';
import { onRequestPost as submit } from '../functions/api/config/submit.js';
import { validateBookmarkExportForImport } from '../functions/lib/bookmark-export.js';
import { SCHEMA_VERSION, PREVIOUS_SCHEMA_VERSION } from '../functions/constants.js';

const url = 'https://example.com/doc?q=/#top';
const alias = 'https://EXAMPLE.com:443/doc/?q=/#top';

test('存储时编码膨胀的 URL 也受长度限制，不能留下无法恢复的书签或投稿', async t => {
  const { db, env } = setup(t);
  env.ENABLE_PUBLIC_SUBMISSION = 'true';
  const valid = 'https://example.com/' + '字'.repeat(225) + 'abc';
  assert.equal(new URL(valid).href.length, 2048);
  const invalid = { name: '过长', url: valid + 'd', catelog_id: 1, catelogId: 1 };
  db.prepare("INSERT INTO sites (name, url, catelog_id) VALUES ('保留', ?, 1)").run(url);
  db.prepare("INSERT INTO pending_sites (name, url, catelog_id) VALUES ('待审', ?, 1)").run(url);
  for (const [fn, id] of [[create], [edit, 1], [submit], [approve, 1]]) {
    const response = await write(env, fn, invalid, id);
    assert.equal(response.status, 400);
    assert.match((await response.json()).message, /2048/);
  }
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM pending_sites').get().n, 1);
  const data = { category: [{ id: 1, catelog: '默认' }], sites: [invalid, { ...invalid, name: '边界', url: valid }] };
  assert.match(validateBookmarkExportForImport(data).message, /2048/);
  const result = await write(env, importSites, data);
  assert.equal(result.status, 201);
  assert.match((await result.json()).message, /新增 1 个.*跳过 1 个/);
  const sites = db.prepare('SELECT * FROM sites ORDER BY id').all();
  assert.deepEqual(sites.map(item => item.url), [url, new URL(valid).href]);
  assert.equal(validateBookmarkExportForImport({ ...data, sites }).ok, true);
});

function setup(t) {
  const f = fixture();
  t.after(() => f.db.close());
  f.db.exec("INSERT INTO category (id, catelog) VALUES (1, '默认')");
  return f;
}

function write(env, handler, body, id) {
  const request = new Request('https://nav.example/api/config', {
    method: id ? 'PUT' : 'POST', headers: { Cookie: 'admin_session=admin', 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return handler({ env, request, params: { id: String(id) } });
}

// 强制两个请求都读到“没有重复项”，随后才允许它们继续写真实 SQLite。
// 夹具的 batch 在同一个连接上模拟 D1 事务，因此按写入顺序串行提交。
function raceAfterLookup({ NAV_DB: db }) {
  const prepare = db.prepare;
  let count = 0;
  const gate = Promise.withResolvers();
  db.prepare = sql => {
    const statement = prepare(sql);
    if (sql.includes('SELECT id, url FROM sites')) {
      const all = statement.all;
      statement.all = async () => {
        const rows = await all();
        assert.deepEqual(rows.results, []);
        if (++count === 2) gate.resolve();
        await gate.promise;
        return rows;
      };
    }
    return statement;
  };
  const batch = db.batch;
  let queue = Promise.resolve();
  db.batch = statements => {
    const next = queue.then(() => batch(statements));
    queue = next.catch(() => {});
    return next;
  };
  return () => assert.equal(count, 2);
}

test('并发新增等价网址只有一条成功，另一条返回 409', async t => {
  const { db, env } = setup(t);
  const check = raceAfterLookup(env);
  const results = await Promise.all([url, alias].map(value => write(env, create, { name: '新增', url: value, catelogId: 1 })));
  check();
  assert.deepEqual(results.map(response => response.status).sort(), [201, 409]);
  assert.match((await results.find(response => response.status === 409).json()).message, /URL 已存在/);
  assert.deepEqual(db.prepare('SELECT url_key FROM sites').all().map(row => row.url_key), [url]);
});

test('两条书签并发改成同一网址，失败方的原地址、唯一键和名称保留', async t => {
  const { db, env } = setup(t);
  for (const id of [1, 2]) {
    await write(env, create, { name: `旧${id}`, url: `https://old.example/${id}`, catelogId: 1 });
  }
  const check = raceAfterLookup(env);
  const results = await Promise.all([url, alias].map((value, i) =>
    write(env, edit, { name: '编辑', url: value, catelog_id: 1 }, i + 1)));
  check();
  assert.deepEqual(results.map(response => response.status).sort(), [200, 409]);
  const lost = results.findIndex(response => response.status === 409) + 1;
  const row = db.prepare('SELECT * FROM sites WHERE id = ?').get(lost);
  assert.equal(row.name, `旧${lost}`);
  assert.equal(row.url_key, `https://old.example/${lost}`);
  assert.equal(row.url, row.url_key);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sites WHERE url_key = ?').get(url).n, 1);
});

test('并发改成结尾带空查询的相同网址仍由唯一索引拒绝一个请求', async t => {
  const { db, env } = setup(t);
  for (const id of [1, 2]) {
    await write(env, create, { name: `旧${id}`, url: `https://old.example/${id}`, catelogId: 1 });
  }
  const check = raceAfterLookup(env);
  const emptyQueryUrl = 'https://example.com/docs?';
  const results = await Promise.all([1, 2].map(id =>
    write(env, edit, { name: `更新${id}`, url: emptyQueryUrl, catelog_id: 1 }, id)));
  check();
  assert.deepEqual(results.map(response => response.status).sort(), [200, 409]);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sites WHERE url_key = ?').get(emptyQueryUrl).n, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sites WHERE url_key IS NULL').get().n, 0);
});

test('直接用 SQL 修改网址后释放旧键，新网址及其等价形式仍参与查重', async t => {
  const { db, env } = setup(t);
  const original = { name: '原书签', url: 'https://old.example', catelogId: 1 };
  assert.equal((await write(env, create, original)).status, 201);
  db.prepare('UPDATE sites SET url = ? WHERE id = 1').run(` ${alias} `);
  assert.equal(db.prepare('SELECT url_key FROM sites WHERE id = 1').get().url_key, null);
  assert.equal((await write(env, create, original)).status, 201);
  assert.equal((await write(env, create, { ...original, url })).status, 409);
  const response = await write(env, importSites, [{ name: '重复', url, catelog: '默认' }]);
  assert.match((await response.json()).message, /跳过 1 个/);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sites').get().n, 2);
});

test('升级时修复已有的过期键，后续直接改动查询参数或片段也会释放旧键', async t => {
  const { db, env, kv } = setup(t);
  db.exec('DROP TRIGGER trg_sites_clear_stale_url_key');
  kv.set(`schema_migrated_${PREVIOUS_SCHEMA_VERSION}`, 'true');
  const add = db.prepare('INSERT INTO sites (name, url, url_key, catelog_id) VALUES (?, ?, ?, 1)');
  const a = 'https://a.example/path?q=/';
  const b = 'https://b.example/path#top/';
  add.run('甲', a, b);
  add.run('乙', b, a);
  const { ensureSchemaReady } = await import('../functions/lib/schema-migration.js?stale-keys');
  await ensureSchemaReady(env);
  assert.equal(kv.get(`schema_migrated_${SCHEMA_VERSION}`), 'true');
  const keys = () => db.prepare('SELECT url_key FROM sites ORDER BY id').all().map(row => row.url_key);
  assert.deepEqual(keys(), [a, b]);
  db.exec("UPDATE sites SET url = rtrim(url, '/')");
  assert.deepEqual(keys(), [null, null]);
});

test('迁移时修复空查询的过期键和空片段的缺失键，原网址也可独立占用', async t => {
  const { db, env, kv } = setup(t);
  kv.set(`schema_migrated_${PREVIOUS_SCHEMA_VERSION}`, 'true');
  const base = 'https://example.com/docs';
  const add = db.prepare('INSERT INTO sites (name, url, url_key, catelog_id) VALUES (?, ?, ?, 1)');
  add.run('旧键', `${base}/?`, base);
  add.run('空键', `${base}#`, null);
  add.run('原网址', base, null);
  const { ensureSchemaReady } = await import('../functions/lib/schema-migration.js?empty-suffix');
  await ensureSchemaReady(env);
  assert.equal(kv.get(`schema_migrated_${SCHEMA_VERSION}`), 'true');
  assert.deepEqual(db.prepare('SELECT url_key FROM sites ORDER BY id').all().map(row => row.url_key),
    [`${base}?`, `${base}#`, base]);
});

test('后台改为等价网址或新网址时保留正确的唯一键', async t => {
  const { db, env } = setup(t);
  const { ensureSchemaReady } = await import('../functions/lib/schema-migration.js?equivalent-url-update');
  await ensureSchemaReady(env);
  assert.equal((await write(env, create, { name: '原书签', url, catelogId: 1 })).status, 201);
  const updated = { name: '更新', catelog_id: 1 };
  const read = () => db.prepare('SELECT url, url_key FROM sites WHERE id = 1').get();
  assert.equal((await write(env, edit, { ...updated, url: alias }, 1)).status, 200);
  assert.equal(read().url, 'https://example.com/doc/?q=/#top');
  assert.equal(read().url_key, url);
  const other = 'https://other.example';
  assert.equal((await write(env, edit, { ...updated, url: other }, 1)).status, 200);
  assert.equal(read().url_key, other);
});

test('迁移后历史重复书签都能编辑元数据，原地址与唯一键保留，实际改址仍查重', async t => {
  const { db, env } = setup(t);
  const base = 'https://example.com/a';
  db.exec(`DROP TRIGGER trg_sites_clear_stale_url_key; DROP INDEX idx_sites_url_key;
    ALTER TABLE sites DROP COLUMN url_key;
    INSERT INTO category (id, catelog) VALUES (2, '新分类')`);
  const add = db.prepare('INSERT INTO sites (name, url, catelog_id) VALUES (?, ?, 1)');
  add.run('斜杠', base + '///');
  add.run('原文', base);
  t.mock.method(console, 'warn', () => {});
  const { ensureSchemaReady } = await import('../functions/lib/schema-migration.js?legacy-edit');
  await ensureSchemaReady(env);

  const read = () => db.prepare('SELECT id, url, url_key FROM sites ORDER BY id').all();
  const before = read();
  assert.deepEqual(before.map(row => row.url_key), [base, null]);
  for (const { id, url } of before) {
    const response = await write(env, edit, { name: `改名${id}`, desc: '新描述', url, catelog_id: 2 }, id);
    assert.equal(response.status, 200);
  }
  assert.deepEqual(read(), before);
  assert.deepEqual(db.prepare('SELECT name, desc, catelog_name FROM sites ORDER BY id').all().map(Object.values),
    [['改名1', '新描述', '新分类'], ['改名2', '新描述', '新分类']]);
  assert.equal((await write(env, edit, { name: '冲突', url: base, catelog_id: 2 }, 1)).status, 409);
  assert.deepEqual(read(), before);
  const other = 'https://example.com/new';
  assert.equal((await write(env, edit, { name: '改址', url: other, catelog_id: 2 }, 2)).status, 200);
  assert.deepEqual(read().map(row => row.url_key), [base, other]);
});

test('并发审核两份等价投稿，唯一约束回滚失败方并保留待审内容', async t => {
  const { db, env } = setup(t);
  const add = db.prepare('INSERT INTO pending_sites (name, url, catelog_id) VALUES (?, ?, 1)');
  add.run('第一份', url);
  add.run('第二份', alias);
  const before = db.prepare('SELECT * FROM pending_sites ORDER BY id').all();
  const check = raceAfterLookup(env);
  const results = await Promise.all(before.map(row => write(env, approve, {}, row.id)));
  check();
  assert.deepEqual(results.map(response => response.status).sort(), [200, 409]);
  assert.deepEqual(db.prepare('SELECT * FROM pending_sites').all(), [before[results.findIndex(r => r.status === 409)]]);
  assert.deepEqual(db.prepare('SELECT url_key FROM sites').all().map(row => row.url_key), [url]);
});

test('导入与备份校验使用相同的路径去重规则，查询和片段末尾的斜杠保持独立', async t => {
  const { db, env } = setup(t);
  const data = { category: [{ id: 1, catelog: '默认' }], sites: [url, alias, url + '/'].map((value, i) =>
    ({ name: `书签${i}`, url: value, catelog_id: 1 })) };
  assert.match(validateBookmarkExportForImport(data).message, /重复/);
  const response = await write(env, importSites, data);
  assert.equal(response.status, 201);
  assert.match((await response.json()).message, /新增 2 个.*跳过 1 个/);
  assert.deepEqual(db.prepare('SELECT url_key FROM sites ORDER BY id').all().map(row => row.url_key), [url, url + '/']);
  data.sites.splice(1, 1);
  assert.equal(validateBookmarkExportForImport(data).ok, true);
});

test('导入查询后另一个请求抢先写入，冲突批次回滚并返回 409', async t => {
  const { db, env } = setup(t);
  const batch = env.NAV_DB.batch;
  env.NAV_DB.batch = async statements => {
    assert.equal((await write(env, create, { name: '先写入', url: alias, catelogId: 1 })).status, 201);
    return batch(statements);
  };
  const response = await write(env, importSites, [
    { name: '同批', url: 'https://other.example', catelog: '默认' },
    { name: '冲突', url, catelog: '默认' },
  ]);
  assert.equal(response.status, 409);
  assert.deepEqual(db.prepare('SELECT name FROM sites').all().map(row => row.name), ['先写入']);
});

test('覆盖导入查重后目标被同网址的新书签取代，返回 409 且不覆盖新书签', async t => {
  const { db, env } = setup(t);
  const original = { name: '原书签', url, catelogId: 1 };
  assert.equal((await write(env, create, original)).status, 201);
  const batch = env.NAV_DB.batch;
  env.NAV_DB.batch = async statements => {
    env.NAV_DB.batch = batch;
    db.exec('DELETE FROM sites WHERE id = 1');
    assert.equal((await write(env, create, { ...original, name: '新书签' })).status, 201);
    return batch(statements);
  };
  const data = { override: true, category: [{ id: 1, catelog: '默认' }],
    sites: [{ name: '覆盖', url: alias, catelog_id: 1 }] };
  const conflict = await write(env, importSites, data);
  assert.equal(conflict.status, 409);
  assert.match((await conflict.json()).message, /刷新后重试/);
  assert.equal(db.prepare('SELECT name FROM sites WHERE id = 2').get().name, '新书签');
  const retry = await write(env, importSites, data);
  assert.equal(retry.status, 201);
  assert.match((await retry.json()).message, /更新 1 个/);
  assert.equal(db.prepare('SELECT name FROM sites WHERE id = 2').get().name, '覆盖');
});

test('覆盖导入优先更新 URL 精确匹配的历史重复书签', async t => {
  const { db, env } = setup(t);
  db.exec("INSERT INTO category (id, catelog) VALUES (2, '其他')");
  const exactUrl = 'https://example.com/docs';
  db.prepare('INSERT INTO sites (id, name, url, url_key, catelog_id) VALUES (?, ?, ?, ?, ?)')
    .run(1, '旧的等价地址', 'https://example.com/docs//', null, 2);
  db.prepare('INSERT INTO sites (id, name, url, url_key, catelog_id) VALUES (?, ?, ?, ?, ?)')
    .run(2, '精确地址', exactUrl, exactUrl, 2);

  const response = await write(env, importSites, {
    override: true,
    category: [{ id: 1, catelog: '默认', parent_id: 0 }],
    sites: [{ name: '导入覆盖', url: exactUrl, catelog_id: 1 }],
  });
  assert.equal(response.status, 201);
  assert.equal(db.prepare('SELECT name FROM sites WHERE id = 1').get().name, '旧的等价地址');
  assert.equal(db.prepare('SELECT name, catelog_id FROM sites WHERE id = 2').get().name, '导入覆盖');
  assert.equal(db.prepare('SELECT catelog_id FROM sites WHERE id = 2').get().catelog_id, 1);
});

test('覆盖导入遇到多个非精确历史候选时返回冲突而不猜测目标', async t => {
  const { db, env } = setup(t);
  db.prepare('INSERT INTO sites (id, name, url, url_key, catelog_id) VALUES (?, ?, ?, NULL, 1)')
    .run(1, '候选一', 'https://example.com/docs/');
  db.prepare('INSERT INTO sites (id, name, url, url_key, catelog_id) VALUES (?, ?, ?, NULL, 1)')
    .run(2, '候选二', 'https://example.com/docs//');

  const response = await write(env, importSites, {
    override: true,
    category: [{ id: 1, catelog: '默认', is_private: 1 }, { id: 2, catelog: '不应创建' }],
    sites: [
      { name: '不应新增', url: 'https://new.example', catelog_id: 2 },
      { name: '不能猜测', url: 'https://example.com/docs', catelog_id: 1 },
    ],
  });
  assert.equal(response.status, 409);
  assert.match((await response.json()).message, /多条历史书签/);
  assert.deepEqual(db.prepare('SELECT is_private FROM category').all().map(row => row.is_private), [0]);
  assert.deepEqual(db.prepare('SELECT id, name FROM sites ORDER BY id').all().map(row => ({ ...row })), [
    { id: 1, name: '候选一' }, { id: 2, name: '候选二' },
  ]);
});

test('多条历史书签的原文完全相同时覆盖导入报冲突，普通导入只跳过', async t => {
  const { db, env } = setup(t);
  const add = db.prepare('INSERT INTO sites (name, url, url_key, catelog_id) VALUES (?, ?, ?, 1)');
  add.run('已有键', url, url);
  add.run('历史重复', url, null);
  const data = { category: [{ id: 1, catelog: '默认' }], sites: [{ name: '覆盖', url, catelog_id: 1 }] };
  assert.equal((await write(env, importSites, { ...data, override: true })).status, 409);
  const skip = await write(env, importSites, data);
  assert.equal(skip.status, 201);
  assert.match((await skip.json()).message, /跳过 1 个/);
  assert.deepEqual(db.prepare('SELECT name FROM sites ORDER BY id').all().map(row => row.name), ['已有键', '历史重复']);
});

test('覆盖导入以首条有效书签的 URL 原文匹配，保留根路径斜杠和空查询的区别', async t => {
  const { db, env } = setup(t);
  const add = db.prepare('INSERT INTO sites (name, url, url_key, catelog_id) VALUES (?, ?, ?, 1)');
  const root = 'https://example.com?';
  const exact = 'https://example.com/?';
  add.run('已规范化', root, root);
  add.run('有斜杠', exact, null);
  const response = await write(env, importSites, {
    override: true, category: [{ id: 1, catelog: '默认' }],
    sites: [
      { name: '分类无效', url: root, catelog_id: 2 },
      { name: '原文命中', url: exact, catelog_id: 1 },
      { name: '同批重复', url: root, catelog_id: 1 },
    ],
  });
  assert.equal(response.status, 201);
  assert.match((await response.json()).message, /更新 1 个.*跳过 2 个/);
  const rows = db.prepare('SELECT name, url, logo FROM sites ORDER BY id').all();
  assert.deepEqual(rows.map(row => row.name), ['已规范化', '原文命中']);
  assert.equal(rows[1].url, exact);
  assert.ok(rows[1].logo.endsWith('example.com'));
});

test('同步计划读取后后台写入等价地址，拒绝过期计划且不提交分类和关联', async t => {
  const { db, env } = setup(t);
  const { token } = await pair(env);
  const data = snapshot([{ id: 'link', parentId: 'root', name: '同步', url, index: 0 }]);
  const current = await preview(env, token, data);
  const batch = env.NAV_DB.batch;
  env.NAV_DB.batch = async statements => {
    assert.equal((await write(env, create, { name: '先写入', url: alias, catelogId: 1 })).status, 201);
    return batch(statements);
  };
  const result = await apply(env, token, data, [], current);
  assert.equal(result.status, 409, JSON.stringify(result.body));
  assert.equal(db.prepare('SELECT revision FROM bookmark_sync_clients').get().revision, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM category').get().n, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM bookmark_sync_sites').get().n, 0);
  assert.deepEqual(db.prepare('SELECT name FROM sites').all().map(row => row.name), ['先写入']);
});

test('旧库回填 URL 中断后重试，正式和待审书签都能补齐分类名', async t => {
  const { db, env, kv } = setup(t);
  db.exec(`DROP INDEX idx_sites_catelog_name;
    ALTER TABLE sites DROP COLUMN catelog_name;
    ALTER TABLE pending_sites DROP COLUMN catelog_name;
    INSERT INTO sites (name, url, catelog_id) VALUES ('书签', 'https://old.example', 1);
    INSERT INTO pending_sites (name, url, catelog_id) VALUES ('投稿', 'https://pending.example', 1);
    CREATE TRIGGER interrupt_backfill BEFORE UPDATE OF url_key ON sites
      BEGIN SELECT RAISE(ABORT, 'backfill_interrupted'); END;`);
  const errors = t.mock.method(console, 'error', () => {});
  const { ensureSchemaReady } = await import('../functions/lib/schema-migration.js?interrupted-backfill');
  await ensureSchemaReady(env);
  assert.match(errors.mock.calls[0].arguments[1].message, /backfill_interrupted/);
  assert.equal(kv.has(`schema_migrated_${SCHEMA_VERSION}`), false);
  db.exec(`DROP TRIGGER interrupt_backfill;
    INSERT INTO sites (name, url, catelog_id, catelog_name) VALUES ('保留', 'https://saved.example', 1, '已有名称')`);
  await ensureSchemaReady(env);
  assert.equal(kv.get(`schema_migrated_${SCHEMA_VERSION}`), 'true');
  assert.equal(db.prepare('SELECT url_key FROM sites WHERE id = 1').get().url_key, 'https://old.example');
  assert.deepEqual(db.prepare('SELECT catelog_name FROM sites ORDER BY id').all().map(s => s.catelog_name), ['默认', '已有名称']);
  assert.equal(db.prepare('SELECT catelog_name FROM pending_sites').get().catelog_name, '默认');
});

test('旧库按 id 回填 URL 唯一键，跨页重复、无效地址及原始数据在重试后仍保留', async t => {
  const { db, env, kv } = setup(t);
  db.exec('DROP TRIGGER trg_sites_clear_stale_url_key; DROP INDEX idx_sites_url_key; ALTER TABLE sites DROP COLUMN url_key');
  kv.set(`schema_migrated_${PREVIOUS_SCHEMA_VERSION}`, 'true');
  const add = db.prepare('INSERT INTO sites (name, url, catelog_id) VALUES (?, ?, 1)');
  add.run('最早', ` ${alias} `);
  add.run('同页重复', url);
  add.run('历史无效', 'not-a-url');
  for (let i = 0; i < 998; i++) add.run('其它', `https://long.example/${i}/${'x'.repeat(850)}/`);
  add.run('跨页重复', alias);
  const before = db.prepare('SELECT id, name, url FROM sites ORDER BY id').all();
  const warn = t.mock.method(console, 'warn', () => {});
  for (const pass of [1, 2]) {
    kv.delete(`schema_migrated_${SCHEMA_VERSION}`);
    const { ensureSchemaReady } = await import(`../functions/lib/schema-migration.js?url-migration=${pass}`);
    await ensureSchemaReady(env);
    assert.equal(kv.get(`schema_migrated_${SCHEMA_VERSION}`), 'true');
    assert.equal(kv.has(`schema_migrated_${PREVIOUS_SCHEMA_VERSION}`), false);
    assert.equal(db.prepare("SELECT [unique] AS ok FROM pragma_index_list('sites') WHERE name='idx_sites_url_key'").get().ok, 1);
    assert.equal(db.prepare('SELECT url_key FROM sites WHERE id = 1').get().url_key, url);
    assert.deepEqual(db.prepare('SELECT id FROM sites WHERE url_key IS NULL ORDER BY id').all().map(row => row.id), [2, 3, 1002]);
    assert.deepEqual(db.prepare('SELECT id, name, url FROM sites ORDER BY id').all(), before);
  }
  assert.ok(warn.mock.calls.some(call => /3 条/.test(call.arguments[0])));
  assert.throws(() => db.prepare('INSERT INTO sites (name, url, catelog_id, url_key) VALUES (?, ?, 1, ?)')
    .run('重复', url, url), /UNIQUE constraint failed: sites.url_key/);
});

for (const action of ['删除', '改址']) {
  test(`历史重复项的首条记录${action}后，剩余非标准地址仍参与查重`, async t => {
    const { db, env } = setup(t);
    const legacy = ` ${alias} `;
    const add = db.prepare('INSERT INTO sites (name, url, catelog_id) VALUES (?, ?, 1)');
    add.run('首条', url);
    add.run('保留', legacy);
    t.mock.method(console, 'warn', () => {});
    const { ensureSchemaReady } = await import(`../functions/lib/schema-migration.js?legacy-owner=${action}`);
    await ensureSchemaReady(env);
    assert.equal(db.prepare('SELECT url_key FROM sites WHERE id = 1').get().url_key, url);
    if (action === '删除') db.exec('DELETE FROM sites WHERE id = 1');
    else assert.equal((await write(env, edit, { name: '已改址', url: 'https://moved.example', catelog_id: 1 }, 1)).status, 200);
    assert.equal((await write(env, create, { name: '重复', url, catelogId: 1 })).status, 409);
    const response = await write(env, importSites, [{ name: '重复', url, catelog: '默认' }]);
    assert.match((await response.json()).message, /跳过 1 个/);
    assert.equal(db.prepare('SELECT url FROM sites WHERE id = 2').get().url, legacy);
    assert.equal((await write(env, edit, { name: '修正', url, catelog_id: 1 }, 2)).status, 200);
    assert.equal(db.prepare('SELECT url_key FROM sites WHERE id = 2').get().url_key, url);
  });
}

test('后台手动去掉历史网址默认端口后保存新原文，导出数据可再次导入', async t => {
  const { db, env } = setup(t);
  const original = 'https://example.com:443/docs'.padEnd(2050, 'a');
  const requested = new URL(original).href;
  db.prepare("INSERT INTO sites (name, url, catelog_id) VALUES ('旧记录', ?, 1)").run(original);
  const { ensureSchemaReady } = await import('../functions/lib/schema-migration.js?shorten-url');
  await ensureSchemaReady(env);
  const validate = () => validateBookmarkExportForImport({ category: db.prepare('SELECT * FROM category').all(),
    sites: db.prepare('SELECT * FROM sites').all() });
  assert.match(validate().message, /2048/);
  assert.equal((await write(env, edit, { name: '修正', url: requested, catelog_id: 1 }, 1)).status, 200);
  assert.equal(db.prepare('SELECT length(url) AS len FROM sites').get().len, requested.length);
  assert.equal(db.prepare('SELECT url_key FROM sites').get().url_key, requested);
  assert.equal(validate().ok, true);
});

test('历史网址原样提交只更新元数据，手动清除首尾空格时更新网址和唯一键', async t => {
  const { db, env } = setup(t);
  const original = ` ${url} `;
  db.prepare("INSERT INTO sites (name, url, catelog_id) VALUES ('旧记录', ?, 1)").run(original);
  const read = () => Object.values(db.prepare('SELECT name, url, url_key FROM sites').get());
  assert.equal((await write(env, edit, { name: '改名', url: original, catelog_id: 1 }, 1)).status, 200);
  assert.deepEqual(read(), ['改名', original, null]);
  assert.equal((await write(env, edit, { name: '修正', url, catelog_id: 1 }, 1)).status, 200);
  assert.deepEqual(read(), ['修正', url, url]);
});

test('备份校验保留无效协议的中文错误提示', () => {
  const result = validateBookmarkExportForImport({ category: [{ id: 1, catelog: '默认' }],
    sites: [{ name: '旧书签', url: 'ftp://example.com', catelog_id: 1 }] });
  assert.equal(result.ok, false);
  assert.match(result.message, /URL 必须使用 http 或 https/);
});
