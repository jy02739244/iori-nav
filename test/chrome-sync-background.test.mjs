import test from 'node:test';
import assert from 'node:assert/strict';
import { extensionRelease } from './helpers/extension-release-fixture.mjs';

test('第一版升级暂停双向写入，需预览确认；兼容更新保留连接，版本检查不影响同步', async t => {
  const listeners = {};
  const local = { config: { active: true, version: 1, token: '旧授权码', folderId: 'root' }, lastDigest: '旧摘要' };
  const alarms = [];
  const fetchMock = t.mock.method(globalThis, 'fetch', async () => Response.json(extensionRelease()));
  let badge = '';
  let installedVersion = '2.0.7';
  const event = name => ({ addListener(listener) { listeners[name] = listener; } });
  globalThis.chrome = {
    storage: { local: {
      async get(keys) { return Object.fromEntries((typeof keys === 'string' ? [keys] : keys).map(key => [key, structuredClone(local[key])])); },
      async set(value) { Object.assign(local, value); },
      async remove(keys) { for (const key of typeof keys === 'string' ? [keys] : keys) delete local[key]; },
    } },
    runtime: { onInstalled: event('installed'), onStartup: event('startup'), onMessage: event('message'),
      getManifest() { return { version: installedVersion }; } },
    alarms: { onAlarm: event('alarm'), async create(name, config) { alarms.push({ name, ...config }); } },
    bookmarks: Object.fromEntries(['onCreated', 'onChanged', 'onMoved', 'onRemoved', 'onChildrenReordered', 'onImportEnded'].map(name => [name, event(name)])),
    action: { onClicked: event('clicked'), async setBadgeText({ text }) { badge = text; }, async setBadgeBackgroundColor() {} },
  };
  await import('../extension/background.js?upgrade-test');
  listeners.startup();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(local.config.active, true, '启动不应悄悄激活旧连接的双向写入');
  listeners.installed({ reason: 'update' });
  for (let i = 0; i < 10 && local.config.active; i++) await new Promise(resolve => setImmediate(resolve));
  assert.equal(local.config.active, false);
  assert.equal(local.config.version, 2);
  assert.match(local.status.message, /先预览并确认开启/);
  assert.equal(local.lastDigest, undefined);
  assert.ok(alarms.some(alarm => alarm.name === 'iori-sync-periodic' && alarm.periodInMinutes === 5));

  chrome.runtime.id = 'test-extension';
  chrome.permissions = { async contains() { return true; } };
  chrome.bookmarks.getSubTree = async () => [{ id: 'root', title: '我的书签' }];
  const save = values => new Promise(resolve => listeners.message({ action: 'save', siteUrl: 'https://nav.example',
    token: 'iori_' + 'a'.repeat(64), folderId: 'root', ...values }, { id: chrome.runtime.id }, resolve));
  assert.equal((await save({})).ok, true);
  assert.equal(local.config.autoDelete, true, '新连接未指定删除模式时默认自动删除');
  assert.equal(local.config.active, false, '首次连接仍需预览后才能自动删除');
  assert.equal((await save({ autoDelete: false })).ok, true);
  assert.equal(local.config.autoDelete, false);
  assert.equal((await save({})).ok, true);
  assert.equal(local.config.autoDelete, false, '已有连接未指定删除模式时保留确认模式');
  delete local.config.autoDelete;
  assert.equal((await save({})).ok, true);
  assert.equal(local.config.autoDelete, false, '未存储删除模式的旧连接继续要求确认');
  assert.equal(local.config.newBookmarksPrivate, true, '旧连接或未指定选项时默认私密');
  assert.equal((await save({ newBookmarksPrivate: false })).ok, true);
  assert.equal(local.config.newBookmarksPrivate, false);
  assert.equal((await save({ newBookmarksPrivate: true })).ok, true);
  assert.equal(local.config.newBookmarksPrivate, true);

  const message = action => new Promise(resolve => listeners.message({ action }, { id: chrome.runtime.id }, resolve));
  local.twoWayState = { links: { folders: { root: '12' } }, chrome: { folders: [{ id: 'root' }] } };
  const before = structuredClone({ config: local.config, sourceId: local.sourceId, twoWayState: local.twoWayState });
  const update = await message('check-update');
  assert.equal(update.data.version, '2.0.10');
  assert.equal(update.data.available, true);
  assert.equal(badge, 'UP');
  assert.deepEqual({ config: local.config, sourceId: local.sourceId, twoWayState: local.twoWayState }, before);
  assert.ok(alarms.some(alarm => alarm.name === 'iori-sync-update' && alarm.periodInMinutes === 1440));

  fetchMock.mock.mockImplementation(async () => { throw new Error('离线'); });
  const offline = await message('check-update');
  assert.equal(offline.data.error, '离线');
  assert.equal(offline.data.available, true, '离线仍保留上次发现的新版');
  assert.equal(badge, 'UP');
  installedVersion = update.data.version;
  const upgradedOffline = await message('check-update');
  assert.equal(upgradedOffline.data.error, '离线');
  assert.equal(upgradedOffline.data.available, false, '已安装缓存中的版本，不再提示升级');
  assert.equal(badge, '');
  installedVersion = '2.0.7';
  local.status = { pendingCount: 2 };
  await message('check-update');
  assert.equal(badge, '2', '待处理内容优先显示');
  local.status = { error: true };
  await message('check-update');
  assert.equal(badge, '!', '同步错误优先显示');

  local.config.active = true;
  chrome.bookmarks.getSubTree = async () => { throw new Error('暂时无法读取书签'); };
  listeners.installed({ reason: 'update' });
  for (let i = 0; i < 20 && !local.status?.message?.includes('无法读取'); i++) await new Promise(resolve => setImmediate(resolve));
  assert.equal(local.config.active, true, '兼容版本更新不会暂停原连接');
  assert.equal(local.config.token, before.config.token);
  assert.equal(local.sourceId, before.sourceId);
  assert.deepEqual(local.twoWayState, before.twoWayState, '重新加载保留同步基线');

  let respond;
  let started;
  const pending = new Promise(resolve => { started = resolve; });
  fetchMock.mock.mockImplementation(() => new Promise(resolve => { respond = resolve; started(); }));
  const checking = message('check-update');
  await pending;
  await message('disconnect');
  respond(Response.json(extensionRelease()));
  assert.equal((await checking).data.available, true, '版本检查不依赖站点连接');
  assert.equal(local.config, undefined);
  assert.equal(local.twoWayState, undefined);
  assert.equal(local.updateStatus.available, true);
  assert.equal(badge, 'UP');
});
