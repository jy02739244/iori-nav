import test from 'node:test';
import assert from 'node:assert/strict';
import { twoWayFixture } from './helpers/sync-chrome-fixture.mjs';
import { call } from './helpers/bookmark-sync-fixture.mjs';
import { previewTwoWay } from '../extension/sync-engine.js';
import { onRequestGet as listConfigs } from '../functions/api/config/index.js';
import { onRequestGet as getConfig, onRequestPut as updateConfig } from '../functions/api/config/[id].js';

test('私密书签改名换网址并公开后，列表及详情不返回同步历史和内部关联', async () => {
  const f = await twoWayFixture();
  f.config.newBookmarksPrivate = false;
  await f.sync();
  f.config.newBookmarksPrivate = true;
  await f.bookmark('私密旧名称', 'https://private-history.example/?key=private-value');
  await f.sync();
  const original = f.db.prepare('SELECT * FROM sites').get();
  const response = await updateConfig({ env: f.env, params: { id: String(original.id) },
    request: new Request(`https://nav.example/api/config/${original.id}`, {
      method: 'PUT', headers: { Cookie: 'admin_session=admin', 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...original, name: '公开名称', url: 'https://public-current.example/', logo: null, is_private: 0 }),
    }),
  });
  assert.equal(response.status, 200);
  for (const headers of [{}, { Cookie: 'admin_session=admin' }]) {
    for (const [handler, path] of [[listConfigs, '/api/config'], [getConfig, `/api/config/${original.id}`]]) {
      const result = await handler({ env: f.env, params: { id: String(original.id) },
        request: new Request(`https://nav.example${path}`, { headers }) });
      assert.equal(result.status, 200);
      const body = await result.json();
      const item = Array.isArray(body.data) ? body.data[0] : body.data;
      assert.equal(item.name, '公开名称');
      assert.equal(item.url, 'https://public-current.example');
      assert.equal(item.is_private, 0);
      assert.equal('sync_data' in item, false);
      assert.equal('sync_key' in item, false);
      assert.doesNotMatch(JSON.stringify(body), /私密旧名称|private-history|private-value/);
    }
  }
  assert.equal(f.db.prepare('SELECT sync_data FROM sites').get().sync_data, original.sync_data);
  await f.sync();
  assert.equal([...f.nodes.values()].find(node => node.url)?.title, '公开名称');
  f.db.close();
});

test('未设置私密选项时，新同步分类及书签默认私密', async () => {
  const f = await twoWayFixture();
  const child = await f.folder('默认私密子级');
  await f.bookmark('默认私密书签', 'https://default-private.example/', child.id);
  const preview = await f.preview();
  assert.equal(preview.newBookmarksPrivate, true);
  await f.sync();
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM category WHERE is_private=0').get().n, 0);
  assert.equal(f.db.prepare('SELECT is_private FROM sites').get().is_private, 1);
});

test('选择公开后新分类及书签公开，改回私密只影响后续新增', async () => {
  const f = await twoWayFixture();
  f.config.newBookmarksPrivate = false;
  const child = await f.folder('公开子级');
  const a = await f.bookmark('公开书签', 'https://public-new.example/', child.id);
  assert.equal((await f.preview()).newBookmarksPrivate, false);
  await f.sync();
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM category WHERE is_private=1').get().n, 0);
  assert.equal(f.db.prepare('SELECT is_private FROM sites').get().is_private, 0);
  f.config.newBookmarksPrivate = true;
  await chrome.bookmarks.update(a.id, { title: '保留原公开设置' });
  const b = await f.bookmark('后续私密书签', 'https://private-after.example/', child.id);
  const privateChild = await f.folder('后续私密分类');
  await f.sync();
  assert.equal(f.db.prepare("SELECT is_private FROM sites WHERE name='保留原公开设置'").get().is_private, 0);
  assert.equal(f.db.prepare("SELECT is_private FROM sites WHERE name='后续私密书签'").get().is_private, 1);
  assert.equal(f.db.prepare("SELECT is_private FROM category WHERE catelog='后续私密分类'").get().is_private, 1);
  f.config.newBookmarksPrivate = false;
  await chrome.bookmarks.update(b.id, { title: '已有私密继续保留' });
  await f.bookmark('私密分类内仍私密', 'https://parent-forces-private.example/', privateChild.id);
  await f.sync();
  assert.equal(f.db.prepare("SELECT is_private FROM sites WHERE name='已有私密继续保留'").get().is_private, 1);
  assert.equal(f.db.prepare("SELECT is_private FROM sites WHERE name='私密分类内仍私密'").get().is_private, 1);
});

