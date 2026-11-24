import test from 'node:test';
import assert from 'node:assert/strict';
import { twoWayFixture } from './helpers/sync-chrome-fixture.mjs';
import { applyTwoWay } from '../extension/sync-engine.js';
import { call } from './helpers/bookmark-sync-fixture.mjs';

async function interruptUpload(f) {
  await assert.rejects(applyTwoWay(f.config, f.read, async (config, body) => {
    if (body.mode === 'apply') throw new Error('断网');
    return f.request(config, body);
  }, async () => true), /断网/);
}

test('下载后断网，重试识别新建书签的离线名称、网址、位置和顺序修改', async () => {
  const f = await twoWayFixture();
  const destination = await f.folder('离线目标');
  await f.bookmark('目标已有项', 'https://recovery-existing.example/', destination.id);
  await f.sync();
  const root = Number(f.storage.twoWayState.links.folders.root);
  const projectId = String(f.db.prepare(`INSERT INTO sites (name,url,catelog_id,is_private,sort_order)
    VALUES ('项目原始名称','https://interrupted-download.example/',?,1,0) RETURNING id`).get(root).id);
  await interruptUpload(f);
  const created = [...f.nodes.values()].find(node => node.url === 'https://interrupted-download.example/');
  assert.ok(created);
  assert.equal(f.storage.twoWayState.links.bookmarks[created.id], projectId);
  assert.equal(f.storage.twoWayState.chrome.bookmarks.find(item => item.id === created.id).name, '项目原始名称');
  assert.equal(f.storage.twoWayState.project.bookmarks.find(item => item.id === projectId).name, '项目原始名称');
  await chrome.bookmarks.update(created.id, { title: '离线修改的新名称', url: 'https://offline-edited.example/path' });
  await chrome.bookmarks.move(created.id, { parentId: destination.id, index: 0 });
  await f.sync();
  const row = f.db.prepare('SELECT name,url,catelog_id FROM sites WHERE id=?').get(projectId);
  assert.equal(row.name, '离线修改的新名称');
  assert.equal(row.url, 'https://offline-edited.example/path');
  assert.equal(row.catelog_id, Number(f.storage.twoWayState.links.folders[destination.id]));
  assert.equal(f.nodes.get(created.id).title, row.name);
  assert.equal(f.storage.twoWayState.project.bookmarks.find(item => item.id === projectId).index, 0);
  assert.equal(f.operations.filter(item => item.action === 'create' && item.id === created.id).length, 1);
  assert.equal((await f.preview()).conflicts.length, 0);
  f.db.close();
});

test('下载文件夹树后断网，保存真实 Chrome 父级并同步离线改名和移动', async () => {
  const f = await twoWayFixture();
  const destination = await f.folder('目标');
  await f.sync();
  const root = Number(f.storage.twoWayState.links.folders.root);
  const parent = String(f.db.prepare("INSERT INTO category (catelog,parent_id,is_private,sort_order) VALUES ('下载父级',?,1,0) RETURNING id").get(root).id);
  const child = String(f.db.prepare("INSERT INTO category (catelog,parent_id,is_private,sort_order) VALUES ('下载子级',?,1,0) RETURNING id").get(parent).id);
  f.db.prepare("INSERT INTO sites (name,url,catelog_id,is_private,sort_order) VALUES ('下载内容','https://recovery-tree.example/',?,1,0)").run(child);
  await interruptUpload(f);
  const downloaded = [...f.nodes.values()].find(node => node.title === '下载子级');
  const downloadedParent = [...f.nodes.values()].find(node => node.title === '下载父级');
  const baseline = f.storage.twoWayState;
  assert.equal(baseline.chrome.folders.find(item => item.id === downloaded.id).parentId, downloadedParent.id);
  assert.equal(baseline.links.folders[downloadedParent.id], parent);
  assert.equal(baseline.links.folders[downloaded.id], child);
  assert.equal(Object.keys(baseline.links.folders).some(id => id.startsWith('remote-')), false);
  await chrome.bookmarks.update(downloaded.id, { title: '离线子级名称' });
  await chrome.bookmarks.move(downloaded.id, { parentId: destination.id, index: 0 });
  await f.sync();
  const row = f.db.prepare('SELECT catelog,parent_id FROM category WHERE id=?').get(child);
  assert.equal(row.catelog, '离线子级名称');
  assert.equal(row.parent_id, Number(baseline.links.folders[destination.id]));
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM sites').get().n, 1);
  assert.equal((await f.preview()).conflicts.length, 0);
  f.db.close();
});

