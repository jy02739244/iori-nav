import test from 'node:test';
import assert from 'node:assert/strict';
import { twoWayFixture } from './helpers/sync-chrome-fixture.mjs';
import { call, pair } from './helpers/bookmark-sync-fixture.mjs';
import { extensionRelease } from './helpers/extension-release-fixture.mjs';
import { markHomeCacheDirty, GRAPH_CACHE_GENERATION_KEY } from '../functions/_middleware.js';
import { SCHEMA_VERSION } from '../functions/constants.js';
import { onRequestPut as editSite } from '../functions/api/config/[id].js';
import { onRequestDelete as rejectPending } from '../functions/api/pending/[id].js';

let moduleId = 0;

async function backgroundFixture(t) {
  const f = await twoWayFixture();
  t.after(() => f.db.close());
  f.kv.set(`schema_migrated_${SCHEMA_VERSION}`, 'true');
  f.storage.sourceId = f.config.sourceId;
  const listeners = {};
  const alarms = [];
  const calls = [];
  const sqlCalls = [];
  const kvCalls = [];
  const event = name => ({ addListener(listener) { listeners[name] = listener; } });
  chrome.runtime = { id: 'poll-test', onInstalled: event('installed'), onStartup: event('startup'), onMessage: event('message'),
    getManifest() { return { version: '2.0.13' }; } };
  chrome.alarms = { onAlarm: event('alarm'), async create(name, values) { alarms.push({ name, ...values }); } };
  chrome.action = { onClicked: event('clicked'), async setBadgeText() {}, async setBadgeBackgroundColor() {} };
  chrome.permissions = { async contains() { return true; } };
  for (const name of ['onCreated', 'onChanged', 'onMoved', 'onRemoved', 'onChildrenReordered', 'onImportEnded']) chrome.bookmarks[name] = event(name);
  const prepare = f.env.NAV_DB.prepare;
  f.env.NAV_DB.prepare = sql => {
    const statement = prepare(sql);
    for (const method of ['first', 'all', 'run']) {
      const original = statement[method];
      statement[method] = async () => { sqlCalls.push(sql); return original(); };
    }
    return statement;
  };
  for (const method of ['get', 'put', 'delete']) {
    const original = f.env.NAV_AUTH[method];
    f.env.NAV_AUTH[method] = async (...args) => { kvCalls.push({ method, key: args[0] }); return original(...args); };
  }
  let afterRequest;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (!url.endsWith('/api/sync/bookmarks')) return Response.json(extensionRelease('2.0.13'));
    const body = JSON.parse(options.body);
    calls.push(body.mode);
    const result = await call(f.env, options.headers.Authorization.slice(7), body);
    await afterRequest?.(body, result);
    return Response.json(result.body, { status: result.status });
  });
  await import(`../extension/background.js?poll-${moduleId++}`);
  const send = (action, values = {}) => new Promise(resolve => listeners.message({ action, ...values }, { id: chrome.runtime.id }, resolve));
  const wait = async () => {
    const deadline = performance.now() + 5000;
    while (performance.now() < deadline) {
      await new Promise(resolve => setImmediate(resolve));
      if (!(await send('state')).data.running) return;
    }
    throw new Error('后台未完成');
  };
  const poll = async (scheduledTime = Date.now()) => {
    const name = 'iori-sync-periodic';
    const { periodInMinutes } = alarms.findLast(alarm => alarm.name === name);
    listeners.alarm({ name, scheduledTime, periodInMinutes });
    await wait();
  };
  const reset = () => { calls.length = 0; sqlCalls.length = 0; kvCalls.length = 0; };
  assert.equal((await send('save', { ...f.config })).ok, true);
  return { ...f, listeners, alarms, calls, sqlCalls, kvCalls, send, wait, poll, reset,
    setAfterRequest(hook) { afterRequest = hook; } };
}

function assertVersionOnly(f) {
  assert.deepEqual(f.calls, ['version']);
  assert.equal(f.sqlCalls.length, 2, '空轮询仅执行授权查询和版本查询');
  assert.ok(f.sqlCalls.every(sql => /^SELECT (\* FROM bookmark_sync_clients|value FROM settings)/.test(sql.trim())));
  assert.equal(f.kvCalls.length, 0, '热实例空轮询不使用 KV');
}

