import test from 'node:test';
import assert from 'node:assert/strict';
import { createBootstrapFolders } from '../extension/sync-bootstrap.js';
import { normalizeSyncSnapshot, syncFolderScopeId } from '../functions/lib/bookmark-sync-model.js';
import { INPUT_LIMITS } from '../functions/lib/validators.js';
import { applyTwoWay } from '../extension/sync-engine.js';
import { limitD1Queries, twoWayFixture } from './helpers/sync-chrome-fixture.mjs';
import { call, pair } from './helpers/bookmark-sync-fixture.mjs';

function category(f, name, parent = null) {
  return String(f.db.prepare('INSERT INTO category (catelog, parent_id, is_private) VALUES (?, ?, 0)')
    .run(name, parent).lastInsertRowid);
}

function site(f, name, parent) {
  f.db.prepare('INSERT INTO sites (name, url, catelog_id, is_private) VALUES (?, ?, ?, 0)')
    .run(name, `https://${name}.example`, parent);
}

async function bootstrap(f, ids, destination = 'root') {
  const request = { mode: 'categories', version: 2 };
  ids ??= (await f.request(f.config, request)).categories.map(row => row.id);
  const list = await f.request(f.config, { ...request, categoryIds: ids });
  assert.equal(list.bootstrapValidated, true);
  const roots = await createBootstrapFolders(f.config, destination, ids, list.categories);
  Object.assign(f.config, roots, { folderId: roots.folderIds[0] });
  return roots;
}

test('空浏览器选择站点分类后下载全部子级，同名分类按 ID 关联，范围外内容保留', async t => {
  const f = await twoWayFixture();
  t.after(() => f.db.close());
  const a = category(f, '工作');
  const b = category(f, '工作');
  const child = category(f, '子分类', b);
  const outside = category(f, '不选');
  site(f, 'first', a);
  site(f, 'second', b);
  site(f, 'child', child);
  site(f, 'outside', outside);
  const existing = await f.folder('工作');
  const local = await f.bookmark('原有书签', 'https://local-outside.example', existing.id);
  await bootstrap(f, [b]);
  assert.equal(f.config.folderIds.length, 1);
  assert.notEqual(f.config.folderId, existing.id);
  const before = f.db.prepare('SELECT * FROM sites').all();
  const preview = await f.preview();
  assert.equal(preview.details.filter(item => item.kind === 'bookmark' && item.direction === 'chrome').length, 2);
  assert.deepEqual(f.db.prepare('SELECT * FROM sites').all(), before, '预览不写站点数据');
  await f.sync();
  assert.equal(f.db.prepare('SELECT COUNT(*) AS count FROM category').get().count, 4);
  assert.equal(String(f.db.prepare('SELECT category_id FROM bookmark_sync_folders WHERE sync_key = ?')
    .get(f.db.prepare('SELECT id FROM bookmark_sync_clients').get().id + ':' + f.config.folderId).category_id), b);
  const downloaded = [...f.nodes.values()].filter(node => node.url);
  assert.deepEqual(downloaded.map(node => node.url).sort(), ['https://child.example', 'https://local-outside.example', 'https://second.example']);
  assert.ok(f.nodes.has(existing.id) && f.nodes.has(local.id));
  const again = await f.preview();
  assert.equal(again.added + again.updated + again.pendingDeletions.length, 0);
  const bookmark = downloaded.find(node => node.url === 'https://second.example');
  await chrome.bookmarks.update(bookmark.id, { title: '浏览器修改' });
  await f.sync();
  assert.equal(f.db.prepare("SELECT name FROM sites WHERE url='https://second.example'").get().name, '浏览器修改');
  f.db.prepare('UPDATE category SET catelog = ? WHERE id = ?').run('站点分类改名', b);
  await f.sync();
  assert.equal(f.nodes.get(f.config.folderId).title, '站点分类改名');
});

