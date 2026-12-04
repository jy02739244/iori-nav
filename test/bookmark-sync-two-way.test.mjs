import test from 'node:test';
import assert from 'node:assert/strict';
import { twoWayFixture } from './helpers/sync-chrome-fixture.mjs';
import { call, pair } from './helpers/bookmark-sync-fixture.mjs';
import { buildSyncMerge } from '../extension/sync-merge.js';
import { applyChromeChanges } from '../extension/sync-chrome.js';
import { snapshotDigest } from '../extension/bookmark-tree.js';

test('双向新增、名称/网址/位置更新，保留项目描述图标隐私，并能重复对账', async () => {
  const f = await twoWayFixture();
  const c = await f.bookmark();
  await f.sync();
  const original = f.db.prepare('SELECT * FROM sites').get();
  f.db.prepare('UPDATE category SET is_private=0').run();
  f.db.prepare("UPDATE sites SET name='项目改名', url='https://changed.example/', desc='保留描述', logo='保留图标', is_private=0 WHERE id=?").run(original.id);
  const child = f.db.prepare("INSERT INTO category (catelog,parent_id,is_private,sort_order) VALUES ('项目子级',?,0,0) RETURNING id").get(original.catelog_id).id;
  f.db.prepare('UPDATE sites SET catelog_id=?, sort_order=0 WHERE id=?').run(child, original.id);
  f.db.prepare("INSERT INTO sites (name,url,catelog_id,is_private,sort_order) VALUES ('项目新增','https://project-new.example/',?,1,1)").run(child);
  const preview = await f.preview();
  assert.ok(preview.details.some(item => item.direction === 'chrome' && item.name === '项目新增'));
  await f.sync();
  const chromeSite = f.nodes.get(c.id);
  assert.equal(chromeSite.title, '项目改名');
  assert.equal(chromeSite.url, 'https://changed.example/');
  assert.equal(f.nodes.get(chromeSite.parentId).title, '项目子级');
  assert.equal([...f.nodes.values()].filter(node => node.url === 'https://project-new.example/').length, 1);
  await chrome.bookmarks.update(c.id, { title: 'Chrome 改名' });
  await chrome.bookmarks.move(c.id, { parentId: 'root', index: 0 });
  await f.sync();
  const row = f.db.prepare('SELECT * FROM sites WHERE id=?').get(original.id);
  assert.equal(row.name, 'Chrome 改名');
  assert.equal(row.catelog_id, original.catelog_id);
  assert.equal(row.desc, '保留描述');
  assert.equal(row.logo, '保留图标');
  assert.equal(row.is_private, 0);
  for (let i = 0; i < 3; i++) {
    await f.sync();
    assert.equal((await f.preview()).details.length, 0);
    assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM sites').get().n, 2);
  }
});

test('首次同名合并、同网址关联，项目以外范围不下载不覆盖', async () => {
  const f = await twoWayFixture();
  const root = f.db.prepare("INSERT INTO category (catelog,is_private,sort_order) VALUES ('我的书签',0,37) RETURNING id").get().id;
  f.db.prepare("INSERT INTO sites (name,url,catelog_id,is_private) VALUES ('项目已有','https://example.com',?,0)").run(root);
  const other = f.db.prepare("INSERT INTO category (catelog,is_private) VALUES ('无关私密分类',1) RETURNING id").get().id;
  f.db.prepare("INSERT INTO sites (name,url,catelog_id,is_private) VALUES ('无关秘密','https://outside.example/',?,1)").run(other);
  const c = await f.bookmark();
  await f.sync();
  assert.equal(f.nodes.get(c.id).title, '项目已有');
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM sites').get().n, 2);
  assert.equal(f.db.prepare('SELECT sort_order FROM category WHERE id=?').get(root).sort_order, 37);
  assert.equal([...f.nodes.values()].some(node => node.title === '无关秘密'), false);
  const remote = await f.request(f.config, { version: 2, mode: 'project', snapshot: await f.read() });
  assert.deepEqual(remote.bookmarks.map(item => item.name), ['项目已有']);
  assert.equal(JSON.stringify(remote).includes('无关秘密'), false);
  await chrome.bookmarks.update(c.id, { title: 'Chrome 修改' });
  await f.sync();
  assert.equal(f.db.prepare('SELECT name FROM sites WHERE catelog_id=?').get(root).name, 'Chrome 修改');
  assert.equal(f.db.prepare('SELECT name FROM sites WHERE catelog_id=?').get(other).name, '无关秘密');
});