test('空轮询只查版本、不写 D1/KV，启动和重载保持检查点，手动同步仍完整检查', async t => {
  const f = await backgroundFixture(t);
  await f.bookmark();
  assert.equal((await f.send('apply')).ok, true);
  assert.ok(f.storage.syncCheckpoint?.projectVersion);
  const before = structuredClone(f.storage.twoWayState);
  const revision = f.db.prepare('SELECT revision FROM bookmark_sync_clients').get().revision;
  f.reset();
  await f.poll();
  assertVersionOnly(f);
  assert.equal(f.db.prepare('SELECT revision FROM bookmark_sync_clients').get().revision, revision);
  assert.deepEqual(f.storage.twoWayState, before);
  f.reset();
  f.listeners.startup();
  await f.wait();
  assertVersionOnly(f);
  assert.ok(f.alarms.some(alarm => alarm.name === 'iori-sync-periodic' && alarm.periodInMinutes === 5));
  await import(`../extension/background.js?poll-reload-${moduleId++}`);
  f.reset();
  f.listeners.startup();
  await f.wait();
  assertVersionOnly(f);
  assert.deepEqual(f.storage.twoWayState, before);
  f.reset();
  assert.equal((await f.send('apply')).ok, true);
  assert.deepEqual(f.calls, ['project', 'preview']);
  assert.equal(f.storage.config.active, true);
});

test('保存检查间隔立即更新闹钟，不重置连接；启动沿用设置，60 分钟档不跳过完整核对', async t => {
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const f = await backgroundFixture(t);
  assert.equal((await f.send('apply')).ok, true);
  const checkpoint = structuredClone(f.storage.syncCheckpoint);
  const baseline = structuredClone(f.storage.twoWayState);
  const periodic = () => f.alarms.filter(alarm => alarm.name === 'iori-sync-periodic');
  const saveInterval = async pollIntervalMinutes => {
    assert.equal((await f.send('save', { ...f.config, pollIntervalMinutes })).ok, true);
  };
  assert.equal(f.storage.config.pollIntervalMinutes, 5);
  f.reset();
  for (const interval of [10, 30, 60]) {
    await saveInterval(interval);
    assert.equal(f.storage.config.pollIntervalMinutes, interval);
    assert.equal(periodic().at(-1).periodInMinutes, interval);
  }
  const scheduled = periodic().length;
  await saveInterval(undefined);
  assert.equal(f.storage.config.pollIntervalMinutes, 60);
  assert.equal(periodic().length, scheduled, '未改间隔不重置闹钟');
  assert.equal(f.storage.config.active, true);
  assert.deepEqual(f.storage.syncCheckpoint, checkpoint);
  assert.deepEqual(f.storage.twoWayState, baseline);
  assert.deepEqual(f.calls, []);

  f.listeners.startup();
  await f.wait();
  assert.equal(periodic().length, scheduled + 1);
  assert.equal(periodic().at(-1).periodInMinutes, 60);
  assertVersionOnly(f);

  now += 60 * 60 * 1000 - 1;
  f.reset();
  await f.poll();
  assert.deepEqual(f.calls, ['project', 'preview']);
  await saveInterval(15);
  assert.equal(f.storage.config.pollIntervalMinutes, 5);
  assert.equal(periodic().at(-1).periodInMinutes, 5);
});

test('延长轮询间隔和重启都不推迟完整核对期限', async t => {
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const f = await backgroundFixture(t);
  const bookmark = await f.bookmark();
  assert.equal((await f.send('apply')).ok, true);
  const checkedAt = f.storage.syncCheckpoint.fullCheckedAt;
  const deadline = checkedAt + 60 * 60_000;
  f.db.prepare('UPDATE sites SET name=?').run('直接 SQL 修改');

  now = checkedAt + 49 * 60_000;
  f.reset();
  assert.equal((await f.send('save', { ...f.storage.config, pollIntervalMinutes: 60 })).ok, true);
  const periodic = () => f.alarms.findLast(alarm => alarm.name === 'iori-sync-periodic');
  assert.deepEqual(periodic(), { name: 'iori-sync-periodic', periodInMinutes: 60, when: deadline });
  assert.deepEqual(f.calls, []);

  now = checkedAt + 50 * 60_000;
  f.listeners.startup();
  await f.wait();
  assertVersionOnly(f);
  assert.equal(periodic().when, deadline);

  f.reset();
  now = periodic().when;
  await f.poll(now);
  assert.equal(f.calls[0], 'project');
  assert.equal(f.nodes.get(bookmark.id).title, '直接 SQL 修改');
});