test('部分下载失败只保存已创建项，重试保护离线修改和项目并发冲突', async () => {
  const f = await twoWayFixture();
  const existing = await f.bookmark('已有 Chrome', 'https://recovery-old.example/');
  await f.sync();
  const oldBaseline = structuredClone(f.storage.twoWayState);
  const root = Number(oldBaseline.links.folders.root);
  const first = String(f.db.prepare("INSERT INTO sites (name,url,catelog_id,is_private,sort_order) VALUES ('首项','https://partial-first.example/',?,1,1) RETURNING id").get(root).id);
  const second = String(f.db.prepare("INSERT INTO sites (name,url,catelog_id,is_private,sort_order) VALUES ('次项','https://partial-second.example/',?,1,2) RETURNING id").get(root).id);
  await chrome.bookmarks.update(existing.id, { title: '本轮未上传的 Chrome 修改' });
  const create = chrome.bookmarks.create;
  chrome.bookmarks.create = async options => {
    if (options.title === '次项') throw new Error('创建失败');
    const created = await create(options);
    f.db.prepare('UPDATE sites SET name=? WHERE id=?').run('项目并发改名', first);
    return created;
  };
  await assert.rejects(f.sync(), /创建失败/);
  chrome.bookmarks.create = create;
  const created = [...f.nodes.values()].find(node => node.url === 'https://partial-first.example/');
  const checkpoint = f.storage.twoWayState;
  assert.equal(checkpoint.project.bookmarks.find(item => item.id === first).name, '首项');
  assert.equal(checkpoint.project.bookmarks.some(item => item.id === second), false);
  assert.deepEqual(checkpoint.chrome.bookmarks.find(item => item.id === existing.id), oldBaseline.chrome.bookmarks[0]);
  await chrome.bookmarks.update(created.id, { title: 'Chrome 离线改名' });
  await f.sync();
  const conflict = (await f.preview()).conflicts.find(item => item.chromeId === created.id && item.field === 'name');
  assert.ok(conflict);
  assert.equal(f.nodes.get(created.id).title, 'Chrome 离线改名');
  assert.equal(f.db.prepare('SELECT name FROM sites WHERE id=?').get(first).name, '项目并发改名');
  assert.equal(f.db.prepare('SELECT name FROM sites WHERE id=?').get(oldBaseline.links.bookmarks[existing.id]).name,
    '本轮未上传的 Chrome 修改');
  assert.equal([...f.nodes.values()].filter(node => node.url === 'https://partial-first.example/').length, 1);
  assert.equal([...f.nodes.values()].filter(node => node.url === 'https://partial-second.example/').length, 1);
  await f.sync({ resolutions: { [conflict.id]: 'chrome' } });
  assert.equal(f.db.prepare('SELECT name FROM sites WHERE id=?').get(first).name, 'Chrome 离线改名');
  f.db.close();
});

test('恢复基线采用 Chrome 实际规范化的网址，后续离线换网址不会被覆盖', async () => {
  const f = await twoWayFixture();
  await f.sync();
  const root = Number(f.storage.twoWayState.links.folders.root);
  f.db.prepare("INSERT INTO sites (name,url,catelog_id,is_private,sort_order) VALUES ('规范化网址','https://normalized-recovery.example',?,1,0)").run(root);
  const create = chrome.bookmarks.create;
  chrome.bookmarks.create = options => create({ ...options, url: new URL(options.url).href });
  await interruptUpload(f);
  chrome.bookmarks.create = create;
  const created = [...f.nodes.values()].find(node => node.url);
  assert.equal(f.storage.twoWayState.chrome.bookmarks.find(item => item.id === created.id).url,
    'https://normalized-recovery.example/');
  await chrome.bookmarks.update(created.id, { url: 'https://normalized-recovery.example/offline' });
  await f.sync();
  assert.equal(f.db.prepare('SELECT url FROM sites').get().url, 'https://normalized-recovery.example/offline');
  assert.equal((await f.preview()).conflicts.length, 0);
  f.db.close();
});

