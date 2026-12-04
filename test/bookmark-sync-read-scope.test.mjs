import test from 'node:test';
import assert from 'node:assert/strict';
import { twoWayFixture } from './helpers/sync-chrome-fixture.mjs';
import { normalizeSyncSnapshot } from '../functions/lib/bookmark-sync-model.js';
import { readBookmarkSyncPlanData, syncPlanReadStatements } from '../functions/lib/bookmark-sync-store.js';
import { applyTwoWay } from '../extension/sync-engine.js';
import { onRequestPost as createSite } from '../functions/api/config/index.js';

function counter(f) {
  const calls = [];
  const kv = [];
  const prepare = f.env.NAV_DB.prepare;
  f.env.NAV_DB.prepare = sql => {
    const statement = prepare(sql);
    for (const method of ['first', 'all', 'run']) {
      const original = statement[method];
      statement[method] = async () => { calls.push(sql.trim()); return original(); };
    }
    return statement;
  };
  for (const method of ['get', 'put', 'delete']) {
    const original = f.env.NAV_AUTH[method];
    f.env.NAV_AUTH[method] = async (...args) => { kv.push(method); return original(...args); };
  }
  return { calls, kv, reset() { calls.length = 0; kv.length = 0; } };
}

test('只读取相关站点、本站关联和待审核项，范围外大量数据不进入同步，查询使用索引', async t => {
  const f = await twoWayFixture();
  t.after(() => f.db.close());
  await f.bookmark();
  await f.sync();
  const outside = f.db.prepare("INSERT INTO category (catelog,is_private) VALUES ('无关分类',1) RETURNING id").get().id;
  const insert = f.db.prepare('INSERT INTO sites (name,url,catelog_id,is_private) VALUES (?,?,?,1)');
  const mapping = f.db.prepare('INSERT INTO bookmark_sync_sites (sync_key,site_id,sync_data) VALUES (?,?,?)');
  const pending = f.db.prepare('INSERT INTO pending_sites (name,url,catelog_id) VALUES (?,?,?)');
  for (let i = 0; i < 1000; i++) {
    const site = insert.run(`无关${i}`, `https://outside-${i}.example`, outside);
    mapping.run(`other:${i}`, Number(site.lastInsertRowid), '{}');
    pending.run(`无关${i}`, `https://pending-${i}.example`, outside);
  }
  const client = f.db.prepare('SELECT * FROM bookmark_sync_clients').get();
  const snapshot = normalizeSyncSnapshot(await f.read());
  const data = await readBookmarkSyncPlanData(f.env.NAV_DB, client, snapshot);
  assert.equal(data.sites.length, 1);
  assert.equal(data.siteUrls.length, 1001, '全站只补读 ID 和 URL 元数据，完整站点仍限相关范围');
  assert.equal(data.siteMappings.length, 1);
  assert.equal(data.pendingSites.length, 0);
  const urlPlan = f.db.prepare('EXPLAIN QUERY PLAN SELECT id, url FROM sites ORDER BY url, id')
    .all().map(row => row.detail).join('\n');
  assert.match(urlPlan, /COVERING INDEX idx_sites_url/);
  for (const key of ['sites', 'siteMappings', 'pendingSites']) {
    const { table, columns } = key === 'sites' ? { table: 'sites', columns: ['id'] }
      : key === 'siteMappings' ? { table: 'bookmark_sync_sites', columns: ['sync_key'] }
        : { table: 'pending_sites', columns: ['id'] };
    const filter = data.readScope[key];
    const plan = f.db.prepare(`EXPLAIN QUERY PLAN SELECT ${columns} FROM ${table} WHERE ${filter.where} ORDER BY ${columns}`)
      .all(...filter.params).map(row => row.detail).join('\n');
    assert.doesNotMatch(plan, new RegExp(`SCAN ${table}(?:\\s|$)`), plan);
    assert.match(plan, /SEARCH/, plan);
  }
  const statements = syncPlanReadStatements(f.env.NAV_DB, data.readScope);
  assert.equal((await statements[1].all()).results.length, 1);
  await f.bookmark('全站去重', 'https://outside-0.example/');
  const preview = await f.preview();
  assert.ok(preview.skipped.some(item => item.name === '全站去重' && /网址已存在/.test(item.reason)));
  await f.sync();
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM sites').get().n, 1001);
});