test('保存连接时到点的定时轮询在释放锁后只补跑一次', async t => {
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const f = await backgroundFixture(t);
  const settings = { ...f.config, pollIntervalMinutes: 60 };
  assert.equal((await f.send('save', settings)).ok, true);
  assert.equal((await f.send('apply')).ok, true);
  now += 60 * 60_000 - 1;
  f.reset();
  const entered = Promise.withResolvers();
  const permission = Promise.withResolvers();
  t.mock.method(chrome.permissions, 'contains', async () => { entered.resolve(); return permission.promise; });
  const save = f.send('save', settings);
  await entered.promise;
  assert.match((await f.send('apply')).message, /同步正在进行/);
  const alarm = { name: 'iori-sync-periodic', scheduledTime: now, periodInMinutes: 60 };
  f.listeners.alarm(alarm);
  f.listeners.alarm(alarm);
  f.listeners.alarm({ name: 'iori-sync-retry', scheduledTime: now });
  assert.deepEqual(f.calls, []);
  permission.resolve(true);
  assert.equal((await save).ok, true);
  await f.wait();
  assert.deepEqual(f.calls, ['project', 'preview']);
  assert.equal(f.storage.config.pollIntervalMinutes, 60);
});

test('30 分钟档以闹钟计划时间核对，慢请求不会让完整核对延后一轮', async t => {
  const start = Date.now();
  let now = start + 25;
  t.mock.method(Date, 'now', () => now);
  const f = await backgroundFixture(t);
  assert.equal((await f.send('save', { ...f.config, pollIntervalMinutes: 30 })).ok, true);
  assert.equal((await f.send('apply')).ok, true);
  const halfHour = 30 * 60_000;
  f.setAfterRequest(body => { if (body.mode === 'preview') now += 25; });
  for (let tick = 1; tick <= 4; tick++) {
    now = start + tick * halfHour;
    f.reset();
    await f.poll();
    if (tick % 2 === 1) assertVersionOnly(f);
    else {
      assert.deepEqual(f.calls, ['project', 'preview']);
      assert.equal(f.storage.syncCheckpoint.fullCheckedAt, start + tick * halfHour);
    }
  }
  // 睡眠期间积压的闹钟不能把核对时间记成几个小时前。
  now += halfHour * 8;
  const wokeAt = now;
  f.reset();
  await f.poll(start + 5 * halfHour);
  assert.deepEqual(f.calls, ['project', 'preview']);
  assert.equal(f.storage.syncCheckpoint.fullCheckedAt, wokeAt);
});

test('站点版本变化才下载修改，同步产生的版本变化被最终检查点记录', async t => {
  const f = await backgroundFixture(t);
  assert.equal((await f.send('apply')).ok, true);
  const categoryId = f.storage.twoWayState.links.folders.root;
  f.db.prepare('INSERT INTO sites (name,url,catelog_id,is_private) VALUES (?,?,?,1)').run('站点新增', 'https://poll-download.example', categoryId);
  await markHomeCacheDirty(f.env, 'all');
  f.reset();
  await f.poll();
  assert.equal(f.calls[0], 'version');
  assert.ok(f.calls.includes('apply'));
  assert.ok([...f.nodes.values()].some(node => node.title === '站点新增'));
  assert.equal(f.storage.syncCheckpoint.projectVersion,
    f.db.prepare('SELECT value FROM settings WHERE key=?').get(GRAPH_CACHE_GENERATION_KEY).value);
  f.reset();
  await f.poll();
  assertVersionOnly(f);
});