test('下载关联校验拒绝畸形标识和基线，范围外项目内容不会被绑定', async () => {
  const f = await twoWayFixture();
  await f.sync();
  const outside = f.db.prepare("INSERT INTO category (catelog,is_private) VALUES ('范围外',1) RETURNING id").get().id;
  const site = String(f.db.prepare("INSERT INTO sites (name,url,catelog_id,is_private) VALUES ('范围外书签','https://download-outside.example/',?,1) RETURNING id").get(outside).id);
  const snapshot = await f.read();
  const project = await f.request(f.config, { mode: 'project', version: 2, snapshot });
  const valid = { kind: 'bookmarks', projectId: site,
    chrome: { id: 'download-id', name: '范围外书签', url: 'https://download-outside.example/', parentId: 'root', index: 0 } };
  const invalid = [null, {}, [null], [{ ...valid, projectId: '1 OR 1=1' }], [{ ...valid, kind: 'other' }],
    [{ ...valid, chrome: { ...valid.chrome, id: 'root' } }], [{ ...valid, chrome: { ...valid.chrome, parentId: '' } }],
    [{ ...valid, chrome: { ...valid.chrome, url: 'javascript:alert(1)' } }], [valid, valid]];
  for (const downloaded of invalid) {
    const result = await call(f.env, f.config.token, { mode: 'preview', version: 2, snapshot,
      projectDigest: project.digest, downloaded });
    assert.equal(result.status, 400);
  }
  const revision = f.db.prepare('SELECT revision FROM bookmark_sync_clients').get().revision;
  const preview = await f.request(f.config, { mode: 'preview', version: 2, snapshot,
    projectDigest: project.digest, downloaded: [valid] });
  await f.request(f.config, { mode: 'apply', version: 2, snapshot, downloaded: [valid],
    projectDigest: project.digest, revision, digest: preview.digest });
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM bookmark_sync_sites').get().n, 0);
  assert.equal(f.db.prepare('SELECT name FROM sites WHERE id=?').get(site).name, '范围外书签');
  f.db.close();
});

test('恢复下载关联的事务并发失败整批回滚，重试保留两边未完成的编辑', async () => {
  const f = await twoWayFixture();
  await f.sync();
  const root = Number(f.storage.twoWayState.links.folders.root);
  const site = String(f.db.prepare("INSERT INTO sites (name,url,catelog_id,is_private,sort_order) VALUES ('下载','https://recovery-guard.example/',?,1,0) RETURNING id").get(root).id);
  await interruptUpload(f);
  const created = [...f.nodes.values()].find(node => node.url);
  await chrome.bookmarks.update(created.id, { title: '离线编辑' });
  const batch = f.env.NAV_DB.batch;
  f.env.NAV_DB.batch = async statements => {
    f.db.prepare('UPDATE sites SET name=? WHERE id=?').run('项目并发编辑', site);
    return batch(statements);
  };
  await assert.rejects(f.sync(), /已变化，请重新预览/);
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM bookmark_sync_sites').get().n, 0);
  assert.equal(f.storage.twoWayState.downloaded.length, 1);
  f.env.NAV_DB.batch = batch;
  await f.sync();
  assert.equal((await f.preview()).conflicts.length, 1);
  assert.equal(f.nodes.get(created.id).title, '离线编辑');
  assert.equal(f.db.prepare('SELECT name FROM sites WHERE id=?').get(site).name, '项目并发编辑');
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM bookmark_sync_sites').get().n, 1);
  assert.equal(f.storage.twoWayState.downloaded, undefined);
  f.db.close();
});

