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

test('范围内等价网址首次只关联一次，改名和改回原名都更新双向同步基线', async t => {
  for (const [storedUrl, browserUrl, key] of [
    ['https://example.com/a//', 'https://example.com/a///', 'https://example.com/a'],
    ['https://EXAMPLE.com:443/a////?q=/#end/', 'https://example.com/a?q=/#end/', null],
  ]) await t.test(storedUrl, async t => {
    const f = await twoWayFixture();
    t.after(() => f.db.close());
    await f.sync();
    const root = f.storage.twoWayState.links.folders.root;
    const site = f.db.prepare(`INSERT INTO sites (name,url,url_key,catelog_id,is_private)
      VALUES ('原名',?,?,?,1) RETURNING id`).get(storedUrl, key, root);
    const bookmark = await f.bookmark('原名', browserUrl);
    await f.sync();
    assert.deepEqual(f.nodes.get('root').children, [bookmark.id]);
    assert.equal(f.storage.twoWayState.links.bookmarks[bookmark.id], String(site.id));

    for (const title of ['新名', '原名']) {
      await chrome.bookmarks.update(bookmark.id, { title });
      const { preview } = await f.sync();
      const row = f.db.prepare(`SELECT s.name, s.url, m.sync_data FROM sites s
        JOIN bookmark_sync_sites m ON s.id = m.site_id WHERE s.id = ?`).get(site.id);
      assert.equal(row.name, title);
      assert.equal(row.url, storedUrl);
      assert.equal(JSON.parse(row.sync_data).name, title);
      assert.equal(f.nodes.get(bookmark.id).url, browserUrl);
      assert.equal(preview.hasChanges, false);
      assert.deepEqual(preview.details, []);
    }
  });
});

test('站点改址同步到浏览器时，范围外历史重复项不阻止更新基线和后续改名', async t => {
  for (const url of ['https://example.com/a', 'https://EXAMPLE.com:443/a']) await t.test(url, async t => {
    const f = await twoWayFixture();
    t.after(() => f.db.close());
    const local = await f.bookmark('原名', 'https://example.com/a/');
    await f.sync();
    const id = f.storage.twoWayState.links.bookmarks[local.id];
    const outside = f.db.prepare("INSERT INTO category (catelog) VALUES ('未选分类') RETURNING id").get().id;
    f.db.prepare("INSERT INTO sites (name,url,catelog_id) VALUES ('范围外','https://example.com/a////',?)").run(outside);
    f.db.prepare('UPDATE sites SET url=? WHERE id=?').run(url, id);
    const before = f.db.prepare('SELECT url_key FROM sites WHERE id=?').get(id).url_key;
    const sync = await f.sync();
    assert.deepEqual(sync.preview.skipped, []);
    assert.equal(f.nodes.get(local.id).url, url);
    const mapping = f.db.prepare('SELECT sync_data FROM bookmark_sync_sites WHERE site_id=?');
    assert.equal(JSON.parse(mapping.get(id).sync_data).url, 'https://example.com/a');
    await chrome.bookmarks.update(local.id, { title: '本机改名' });
    const { preview } = await f.sync();
    assert.deepEqual(preview.skipped, []);
    assert.equal(preview.hasChanges, false);
    assert.deepEqual(f.db.prepare('SELECT name,url,url_key FROM sites ORDER BY id').all().map(Object.values),
      [['本机改名', url, before], ['范围外', 'https://example.com/a////', null]]);
    assert.equal(JSON.parse(mapping.get(id).sync_data).name, '本机改名');
  });
});

test('历史等价网址按原文分别关联，反序同步、重复同步和改名不串记录', async t => {
  const f = await twoWayFixture();
  t.after(() => f.db.close());
  const root = f.db.prepare("INSERT INTO category (catelog) VALUES ('我的书签') RETURNING id").get().id;
  const base = 'https://example.com/a';
  const add = f.db.prepare('INSERT INTO sites (name,url,url_key,catelog_id,sort_order) VALUES (?,?,?,?,?) RETURNING id');
  const slash = add.get('斜杠', base + '///', base, root, 1);
  const plain = add.get('原文', base, null, root, 0);
  const first = await f.bookmark('原文', base);
  const second = await f.bookmark('斜杠', base + '///');
  const expected = { [first.id]: String(plain.id), [second.id]: String(slash.id) };

  for (let pass = 0; pass < 2; pass++) {
    const { preview } = await f.sync();
    assert.deepEqual(f.storage.twoWayState.links.bookmarks, expected);
    const mappings = f.db.prepare('SELECT site_id, sync_data FROM bookmark_sync_sites').all();
    assert.deepEqual(Object.fromEntries(mappings.map(row => [JSON.parse(row.sync_data).id, String(row.site_id)])), expected);
    assert.deepEqual(f.nodes.get('root').children, [first.id, second.id]);
    assert.deepEqual(preview.details, []);
    assert.deepEqual(preview.skipped, []);
  }
  await chrome.bookmarks.update(first.id, { title: '改原文' });
  await chrome.bookmarks.update(second.id, { title: '改斜杠' });
  const { preview } = await f.sync();
  assert.deepEqual(f.db.prepare('SELECT name, url, url_key FROM sites ORDER BY id').all().map(Object.values),
    [['改斜杠', base + '///', base], ['改原文', base, null]]);
  assert.equal(preview.hasChanges, false);
  assert.deepEqual(preview.skipped, []);
  assert.deepEqual(preview.details, []);
  await chrome.bookmarks.update(first.id, { url: base + '///' });
  const conflict = await f.sync();
  assert.ok(conflict.preview.skipped.some(item => item.id === first.id && /网址已存在/.test(item.reason)));
  assert.equal(f.db.prepare('SELECT url FROM sites WHERE id = ?').get(plain.id).url, base);
});