test('后台修改成功但版本写入失败时，每小时实际核对仍下载修改，轻量轮询不推迟核对', async t => {
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const f = await backgroundFixture(t);
  const bookmark = await f.bookmark();
  assert.equal((await f.send('apply')).ok, true);
  const checkpoint = structuredClone(f.storage.syncCheckpoint);
  const site = f.db.prepare('SELECT * FROM sites').get();
  const prepare = f.env.NAV_DB.prepare;
  t.mock.method(console, 'warn', () => {});
  const failure = t.mock.method(f.env.NAV_DB, 'prepare', sql => {
    if (sql.includes('INSERT OR REPLACE INTO settings (key, value)')) throw new Error('版本写入失败');
    return prepare(sql);
  });
  const request = new Request(`https://nav.example/api/config/${site.id}`, { method: 'PUT',
    headers: { Cookie: 'admin_session=admin', 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...site, name: '后台成功改名' }) });
  assert.equal((await editSite({ request, env: f.env, params: { id: String(site.id) } })).status, 200);
  failure.mock.restore();
  assert.equal(f.db.prepare('SELECT value FROM settings WHERE key=?').get(GRAPH_CACHE_GENERATION_KEY).value,
    checkpoint.projectVersion);
  for (let i = 0; i < 11; i++) {
    now += 5 * 60 * 1000;
    f.reset();
    await f.poll();
    assertVersionOnly(f);
    assert.deepEqual(f.storage.syncCheckpoint, checkpoint);
    assert.equal(f.nodes.get(bookmark.id).title, '初始书签');
  }
  now += 5 * 60 * 1000;
  f.reset();
  await f.poll();
  assert.equal(f.calls[0], 'project');
  assert.equal(f.nodes.get(bookmark.id).title, '后台成功改名');
  assert.equal(f.storage.syncCheckpoint.fullCheckedAt, now);
  f.reset();
  now += 5 * 60 * 1000;
  await f.poll();
  assertVersionOnly(f);
});

test('旧检查点、无效时间或时钟回退时实际核对，无改动时仍不写 D1/KV', async t => {
  const now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const f = await backgroundFixture(t);
  assert.equal((await f.send('apply')).ok, true);
  const revision = f.db.prepare('SELECT revision FROM bookmark_sync_clients').get().revision;
  for (const fullCheckedAt of [undefined, NaN, '旧格式', now + 1000]) {
    f.storage.syncCheckpoint.fullCheckedAt = fullCheckedAt;
    f.reset();
    await f.poll();
    assert.deepEqual(f.calls, ['project', 'preview']);
    assert.ok(f.sqlCalls.every(sql => sql.trim().startsWith('SELECT')));
    assert.deepEqual(f.kvCalls, []);
    assert.equal(f.storage.syncCheckpoint.fullCheckedAt, now);
    assert.equal(f.db.prepare('SELECT revision FROM bookmark_sync_clients').get().revision, revision);
    f.reset();
    await f.poll();
    assertVersionOnly(f);
  }
});

test('本机修改仍在防抖后上传，范围外变化不触发整站同步，保留持久闹钟兜底', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = await backgroundFixture(t);
  assert.equal((await f.send('apply')).ok, true);
  f.reset();
  await f.bookmark('本机新增', 'https://poll-upload.example');
  f.listeners.onCreated();
  await new Promise(resolve => setImmediate(resolve));
  t.mock.timers.tick(1000);
  await f.wait();
  assert.ok(f.calls.includes('apply'));
  assert.equal(f.calls.includes('version'), false, '本机已变化直接同步');
  assert.ok(f.db.prepare("SELECT id FROM sites WHERE url='https://poll-upload.example'").get());
  assert.ok(f.alarms.some(alarm => alarm.name === 'iori-sync-retry' && alarm.delayInMinutes === 1));
  const outside = await f.folder('范围外', '0');
  await f.bookmark('不上传', 'https://poll-outside.example', outside.id);
  f.reset();
  f.listeners.onCreated();
  await new Promise(resolve => setImmediate(resolve));
  t.mock.timers.tick(1000);
  await f.wait();
  assertVersionOnly(f);
  assert.equal(f.db.prepare("SELECT id FROM sites WHERE url='https://poll-outside.example'").get(), undefined);
});

test('版本请求等待期间本机又修改时，本轮继续上传，不能把变化当成空轮询', async t => {
  const f = await backgroundFixture(t);
  assert.equal((await f.send('apply')).ok, true);
  f.setAfterRequest(async body => {
    if (body.mode === 'version') {
      f.setAfterRequest(null);
      await f.bookmark('等待期间新增', 'https://poll-during-check.example');
    }
  });
  f.reset();
  await f.poll();
  assert.equal(f.calls[0], 'version');
  assert.ok(f.calls.includes('apply'));
  assert.ok(f.db.prepare("SELECT id FROM sites WHERE url='https://poll-during-check.example'").get());
});