test('全选在其他书签创建独立根目录，多批关联中断后续传，同名根分类不误合并', async t => {
  const f = await twoWayFixture();
  t.after(() => f.db.close());
  const destination = await f.folder('其他书签', '0');
  for (let i = 0; i < 10; i++) site(f, `all-${i}`, category(f, i < 2 ? '同名' : `分类 ${i}`));
  await bootstrap(f, undefined, destination.id);
  assert.equal(f.config.folderIds.length, 10);
  let interrupted = false;
  await assert.rejects(applyTwoWay(f.config, f.read, async (config, body) => {
    const result = await f.request(config, body);
    if (body.mode === 'apply' && result.hasMore && !interrupted) {
      interrupted = true;
      throw new Error('提交后断网');
    }
    return result;
  }, async () => true), /提交后断网/);
  assert.match(f.db.prepare('SELECT folder_id FROM bookmark_sync_clients').get().folder_id, /^pending:/);
  const scope = syncFolderScopeId(normalizeSyncSnapshot(await f.read()));
  delete f.config.projectRoots;
  await f.sync();
  assert.equal(f.db.prepare('SELECT folder_id FROM bookmark_sync_clients').get().folder_id, scope);
  assert.equal(f.db.prepare('SELECT COUNT(*) AS count FROM category').get().count, 10);
  assert.equal([...f.nodes.values()].filter(node => node.url).length, 10);
  assert.equal(f.nodes.get(destination.id).children.length, 10);
  assert.equal(f.db.prepare('SELECT COUNT(DISTINCT category_id) AS count FROM bookmark_sync_folders').get().count, 10);
  assert.equal((await f.preview()).added + (await f.preview()).updated, 0);
});

test('多分类初始化每个同步请求保持在 D1 免费版 50 次查询内', async t => {
  const f = await twoWayFixture();
  t.after(() => f.db.close());
  for (let i = 0; i < 10; i++) site(f, `query-limit-${i}`, category(f, `分类 ${i}`));
  await bootstrap(f);
  const queries = limitD1Queries(f.env.NAV_DB);
  await applyTwoWay(f.config, f.read, async (config, body) => {
    queries.reset();
    const result = await f.request(config, body);
    assert.ok(queries.count <= 50);
    return result;
  }, async () => true);
  assert.equal([...f.nodes.values()].filter(node => node.url).length, 10);
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM bookmark_sync_sites').get().n, 10);
});

test('初始化中断后只复用已记录的文件夹，不认领后来创建的同名目录', async t => {
  const f = await twoWayFixture();
  t.after(() => f.db.close());
  const a = category(f, '同名');
  const b = category(f, '同名');
  const list = (await f.request(f.config, { mode: 'categories', version: 2 })).categories;
  const create = chrome.bookmarks.create;
  let count = 0;
  const mock = t.mock.method(chrome.bookmarks, 'create', async values => {
    if (++count === 2) throw new Error('创建中断');
    return create(values);
  });
  await assert.rejects(createBootstrapFolders(f.config, 'root', [a, b], list), /创建中断/);
  assert.equal(f.nodes.get('root').children.length, 1);
  const recorded = f.storage.bootstrap.roots[a];
  assert.ok(recorded);
  mock.mock.restore();
  const unrelated = await f.folder('同名');
  const privateBookmark = await f.bookmark('仅本地保留', 'https://private.example/', unrelated.id);
  const resumed = await createBootstrapFolders(f.config, 'root', [b, a], list.toReversed());
  assert.equal(f.nodes.get('root').children.length, 3);
  assert.equal(resumed.projectRoots[recorded], a);
  assert.ok(!resumed.folderIds.includes(unrelated.id));
  assert.equal(Object.keys(resumed.projectRoots).length, 2);
  assert.deepEqual(await createBootstrapFolders(f.config, 'root', [a, b], list), resumed);
  Object.assign(f.config, resumed, { folderId: resumed.folderIds[0] });
  assert.ok(!(await f.read()).bookmarks.some(bookmark => bookmark.id === privateBookmark.id));
  for (const ids of [[], [a, a], ['999']]) {
    await assert.rejects(createBootstrapFolders(f.config, 'root', ids, list), /至少选择一个有效/);
  }
  f.nodes.get('root').unmodifiable = 'managed';
  await assert.rejects(createBootstrapFolders(f.config, 'root', [a], list), /受浏览器管理/);
});

