import test from 'node:test';
import assert from 'node:assert/strict';
import { applyTwoWay } from '../extension/sync-engine.js';
import { buildTwoWaySyncStatements } from '../functions/lib/bookmark-sync-two-way-store.js';
import { IMPORT_BODY_MAX_BYTES } from '../functions/lib/validators.js';
import { limitD1Queries, twoWayFixture } from './helpers/sync-chrome-fixture.mjs';

function limitedSync(f) {
  const queries = limitD1Queries(f.env.NAV_DB);
  const requests = [];
  return {
    requests,
    sync: () => applyTwoWay(f.config, f.read, async (config, body) => {
      queries.reset();
      try {
        const result = await f.request(config, body);
        requests.push({ mode: body.mode, hasMore: result.hasMore });
        return result;
      } finally {
        assert.ok(queries.count <= 50);
      }
    }, async () => true),
  };
}

test('已有连接分批下载分类并上传书签改名，含待审核项和分块校验时仍不超过查询预算', async t => {
  for (const outsideCount of [0, 350]) {
    await t.test(`范围外 URL 元数据 ${outsideCount} 条`, async t => {
      const f = await twoWayFixture();
      t.after(() => f.db.close());
      f.config.newBookmarksPrivate = false;
      const bookmark = await f.bookmark();
      await f.sync();
      const rootId = Number(f.storage.twoWayState.links.folders.root);
      f.db.prepare('INSERT INTO pending_sites (name,url,catelog_id) VALUES (?,?,?)')
        .run('待审核', 'https://pending.example/', rootId);
      for (let i = 0; i < 8; i++) {
        f.db.prepare('INSERT INTO category (catelog,parent_id) VALUES (?,?)').run(`站点分类 ${i}`, rootId);
      }
      if (outsideCount) {
        const outside = f.db.prepare("INSERT INTO category (catelog) VALUES ('范围外')").run().lastInsertRowid;
        for (let i = 0; i < outsideCount; i++) {
          f.db.prepare('INSERT INTO sites (name,url,catelog_id) VALUES (?,?,?)')
            .run('范围外书签', `https://outside.example/${i}/${'x'.repeat(5000)}`, Number(outside));
        }
      }
      await chrome.bookmarks.update(bookmark.id, { title: '浏览器改名' });
      const limited = limitedSync(f);
      const result = await limited.sync();
      assert.equal(f.db.prepare('SELECT name FROM sites WHERE url=?').get('https://example.com').name, '浏览器改名');
      assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM bookmark_sync_folders').get().n, 9);
      assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM pending_sites').get().n, 1);
      assert.ok(limited.requests.some(request => request.mode === 'apply' && request.hasMore));
      assert.equal(result.preview.added + result.preview.updated, 0);
      assert.equal(f.db.prepare('SELECT lock_token FROM bookmark_sync_clients').get().lock_token, null);
    });
  }
});

test('多个分类合并按实际 SQL 成本分批，书签和待审核项保留', async t => {
  const f = await twoWayFixture();
  t.after(() => f.db.close());
  f.config.newBookmarksPrivate = false;
  const sources = [];
  for (let i = 0; i < 4; i++) {
    const source = await f.folder(`来源 ${i}`);
    const target = await f.folder(`目标 ${i}`);
    sources.push(source);
    await f.bookmark('来源书签', `https://merge-source-${i}.example/`, source.id);
    await f.bookmark('目标书签', `https://merge-target-${i}.example/`, target.id);
  }
  await f.sync();
  f.db.prepare('INSERT INTO pending_sites (name,url,catelog_id) VALUES (?,?,?)')
    .run('待审核', 'https://merge-pending.example/', Number(f.storage.twoWayState.links.folders[sources[0].id]));
  for (let i = 0; i < sources.length; i++) await chrome.bookmarks.update(sources[i].id, { title: `目标 ${i}` });
  const limited = limitedSync(f);
  await limited.sync();
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM category').get().n, 5);
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM sites').get().n, 8);
  assert.equal(f.db.prepare('SELECT c.catelog FROM pending_sites p JOIN category c ON c.id=p.catelog_id').get().catelog, '目标 0');
  assert.ok(limited.requests.some(request => request.mode === 'apply' && request.hasMore));
});