test('最后一次预览后站点再修改，不认领尚未读取的版本，下次检查仍下载', async t => {
  const f = await backgroundFixture(t);
  const bookmark = await f.bookmark();
  assert.equal((await f.send('apply')).ok, true);
  const categoryId = f.storage.twoWayState.links.folders.root;
  let previews = 0;
  f.setAfterRequest(async body => {
    if (body.mode === 'preview' && ++previews === 2) {
      f.setAfterRequest(null);
      f.db.prepare('INSERT INTO sites (name,url,catelog_id,is_private) VALUES (?,?,?,1)').run('同步尾部新增', 'https://poll-after-preview.example', categoryId);
      await markHomeCacheDirty(f.env, 'all');
    }
  });
  await chrome.bookmarks.update(bookmark.id, { title: '本轮上传改名' });
  assert.equal((await f.send('apply')).ok, true);
  assert.notEqual(f.storage.syncCheckpoint.projectVersion,
    f.db.prepare('SELECT value FROM settings WHERE key=?').get(GRAPH_CACHE_GENERATION_KEY).value);
  f.reset();
  await f.poll();
  assert.ok([...f.nodes.values()].some(node => node.title === '同步尾部新增'));
  assert.ok(f.calls.includes('apply'));
});

test('自动同步不上传范围内的新连接初始化目录', async t => {
  const f = await backgroundFixture(t);
  assert.equal((await f.send('apply')).ok, true);
  const folder = await f.folder('初始化目录');
  f.storage.bootstrap = { connectionId: 'other', destinationId: 'root',
    categoryIds: ['100', '101'], roots: { '100': folder.id } };

  f.reset();
  await f.poll();
  assert.deepEqual(f.calls, []);
  assert.match(f.storage.status.message, /请先完成新连接初始化/);
  assert.equal(f.storage.config.active, true);
  assert.equal(f.storage.bootstrap.roots['100'], folder.id);
});

test('创建初始化文件夹后保存进度失败，旧连接不上传遗留目录，移除后可重试', async t => {
  const f = await backgroundFixture(t);
  const parent = await f.folder('已有文件夹');
  assert.equal((await f.send('apply')).ok, true);
  const destination = await f.folder('下载位置', '0');
  const categoryId = String(f.db.prepare('INSERT INTO category (catelog, parent_id) VALUES (?, 0)')
    .run('新连接分类').lastInsertRowid);
  const { token } = await pair(f.env);
  const options = { ...f.config, token, destinationId: destination.id, categoryIds: [categoryId] };
  const set = chrome.storage.local.set;
  const mock = t.mock.method(chrome.storage.local, 'set', async values => {
    if (values.bootstrap?.roots[categoryId]) {
      throw new Error('保存初始化进度失败');
    }
    await set(values);
  });
  const result = await f.send('bootstrap', options);
  mock.mock.restore();
  assert.equal(result.ok, false);
  assert.match(result.message, /保存初始化进度失败/);
  const [unrecorded] = f.nodes.get(destination.id).children;
  assert.ok(unrecorded);
  assert.deepEqual(f.storage.bootstrap.roots, {});
  assert.equal((await f.send('preview')).ok, true, '不重叠的旧连接仍可同步');

  await chrome.bookmarks.move(unrecorded, { parentId: parent.id });
  await chrome.bookmarks.update(unrecorded, { title: '已移动且改名的初始化目录' });
  f.reset();
  await f.poll();
  assert.deepEqual(f.calls, []);
  assert.match(f.storage.status.message, /请先完成新连接初始化/);
  assert.equal(f.storage.config.token, f.config.token);
  assert.match((await f.send('bootstrap', options)).message, /上一次初始化/);
  assert.equal(f.nodes.get(parent.id).children.length, 1);
  assert.equal(f.nodes.get(destination.id).children.length, 0);

  await chrome.bookmarks.remove(unrecorded);
  assert.equal((await f.send('bootstrap', options)).ok, true);
  assert.equal(f.nodes.get(destination.id).children.length, 1);
  assert.equal((await f.send('apply')).ok, true);
  assert.equal(f.storage.bootstrap, undefined);
});