test('范围外 URL 按原有候选交集去重，兼容重复斜杠及历史地址', async t => {
  for (const [storedUrl, browserUrl, isCurrentFormat] of [
    ['https://example.com/path//', 'https://example.com/path/', true],
    ['https://example.com/path', 'https://example.com/path//', true],
    ['https://EXAMPLE.COM/path', 'https://example.com/path/', false],
    ['https://example.com:443/path', 'https://example.com/path', false],
    [' https://example.com/path ', 'https://example.com/path', false],
  ]) await t.test(storedUrl, async t => {
    const f = await twoWayFixture();
    t.after(() => f.db.close());
    const outside = f.db.prepare("INSERT INTO category (catelog) VALUES ('未选分类') RETURNING id").get().id;
    if (isCurrentFormat) {
      const request = new Request('https://nav.example/api/config', { method: 'POST',
        headers: { Cookie: 'admin_session=admin', 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: '原有书签', url: storedUrl, catelogId: outside }) });
      assert.equal((await createSite({ request, env: f.env })).status, 201);
    } else {
      f.db.prepare('INSERT INTO sites (name,url,catelog_id) VALUES (?,?,?)').run('原有书签', storedUrl, outside);
    }
    await f.bookmark('重复书签', browserUrl);
    const preview = await f.preview();
    assert.ok(preview.skipped.some(item => item.name === '重复书签' && /网址已存在/.test(item.reason)));
    await f.sync();
    assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM sites').get().n, 1);
    assert.equal(f.db.prepare('SELECT url FROM sites').get().url, storedUrl);
  });
});

test('事务前新增或修改范围外 URL 为历史等价地址时拒绝提交', async t => {
  for (const isInsert of [true, false]) await t.test(isInsert ? '新增' : '修改', async t => {
    const f = await twoWayFixture();
    t.after(() => f.db.close());
    await f.sync();
    const outside = f.db.prepare("INSERT INTO category (catelog) VALUES ('未选分类') RETURNING id").get().id;
    const id = f.db.prepare("INSERT INTO sites (name,url,catelog_id) VALUES ('范围外','https://unrelated.example',?) RETURNING id").get(outside).id;
    await f.bookmark('本轮新增', 'https://concurrent-alias.example/path/');
    const revision = f.db.prepare('SELECT revision FROM bookmark_sync_clients').get().revision;
    const batch = f.env.NAV_DB.batch;
    f.env.NAV_DB.batch = async statements => {
      const url = 'https://CONCURRENT-ALIAS.example:443/path//';
      if (isInsert) f.db.prepare("INSERT INTO sites (name,url,catelog_id) VALUES ('并发新增',?,?)").run(url, outside);
      else f.db.prepare('UPDATE sites SET url=? WHERE id=?').run(url, id);
      return batch(statements);
    };
    await assert.rejects(f.sync(), /已变化，请重新预览/);
    assert.equal(f.db.prepare('SELECT revision FROM bookmark_sync_clients').get().revision, revision);
    assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM sites WHERE url='https://concurrent-alias.example/path/'").get().n, 0);
  });
});

test('缩小范围后仍读取分类合并目标的整棵子树，以及移出范围的原有关联', async t => {
  const f = await twoWayFixture();
  t.after(() => f.db.close());
  const bookmark = await f.bookmark();
  await f.sync();
  const target = f.db.prepare("INSERT INTO category (catelog,is_private) VALUES ('合并目标',1) RETURNING id").get().id;
  const child = f.db.prepare("INSERT INTO category (catelog,parent_id,is_private) VALUES ('目标子级',?,1) RETURNING id").get(target).id;
  f.db.prepare("INSERT INTO sites (name,url,catelog_id,is_private) VALUES ('目标内容','https://merge-target.example',?,1)").run(child);
  f.db.prepare("INSERT INTO pending_sites (name,url,catelog_id) VALUES ('目标待审核','https://merge-pending.example',?)").run(child);
  await chrome.bookmarks.update('root', { title: '合并目标' });
  const client = f.db.prepare('SELECT * FROM bookmark_sync_clients').get();
  const data = await readBookmarkSyncPlanData(f.env.NAV_DB, client, normalizeSyncSnapshot(await f.read()));
  assert.equal(data.sites.length, 2);
  assert.equal(data.pendingSites.length, 1);
  await f.sync();
  await f.sync();
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM sites').get().n, 2);
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM pending_sites').get().n, 1);
  const outside = f.db.prepare("INSERT INTO category (catelog) VALUES ('移出范围') RETURNING id").get().id;
  const siteId = Number(f.storage.twoWayState.links.bookmarks[bookmark.id]);
  f.db.prepare('UPDATE sites SET catelog_id=? WHERE id=?').run(outside, siteId);
  const moved = await readBookmarkSyncPlanData(f.env.NAV_DB, client, normalizeSyncSnapshot(await f.read()));
  assert.ok(moved.sites.some(row => row.id === siteId));
});