test('分类列表只接受未绑定授权；仅原浏览器和原文件夹可以恢复分类关联', async t => {
  const f = await twoWayFixture();
  t.after(() => f.db.close());
  const a = category(f, '选择');
  const b = category(f, '其他');
  const child = category(f, '子级', b);
  const body = { mode: 'categories', version: 2 };
  assert.equal((await call(f.env, 'iori_' + '0'.repeat(64), body)).status, 401);
  assert.equal((await f.request(f.config, body)).categories.length, 2);
  for (const categoryIds of [[], [a, a], [Number(a)], [`0${a}`]]) {
    assert.equal((await call(f.env, f.config.token, { ...body, categoryIds })).status, 400);
  }
  assert.equal((await call(f.env, f.config.token, { ...body, categoryIds: [child] })).status, 409);
  await bootstrap(f, [a]);
  const snapshot = await f.read();
  for (const roots of [{}, { [snapshot.folderId]: '0' }, { other: a }, { [snapshot.folderId]: 1 }]) {
    assert.throws(() => normalizeSyncSnapshot({ ...snapshot, projectRoots: roots }), /关联无效/);
  }
  const nested = await call(f.env, f.config.token, { mode: 'project', version: 2,
    snapshot: { ...snapshot, projectRoots: { [snapshot.folderId]: child } } });
  assert.equal(nested.status, 409);
  await f.sync();
  assert.equal((await call(f.env, f.config.token, body)).status, 409);
  assert.equal((await call(f.env, f.config.token, { ...body, categoryIds: [a] })).status, 409);
  const request = { mode: 'project', version: 2 };
  const bound = await call(f.env, f.config.token, { ...request, snapshot });
  const restored = { ...snapshot, projectRoots: undefined };
  assert.deepEqual(await call(f.env, f.config.token, { ...request, snapshot: restored }), bound);
  for (const changed of [
    { ...snapshot, projectRoots: { [snapshot.folderId]: b } },
    { ...restored, sourceId: 'other-browser' },
    { ...restored, folderId: 'other-folder', folders: [{ ...snapshot.folders[0], id: 'other-folder' }] },
  ]) {
    assert.equal((await call(f.env, f.config.token, { ...request, snapshot: changed })).status, 409);
  }
  f.db.prepare('DELETE FROM category WHERE id = ?').run(a);
  await assert.rejects(f.sync(), /同步根分类已删除/);
  assert.ok(f.nodes.has(snapshot.folderId));
});

async function bootstrapMessages(t, f, moduleId) {
  const listeners = {};
  const event = name => ({ addListener(listener) { listeners[name] = listener; } });
  chrome.runtime = { id: 'bootstrap-test', onInstalled: event('installed'), onStartup: event('startup'), onMessage: event('message') };
  chrome.alarms = { onAlarm: event('alarm'), async create() {} };
  chrome.action = { onClicked: event('clicked'), async setBadgeText() {}, async setBadgeBackgroundColor() {} };
  chrome.permissions = { async contains() { return true; } };
  for (const name of ['onCreated', 'onChanged', 'onMoved', 'onRemoved', 'onChildrenReordered', 'onImportEnded']) chrome.bookmarks[name] = event(name);
  t.mock.method(globalThis, 'fetch', async (_, options) => {
    const result = await call(f.env, options.headers.Authorization.slice(7), JSON.parse(options.body));
    return Response.json(result.body, { status: result.status });
  });
  await import(`../extension/background.js?${moduleId}`);
  return (action, values = {}) => new Promise(resolve => listeners.message({ ...f.config, action, ...values }, { id: chrome.runtime.id }, resolve));
}