test('最终预览仅剩关联写入时不保存检查点，下轮继续关联', async t => {
  const f = await backgroundFixture(t);
  const bookmark = await f.bookmark();
  assert.equal((await f.send('apply')).ok, true);
  const categoryId = f.storage.twoWayState.links.folders.root;
  const url = 'https://poll-link-only.example';
  let siteId;
  f.setAfterRequest(async body => {
    if (body.mode !== 'apply') return;
    f.setAfterRequest(null);
    const newBookmark = await f.bookmark('两端同时新增', url);
    siteId = f.db.prepare('INSERT INTO sites (name,url,catelog_id,is_private,sort_order) VALUES (?,?,?,1,?)')
      .run(newBookmark.title, url, categoryId, newBookmark.index).lastInsertRowid;
    await markHomeCacheDirty(f.env, 'all');
  });
  await chrome.bookmarks.update(bookmark.id, { title: '触发本轮写入' });
  const result = await f.send('apply');
  assert.equal(result.ok, true);
  const { hasChanges, added, updated } = result.data.preview;
  assert.deepEqual({ hasChanges, added, updated }, { hasChanges: true, added: 0, updated: 0 });
  const findLink = f.db.prepare('SELECT site_id FROM bookmark_sync_sites WHERE site_id=?');
  assert.equal(findLink.get(siteId), undefined);

  f.reset();
  await f.poll();
  assert.ok(f.calls.includes('apply'), '检查点不能跳过仅关联的待处理写入');
  assert.ok(findLink.get(siteId));
  assert.ok(f.storage.syncCheckpoint);
});

test('删除模式变更使检查点失效，自动删除仍处理原有待确认项，断开连接清理检查点', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = await backgroundFixture(t);
  assert.equal((await f.send('save', { ...f.storage.config, autoDelete: false })).ok, true);
  const bookmark = await f.bookmark();
  assert.equal((await f.send('apply')).ok, true);
  await chrome.bookmarks.remove(bookmark.id);
  await f.poll();
  assert.equal(f.storage.status.pendingCount, 1);
  assert.ok(f.storage.syncCheckpoint);
  assert.equal((await f.send('save', { ...f.storage.config, autoDelete: true })).ok, true);
  assert.equal(f.storage.syncCheckpoint, undefined);
  await new Promise(resolve => setImmediate(resolve));
  t.mock.timers.tick(1000);
  await f.wait();
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM sites').get().n, 0);
  assert.equal((await f.send('disconnect')).ok, true);
  assert.equal(f.storage.syncCheckpoint, undefined);
  f.reset();
  await f.poll();
  assert.deepEqual(f.calls, []);
});

test('撤销授权仍在轻量检查中发现；版本读取失败保留原检查点并安排重试', async t => {
  const f = await backgroundFixture(t);
  assert.equal((await f.send('apply')).ok, true);
  const checkpoint = structuredClone(f.storage.syncCheckpoint);
  const prepare = f.env.NAV_DB.prepare;
  t.mock.method(console, 'warn', () => {});
  const failure = t.mock.method(f.env.NAV_DB, 'prepare', sql => {
    if (sql.includes('SELECT value FROM settings')) throw new Error('D1 暂时不可用');
    return prepare(sql);
  });
  await f.poll();
  assert.equal(f.storage.status.error, true);
  assert.match(f.storage.status.message, /无法读取站点数据版本/);
  assert.deepEqual(f.storage.syncCheckpoint, checkpoint);
  assert.ok(f.alarms.some(alarm => alarm.name === 'iori-sync-retry' && alarm.delayInMinutes === 1));
  failure.mock.restore();
  f.reset();
  await f.poll();
  assert.deepEqual(f.calls, ['project', 'preview'], '失败后的重试完整读取数据，无改动时跳过写入');
  assert.equal(f.storage.status.error, undefined);
  f.db.prepare('DELETE FROM bookmark_sync_clients').run();
  await f.poll();
  assert.match(f.storage.status.message, /授权码无效或连接已撤销/);
});

test('有待审核书签的分类不重复提交删除，完整核对时会重试', async t => {
  const f = await backgroundFixture(t);
  const folder = await f.folder('有待审核书签的分类');
  assert.equal((await f.send('apply')).ok, true);
  const categoryId = f.storage.twoWayState.links.folders[folder.id];
  const pending = f.db.prepare('INSERT INTO pending_sites (name, url, catelog_id) VALUES (?, ?, ?)')
    .run('待审核', 'https://protected.example/', categoryId);
  const generation = f.storage.syncCheckpoint.projectVersion;
  await chrome.bookmarks.remove(folder.id);

  f.reset();
  await f.poll();
  assert.ok(f.calls.includes('apply'));
  assert.equal(f.storage.status.pendingCount, 1);
  assert.equal(f.storage.syncCheckpoint?.projectVersion, generation, '未实际删除不应刷新站点版本');
  assert.equal(f.kvCalls.length, 0, '未实际删除不应写 KV 缓存标记');
  assert.ok(f.db.prepare('SELECT id FROM category WHERE id = ?').get(categoryId));
  const revision = f.db.prepare('SELECT revision FROM bookmark_sync_clients').get().revision;

  f.reset();
  await f.poll();
  assertVersionOnly(f);
  assert.equal(f.db.prepare('SELECT revision FROM bookmark_sync_clients').get().revision, revision);

  f.db.prepare('DELETE FROM pending_sites WHERE id = ?').run(pending.lastInsertRowid);
  f.storage.syncCheckpoint.fullCheckedAt -= 60 * 60 * 1000;
  await f.poll();
  assert.equal(f.db.prepare('SELECT id FROM category WHERE id = ?').get(categoryId), undefined);
  assert.equal(f.storage.status.pendingCount, 0);
  assert.notEqual(f.storage.syncCheckpoint.projectVersion, generation);
});