test('同名 Chrome 文件夹合并后单独改名会拆分来源并搬迁已有项目书签', async () => {
  const f = await twoWayFixture();
  const root = f.db.prepare("INSERT INTO category (catelog,is_private) VALUES ('我的书签',0) RETURNING id").get().id;
  const work = f.db.prepare("INSERT INTO category (catelog,parent_id,is_private) VALUES ('工作',?,0) RETURNING id").get(root).id;
  f.db.prepare("INSERT INTO sites (name,url,catelog_id,is_private) VALUES ('项目已有','https://existing.example/',?,0)").run(work);
  const first = await f.folder('工作');
  const second = await f.folder('工作');
  await f.bookmark('项目已有', 'https://existing.example/', first.id);
  await f.bookmark('另一来源', 'https://other.example/', second.id);
  await f.sync();

  await chrome.bookmarks.update(first.id, { title: '生活' });
  await f.sync();

  assert.deepEqual(f.db.prepare(`SELECT s.name, c.catelog FROM sites s JOIN category c ON c.id = s.catelog_id
    ORDER BY s.name`).all().map(row => ({ ...row })), [
    { name: '另一来源', catelog: '工作' },
    { name: '项目已有', catelog: '生活' },
  ]);
  assert.equal(f.nodes.get(first.id).title, '生活');
  assert.equal(f.nodes.get(second.id).title, '工作');
  await f.sync();
  assert.equal((await f.preview()).details.length, 0);
});

test('多个 Chrome 重复网址只关联一个项目书签', async () => {
  const f = await twoWayFixture();
  const root = f.db.prepare("INSERT INTO category (catelog,is_private) VALUES ('我的书签',0) RETURNING id").get().id;
  f.db.prepare("INSERT INTO sites (name,url,catelog_id,is_private) VALUES ('项目已有','https://duplicate.example/',?,0)").run(root);
  const first = await f.bookmark('副本一', 'https://duplicate.example/');
  const second = await f.bookmark('副本二', 'https://duplicate.example/');

  await f.sync();

  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM bookmark_sync_sites').get().n, 1);
  assert.equal(Object.keys(f.storage.twoWayState.links.bookmarks).length, 1);
  await chrome.bookmarks.update(first.id, { title: '已关联副本' });
  await f.sync();
  assert.equal(f.db.prepare('SELECT name FROM sites').get().name, '已关联副本');
  assert.equal(f.nodes.get(second.id).title, '副本二');
  assert.ok((await f.preview()).skipped.some(item => item.name === '副本二'));
});

test('已有书签冲突时新增重复网址不会建立第二个关联', async () => {
  const f = await twoWayFixture();
  const root = f.db.prepare("INSERT INTO category (catelog,is_private) VALUES ('我的书签',0) RETURNING id").get().id;
  f.db.prepare("INSERT INTO sites (name,url,catelog_id,is_private) VALUES ('原名','https://conflict-duplicate.example/',?,0)").run(root);
  const first = await f.bookmark('原名', 'https://conflict-duplicate.example/');
  await f.sync();

  await chrome.bookmarks.update(first.id, { title: 'Chrome 冲突名' });
  f.db.prepare("UPDATE sites SET name='项目冲突名'").run();
  await f.bookmark('第二副本', 'https://conflict-duplicate.example/');
  const result = await f.sync();

  assert.equal(result.preview.conflicts.length, 1);
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM bookmark_sync_sites').get().n, 1);
  assert.equal(Object.keys(f.storage.twoWayState.links.bookmarks).length, 1);
  assert.ok(result.preview.skipped.some(item => item.name === '第二副本'));
});

