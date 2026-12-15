import test from 'node:test';
import assert from 'node:assert/strict';
import { onRequest as middleware } from '../functions/_middleware.js';
import { onRequestGet as connections, onRequestPost as createConnection, onRequestDelete as revokeConnection } from '../functions/api/sync/connections.js';
import { digestSyncValue } from '../functions/lib/bookmark-sync-auth.js';
import { normalizeSyncSnapshot } from '../functions/lib/bookmark-sync-model.js';
import { buildBookmarkSyncStatements } from '../functions/lib/bookmark-sync-store.js';
import { fetchBookmarkExport, validateBookmarkExportForImport } from '../functions/lib/bookmark-export.js';
import { onRequestPost as importBookmarks } from '../functions/api/config/import.js';
import { SCHEMA_VERSION } from '../functions/constants.js';
import { flattenBookmarkFolder, listBookmarkFolders, normalizeSiteUrl } from '../extension/bookmark-tree.js';

import { fixture, pair, snapshot, call, preview, apply } from './helpers/bookmark-sync-fixture.mjs';

test('扩展列出可选文件夹并只读取所选子树', () => {
  const root = { id: '0', title: '', children: [
    { id: '1', title: '书签栏', children: [{ id: '3', title: '工作', children: [
      { id: '4', title: '站点', url: 'https://example.com' },
    ] }] }, { id: '2', title: '其他书签', children: [] },
  ] };
  assert.deepEqual(listBookmarkFolders([root]).map(item => item.path), ['书签栏', '书签栏 / 工作', '其他书签']);
  const selected = flattenBookmarkFolder(root.children[0].children[0], 'browser-1');
  assert.equal(selected.folderId, '3');
  assert.equal(selected.folders.length, 1);
  assert.equal(selected.bookmarks[0].parentId, '3');
  assert.equal(selected.bookmarks[0].index, 0);
  assert.deepEqual(normalizeSiteUrl('https://nav.example/'), { siteUrl: 'https://nav.example', permission: 'https://nav.example/*' });
  assert.equal(normalizeSiteUrl('http://127.0.0.1:8799').siteUrl, 'http://127.0.0.1:8799');
  for (const url of ['http://nav.example', 'https://user:pass@nav.example', 'https://nav.example/admin', 'https://nav.example/?x=1']) {
    assert.throws(() => normalizeSiteUrl(url));
  }
});

test('无效网址不会被视作删除，结构不完整或有环则拒绝整批', () => {
  const normalized = normalizeSyncSnapshot(snapshot([{ id: 'link', parentId: 'root', name: '脚本', url: 'javascript:alert(1)' }]));
  assert.equal(normalized.bookmarks.length, 0);
  assert.equal(normalized.skipped.length, 1);
  assert.ok(normalized.seen.has('link'));
  for (const invalid of [snapshot([null]), snapshot([], [null])]) {
    assert.throws(() => normalizeSyncSnapshot(invalid), { status: 400, message: /标识无效/ });
  }
  assert.throws(() => normalizeSyncSnapshot(snapshot([], [])), /所选文件夹不存在/);
  assert.throws(() => normalizeSyncSnapshot(snapshot([], [
    { id: 'root', name: '根' }, { id: 'a', name: 'A', parentId: 'b' }, { id: 'b', name: 'B', parentId: 'a' },
  ])), /循环/);
  assert.throws(() => normalizeSyncSnapshot(snapshot([{ id: 'root', name: '重复', parentId: 'root' }])), /重复标识/);
  assert.throws(() => normalizeSyncSnapshot(snapshot([{ id: 'link', name: '站点', parentId: 'missing' }])), /不存在的文件夹/);
});