test('递归分类合并超预算时整组提交，后续独立合并仍能推进', async t => {
  const f = await twoWayFixture();
  t.after(() => f.db.close());
  const source = await f.folder('来源');
  const target = await f.folder('目标');
  const children = [];
  for (const parent of [source, target]) {
    for (let i = 0; i < 3; i++) children.push(await f.folder(`子分类 ${i}`, parent.id));
  }
  const other = await f.folder('另一来源');
  await f.folder('另一目标');
  await f.sync();
  await chrome.bookmarks.update(source.id, { title: target.title });
  await chrome.bookmarks.update(other.id, { title: '另一目标' });
  // 从浏览器删除子级但不确认删除站点分类，重算计划时没有子级快照可以补做合并。
  for (const child of children) await chrome.bookmarks.remove(child.id);
  const limited = limitedSync(f);
  await limited.sync();
  const targetId = Number(f.storage.twoWayState.links.folders[target.id]);
  assert.deepEqual(f.db.prepare('SELECT catelog FROM category WHERE parent_id = ? ORDER BY catelog').all(targetId)
    .map(row => row.catelog), ['子分类 0', '子分类 1', '子分类 2']);
  assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM category WHERE catelog = '另一目标'").get().n, 1);
  assert.ok(limited.requests.some(request => request.mode === 'apply' && request.hasMore));
});

test('满额长网址书签库的校验不占用写入预算，可以只改一条标题', async t => {
  const f = await twoWayFixture();
  t.after(() => f.db.close());
  await f.sync();
  const snapshot = await f.read();
  const rootId = Number(f.storage.twoWayState.links.folders.root);
  const clientId = f.db.prepare('SELECT id FROM bookmark_sync_clients').get().id;
  const add = f.db.prepare('INSERT INTO sites (name,url,catelog_id,sort_order,sync_key,sync_data,is_private) VALUES (?,?,?,?,?,?,1)');
  const link = f.db.prepare('INSERT INTO bookmark_sync_sites (sync_key,site_id,sync_data) VALUES (?,?,?)');
  for (let i = 0; i < 10000; i++) {
    const bookmark = { id: String(i + 1), parentId: 'root', name: '原名',
      url: `https://example.com/${i}/${'x'.repeat(900)}`, index: i };
    snapshot.bookmarks.push(bookmark);
    const key = `${clientId}:${bookmark.id}`;
    const baseline = JSON.stringify(bookmark);
    const { lastInsertRowid } = add.run(bookmark.name, bookmark.url, rootId, i, key, baseline);
    link.run(key, lastInsertRowid, baseline);
  }
  snapshot.bookmarks[0].name = '仅改标题';
  const body = { version: 2, snapshot };
  const project = await f.request(f.config, { ...body, mode: 'project' });
  assert.equal(project.bookmarks.length, 10000);
  const preview = await f.request(f.config, { ...body, mode: 'preview', projectDigest: project.digest });
  assert.equal(preview.updated, 1);
  const apply = { ...body, mode: 'apply', projectDigest: project.digest, digest: preview.digest, revision: preview.revision };
  assert.ok(Buffer.byteLength(JSON.stringify(apply)) < IMPORT_BODY_MAX_BYTES);
  const queries = limitD1Queries(f.env.NAV_DB);
  const result = await f.request(f.config, apply);
  assert.equal(result.hasMore, false);
  assert.equal(result.committedProject.bookmarks[0].name, '仅改标题');
  assert.equal(f.db.prepare('SELECT name FROM sites WHERE url = ?').get(snapshot.bookmarks[0].url).name, '仅改标题');
  assert.ok(queries.count <= 50);
});