test('初始化在创建浏览器文件夹前校验整个站点范围，超限后可直接缩小选择', async t => {
  for (const limit of ['分类', '书签', '体积', '网址编码']) await t.test(limit, async t => {
    const f = await twoWayFixture();
    t.after(() => f.db.close());
    const a = category(f, '大分类');
    const b = category(f, '小分类', 0);
    const child = category(f, '子级', a);
    if (limit === '分类') {
      for (let i = 0; i < INPUT_LIMITS.importCategories - 2; i++) category(f, `子分类 ${i}`, child);
    } else if (limit === '书签') {
      for (let i = 0; i <= INPUT_LIMITS.importSites; i++) site(f, `site-${i}`, child);
    } else {
      const add = f.db.prepare('INSERT INTO sites (name, url, catelog_id) VALUES (?, ?, ?)');
      const path = limit === '网址编码' ? '界'.repeat(210) : 'x'.repeat(1800);
      for (const parent of [child, b]) {
        for (let i = 0; i < 1400; i++) add.run('书签 "标题"', `https://nav.example/${parent}/${i}/${path}`, parent);
      }
    }
    const send = await bootstrapMessages(t, f, `bootstrap-size-${limit}`);
    const existing = await f.folder('保留原有文件夹');
    assert.equal((await send('save')).ok, true);
    const config = structuredClone(f.storage.config);
    const listed = await send('categories');
    assert.deepEqual(listed.data.categories.map(row => row.id), [a, b]);
    const selection = { destinationId: 'root', categoryIds: [a, b] };
    const rejected = await send('bootstrap', selection);
    assert.equal(rejected.ok, false);
    const message = ['分类', '书签'].includes(limit) ? new RegExp(`导入${limit}数量不能超过`) : /超过 10 MB，请减少所选站点分类/;
    assert.match(rejected.message, message);
    assert.deepEqual(f.nodes.get('root').children, [existing.id]);
    assert.deepEqual(f.storage.config, config);
    assert.equal(f.storage.bootstrap, undefined);

    assert.equal((await send('bootstrap', { ...selection, categoryIds: [b] })).ok, true);
    assert.deepEqual(Object.values(f.storage.config.projectRoots), [b]);
    assert.equal((await send('preview')).ok, true);
  });
});

test('初始化后站点数据增长到超限，确认时不写入浏览器，缩小数据量后可以重试', async t => {
  const f = await twoWayFixture();
  t.after(() => f.db.close());
  const ids = [category(f, '工作'), category(f, '生活')];
  const add = f.db.prepare('INSERT INTO sites (name, url, catelog_id, sort_order) VALUES (?, ?, ?, ?)');
  const path = 'x'.repeat(1930);
  function seed(from, to) {
    for (const id of ids) for (let i = from; i < to; i++) add.run(`书签 ${i}`, `https://nav.example/${id}/${i}/${path}`, id, i);
  }
  seed(0, 1150);
  await bootstrap(f, ids);
  const operations = [...f.operations];
  seed(1150, 1400);
  const preview = await f.preview();
  assert.equal(preview.added, 2800);

  await assert.rejects(f.sync({ digest: preview.chromeDigest, projectDigest: preview.projectDigest }), /预计超过 10 MB/);
  assert.deepEqual(f.operations, operations);
  assert.equal(f.storage.twoWayState, undefined);
  assert.equal(f.db.prepare('SELECT source_id FROM bookmark_sync_clients').get().source_id, null);

  f.db.prepare('DELETE FROM sites WHERE sort_order > 0').run();
  await f.sync();
  assert.equal((await f.read()).bookmarks.length, 2);
});

test('后台初始化、保存选项和重载保留分类关联，已绑定授权不会创建本地文件夹', async t => {
  const f = await twoWayFixture();
  t.after(() => f.db.close());
  const a = category(f, '工作');
  const send = await bootstrapMessages(t, f, 'bootstrap-test');
  assert.equal((await send('bootstrap', { destinationId: 'root', categoryIds: [a] })).ok, true);
  assert.equal(f.storage.config.active, false);
  const projectRoots = structuredClone(f.storage.config.projectRoots);
  assert.equal((await send('save', { ...f.storage.config, newBookmarksPrivate: false })).ok, true);
  assert.deepEqual(f.storage.config.projectRoots, projectRoots);
  Object.assign(f.config, f.storage.config);
  assert.equal((await send('apply')).ok, true);
  assert.equal(f.storage.config.active, true);
  assert.equal((await send('save', { ...f.storage.config })).ok, true);
  assert.deepEqual(f.storage.config.projectRoots, projectRoots);
  assert.equal(f.storage.config.active, true);
  const before = f.nodes.size;
  assert.equal((await send('bootstrap', { destinationId: 'root', categoryIds: [a] })).ok, false);
  assert.equal(f.nodes.size, before);
});