test('旧数据库先补字段再建索引，重复迁移保留书签和待审核数据', async t => {
  const { db, env, kv } = fixture();
  t.after(() => db.close());
  db.exec(`
    DROP TABLE sites;
    DROP TABLE category;
    DROP TABLE pending_sites;
    DROP TABLE bookmark_sync_clients;
    DROP TABLE bookmark_sync_delete_guards;
    CREATE TABLE category (
      id INTEGER PRIMARY KEY AUTOINCREMENT, catelog TEXT NOT NULL,
      sort_order INTEGER NOT NULL DEFAULT 9999,
      create_time TEXT DEFAULT CURRENT_TIMESTAMP, update_time TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE sites (
      id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, url TEXT NOT NULL,
      logo TEXT, desc TEXT, catelog_id INTEGER NOT NULL, sort_order INTEGER NOT NULL DEFAULT 9999,
      create_time TEXT DEFAULT CURRENT_TIMESTAMP, update_time TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE pending_sites (
      id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, url TEXT NOT NULL,
      logo TEXT, desc TEXT, catelog_id INTEGER NOT NULL, create_time TEXT DEFAULT CURRENT_TIMESTAMP
    );
    INSERT INTO category (catelog) VALUES ('原分类');
    INSERT INTO sites (name, url, catelog_id) VALUES ('原书签', 'https://old.example', 1);
    INSERT INTO pending_sites (name, url, catelog_id) VALUES ('待审核书签', 'https://pending.example', 1);
  `);
  const { ensureSchemaReady } = await import('../functions/lib/schema-migration.js?sync-old-schema');
  await ensureSchemaReady(env);
  assert.ok(db.prepare('PRAGMA table_info(sites)').all().some(column => column.name === 'sync_key'));
  assert.ok(db.prepare('PRAGMA table_info(category)').all().some(column => column.name === 'sync_data'));
  assert.equal(db.prepare('SELECT name FROM sites').get().name, '原书签');
  assert.equal(db.prepare('SELECT catelog_name, is_private FROM sites').get().catelog_name, '原分类');
  assert.equal(db.prepare('SELECT is_private FROM sites').get().is_private, 0);
  assert.equal(db.prepare('SELECT catelog_name FROM pending_sites').get().catelog_name, '原分类');
  assert.equal(db.prepare('SELECT parent_id FROM category').get().parent_id, 0);
  assert.ok(db.prepare("SELECT name FROM sqlite_master WHERE name = 'idx_sites_private_sort'").get());
  assert.ok(db.prepare("SELECT name FROM sqlite_master WHERE name = 'idx_sites_catelog_name'").get());
  assert.ok(db.prepare("SELECT name FROM sqlite_master WHERE name = 'idx_sites_sync_key'").get());
  assert.ok(db.prepare("SELECT name FROM sqlite_master WHERE name = 'bookmark_sync_delete_guards'").get());
  assert.equal(kv.get(`schema_migrated_${SCHEMA_VERSION}`), 'true');
  kv.delete(`schema_migrated_${SCHEMA_VERSION}`);
  const { ensureSchemaReady: repeatMigration } = await import('../functions/lib/schema-migration.js?sync-old-schema-repeat');
  await repeatMigration(env);
  assert.equal(kv.get(`schema_migrated_${SCHEMA_VERSION}`), 'true');
  assert.equal(db.prepare('SELECT COUNT(*) AS total FROM sites').get().total, 1);
  assert.equal(db.prepare('SELECT name FROM pending_sites').get().name, '待审核书签');
});

test('授权码仅存摘要，未登录无法生成或读取连接', async () => {
  const { db, env } = fixture();
  const pairing = await pair(env);
  const stored = db.prepare('SELECT * FROM bookmark_sync_clients').get();
  assert.notEqual(stored.token_hash, pairing.token);
  assert.equal(stored.token_hash, await digestSyncValue(pairing.token));
  assert.equal(pairing.siteUrl, 'https://nav.example');
  assert.equal((await connections({ request: new Request('https://nav.example/api/sync/connections'), env })).status, 401);
  assert.equal((await createConnection({ request: new Request('https://nav.example/api/sync/connections', { method: 'POST' }), env })).status, 401);
  assert.equal((await call(env, 'invalid', { mode: 'preview', snapshot: snapshot() })).status, 401);
  const request = new Request('https://nav.example/api/config', { method: 'POST', headers: { Authorization: `Bearer ${pairing.token}` } });
  const response = await middleware({ request, env, next() { throw new Error('同步授权码不能访问一般管理 API'); } });
  assert.equal(response.status, 403);
  db.close();
});