test('旧站点不支持下载恢复时停止重试并保留本机下载记录', async () => {
  const f = await twoWayFixture();
  await f.sync();
  const root = Number(f.storage.twoWayState.links.folders.root);
  f.db.prepare("INSERT INTO sites (name,url,catelog_id,is_private,sort_order) VALUES ('下载','https://recovery-old-server.example/',?,1,0)").run(root);
  await interruptUpload(f);
  const oldRequest = async (config, body) => {
    const response = await f.request(config, body);
    delete response.downloadsSupported;
    return response;
  };
  await assert.rejects(applyTwoWay(f.config, f.read, oldRequest, async () => true), /更新站点以支持下载关联恢复/);
  assert.equal(f.storage.twoWayState.downloaded.length, 1);
  assert.equal([...f.nodes.values()].filter(node => node.url).length, 1);
  f.db.close();
});

test('超过单批的下载关联可逐批恢复，重试保留离线编辑且不重复创建', async () => {
  const f = await twoWayFixture();
  await f.sync();
  const root = Number(f.storage.twoWayState.links.folders.root);
  for (let index = 0; index < 12; index++) {
    f.db.prepare('INSERT INTO category (catelog,parent_id,is_private,sort_order) VALUES (?,?,1,?)').run(`下载分类${index}`, root, index);
  }
  for (let index = 0; index < 215; index++) {
    f.db.prepare('INSERT INTO sites (name,url,catelog_id,is_private,sort_order) VALUES (?,?,?,1,?)')
      .run(`下载书签${index}`, `https://recovery-batch.example/${index}`, root, index);
  }
  await interruptUpload(f);
  assert.equal(f.storage.twoWayState.downloaded.length, 227);
  const folder = [...f.nodes.values()].find(node => node.title === '下载分类11');
  const bookmark = [...f.nodes.values()].find(node => node.title === '下载书签214');
  await chrome.bookmarks.update(folder.id, { title: '离线分类名称' });
  await chrome.bookmarks.update(bookmark.id, { title: '离线书签名称', url: 'https://recovery-batch.example/offline' });
  await chrome.bookmarks.move(bookmark.id, { parentId: folder.id });
  await f.sync();
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM sites').get().n, 215);
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM bookmark_sync_sites').get().n, 215);
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM bookmark_sync_folders').get().n, 13);
  assert.equal(f.db.prepare("SELECT name FROM sites WHERE url='https://recovery-batch.example/offline'").get().name, '离线书签名称');
  assert.equal(f.operations.filter(item => item.action === 'create').length, 227);
  assert.equal((await f.preview()).conflicts.length, 0);
  assert.equal(f.storage.twoWayState.downloaded, undefined);
  f.db.close();
});

test('下载关联已提交但响应丢失时仍能重试，继续保留之后的离线编辑', async () => {
  const f = await twoWayFixture();
  await f.sync();
  const root = Number(f.storage.twoWayState.links.folders.root);
  const site = String(f.db.prepare("INSERT INTO sites (name,url,catelog_id,is_private,sort_order) VALUES ('下载','https://recovery-lost-response.example/',?,1,0) RETURNING id").get(root).id);
  await assert.rejects(applyTwoWay(f.config, f.read, async (config, body) => {
    const result = await f.request(config, body);
    if (body.mode === 'apply') throw new Error('响应丢失');
    return result;
  }, async () => true), /响应丢失/);
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM bookmark_sync_sites').get().n, 1);
  const created = [...f.nodes.values()].find(node => node.url);
  await chrome.bookmarks.update(created.id, { title: '响应丢失后的修改' });
  await f.sync();
  assert.equal(f.db.prepare('SELECT name FROM sites WHERE id=?').get(site).name, '响应丢失后的修改');
  assert.equal([...f.nodes.values()].filter(node => node.url).length, 1);
  f.db.close();
});