test('旧连接保留新连接中断的初始化进度，且不上传重叠范围内的初始化目录', async t => {
  for (const overlaps of [false, true]) {
    await t.test(overlaps ? '范围重叠' : '范围不重叠', async t => {
      const f = await twoWayFixture();
      t.after(() => f.db.close());
      const categoryIds = [category(f, '工作'), category(f, '生活')];
      const destination = await f.folder('新连接目录', overlaps ? 'root' : '0');
      const send = await bootstrapMessages(t, f, `bootstrap-resume-with-active-connection-${overlaps}`);
      assert.equal((await send('save')).ok, true);
      assert.equal((await send('apply')).ok, true);

      const before = f.db.prepare('SELECT COUNT(*) AS n FROM category').get().n;
      const { token } = await pair(f.env);
      const options = { token, destinationId: destination.id, categoryIds };
      const create = chrome.bookmarks.create;
      let attempts = 0;
      const mock = t.mock.method(chrome.bookmarks, 'create', async values => {
        if (++attempts >= 2) throw new Error('创建中断');
        return create(values);
      });
      const interrupted = await send('bootstrap', options);
      assert.equal(interrupted.ok, false);
      assert.match(interrupted.message, /创建中断/);
      const [firstFolder] = f.nodes.get(destination.id).children;
      assert.ok(firstFolder);
      const changed = await send('bootstrap', { ...options, categoryIds: [categoryIds[1]] });
      assert.equal(changed.ok, false);
      assert.equal(f.storage.config.token, f.config.token);
      for (const action of ['preview', 'apply']) {
        const result = await send(action);
        assert.equal(result.ok, !overlaps);
        if (overlaps) assert.match(result.message, /请先完成新连接初始化/);
      }
      assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM category').get().n, before);
      assert.equal(f.storage.bootstrap.roots[categoryIds[0]], firstFolder);
      assert.match(changed.message, /上一次初始化/);
      assert.equal(attempts, 2, '不能覆盖未清理的进度后再尝试创建目录');
      mock.mock.restore();

      assert.equal((await send('bootstrap', options)).ok, true);
      assert.equal(f.nodes.get(destination.id).children.length, 2);
      assert.equal(f.storage.config.projectRoots[firstFolder], categoryIds[0]);
      assert.equal((await send('preview')).ok, true);
      assert.equal((await send('apply')).ok, true);
      assert.equal(f.storage.bootstrap, undefined, '新连接同步成功后清理自己的初始化记录');
    });
  }
});

test('移动未完成的初始化目录不会丢失记录；移除目录后可更改选择重试', async t => {
  const f = await twoWayFixture();
  t.after(() => f.db.close());
  const a = category(f, '工作');
  const b = category(f, '生活');
  const destination = await f.folder('下载位置');
  const list = (await f.request(f.config, { mode: 'categories', version: 2 })).categories;
  await createBootstrapFolders(f.config, destination.id, [a], list);
  const originalId = f.storage.bootstrap.roots[a];
  await chrome.bookmarks.move(originalId, { parentId: 'root' });
  await assert.rejects(createBootstrapFolders(f.config, destination.id, [a], list), /上一次初始化/);
  assert.equal(f.storage.bootstrap.roots[a], originalId);

  await chrome.bookmarks.remove(originalId);
  const result = await createBootstrapFolders(f.config, destination.id, [b], list);
  assert.deepEqual(Object.values(result.projectRoots), [b]);
  assert.equal(f.nodes.get(destination.id).children.length, 1);
});