test('预览不写入；首次合并创建私密分类，重复及项目已有网址跳过', async () => {
  const { db, env } = fixture();
  const { token } = await pair(env);
  db.exec("INSERT INTO category (catelog) VALUES ('已有'); INSERT INTO sites (name, url, desc, catelog_id) VALUES ('保留', 'https://existing.example', '原描述', 1)");
  const data = snapshot([
    { id: 'one', name: '新增', url: 'https://new.example/path/', parentId: 'child', index: 0 },
    { id: 'duplicate', name: '重复', url: 'https://new.example/path', parentId: 'root', index: 1 },
    { id: 'existing', name: '不要覆盖', url: 'https://existing.example/', parentId: 'root', index: 2 },
  ], [{ id: 'child', name: '子分类', parentId: 'root', index: 0 }, { id: 'root', name: '根分类', parentId: null, index: 0 }]);
  const before = await preview(env, token, data);
  assert.equal(before.added, 3);
  assert.equal(before.skipped.length, 2);
  assert.equal(db.prepare('SELECT COUNT(*) AS total FROM sites').get().total, 1);
  assert.equal(db.prepare('SELECT source_id FROM bookmark_sync_clients').get().source_id, null);
  assert.equal((await apply(env, token, data, [], before)).status, 200);
  assert.equal(db.prepare('SELECT COUNT(*) AS total FROM sites').get().total, 2);
  const added = db.prepare('SELECT * FROM sites WHERE sync_key IS NOT NULL').get();
  assert.equal(added.url_key, 'https://new.example/path');
  const child = db.prepare("SELECT * FROM category WHERE catelog = '子分类'").get();
  assert.equal(added.catelog_id, child.id);
  assert.equal(added.is_private, 1);
  assert.equal(child.is_private, 1);
  assert.equal(db.prepare('SELECT desc FROM sites WHERE sync_key IS NULL').get().desc, '原描述');
  assert.equal((await preview(env, token, data)).added, 0);
  assert.equal((await apply(env, token, data)).status, 200);
  assert.equal(db.prepare('SELECT COUNT(*) AS total FROM sites').get().total, 2);
  db.close();
});