test('后台驳回最后一条待审核书签后，下一次定时轮询重试删除分类', async t => {
  const f = await backgroundFixture(t);
  const folder = await f.folder('待驳回的分类');
  assert.equal((await f.send('apply')).ok, true);
  const categoryId = f.storage.twoWayState.links.folders[folder.id];
  const { lastInsertRowid } = f.db.prepare('INSERT INTO pending_sites (name, url, catelog_id) VALUES (?, ?, ?)')
    .run('待审核', 'https://reject-pending.example/', categoryId);
  await chrome.bookmarks.remove(folder.id);
  await f.poll();
  assert.equal(f.storage.status.pendingCount, 1);
  const generation = f.storage.syncCheckpoint.projectVersion;

  const id = String(lastInsertRowid);
  const response = await rejectPending({ request: new Request(`https://nav.example/api/pending/${id}`, {
    method: 'DELETE', headers: { Cookie: 'admin_session=admin' },
  }), env: f.env, params: { id } });
  assert.equal(response.status, 200);
  f.reset();
  await f.poll();
  assert.equal(f.calls[0], 'version');
  assert.ok(f.calls.includes('apply'));
  assert.equal(f.db.prepare('SELECT id FROM category WHERE id = ?').get(categoryId), undefined);
  assert.equal(f.storage.status.pendingCount, 0);
  assert.notEqual(f.storage.syncCheckpoint.projectVersion, generation);
});

test('含未同步书签的浏览器文件夹保留，移出书签后重新尝试删除', async t => {
  const f = await backgroundFixture(t);
  const folder = await f.folder('有本机书签的文件夹');
  const bookmark = await f.bookmark('本机书签', 'chrome://settings/', folder.id);
  assert.equal((await f.send('apply')).ok, true);
  const categoryId = f.storage.twoWayState.links.folders[folder.id];
  f.db.prepare('DELETE FROM category WHERE id = ?').run(categoryId);
  await markHomeCacheDirty(f.env, 'all');

  await f.poll();
  assert.equal(f.storage.status.pendingCount, 1);
  assert.ok(f.nodes.has(folder.id));
  assert.ok(f.storage.syncCheckpoint);
  f.reset();
  await f.poll();
  assertVersionOnly(f);

  await chrome.bookmarks.move(bookmark.id, { parentId: 'root' });
  await f.poll();
  assert.equal(f.nodes.has(folder.id), false);
  assert.ok(f.nodes.has(bookmark.id));
  assert.equal(f.storage.status.pendingCount, 0);
});

test('版本接口必须授权，不接受旧协议，不读取整张书签表也不更新同步版本', async t => {
  const f = await twoWayFixture();
  t.after(() => f.db.close());
  f.kv.set(`schema_migrated_${SCHEMA_VERSION}`, 'true');
  const body = { mode: 'version', version: 2 };
  assert.equal((await call(f.env, 'iori_' + '0'.repeat(64), body)).status, 401);
  assert.equal((await call(f.env, f.config.token, { mode: 'version' })).status, 400);
  const before = f.db.prepare('SELECT revision FROM bookmark_sync_clients').get().revision;
  assert.equal((await call(f.env, f.config.token, body)).body.data.projectVersion, '0');
  await markHomeCacheDirty(f.env, 'all');
  const changed = await call(f.env, f.config.token, body);
  assert.equal(changed.status, 200);
  assert.notEqual(changed.body.data.projectVersion, '0');
  assert.equal(f.db.prepare('SELECT revision FROM bookmark_sync_clients').get().revision, before);
});