test('同一字段双方编辑不覆盖，未解决冲突跨多轮保留，选择任一方都收敛', async () => {
  const f = await twoWayFixture();
  const c = await f.bookmark();
  await f.sync();
  const siteId = f.db.prepare('SELECT id FROM sites').get().id;
  await chrome.bookmarks.update(c.id, { title: 'Chrome 的名称' });
  f.db.prepare("UPDATE sites SET name='项目的名称' WHERE id=?").run(siteId);
  for (let i = 0; i < 3; i++) {
    const result = await f.sync();
    assert.equal(result.preview.conflicts.length, 1);
    assert.equal(f.nodes.get(c.id).title, 'Chrome 的名称');
    assert.equal(f.db.prepare('SELECT name FROM sites').get().name, '项目的名称');
  }
  let p = await f.preview();
  await f.sync({ digest: p.chromeDigest, projectDigest: p.projectDigest, resolutions: { [p.conflicts[0].id]: 'project' } });
  assert.equal(f.nodes.get(c.id).title, '项目的名称');
  assert.equal((await f.preview()).conflicts.length, 0);
  await chrome.bookmarks.update(c.id, { title: 'Chrome 再改' });
  f.db.prepare("UPDATE sites SET name='项目再改' WHERE id=?").run(siteId);
  p = await f.preview();
  await f.sync({ resolutions: { [p.conflicts[0].id]: 'chrome' } });
  assert.equal(f.db.prepare('SELECT name FROM sites').get().name, 'Chrome 再改');
  assert.equal((await f.preview()).conflicts.length, 0);
});

test('双方修改不同字段可合并，项目文件夹改名和顺序同步到 Chrome', async () => {
  const f = await twoWayFixture();
  const folder = await f.folder('子级');
  const a = await f.bookmark('A', 'https://a.example/', folder.id);
  const b = await f.bookmark('B', 'https://b.example/', folder.id);
  await f.sync();
  await chrome.bookmarks.update(a.id, { title: 'Chrome 名称' });
  f.db.prepare("UPDATE sites SET url='https://new-a.example/', sort_order=5 WHERE name='A'").run();
  f.db.prepare("UPDATE category SET catelog='项目改名子级' WHERE catelog='子级'").run();
  await f.sync();
  assert.equal(f.nodes.get(a.id).title, 'Chrome 名称');
  assert.equal(f.nodes.get(a.id).url, 'https://new-a.example/');
  assert.deepEqual(f.nodes.get(folder.id).children, [b.id, a.id]);
  assert.equal(f.nodes.get(folder.id).title, '项目改名子级');
  assert.equal(f.db.prepare("SELECT name FROM sites WHERE url LIKE 'https://new-a.example%'").get().name, 'Chrome 名称');
  await f.sync();
  assert.equal((await f.preview()).details.length, 0);
});

test('冲突阻止下载时不保存临时关联，恢复后补齐子分类和书签', async t => {
  const f = await twoWayFixture();
  t.after(() => f.db.close());
  const folder = await f.folder('原名称');
  await f.sync();
  const projectId = f.storage.twoWayState.links.folders[folder.id];
  const rename = f.db.prepare('UPDATE category SET catelog=? WHERE id=?');
  await chrome.bookmarks.update(folder.id, { title: '浏览器改名' });
  rename.run('项目改名', projectId);
  const child = f.db.prepare("INSERT INTO category (catelog,parent_id,is_private) VALUES ('待下载分类',?,1) RETURNING id").get(projectId);
  const item = f.db.prepare("INSERT INTO sites (name,url,catelog_id,is_private) VALUES ('待下载书签','https://blocked-download.example',?,1) RETURNING id").get(child.id);

  const { preview } = await f.sync();
  assert.equal(preview.conflicts.length, 1);
  assert.equal(preview.added, 0);
  const { folders, bookmarks } = f.storage.twoWayState.links;
  const folderAlias = `remote-folder-${child.id}`;
  const bookmarkAlias = `remote-bookmark-${item.id}`;
  assert.equal(folders[folderAlias], undefined);
  assert.equal(bookmarks[bookmarkAlias], undefined);

  // 模拟旧版错误保存的关联，不用清空连接也能恢复下载。
  folders[folderAlias] = String(child.id);
  bookmarks[bookmarkAlias] = String(item.id);
  await chrome.bookmarks.update(folder.id, { title: '原名称' });
  rename.run('原名称', projectId);
  assert.equal((await f.preview()).added, 2);
  await f.sync();
  const downloaded = [...f.nodes.values()].find(node => node.url === 'https://blocked-download.example');
  assert.equal(f.nodes.get(downloaded.parentId).parentId, folder.id);
  assert.equal(f.storage.twoWayState.links.bookmarks[downloaded.id], String(item.id));
});