test('改名、网址、移动、顺序可同步，描述/图标/隐私及未变字段的项目编辑保留', async () => {
  const { db, env } = fixture();
  const { token } = await pair(env);
  const original = snapshot();
  await apply(env, token, original);
  db.exec("UPDATE category SET is_private = 0; UPDATE sites SET name = '项目标题', desc = '保留描述', logo = 'https://icons.example/icon.png', is_private = 0, sort_order = 100");
  await apply(env, token, original);
  let site = db.prepare('SELECT * FROM sites').get();
  assert.equal(site.name, '项目标题');
  assert.equal(site.sort_order, 100);
  const changed = snapshot([{ id: 'link', parentId: 'root', name: '浏览器新标题', url: 'https://changed.example', index: 1 }]);
  assert.equal((await apply(env, token, changed)).status, 200);
  site = db.prepare('SELECT * FROM sites').get();
  assert.equal(site.name, '浏览器新标题');
  assert.equal(site.url, 'https://changed.example');
  assert.equal(site.url_key, 'https://changed.example');
  assert.equal(site.sort_order, 1);
  assert.equal(site.desc, '保留描述');
  assert.equal(site.logo, 'https://icons.example/icon.png');
  assert.equal(site.is_private, 0);
  changed.folders.push({ id: 'private', parentId: 'root', name: '私密子目录', index: 0 });
  changed.bookmarks[0].parentId = 'private';
  assert.equal((await apply(env, token, changed)).status, 200);
  site = db.prepare('SELECT * FROM sites').get();
  assert.equal(site.catelog_name, '私密子目录');
  assert.equal(site.is_private, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS total FROM sites').get().total, 1);
  db.close();
});

test('删除默认保留；确认只删除本连接缺失项；含手工添加内容的分类保留', async () => {
  const { db, env } = fixture();
  const { token } = await pair(env);
  const data = snapshot([{ id: 'link', parentId: 'child', name: '站点', url: 'https://example.com', index: 0 }], [
    { id: 'root', name: '根', index: 0 }, { id: 'child', parentId: 'root', name: '子分类', index: 0 },
  ]);
  await apply(env, token, data);
  const empty = snapshot([]);
  let current = await preview(env, token, empty);
  assert.equal(current.pendingDeletions.length, 2);
  await apply(env, token, empty, [], current);
  assert.equal(db.prepare('SELECT COUNT(*) AS total FROM sites').get().total, 1);
  assert.equal((await apply(env, token, empty, ['not-pending'])).status, 409);
  const categoryId = db.prepare("SELECT id FROM category WHERE catelog = '子分类'").get().id;
  db.prepare('INSERT INTO sites (name, url, catelog_id, is_private) VALUES (?, ?, ?, 1)').run('手工添加', 'https://manual.example', categoryId);
  assert.equal((await apply(env, token, empty, ['link', 'child'])).status, 200);
  assert.equal(db.prepare('SELECT COUNT(*) AS total FROM sites').get().total, 1);
  assert.equal(db.prepare('SELECT name FROM sites').get().name, '手工添加');
  assert.ok(db.prepare('SELECT id FROM category WHERE id = ?').get(categoryId));
  db.exec('DELETE FROM sites');
  assert.equal((await apply(env, token, empty, ['child'])).status, 200);
  assert.equal(db.prepare('SELECT COUNT(*) AS total FROM category').get().total, 1);
  db.close();
});

test('失效网址保留已同步记录；根文件夹丢失时拒绝整批删除', async () => {
  const { db, env } = fixture();
  const { token } = await pair(env);
  await apply(env, token, snapshot());
  const invalid = snapshot([{ id: 'link', parentId: 'root', name: '变为脚本', url: 'javascript:alert(1)' }]);
  const current = await preview(env, token, invalid);
  assert.equal(current.pendingDeletions.length, 0);
  assert.equal(current.skipped.length, 1);
  assert.equal((await call(env, token, { mode: 'preview', snapshot: snapshot([], []) })).status, 400);
  assert.equal(db.prepare('SELECT COUNT(*) AS total FROM sites').get().total, 1);
  db.close();
});

test('200 字名称完整同步并可备份恢复，超限修改保留已同步书签', async () => {
  const { db, env } = fixture();
  const restored = fixture();
  try {
    const { token } = await pair(env);
    const name = '长'.repeat(200);
    const data = snapshot([{ id: 'link', name, url: 'https://long-name.example', parentId: 'root', index: 0 }]);
    assert.equal((await apply(env, token, data)).status, 200);
    assert.equal(db.prepare('SELECT name FROM sites').get().name, name);
    const backup = await fetchBookmarkExport(env, { includePrivate: true });
    assert.equal(validateBookmarkExportForImport(backup).ok, true);
    const response = await importBookmarks({ env: restored.env, request: new Request('https://nav.example/api/config/import', {
      method: 'POST', headers: { Cookie: 'admin_session=admin', 'Content-Type': 'application/json' },
      body: JSON.stringify(backup),
    }) });
    assert.equal(response.status, 201, await response.text());
    assert.equal(restored.db.prepare('SELECT name FROM sites').get().name, name);
    data.bookmarks[0].name += '长';
    const current = await preview(env, token, data);
    assert.equal(current.skipped[0].reason, '书签名称不能超过 200 个字符');
    assert.equal(current.pendingDeletions.length, 0);
    assert.equal((await apply(env, token, data, [], current)).status, 200);
    assert.equal(db.prepare('SELECT name FROM sites').get().name, name);
  } finally {
    db.close();
    restored.db.close();
  }
});

test('旧预览、正在写入的连接、其他浏览器或文件夹均不能继续写入', async () => {
  const { db, env } = fixture();
  const { token } = await pair(env);
  const data = snapshot();
  const old = await preview(env, token, data);
  await apply(env, token, data, [], old);
  assert.equal((await apply(env, token, data, [], old)).status, 409);
  assert.equal((await call(env, token, { mode: 'preview', snapshot: { ...data, sourceId: 'browser-2' } })).status, 409);
  assert.equal((await call(env, token, { mode: 'preview', snapshot: { ...data, folderId: 'other' } })).status, 400);
  const current = await preview(env, token, data);
  db.exec("UPDATE bookmark_sync_clients SET lock_token = 'another-request', lock_until = unixepoch() + 60");
  assert.equal((await apply(env, token, data, [], current)).status, 409);
  assert.equal(db.prepare('SELECT lock_token FROM bookmark_sync_clients').get().lock_token, 'another-request');
  db.close();
});

test('分批提交可继续对账，重复尝试不增加重复书签', async () => {
  const { db, env } = fixture();
  const { token } = await pair(env);
  const folders = [{ id: 'root', name: '根', index: 0 }];
  for (let i = 0; i < 10; i++) folders.push({ id: `folder-${i}`, parentId: 'root', name: `分类${i}`, index: i });
  const bookmarks = Array.from({ length: 205 }, (_, i) => ({
    id: `site-${i}`, parentId: 'folder-9', name: `站点${i}`, url: `https://site${i}.example`, index: i,
  }));
  const data = snapshot(bookmarks, folders);
  let result = await apply(env, token, data);
  assert.equal(result.body.data.hasMore, true);
  assert.equal(db.prepare('SELECT COUNT(*) AS total FROM sites').get().total, 0);
  for (let pass = 0; result.body.data.hasMore && pass < 10; pass++) result = await apply(env, token, data);
  assert.equal(result.body.data.hasMore, false);
  assert.equal(db.prepare('SELECT COUNT(*) AS total FROM sites').get().total, 205);
  assert.equal(db.prepare('SELECT COUNT(*) AS total FROM category').get().total, 11);
  await apply(env, token, data);
  assert.equal(db.prepare('SELECT COUNT(*) AS total FROM sites').get().total, 205);
  db.close();
});

test('写入中途失败回滚整批，连接不绑定且重试能恢复', async () => {
  const { db, env } = fixture();
  const { token } = await pair(env);
  db.exec("CREATE TRIGGER fail_sync BEFORE INSERT ON sites BEGIN SELECT RAISE(ABORT, 'test failure'); END");
  const originalError = console.error;
  console.error = () => {};
  let failed;
  try { failed = await apply(env, token, snapshot()); } finally { console.error = originalError; }
  assert.equal(failed.status, 500);
  assert.equal(db.prepare('SELECT COUNT(*) AS total FROM category').get().total, 0);
  assert.equal(db.prepare('SELECT source_id FROM bookmark_sync_clients').get().source_id, null);
  assert.equal(db.prepare('SELECT lock_token FROM bookmark_sync_clients').get().lock_token, null);
  db.exec('DROP TRIGGER fail_sync');
  assert.equal((await apply(env, token, snapshot())).status, 200);
  db.close();
});

test('撤销授权后无法同步，已同步内容保留；没有 CSRF 的配对操作被阻止', async () => {
  const { db, env } = fixture();
  const { id, token } = await pair(env);
  await apply(env, token, snapshot());
  const noCsrf = new Request('https://nav.example/api/sync/connections', { method: 'POST', headers: { Cookie: 'admin_session=admin' } });
  assert.equal((await middleware({ request: noCsrf, env, next() { throw new Error('不应绕过 CSRF'); } })).status, 403);
  const request = new Request(`https://nav.example/api/sync/connections?id=${id}`, { method: 'DELETE', headers: { Cookie: 'admin_session=admin' } });
  assert.equal((await revokeConnection({ request, env })).status, 200);
  assert.equal((await call(env, token, { mode: 'preview', snapshot: snapshot() })).status, 401);
  assert.equal(db.prepare('SELECT COUNT(*) AS total FROM sites').get().total, 1);
  db.close();
});

test('未声明 Content-Length 的超大请求仍被拒绝', async () => {
  const { db, env } = fixture();
  const { token } = await pair(env);
  const result = await call(env, token, { mode: 'preview', padding: 'x'.repeat(10 * 1024 * 1024 + 1) });
  assert.equal(result.status, 413);
  assert.equal(db.prepare('SELECT COUNT(*) AS total FROM sites').get().total, 0);
  db.close();
});

test('长网址按字节分批，D1 绑定值保持在 2MB 以内', () => {
  const values = [];
  const db = { prepare() { return { bind(...params) { values.push(params); return this; } }; } };
  const siteActions = Array.from({ length: 200 }, (_, index) => ({
    key: `client:site-${index}`, parentKey: 'client:root', action: 'add', name: '长网址',
    url: `https://example.com/${'x'.repeat(1950)}?i=${index}`, data: 'x'.repeat(2000),
    candidates: Array(4).fill('x'.repeat(2000)),
  }));
  const result = buildBookmarkSyncStatements(db, { categoryActions: [], siteActions, pendingDeletions: [] }, new Set(), 'https://icons.example/');
  assert.equal(result.hasMore, true);
  assert.ok(Buffer.byteLength(values[0][0]) < 2 * 1024 * 1024);
});