test('无法唯一确认历史书签时不猜测关联，也不反复下载候选', async t => {
  const base = 'https://example.com/ambiguous';
  for (const urls of [[base, base], [base + '/', base + '///']]) await t.test(urls.join(', '), async t => {
    const f = await twoWayFixture();
    t.after(() => f.db.close());
    await f.sync();
    const root = f.storage.twoWayState.links.folders.root;
    const add = f.db.prepare('INSERT INTO sites (name,url,catelog_id,is_private) VALUES (?,?,?,1)');
    urls.forEach((url, i) => add.run(`项目${i}`, url, root));
    const local = await f.bookmark('本地', base);
    for (let pass = 0; pass < 2; pass++) {
      const { preview } = await f.sync();
      assert.ok(preview.skipped.some(item => item.id === local.id));
      assert.deepEqual(f.nodes.get('root').children, [local.id]);
      assert.equal(f.nodes.get(local.id).title, '本地');
      assert.deepEqual(f.storage.twoWayState.links.bookmarks, {});
      assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM bookmark_sync_sites').get().n, 0);
      assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM sites').get().n, 2);
    }
  });
});

test('原网址优先于排在前面的别名，已占用的精确匹配不会被改配到其他历史记录', async t => {
  const f = await twoWayFixture();
  t.after(() => f.db.close());
  await f.sync();
  const root = f.storage.twoWayState.links.folders.root;
  const base = 'https://example.com/exact';
  const add = f.db.prepare('INSERT INTO sites (name,url,catelog_id,is_private,sort_order) VALUES (?,?,?,1,?) RETURNING id');
  const original = add.get('原文', base, root, 1);
  const alias = await f.bookmark('别名', base + '///');
  const exact = await f.bookmark('原文', base);
  await f.sync();
  assert.deepEqual(f.storage.twoWayState.links.bookmarks, { [exact.id]: String(original.id) });
  assert.equal(f.nodes.get(alias.id).title, '别名');

  const copy = await f.bookmark('副本', base);
  const other = add.get('另一个原文', base + '/', root, 3);
  const otherLocal = await f.bookmark('另一个原文', base + '/');
  await f.sync();
  assert.deepEqual(f.storage.twoWayState.links.bookmarks,
    { [exact.id]: String(original.id), [otherLocal.id]: String(other.id) });
  assert.equal(f.nodes.get(copy.id).title, '副本');
  assert.equal(f.db.prepare('SELECT COUNT(DISTINCT site_id) AS n FROM bookmark_sync_sites').get().n, 2);
});

test('范围内查询或片段末尾的斜杠仍区分不同网址', async t => {
  const f = await twoWayFixture();
  t.after(() => f.db.close());
  await f.sync();
  const root = f.storage.twoWayState.links.folders.root;
  for (const suffix of ['?q=1', '#end']) {
    const url = `https://example.com/a${suffix}`;
    f.db.prepare('INSERT INTO sites (name,url,catelog_id,is_private) VALUES (?,?,?,1)').run('站点', url, root);
    await f.bookmark('浏览器', `${url}/`);
  }
  await f.sync();
  assert.equal(f.nodes.get('root').children.length, 4);
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM sites').get().n, 4);
  assert.deepEqual((await f.preview()).details, []);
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

test('首次同步重排父文件夹时，预览按实际父级区分合并和新增的子分类', async t => {
  const f = await twoWayFixture();
  t.after(() => f.db.close());
  const add = f.db.prepare('INSERT INTO category(catelog,parent_id,is_private,sort_order) VALUES(?,?,1,?) RETURNING id');
  const root = add.get('我的书签', 0, 0).id;
  const a = add.get('A', root, 1).id;
  const b = add.get('B', a, 0).id;
  const c = add.get('C', root, 0).id;
  add.get('新子级', c, 0);
  const parent = await f.folder('A');
  const existing = await f.folder('B', parent.id);
  const fresh = await f.folder('新子级', parent.id);
  const other = await f.folder('C');
  await f.folder('新子级', other.id);

  const preview = await f.preview();
  assert.equal(preview.details.find(item => item.id === existing.id).action, 'merge');
  assert.equal(preview.details.find(item => item.id === fresh.id).action, 'add');
  assert.equal(preview.added, 1);
  await f.sync({ digest: preview.chromeDigest, projectDigest: preview.projectDigest });
  const links = f.storage.twoWayState.links.folders;
  assert.equal(links[existing.id], String(b));
  assert.equal(f.db.prepare('SELECT parent_id FROM category WHERE id=?').get(links[fresh.id]).parent_id, a);
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM category').get().n, 6);
  assert.deepEqual((await f.preview()).details, []);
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