test('项目删除保留 Chrome 并防止回流，确认后仅删除选中项', async () => {
  const f = await twoWayFixture();
  const folder = await f.folder('被删子级');
  const c = await f.bookmark('待确认', 'https://deleted.example/', folder.id);
  await f.sync();
  f.db.prepare('DELETE FROM sites').run();
  f.db.prepare("DELETE FROM category WHERE catelog='被删子级'").run();
  for (let i = 0; i < 2; i++) {
    await f.sync();
    assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM sites').get().n, 0);
    assert.ok(f.nodes.has(c.id));
  }
  let p = await f.preview();
  assert.deepEqual(p.pendingDeletions.map(item => item.direction), ['chrome', 'chrome']);
  await f.sync({ confirmedIds: [`chrome:${folder.id}`] });
  assert.ok(f.nodes.has(folder.id), '非空文件夹不得递归删除');
  p = await f.preview();
  await f.sync({ digest: p.chromeDigest, projectDigest: p.projectDigest, confirmedIds: p.pendingDeletions.map(item => item.id) });
  assert.equal(f.nodes.has(c.id), false);
  assert.equal(f.nodes.has(folder.id), false);
  assert.equal(f.db.prepare(`SELECT COUNT(*) AS n FROM bookmark_sync_sites m
    LEFT JOIN sites s ON s.id = m.site_id WHERE s.id IS NULL`).get().n, 0);
  assert.equal(f.db.prepare(`SELECT COUNT(*) AS n FROM bookmark_sync_folders m
    LEFT JOIN category c ON c.id = m.category_id WHERE c.id IS NULL`).get().n, 0);
});

test('Chrome 删除保留项目且不自动重新下载，确认后删除手动关联的书签', async () => {
  const f = await twoWayFixture();
  const root = f.db.prepare("INSERT INTO category (catelog,is_private) VALUES ('我的书签',0) RETURNING id").get().id;
  const id = f.db.prepare("INSERT INTO sites (name,url,catelog_id,is_private) VALUES ('手动创建','https://manual.example/',?,0) RETURNING id").get(root).id;
  await f.sync();
  const c = [...f.nodes.values()].find(node => node.url === 'https://manual.example/');
  await chrome.bookmarks.remove(c.id);
  await f.sync();
  await f.sync();
  assert.equal(f.nodes.has(c.id), false);
  assert.equal(f.db.prepare('SELECT id FROM sites').get().id, id);
  const p = await f.preview();
  assert.equal(p.pendingDeletions.length, 1);
  assert.equal(p.pendingDeletions[0].direction, 'project');
  await f.sync({ confirmedIds: [p.pendingDeletions[0].id] });
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM sites').get().n, 0);
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM bookmark_sync_sites').get().n, 0);
});

test('共享项目书签被一个连接删除后，其他连接保留 tombstone 并继续传播删除', async () => {
  const f = await twoWayFixture();
  const first = await f.bookmark('共享书签', 'https://shared-delete.example/');
  await f.sync();
  const second = await pair(f.env);
  const secondSnapshot = {
    sourceId: 'browser-2', folderId: 'root',
    folders: [{ id: 'root', parentId: null, name: '我的书签', index: 0 }],
    bookmarks: [{ id: 'second', parentId: 'root', name: '共享书签', url: 'https://shared-delete.example/', index: 0 }],
  };
  const project = await call(f.env, second.token, { version: 2, mode: 'project', snapshot: secondSnapshot });
  const preview = await call(f.env, second.token, { version: 2, mode: 'preview', snapshot: secondSnapshot,
    projectDigest: project.body.data.digest });
  const applied = await call(f.env, second.token, { version: 2, mode: 'apply', snapshot: secondSnapshot,
    projectDigest: preview.body.data.projectDigest, digest: preview.body.data.digest,
    revision: preview.body.data.revision, confirmDeletions: [] });
  assert.equal(applied.status, 200);
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM bookmark_sync_sites').get().n, 2);

  await chrome.bookmarks.remove(first.id);
  const deletion = (await f.preview()).pendingDeletions.find(item => item.direction === 'project');
  await f.sync({ confirmedIds: [deletion.id] });
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM sites').get().n, 0);
  assert.deepEqual(f.db.prepare('SELECT sync_key FROM bookmark_sync_sites').all().map(row => row.sync_key), [`${second.id}:second`]);

  const nextProject = await call(f.env, second.token, { version: 2, mode: 'project', snapshot: secondSnapshot });
  const merge = buildSyncMerge(secondSnapshot, nextProject.body.data, {});
  assert.deepEqual(merge.pendingDeletions.map(item => item.id), ['chrome:second']);
});