test('写入语句预算不足时整组延后网址互换，不截断依赖组', () => {
  const db = { prepare(sql) { return { sql, bind(...values) { this.values = values; return this; } }; } };
  const plan = {
    categoryActions: [{ kind: 'map', key: 'client:folder', target: 1, parentSource: 0, data: '{}' }],
    siteActions: Array.from({ length: 201 }, (_, i) => ({ action: 'update', key: `client:${i}`,
      urlGroup: 'swap', url: `https://swap-${i}.example`, data: '{}' })),
    pendingDeletions: [], orphanSiteKeys: [], orphanFolderKeys: [],
  };
  const first = buildTwoWaySyncStatements(db, plan, new Set(), '', 6);
  assert.equal(first.hasMore, true);
  assert.equal(first.statements.length, 3);
  assert.ok(first.statements.every(statement => !statement.sql.startsWith('UPDATE sites SET\n        name')));
  const next = buildTwoWaySyncStatements(db, { ...plan, categoryActions: [] }, new Set(), '', 3);
  assert.equal(next.hasMore, false);
  assert.equal(next.statements.length, 4);
  const updates = next.statements.filter(statement => statement.sql.startsWith('UPDATE sites SET\n        name'));
  assert.equal(updates.flatMap(statement => JSON.parse(statement.values[0])).length, 201);
  const more = buildTwoWaySyncStatements(db, { ...plan, categoryActions: [], siteActions: [...plan.siteActions,
    { action: 'update', key: 'client:unrelated', url: 'https://unrelated.example', data: '{}' }] }, new Set(), '', 3);
  assert.equal(more.hasMore, true);
  assert.equal(more.statements.length, 4, '超预算的依赖组独占一批');
});

test('2401 条关联书签轮换网址，在同一批事务内全部完成', async t => {
  const f = await twoWayFixture();
  t.after(() => f.db.close());
  await f.sync();
  const snapshot = await f.read();
  const rootId = Number(f.storage.twoWayState.links.folders.root);
  const clientId = f.db.prepare('SELECT id FROM bookmark_sync_clients').get().id;
  const add = f.db.prepare('INSERT INTO sites (name,url,catelog_id,sort_order,is_private) VALUES (?,?,?,?,1)');
  const link = f.db.prepare('INSERT INTO bookmark_sync_sites (sync_key,site_id,sync_data) VALUES (?,?,?)');
  const count = 2401;
  const url = i => `https://large-rotation.example/${i}`;
  for (let i = 0; i < count; i++) {
    const bookmark = { id: String(i + 1), parentId: 'root', name: `书签 ${i}`, url: url(i), index: i };
    const site = add.run(bookmark.name, bookmark.url, rootId, i);
    link.run(`${clientId}:${bookmark.id}`, site.lastInsertRowid, JSON.stringify(bookmark));
    snapshot.bookmarks.push({ ...bookmark, url: url((i + 1) % count) });
  }
  const body = { version: 2, snapshot };
  const project = await f.request(f.config, { ...body, mode: 'project' });
  const preview = await f.request(f.config, { ...body, mode: 'preview', projectDigest: project.digest });
  assert.equal(preview.updated, count);
  const result = await f.request(f.config, { ...body, mode: 'apply', projectDigest: project.digest,
    digest: preview.digest, revision: preview.revision });
  assert.equal(result.hasMore, false);
  assert.deepEqual(f.db.prepare('SELECT url FROM sites ORDER BY id').all().map(row => row.url),
    snapshot.bookmarks.map(bookmark => bookmark.url));
});

test('分类创建和更新与关联一起分批，删除在剩余预算不足时延后', () => {
  const db = { prepare(sql) { return { sql, bind() { return this; } }; } };
  const mapping = { kind: 'map', key: 'client:folder', target: 1, parentSource: 0, data: '{}' };
  const plan = { categoryActions: [mapping], siteActions: [],
    pendingDeletions: [{ kind: 'bookmark', id: 'deleted', localId: 2, key: 'client:deleted' }],
    orphanSiteKeys: [], orphanFolderKeys: [] };
  const confirmed = new Set(['deleted']);
  const first = buildTwoWaySyncStatements(db, plan, confirmed, '', 3);
  assert.equal(first.hasMore, true);
  assert.equal(first.statements.length, 3);
  const next = buildTwoWaySyncStatements(db, { ...plan, categoryActions: [] }, confirmed, '', 3);
  assert.equal(next.hasMore, false);
  assert.equal(next.statements.length, 2);
  for (const folder of [{ kind: 'create', key: 'client:new', parent: 0, name: '新分类', index: 0 },
    { kind: 'update', localId: 1, parent: 0, name: '分类改名', index: 0 }]) {
    const actions = [mapping, folder, { ...mapping, key: 'client:next', target: folder.key || folder.localId }];
    const partial = buildTwoWaySyncStatements(db, { ...plan, categoryActions: actions }, confirmed, '', 6);
    assert.equal(partial.hasMore, true);
    assert.equal(partial.statements.length, 3, '分类操作不能与其关联拆开');
  }
});