test('无改动同步只读 15 条 SQL，本机修改复用初次预览，旧服务端仍可完整同步', async t => {
  const f = await twoWayFixture();
  t.after(() => f.db.close());
  const bookmark = await f.bookmark();
  await f.sync();
  const c = counter(f);
  const revision = f.db.prepare('SELECT revision FROM bookmark_sync_clients').get().revision;
  await f.sync();
  assert.equal(c.calls.length, 15);
  assert.ok(c.calls.every(sql => sql.startsWith('SELECT')));
  assert.deepEqual(c.kv, []);
  assert.equal(f.db.prepare('SELECT revision FROM bookmark_sync_clients').get().revision, revision);
  await chrome.bookmarks.update(bookmark.id, { title: '本机修改' });
  c.reset();
  const modes = [];
  await applyTwoWay(f.config, f.read, async (config, body) => {
    modes.push(body.mode);
    return f.request(config, body);
  }, async () => true);
  assert.deepEqual(modes, ['project', 'preview', 'apply', 'project', 'preview']);
  assert.equal(c.calls.length, 62);
  assert.deepEqual(c.kv, ['put', 'put']);
  assert.equal(f.db.prepare('SELECT name FROM sites').get().name, '本机修改');
  modes.length = 0;
  await applyTwoWay(f.config, f.read, async (config, body) => {
    modes.push(body.mode);
    const result = await f.request(config, body);
    delete result.hasChanges;
    return result;
  }, async () => true);
  assert.ok(modes.includes('apply'), '旧服务端省略新字段时继续完整同步');
});

test('事务校验忽略无关站点编辑，但拦截范围外新出现的冲突网址', async t => {
  const f = await twoWayFixture();
  t.after(() => f.db.close());
  const bookmark = await f.bookmark();
  await f.sync();
  const outside = f.db.prepare("INSERT INTO category (catelog) VALUES ('范围外') RETURNING id").get().id;
  const unrelated = f.db.prepare("INSERT INTO sites (name,url,catelog_id) VALUES ('无关','https://unrelated.example',?) RETURNING id").get(outside).id;
  const batch = f.env.NAV_DB.batch;
  f.env.NAV_DB.batch = async statements => {
    f.db.prepare("UPDATE sites SET name='无关站点新名称' WHERE id=?").run(unrelated);
    return batch(statements);
  };
  await chrome.bookmarks.update(bookmark.id, { title: '允许本机修改' });
  await f.sync();
  assert.equal(f.db.prepare('SELECT name FROM sites WHERE id=?').get(unrelated).name, '无关站点新名称');
  const revision = f.db.prepare('SELECT revision FROM bookmark_sync_clients').get().revision;
  await f.bookmark('写入前网址被占用', 'https://concurrent-duplicate.example/');
  f.env.NAV_DB.batch = async statements => {
    f.db.prepare("INSERT INTO sites (name,url,catelog_id) VALUES ('并发新增','https://concurrent-duplicate.example',?)").run(outside);
    return batch(statements);
  };
  await assert.rejects(f.sync(), /已变化，请重新预览/);
  assert.equal(f.db.prepare('SELECT revision FROM bookmark_sync_clients').get().revision, revision);
  assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM sites WHERE url='https://concurrent-duplicate.example'").get().n, 1);
});