test('过期预览在任一边变化后拒绝写入，根目录删除停止同步', async () => {
  const f = await twoWayFixture();
  const c = await f.bookmark();
  await f.sync();
  let p = await f.preview();
  f.db.prepare("UPDATE sites SET name='预览后改名'").run();
  await assert.rejects(f.sync({ digest: p.chromeDigest, projectDigest: p.projectDigest }), /项目书签已变化/);
  assert.equal(f.nodes.get(c.id).title, '初始书签');
  p = await f.preview();
  await chrome.bookmarks.update(c.id, { title: '新 Chrome 名称' });
  await assert.rejects(f.sync({ digest: p.chromeDigest, projectDigest: p.projectDigest }), /浏览器书签已变化/);
  const snapshot = await f.read();
  const project = await f.request(f.config, { mode: 'project', version: 2, snapshot });
  const preview = await f.request(f.config, { mode: 'preview', version: 2, snapshot, projectDigest: project.digest });
  f.db.prepare("UPDATE sites SET name='又一次项目修改'").run();
  const result = await call(f.env, f.config.token, { mode: 'apply', version: 2, snapshot,
    projectDigest: project.digest, digest: preview.digest, revision: preview.revision });
  assert.equal(result.status, 409);
  assert.equal(f.db.prepare('SELECT name FROM sites').get().name, '又一次项目修改');
  f.db.prepare('DELETE FROM sites').run();
  f.db.prepare('DELETE FROM category').run();
  await assert.rejects(f.sync(), /同步根分类已删除/);
  assert.ok(f.nodes.has(c.id));
});

test('创建 Chrome 后断网立即保存关联，重试不重复下载', async () => {
  const f = await twoWayFixture();
  await f.sync();
  const root = f.db.prepare('SELECT id FROM category').get().id;
  f.db.prepare("INSERT INTO sites (name,url,catelog_id,is_private) VALUES ('断网下载','https://retry.example/',?,1)").run(root);
  const snapshot = await f.read();
  const project = await f.request(f.config, { version: 2, mode: 'project', snapshot });
  const plan = { ...buildSyncMerge(snapshot, project, f.storage.twoWayState), chromeDigest: await snapshotDigest(snapshot) };
  await assert.rejects(applyChromeChanges(f.config, plan, [], async links => {
    f.storage.twoWayState.links = links;
    throw new Error('模拟断网');
  }, async () => true), /模拟断网/);
  await f.sync();
  assert.equal([...f.nodes.values()].filter(node => node.url === 'https://retry.example/').length, 1);
});

test('书签移出 Chrome 范围后拒绝原计划的修改', async () => {
  const f = await twoWayFixture();
  const c = await f.bookmark();
  await f.sync();
  f.db.prepare("UPDATE sites SET name='项目修改'").run();
  const snapshot = await f.read();
  const project = await f.request(f.config, { version: 2, mode: 'project', snapshot });
  const plan = { ...buildSyncMerge(snapshot, project, f.storage.twoWayState), chromeDigest: await snapshotDigest(snapshot) };
  const originalGet = chrome.bookmarks.get;
  chrome.bookmarks.get = async id => {
    if (id === c.id) return [{ ...f.nodes.get(id), parentId: '0' }];
    return originalGet(id);
  };
  await assert.rejects(applyChromeChanges(f.config, plan, [], async () => {}, async () => true), /移出所选文件夹/);
  assert.equal(f.nodes.get(c.id).title, '初始书签');
});

test('重名子级合并及文件夹移动保留内容和关联，合并后仍可双向修改', async () => {
  const f = await twoWayFixture();
  const a = await f.folder('A');
  const b = await f.folder('B');
  const c = await f.bookmark('合并内容', 'https://merge.example/', a.id);
  const nested = await f.folder('嵌套', a.id);
  await f.sync();
  await chrome.bookmarks.update(a.id, { title: 'B' });
  await f.sync();
  const projectFolders = f.db.prepare('SELECT * FROM category').all();
  assert.equal(projectFolders.filter(row => row.catelog === 'B').length, 1);
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM sites').get().n, 1);
  await f.sync();
  const projectNested = f.db.prepare("SELECT id FROM category WHERE catelog='嵌套'").get().id;
  f.db.prepare('UPDATE sites SET catelog_id=?').run(projectNested);
  await f.sync();
  assert.equal(f.nodes.get(c.id).parentId, nested.id);
  assert.ok(f.nodes.has(b.id));
});