test('选择公开并合并已有私密分类时，新增子级和书签仍保持私密', async () => {
  const f = await twoWayFixture();
  f.config.newBookmarksPrivate = false;
  const root = f.db.prepare("INSERT INTO category (catelog,is_private) VALUES ('我的书签',1) RETURNING id").get().id;
  const child = await f.folder('已有私密分类下的新子级');
  const grandchild = await f.folder('新孙级', child.id);
  await f.bookmark('根书签', 'https://private-root.example/');
  await f.bookmark('孙级书签', 'https://private-grandchild.example/', grandchild.id);
  await f.sync();
  assert.equal(f.db.prepare('SELECT is_private FROM category WHERE id=?').get(root).is_private, 1);
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM category WHERE is_private=0').get().n, 0);
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM sites WHERE is_private=0').get().n, 0);
});

test('公开模式关联已有私密书签不会公开它，移动到私密分类仍遵循隐私约束', async () => {
  const f = await twoWayFixture();
  f.config.newBookmarksPrivate = false;
  const root = f.db.prepare("INSERT INTO category (catelog,is_private) VALUES ('我的书签',0) RETURNING id").get().id;
  f.db.prepare("INSERT INTO sites (name,url,catelog_id,is_private) VALUES ('已有私密','https://existing-private.example/',?,1)").run(root);
  const c = await f.bookmark('Chrome 同网址', 'https://existing-private.example/');
  await f.sync();
  assert.equal(f.db.prepare('SELECT is_private FROM sites').get().is_private, 1);
  const d = await f.bookmark('先公开', 'https://move-public-to-private.example/');
  f.db.prepare("INSERT INTO category (catelog,parent_id,is_private) VALUES ('私密目标',?,1)").run(root);
  await f.sync();
  assert.equal(f.db.prepare("SELECT is_private FROM sites WHERE name='先公开'").get().is_private, 0);
  const target = [...f.nodes.values()].find(node => node.title === '私密目标');
  await chrome.bookmarks.move(d.id, { parentId: target.id });
  await chrome.bookmarks.update(c.id, { title: '修改后仍私密' });
  await f.sync();
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM sites WHERE is_private=0').get().n, 0);
});

test('私密选项必须是布尔值，错误请求不写入数据', async () => {
  const f = await twoWayFixture();
  await f.bookmark();
  for (const value of ['false', 0, null, {}]) {
    const result = await call(f.env, f.config.token, { version: 2, mode: 'preview',
      snapshot: await f.read(), newBookmarksPrivate: value });
    assert.equal(result.status, 400);
    assert.match(result.body.message, /私密选项必须是布尔值/);
  }
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM sites').get().n, 0);
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM category').get().n, 0);
});

test('旧站点未支持公开模式时停止同步，默认私密仍可使用', async () => {
  const f = await twoWayFixture();
  await f.bookmark();
  const oldRequest = async (config, body) => {
    const response = await f.request(config, { ...body, newBookmarksPrivate: undefined });
    delete response.newBookmarksPrivate;
    return response;
  };
  f.config.newBookmarksPrivate = false;
  await assert.rejects(previewTwoWay(f.config, f.read, oldRequest), /站点尚未支持公开同步/);
  f.config.newBookmarksPrivate = true;
  assert.equal((await previewTwoWay(f.config, f.read, oldRequest)).preview.newBookmarksPrivate, true);
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM sites').get().n, 0);
});

test('历史分类的 NULL 标记不会抵消新书签默认私密或已有书签的私密设置', async t => {
  const f = await twoWayFixture();
  t.after(() => f.db.close());
  f.db.exec(`INSERT INTO category (id, catelog, is_private) VALUES (1, '我的书签', NULL);
    INSERT INTO category (catelog, parent_id, is_private) VALUES ('目标', 1, NULL)`);
  const item = await f.bookmark();
  await f.sync();
  assert.equal(f.db.prepare('SELECT is_private FROM sites').get().is_private, 1);
  const target = [...f.nodes.values()].find(node => node.title === '目标');
  await chrome.bookmarks.move(item.id, { parentId: target.id });
  await f.sync();
  assert.deepEqual(Object.values(f.db.prepare('SELECT catelog_name, is_private FROM sites').get()), ['目标', 1]);
});

test('历史书签的 NULL 标记不会阻止双向同步移动到私密分类', async t => {
  const f = await twoWayFixture();
  t.after(() => f.db.close());
  f.db.exec(`INSERT INTO category (id, catelog) VALUES (1, '我的书签');
    INSERT INTO category (catelog, parent_id, is_private) VALUES ('私密目标', 1, 1);
    INSERT INTO sites (name, url, catelog_id, is_private) VALUES ('历史', 'https://example.com', 1, NULL)`);
  const item = await f.bookmark();
  await f.sync();
  const target = [...f.nodes.values()].find(node => node.title === '私密目标');
  await chrome.bookmarks.move(item.id, { parentId: target.id });
  await f.sync();
  assert.deepEqual(Object.values(f.db.prepare('SELECT catelog_name, is_private FROM sites').get()), ['私密目标', 1]);
});