test('按 ID 初始化的连接断开后可用原授权码和原文件夹重新启用', async t => {
  const f = await twoWayFixture();
  t.after(() => f.db.close());
  const categoryIds = [category(f, '同名'), category(f, '同名')];
  for (const [i, id] of categoryIds.entries()) site(f, `reconnect-${i}`, id);
  const send = await bootstrapMessages(t, f, 'bootstrap-reconnect');
  assert.equal((await send('bootstrap', { destinationId: 'root', categoryIds })).ok, true);
  assert.equal((await send('apply')).ok, true);
  const { folderIds, projectRoots } = f.storage.config;
  assert.equal((await send('disconnect')).ok, true);
  assert.equal(f.storage.config, undefined);
  assert.equal((await send('save', { folderIds })).ok, true);
  assert.equal((await send('preview')).ok, true);
  const bookmark = await f.bookmark('重连后上传', 'https://reconnected.example', folderIds[1]);
  assert.equal((await send('apply')).ok, true);
  assert.equal(f.db.prepare('SELECT catelog_id FROM sites WHERE name = ?').get(bookmark.title).catelog_id,
    Number(projectRoots[folderIds[1]]));
  assert.equal(f.nodes.get('root').children.length, 2);
  assert.equal(f.db.prepare('SELECT COUNT(*) AS count FROM category').get().count, 2);
});

test('初始化期间断开不写回连接、保留保护记录，重试不创建副本', async t => {
  for (const phase of ['create', 'create-failed', 'save']) {
    await t.test(phase, async t => {
      const f = await twoWayFixture();
      t.after(() => f.db.close());
      const categoryIds = [category(f, '工作'), category(f, '生活')];
      const send = await bootstrapMessages(t, f, `bootstrap-disconnect-${phase}`);
      assert.equal((await send('save')).ok, true);
      assert.equal((await send('apply')).ok, true);
      const { token } = await pair(f.env);
      const started = Promise.withResolvers();
      const resume = Promise.withResolvers();
      const create = chrome.bookmarks.create;
      const get = chrome.storage.local.get;
      const pause = phase !== 'save'
        ? t.mock.method(chrome.bookmarks, 'create', async values => {
          started.resolve();
          await resume.promise;
          if (phase === 'create-failed') throw new Error('未创建文件夹');
          return create(values);
        })
        : t.mock.method(chrome.storage.local, 'get', async keys => {
          if (keys === 'sourceId') {
            started.resolve();
            await resume.promise;
          }
          return get(keys);
        });
      const options = { token, destinationId: 'root', categoryIds };
      const initializing = send('bootstrap', options);
      await started.promise;
      const disconnected = await send('disconnect');
      resume.resolve();
      assert.equal(disconnected.ok, true);
      const result = await initializing;
      assert.equal(result.ok, false);
      assert.match(result.message, /连接已断开/);
      pause.mock.restore();
      const created = [...f.nodes.get('root').children];
      assert.equal(created.length, phase === 'create-failed' ? 0 : phase === 'create' ? 1 : 2);
      if (phase === 'create-failed') assert.equal(f.storage.bootstrap.pendingFolderIds, undefined);
      assert.deepEqual(Object.values(f.storage.bootstrap.roots), created);
      assert.equal(f.storage.bootstrap.token, undefined);
      assert.equal(f.storage.config, undefined);

      assert.equal((await send('save')).ok, true);
      const preview = await send('preview');
      if (created.length) assert.match(preview.message, /请先完成新连接初始化/);
      else assert.equal(preview.ok, true);
      // 两个文件夹均已建好时，手动保存原授权和原范围也须恢复按 ID 关联。
      if (phase === 'save') {
        assert.equal((await send('save', { token, folderIds: created })).ok, true);
        assert.equal(f.storage.config.projectRoots[created[0]], categoryIds[0]);
      } else {
        assert.equal((await send('bootstrap', options)).ok, true);
      }
      assert.equal(f.nodes.get('root').children.length, 2);
      assert.ok(created.every(id => f.nodes.get('root').children.includes(id)));
      assert.equal((await send('apply')).ok, true);
      assert.equal(f.storage.bootstrap, undefined);
    });
  }
});