test('项目移动到范围外的记录不再写入或删除，Chrome 保留待确认副本', async () => {
  const f = await twoWayFixture();
  const child = await f.folder('移出范围');
  const c = await f.bookmark('移出书签', 'https://move-out.example/', child.id);
  await f.sync();
  const other = f.db.prepare("INSERT INTO category (catelog,is_private) VALUES ('其他范围',1) RETURNING id").get().id;
  f.db.prepare("UPDATE category SET parent_id=? WHERE catelog='移出范围'").run(other);
  await f.sync();
  const p = await f.preview();
  assert.equal(p.pendingDeletions.every(item => item.direction === 'chrome'), true);
  await chrome.bookmarks.remove(c.id);
  await chrome.bookmarks.remove(child.id);
  await f.sync();
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM sites').get().n, 1);
  assert.equal(f.db.prepare("SELECT parent_id FROM category WHERE catelog='移出范围'").get().parent_id, other);
  assert.equal((await f.preview()).pendingDeletions.length, 0);
});

test('超过单批的双向书签可完成并保持 200 字名称', async () => {
  const f = await twoWayFixture();
  const longName = '长'.repeat(200);
  for (let i = 0; i < 405; i++) await f.bookmark(i === 0 ? longName : `书签${i}`, `https://batch.example/${i}`);
  await f.sync();
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM sites').get().n, 405);
  assert.equal(f.db.prepare('SELECT name FROM sites WHERE url=?').get('https://batch.example/0').name, longName);
  const root = f.db.prepare('SELECT id FROM category').get().id;
  const insert = f.db.prepare('INSERT INTO sites (name,url,catelog_id,is_private,sort_order) VALUES (?,?,?,1,?)');
  for (let i = 0; i < 205; i++) insert.run(`项目${i}`, `https://download-batch.example/${i}`, root, i + 405);
  await f.sync();
  assert.equal([...f.nodes.values()].filter(node => node.url).length, 610);
  assert.equal((await f.preview()).details.length, 0);
});

test('项目在最后一批写入后又编辑，下一轮仍可发现并回写 Chrome', async () => {
  const f = await twoWayFixture();
  const c = await f.bookmark();
  await f.sync();
  await chrome.bookmarks.update(c.id, { title: '这轮 Chrome 修改' });
  const batch = f.env.NAV_DB.batch;
  let once = false;
  f.env.NAV_DB.batch = async statements => {
    const result = await batch(statements);
    if (!once) { once = true; f.db.prepare("UPDATE sites SET name='提交后项目再改'").run(); }
    return result;
  };
  const result = await f.sync();
  assert.ok(result.preview.details.some(item => item.direction === 'chrome' && item.name === '提交后项目再改'));
  await f.sync();
  assert.equal(f.nodes.get(c.id).title, '提交后项目再改');
});

test('Chrome 内置书签栏根目录不尝试改名，项目子级仍可同步', async () => {
  const f = await twoWayFixture();
  await f.bookmark();
  await f.sync();
  f.db.prepare("UPDATE category SET catelog='项目根改名'").run();
  const preview = await f.preview();
  assert.ok(preview.skipped.some(item => item.reason.includes('内置根文件夹')));
  assert.equal(preview.details.some(item => item.direction === 'chrome' && item.id === 'root'), false);
  await f.sync();
  assert.equal(f.nodes.get('root').title, '我的书签');
  assert.equal(f.db.prepare('SELECT catelog FROM category').get().catelog, '项目根改名');
});

test('确认删除非空手动关联分类后保留待确认状态，内容确认删除后才删分类', async () => {
  const f = await twoWayFixture();
  const root = f.db.prepare("INSERT INTO category (catelog,is_private) VALUES ('我的书签',0) RETURNING id").get().id;
  const child = f.db.prepare("INSERT INTO category (catelog,parent_id,is_private) VALUES ('手动子级',?,0) RETURNING id").get(root).id;
  f.db.prepare("INSERT INTO sites (name,url,catelog_id) VALUES ('保留内容','https://nonempty.example/',?)").run(child);
  await f.sync();
  const c = [...f.nodes.values()].find(node => node.url);
  const folder = f.nodes.get(c.parentId);
  await chrome.bookmarks.remove(c.id);
  await chrome.bookmarks.remove(folder.id);
  let preview = await f.preview();
  await f.sync({ confirmedIds: [preview.pendingDeletions.find(item => item.kind === 'folder').id] });
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM sites').get().n, 1);
  preview = await f.preview();
  assert.equal(preview.pendingDeletions.length, 2);
  await f.sync({ confirmedIds: preview.pendingDeletions.map(item => item.id) });
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM sites').get().n, 0);
  assert.equal(f.db.prepare('SELECT id FROM category WHERE id=?').get(child), undefined);
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM bookmark_sync_sites').get().n, 0);
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM bookmark_sync_folders WHERE category_id=?').get(child).n, 0);
});

