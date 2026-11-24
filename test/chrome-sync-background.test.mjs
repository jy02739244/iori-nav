import test from 'node:test';
import assert from 'node:assert/strict';

test('第一版升级暂停双向写入，需预览确认；自动检查周期为一分钟', async () => {
  const listeners = {};
  const local = { config: { active: true, version: 1, token: '旧授权码', folderId: 'root' }, lastDigest: '旧摘要' };
  const alarms = [];
  const event = name => ({ addListener(listener) { listeners[name] = listener; } });
  globalThis.chrome = {
    storage: { local: {
      async get(keys) { return Object.fromEntries((typeof keys === 'string' ? [keys] : keys).map(key => [key, structuredClone(local[key])])); },
      async set(value) { Object.assign(local, value); },
      async remove(keys) { for (const key of typeof keys === 'string' ? [keys] : keys) delete local[key]; },
    } },
    runtime: { onInstalled: event('installed'), onStartup: event('startup'), onMessage: event('message') },
    alarms: { onAlarm: event('alarm'), async create(name, config) { alarms.push({ name, ...config }); } },
    bookmarks: Object.fromEntries(['onCreated', 'onChanged', 'onMoved', 'onRemoved', 'onChildrenReordered', 'onImportEnded'].map(name => [name, event(name)])),
    action: { onClicked: event('clicked'), async setBadgeText() {}, async setBadgeBackgroundColor() {} },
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
  assert.ok(alarms.some(alarm => alarm.name === 'iori-sync-periodic' && alarm.periodInMinutes === 1));

  chrome.runtime.id = 'test-extension';
  chrome.permissions = { async contains() { return true; } };
  chrome.bookmarks.getSubTree = async () => [{ id: 'root', title: '我的书签' }];
  const save = values => new Promise(resolve => listeners.message({ action: 'save', siteUrl: 'https://nav.example',
    token: 'iori_' + 'a'.repeat(64), folderId: 'root', ...values }, { id: chrome.runtime.id }, resolve));
  assert.equal((await save({ autoDelete: true })).ok, true);
  assert.equal(local.config.autoDelete, true);
  assert.equal(local.config.active, false, '首次连接仍需预览后才能自动删除');
  assert.equal((await save({ autoDelete: false })).ok, true);
  assert.equal(local.config.autoDelete, false);
  assert.equal((await save({})).ok, true);
  assert.equal(local.config.autoDelete, false, '未指定删除模式时默认确认');
  assert.equal(local.config.newBookmarksPrivate, true, '旧连接或未指定选项时默认私密');
  assert.equal((await save({ newBookmarksPrivate: false })).ok, true);
  assert.equal(local.config.newBookmarksPrivate, false);
  assert.equal((await save({ newBookmarksPrivate: true })).ok, true);
  assert.equal(local.config.newBookmarksPrivate, true);
});