test('开启自动删除会处理两个方向已有待删除项，切换到确认模式后重新要求确认', async () => {
  const f = await twoWayFixture();
  const a = await f.bookmark('Chrome 删除', 'https://auto-chrome.example/');
  const b = await f.bookmark('项目删除', 'https://auto-project.example/');
  await f.sync();
  await chrome.bookmarks.remove(a.id);
  f.db.prepare("DELETE FROM sites WHERE name='项目删除'").run();
  await f.sync();
  assert.equal((await f.preview()).pendingDeletions.length, 2);
  assert.ok(f.nodes.has(b.id));
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM sites').get().n, 1);
  f.config.autoDelete = true;
  assert.equal((await f.preview()).autoDelete, true);
  await f.sync();
  assert.equal(f.nodes.has(b.id), false);
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM sites').get().n, 0);
  assert.equal((await f.preview()).pendingDeletions.length, 0);
  await f.sync();
  f.config.autoDelete = false;
  const c = await f.bookmark('关闭自动删除', 'https://confirm-again.example/');
  await f.sync();
  await chrome.bookmarks.remove(c.id);
  await f.sync();
  assert.equal((await f.preview()).autoDelete, false);
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM sites').get().n, 1);
  assert.equal((await f.preview()).pendingDeletions.length, 1);
});

test('自动删除双方子树时只删除已关联内容，仍有未同步内容的文件夹保留', async () => {
  const f = await twoWayFixture();
  f.config.autoDelete = true;
  const a = await f.folder('Chrome 删除子树');
  const b = await f.folder('项目删除子树');
  const c = await f.bookmark('已同步内容', 'https://auto-subtree.example/', a.id);
  const d = await f.bookmark('项目删除内容', 'https://auto-child.example/', b.id);
  await f.sync();
  const aId = f.db.prepare("SELECT id FROM category WHERE catelog='Chrome 删除子树'").get().id;
  const bId = f.db.prepare("SELECT id FROM category WHERE catelog='项目删除子树'").get().id;
  await chrome.bookmarks.remove(c.id);
  await chrome.bookmarks.remove(a.id);
  f.db.prepare('DELETE FROM sites WHERE catelog_id=?').run(bId);
  f.db.prepare('DELETE FROM category WHERE id=?').run(bId);
  await f.sync();
  assert.equal(f.nodes.has(b.id), false);
  assert.equal(f.nodes.has(d.id), false);
  assert.equal(f.db.prepare('SELECT id FROM category WHERE id=?').get(aId), undefined);

  const protectedFolder = await f.folder('保留未同步内容');
  await f.bookmark('已关联', 'https://protected-sync.example/', protectedFolder.id);
  await f.sync();
  const protectedId = f.db.prepare("SELECT id FROM category WHERE catelog='保留未同步内容'").get().id;
  await f.bookmark('Chrome 未同步内容', 'https://unsynced.example/', protectedFolder.id);
  f.db.prepare('DELETE FROM sites WHERE catelog_id=?').run(protectedId);
  f.db.prepare('DELETE FROM category WHERE id=?').run(protectedId);
  await f.sync();
  assert.ok(f.nodes.has(protectedFolder.id));
  assert.ok([...f.nodes.values()].some(node => node.title === 'Chrome 未同步内容'));
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM sites').get().n, 0);
});

test('自动删除开启后，根分类丢失仍停止同步并保留 Chrome 内容', async () => {
  const f = await twoWayFixture();
  f.config.autoDelete = true;
  const c = await f.bookmark();
  await f.sync();
  f.db.prepare('DELETE FROM sites').run();
  f.db.prepare('DELETE FROM category').run();
  await assert.rejects(f.sync(), /同步根分类已删除/);
  assert.ok(f.nodes.has(c.id));
});
