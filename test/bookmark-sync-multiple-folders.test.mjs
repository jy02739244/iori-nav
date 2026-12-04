import test from 'node:test';
import assert from 'node:assert/strict';
import { flattenBookmarkFolder, flattenBookmarkFolders, getBookmarkFolderIds } from '../extension/bookmark-tree.js';
import { normalizeSyncSnapshot, syncFolderScopeId } from '../functions/lib/bookmark-sync-model.js';
import { INPUT_LIMITS } from '../functions/lib/validators.js';
import { applyTwoWay } from '../extension/sync-engine.js';
import { call } from './helpers/bookmark-sync-fixture.mjs';
import { twoWayFixture } from './helpers/sync-chrome-fixture.mjs';

async function selectTwoFolders(f) {
  const a = await f.folder('工作');
  const b = await f.folder('生活');
  f.config.folderId = a.id;
  f.config.folderIds = [a.id, b.id];
  return { a, b };
}

test('多选保持各根目录，父子去重；单选快照及旧配置保持兼容', () => {
  const child = { id: 'child', title: '子文件夹', parentId: 'a', children: [
    { id: 'bookmark', title: '书签', parentId: 'child', url: 'https://example.com/' },
  ] };
  const a = { id: 'a', title: '工作', parentId: '0', children: [child] };
  const b = { id: 'b', title: '生活', parentId: '0', children: [] };
  assert.deepEqual(flattenBookmarkFolders([child, a], 'browser'), flattenBookmarkFolder(a, 'browser'));
  const snapshot = flattenBookmarkFolders([b, child, a], 'browser');
  assert.deepEqual(snapshot.folderIds, ['a', 'b']);
  assert.deepEqual(snapshot.permanentFolderIds, ['a', 'b']);
  assert.deepEqual(snapshot.folders.filter(folder => folder.parentId === null).map(folder => folder.id), ['a', 'b']);
  assert.equal(snapshot.bookmarks.length, 1);
  assert.equal(syncFolderScopeId(normalizeSyncSnapshot(snapshot)), 'a,b');
  assert.deepEqual(getBookmarkFolderIds({ folderId: 'a' }), ['a']);
  assert.deepEqual(getBookmarkFolderIds({ folderIds: ['b', 'a', 'b'] }), ['a', 'b']);
  for (const folderIds of [[], ['0'], ['invalid,id'], 'a']) {
    assert.throws(() => getBookmarkFolderIds({ folderIds }), /至少选择一个有效/);
  }
  assert.throws(() => normalizeSyncSnapshot({ ...snapshot, folders: snapshot.folders.filter(folder => folder.id !== 'b') }), /所选文件夹不存在/);
  assert.throws(() => normalizeSyncSnapshot({ ...snapshot, folderIds: ['a', 'a'] }), /列表无效/);
  assert.throws(() => normalizeSyncSnapshot({ ...snapshot, folderIds: ['b'] }), /列表无效/);
});

test('多根下载超过同步条目上限时不修改浏览器或保存下载记录', async t => {
  for (const kind of ['书签', '文件夹']) await t.test(kind, async t => {
    const f = await twoWayFixture();
    t.after(() => f.db.close());
    const roots = Object.values(await selectTwoFolders(f));
    const addCategory = f.db.prepare('INSERT INTO category (catelog, parent_id) VALUES (?, ?)');
    const addSite = f.db.prepare('INSERT INTO sites (name, url, catelog_id) VALUES (?, ?, ?)');
    for (const root of roots) {
      const id = Number(addCategory.run(root.title, 0).lastInsertRowid);
      if (kind === '书签') addSite.run('站点书签', `https://site.example/${id}`, id);
      else addCategory.run('站点子分类', id);
    }
    const limit = kind === '书签' ? INPUT_LIMITS.importSites : INPUT_LIMITS.importCategories;
    for (let i = kind === '书签' ? 0 : roots.length; i < limit - 1; i++) {
      const parentId = roots[i % roots.length].id;
      if (kind === '书签') await f.bookmark(`本地书签 ${i}`, `https://local.example/${i}`, parentId);
      else await f.folder(`本地文件夹 ${i}`, parentId);
    }

    const preview = await f.preview();
    assert.equal(preview.details.filter(item => item.direction === 'chrome' && item.action === 'add').length, 2);
    const before = f.operations.length;
    await assert.rejects(f.sync({ digest: preview.chromeDigest, projectDigest: preview.projectDigest }),
      new RegExp(`${kind}数量预计超过 ${limit}`));
    assert.equal(f.operations.length, before);
    assert.equal(f.storage.twoWayState, undefined);
    assert.equal(f.db.prepare('SELECT source_id FROM bookmark_sync_clients').get().source_id, null);
  });
});

test('多个根目录分别合并，双方修改、新增和跨根移动均同步，未选内容保留', async t => {
  const f = await twoWayFixture();
  t.after(() => f.db.close());
  const { a, b } = await selectTwoFolders(f);
  const work = await f.bookmark('工作书签', 'https://work.example/', a.id);
  const life = await f.bookmark('生活书签', 'https://life.example/', b.id);
  const outside = await f.bookmark('范围外', 'https://outside.example/');
  const treeRead = t.mock.method(chrome.bookmarks, 'getTree');
  const subtreeRead = t.mock.method(chrome.bookmarks, 'getSubTree');
  assert.equal((await f.read()).bookmarks.length, 2);
  assert.equal(treeRead.mock.calls.length, 1, '多个根目录共享同一次浏览器快照');
  assert.equal(subtreeRead.mock.calls.length, 0);
  f.db.prepare("INSERT INTO category (catelog, is_private) VALUES ('生活', 0)").run();
  const lifeCategory = f.db.prepare("SELECT id FROM category WHERE catelog='生活'").get().id;
  f.db.prepare("INSERT INTO sites (name,url,catelog_id) VALUES ('项目已有生活书签','https://life.example',?)").run(lifeCategory);
  await f.sync();
  assert.equal(f.db.prepare('SELECT COUNT(*) AS count FROM category').get().count, 2);
  assert.equal(f.db.prepare('SELECT COUNT(*) AS count FROM sites').get().count, 2);
  assert.equal(f.nodes.get(life.id).title, '项目已有生活书签');
  assert.equal(f.db.prepare("SELECT is_private FROM category WHERE catelog='生活'").get().is_private, 0);
  assert.equal(f.nodes.get(outside.id).title, '范围外');
  assert.equal((await f.preview()).added, 0);

  await chrome.bookmarks.update(work.id, { title: '浏览器改名' });
  f.db.prepare("UPDATE sites SET name='项目改名' WHERE url='https://life.example'").run();
  f.db.prepare("INSERT INTO sites (name,url,catelog_id) VALUES ('项目新增','https://download-life.example',?)").run(lifeCategory);
  await f.sync();
  assert.equal(f.db.prepare("SELECT name FROM sites WHERE url='https://work.example'").get().name, '浏览器改名');
  assert.equal(f.nodes.get(life.id).title, '项目改名');
  assert.ok([...f.nodes.values()].some(node => node.url === 'https://download-life.example' && node.parentId === b.id));
  f.db.prepare("UPDATE sites SET catelog_id=? WHERE url='https://work.example'").run(lifeCategory);
  await f.sync();
  assert.equal(f.nodes.get(work.id).parentId, b.id);
  await chrome.bookmarks.move(work.id, { parentId: a.id });
  await chrome.bookmarks.update(b.id, { title: '日常生活' });
  await f.sync();
  assert.equal(f.db.prepare("SELECT c.catelog FROM sites s JOIN category c ON c.id=s.catelog_id WHERE url='https://work.example'").get().catelog, '工作');
  assert.ok(f.db.prepare("SELECT id FROM category WHERE catelog='日常生活'").get());
  const preview = await f.preview();
  assert.equal(preview.updated, 0);
  assert.equal(preview.conflicts.length, 0);
});

test('不同分支下的同步根不会因重名被合并，改名后仍可继续同步', async t => {
  const f = await twoWayFixture();
  t.after(() => f.db.close());
  const work = await f.folder('公司');
  const personal = await f.folder('个人');
  const a = await f.folder('资料', work.id);
  const b = await f.folder('资料', personal.id);
  f.config.folderIds = [a.id, b.id];
  await f.bookmark('公司资料', 'https://work.example/', a.id);
  await f.bookmark('个人资料', 'https://personal.example/', b.id);
  const collision = /多个同步根文件夹.*同一站点分类/;
  const categories = f.db.prepare('SELECT id, catelog FROM category ORDER BY id');
  const sites = f.db.prepare('SELECT name, catelog_id FROM sites ORDER BY id');

  await assert.rejects(f.preview(), collision);
  await assert.rejects(f.sync(), collision);
  assert.deepEqual(categories.all(), []);
  assert.deepEqual(sites.all(), []);

  await chrome.bookmarks.update(b.id, { title: '个人资料' });
  await f.sync();
  const savedCategories = categories.all();
  const savedSites = sites.all();
  assert.equal(savedCategories.length, 2);
  assert.equal(savedSites.length, 2);
  assert.notEqual(savedSites[0].catelog_id, savedSites[1].catelog_id);

  await chrome.bookmarks.update(b.id, { title: '资料' });
  await assert.rejects(f.sync(), collision);
  assert.deepEqual(categories.all(), savedCategories);
  assert.deepEqual(sites.all(), savedSites);
});

test('多个根目录的删除按同一模式处理，确认及自动删除不触及范围外内容', async t => {
  const f = await twoWayFixture();
  t.after(() => f.db.close());
  const { a, b } = await selectTwoFolders(f);
  const work = await f.bookmark('工作书签', 'https://work-delete.example/', a.id);
  const life = await f.bookmark('生活书签', 'https://life-delete.example/', b.id);
  const outside = await f.bookmark('范围外', 'https://outside-delete.example/');
  await f.sync();
  await chrome.bookmarks.remove(work.id);
  f.db.prepare("DELETE FROM sites WHERE url='https://life-delete.example'").run();
  const preview = await f.preview();
  assert.equal(preview.pendingDeletions.length, 2);
  await f.sync();
  assert.ok(f.nodes.has(life.id));
  assert.equal(f.db.prepare('SELECT COUNT(*) AS count FROM sites').get().count, 1);
  await f.sync({ confirmedIds: preview.pendingDeletions.map(item => item.id) });
  assert.equal(f.nodes.has(life.id), false);
  assert.equal(f.db.prepare('SELECT COUNT(*) AS count FROM sites').get().count, 0);
  assert.ok(f.nodes.has(a.id) && f.nodes.has(b.id) && f.nodes.has(outside.id));

  const nextWork = await f.bookmark('自动删除工作', 'https://auto-work.example/', a.id);
  const nextLife = await f.bookmark('自动删除生活', 'https://auto-life.example/', b.id);
  await f.sync();
  f.config.autoDelete = true;
  await chrome.bookmarks.remove(nextWork.id);
  f.db.prepare("DELETE FROM sites WHERE url='https://auto-life.example'").run();
  await f.sync();
  assert.equal(f.nodes.has(nextLife.id), false);
  assert.equal(f.db.prepare('SELECT COUNT(*) AS count FROM sites').get().count, 0);
  assert.ok(f.nodes.has(outside.id));
});

test('任一根目录丢失或范围变化均拒绝写入，保留其他书签', async t => {
  const f = await twoWayFixture();
  t.after(() => f.db.close());
  const { a, b } = await selectTwoFolders(f);
  await f.bookmark('工作书签', 'https://root-guard.example/', a.id);
  await f.sync();
  const original = await f.read();
  const changed = { ...original, folderIds: undefined, folders: original.folders.filter(folder => folder.id !== b.id) };
  assert.equal((await call(f.env, f.config.token, { mode: 'project', version: 2, snapshot: changed })).status, 409);
  await chrome.bookmarks.move(b.id, { parentId: a.id });
  await assert.rejects(f.read(), /变为父子关系/);
  await chrome.bookmarks.move(b.id, { parentId: 'root' });
  await chrome.bookmarks.remove(b.id);
  await assert.rejects(f.sync(), /删除或无法读取/);
  assert.equal(f.db.prepare('SELECT COUNT(*) AS count FROM sites').get().count, 1);
});

test('站点同步根间接嵌套时停止同步，移回独立位置后恢复', async t => {
  const f = await twoWayFixture();
  t.after(() => f.db.close());
  const { a, b } = await selectTwoFolders(f);
  const original = await f.bookmark('生活书签', 'https://site-root-original.example/', b.id);
  await f.sync();
  const roots = f.storage.twoWayState.links.folders;
  const workCategory = Number(roots[a.id]);
  const lifeCategory = Number(roots[b.id]);
  const middle = await f.folder('归档', a.id);
  await f.sync();
  const middleCategory = Number(f.storage.twoWayState.links.folders[middle.id]);
  const move = f.db.prepare('UPDATE category SET parent_id = ? WHERE id = ?');
  move.run(middleCategory, lifeCategory);
  const alias = await f.folder('生活', middle.id);
  await f.bookmark('待上传', 'https://site-root-new.example/', alias.id);
  const operations = f.operations.length;
  const snapshot = await f.read();
  const project = await call(f.env, f.config.token, { mode: 'project', version: 2, snapshot });
  assert.equal(project.status, 409);
  await assert.rejects(f.sync(), /站点同步根分类.*祖先.*后代/);
  assert.equal(f.operations.length, operations);
  assert.equal(f.db.prepare('SELECT COUNT(*) AS count FROM sites').get().count, 1);
  assert.equal(f.nodes.get(original.id).parentId, b.id);

  move.run(0, lifeCategory);
  await f.sync();
  const newCategory = Number(f.storage.twoWayState.links.folders[alias.id]);
  assert.notEqual(newCategory, lifeCategory);
  assert.equal(f.db.prepare('SELECT parent_id FROM category WHERE id = ?').get(newCategory).parent_id, middleCategory);
  assert.equal(f.db.prepare('SELECT parent_id FROM category WHERE id = ?').get(middleCategory).parent_id, workCategory);
});

test('分类合并将多根同步范围推过书签或分类上限时回滚整批，降到上限后可重试', async t => {
  const f = await twoWayFixture();
  t.after(() => f.db.close());
  const { a, b } = await selectTwoFolders(f);
  await f.bookmark('工作书签', 'https://work.example/', a.id);
  await f.bookmark('生活书签', 'https://life.example/', b.id);
  await f.sync();

  const db = f.db;
  const addCategory = db.prepare('INSERT INTO category (catelog, parent_id) VALUES (?, ?) RETURNING id');
  const target = addCategory.get('合并目标', 0).id;
  const child = addCategory.get('目标子级', target).id;
  db.prepare(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i < ?)
    INSERT INTO sites (name, url, catelog_id) SELECT '书签 '||i, 'https://other.example/'||i, ? FROM n`)
    .run(INPUT_LIMITS.importSites - 1, child);
  const categories = db.prepare('SELECT id, catelog, parent_id FROM category ORDER BY id');
  const mappings = db.prepare('SELECT * FROM bookmark_sync_folders ORDER BY sync_key');
  const client = db.prepare('SELECT revision, last_sync, folder_id, lock_token FROM bookmark_sync_clients');
  const work = db.prepare("SELECT catelog_id FROM sites WHERE url = 'https://work.example'");
  const state = () => [categories.all(), mappings.all(), client.get(), work.get(), [...f.kv]];
  await chrome.bookmarks.update(a.id, { title: '合并目标' });

  const snapshot = await f.read();
  const project = await f.request(f.config, { mode: 'project', version: 2, snapshot });
  const body = { version: 2, snapshot, projectDigest: project.digest };
  const preview = await f.request(f.config, { ...body, mode: 'preview' });
  assert.ok(preview.details.some(item => item.id === a.id && item.action === 'merge'));
  const apply = { ...body, mode: 'apply', revision: preview.revision, digest: preview.digest };
  async function assertRolledBack(message) {
    const before = state();
    const rejected = await call(f.env, f.config.token, apply);
    assert.equal(rejected.status, 413);
    assert.match(rejected.body.message, message);
    assert.deepEqual(state(), before);
  }
  await assertRolledBack(/同步范围.*10000.*请减少/);

  db.prepare('DELETE FROM sites WHERE catelog_id = ? AND url = ?').run(child, 'https://other.example/1');
  db.prepare(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i < ?)
    INSERT INTO category (catelog, parent_id) SELECT '子分类 '||i, ? FROM n`)
    .run(INPUT_LIMITS.importCategories - 2, child);
  await assertRolledBack(/同步范围.*2000.*请减少/);

  db.prepare("DELETE FROM category WHERE parent_id = ? AND catelog = '子分类 1'").run(child);
  const result = await f.request(f.config, apply);
  assert.equal(result.committedProject.folders.length, INPUT_LIMITS.importCategories);
  assert.equal(result.committedProject.bookmarks.length, INPUT_LIMITS.importSites);
  assert.equal(work.get().catelog_id, target);
});

test('预览拒绝会让站点同步根嵌套的分类合并，不写入站点', async t => {
  const f = await twoWayFixture();
  t.after(() => f.db.close());
  const { a, b } = await selectTwoFolders(f);
  await f.bookmark('工作书签', 'https://site-root-merge.example/', a.id);
  await f.sync();
  const roots = f.storage.twoWayState.links.folders;
  const workCategory = Number(roots[a.id]);
  const lifeCategory = Number(roots[b.id]);
  const outside = f.db.prepare("INSERT INTO category (catelog) VALUES ('外部') RETURNING id").get().id;
  f.db.prepare('UPDATE category SET parent_id = ? WHERE id = ?').run(outside, lifeCategory);
  await f.preview();

  await chrome.bookmarks.update(a.id, { title: '外部' });
  await assert.rejects(f.preview(), /站点同步根分类.*祖先.*后代/);
  await assert.rejects(f.sync(), /站点同步根分类.*祖先.*后代/);
  assert.equal(f.db.prepare('SELECT catelog_id FROM sites').get().catelog_id, workCategory);
  assert.equal(f.db.prepare('SELECT COUNT(*) AS count FROM category').get().count, 3);
});

test('项目任一根分类删除时停止全部同步，其他根目录和内容保留', async t => {
  const f = await twoWayFixture();
  t.after(() => f.db.close());
  const { a, b } = await selectTwoFolders(f);
  const bookmark = await f.bookmark('工作书签', 'https://project-root-guard.example/', a.id);
  await f.sync();
  f.config.autoDelete = true;
  f.db.prepare("DELETE FROM category WHERE catelog='生活'").run();
  await assert.rejects(f.sync(), /同步根分类已删除/);
  assert.ok(f.nodes.has(a.id) && f.nodes.has(b.id) && f.nodes.has(bookmark.id));
  assert.equal(f.db.prepare('SELECT COUNT(*) AS count FROM sites').get().count, 1);
});

test('首次提交前断网，根分类改名或被同名分类替代时保留下载记录和离线修改', async t => {
  const f = await twoWayFixture();
  t.after(() => f.db.close());
  const { b } = await selectTwoFolders(f);
  f.config.autoDelete = true;
  const categoryId = f.db.prepare("INSERT INTO category (catelog) VALUES ('生活') RETURNING id").get().id;
  const url = 'https://multi-first-apply.example/';
  const { id } = f.db.prepare('INSERT INTO sites (name,url,catelog_id) VALUES (?,?,?) RETURNING id').get('站点书签', url, categoryId);
  await assert.rejects(applyTwoWay(f.config, f.read, (config, body) => {
    if (body.mode === 'apply') throw new Error('提交前断网');
    return f.request(config, body);
  }, async () => true), /提交前断网/);
  const journal = structuredClone(f.storage.twoWayState);
  const downloaded = [...f.nodes.values()].find(node => node.url === url);
  assert.equal(downloaded.parentId, b.id);
  assert.equal(journal.links.folders[b.id], String(categoryId));
  await chrome.bookmarks.update(downloaded.id, { title: '离线改名' });
  f.db.prepare("UPDATE category SET catelog='改名后的生活' WHERE id=?").run(categoryId);
  await assert.rejects(f.preview(), /无法匹配原站点同步根分类/);
  const replacement = f.db.prepare("INSERT INTO category (catelog) VALUES ('生活') RETURNING id").get().id;
  await assert.rejects(f.sync(), /无法匹配原站点同步根分类/);
  assert.deepEqual(f.storage.twoWayState, journal);
  assert.equal(f.nodes.get(downloaded.id).title, '离线改名');
  assert.equal(f.db.prepare('SELECT revision FROM bookmark_sync_clients').get().revision, 0);
  f.db.prepare('DELETE FROM category WHERE id=?').run(replacement);
  f.db.prepare("UPDATE category SET catelog='生活' WHERE id=?").run(categoryId);
  await f.sync();
  assert.equal(f.db.prepare('SELECT name FROM sites WHERE id=?').get(id).name, '离线改名');
  assert.deepEqual((await f.preview()).pendingDeletions, []);
});

test('首次多根合并分批中断仍绑定完整范围，重试可续传且不重复创建', async t => {
  const f = await twoWayFixture();
  t.after(() => f.db.close());
  const folders = [];
  for (let i = 0; i < 10; i++) {
    const folder = await f.folder(`范围 ${i}`);
    folders.push(folder.id);
    await f.bookmark(`书签 ${i}`, `https://multi-batch-${i}.example/`, folder.id);
  }
  f.config.folderIds = folders;
  f.config.folderId = folders.slice().sort()[0];
  f.config.autoDelete = true;
  const lastRoot = folders.slice().sort().at(-1);
  const categoryId = f.db.prepare('INSERT INTO category (catelog) VALUES (?) RETURNING id').get(f.nodes.get(lastRoot).title).id;
  const remote = f.db.prepare('INSERT INTO sites (name,url,catelog_id) VALUES (?,?,?) RETURNING id')
    .get('从站点下载', 'https://multi-batch-remote.example/', categoryId);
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
  const downloaded = [...f.nodes.values()].find(node => node.url === 'https://multi-batch-remote.example/');
  assert.equal(downloaded.parentId, lastRoot);
  await chrome.bookmarks.update(downloaded.id, { title: '离线改名' });
  f.db.prepare('UPDATE category SET catelog = ? WHERE id = ?').run('站点根分类改名', categoryId);
  const changed = await f.read();
  const removed = changed.folderIds[0];
  changed.folderIds = changed.folderIds.slice(1);
  changed.folderId = changed.folderIds[0];
  changed.folders = changed.folders.filter(folder => folder.id !== removed);
  changed.bookmarks = changed.bookmarks.filter(bookmark => bookmark.parentId !== removed);
  assert.equal((await call(f.env, f.config.token, { mode: 'project', version: 2, snapshot: changed })).status, 409);
  assert.deepEqual((await f.preview()).pendingDeletions, []);
  await f.sync();
  assert.equal(f.db.prepare('SELECT COUNT(*) AS count FROM category').get().count, 10);
  assert.equal(f.db.prepare('SELECT COUNT(*) AS count FROM sites').get().count, 11);
  assert.equal(f.nodes.get(downloaded.id)?.title, '离线改名');
  assert.equal(f.db.prepare('SELECT name FROM sites WHERE id = ?').get(remote.id).name, '离线改名');
  assert.equal(f.db.prepare('SELECT folder_id FROM bookmark_sync_clients').get().folder_id, folders.slice().sort().join(','));
  const preview = await f.preview();
  assert.equal(preview.added, 0);
  assert.equal(preview.updated, 0);
});

test('首批保留了最后一个根的关联时，重试仍完成待提交的范围绑定', async t => {
  const f = await twoWayFixture();
  t.after(() => f.db.close());
  const folders = [];
  for (let i = 0; i < 7; i++) folders.push((await f.folder(`目录 ${i}`)).id);
  Object.assign(f.config, { folderIds: folders, folderId: folders[0] });
  f.db.prepare('INSERT INTO category (catelog) VALUES (?)').run('目录 6');
  await assert.rejects(applyTwoWay(f.config, f.read, async (config, body) => {
    const result = await f.request(config, body);
    if (body.mode === 'apply') {
      assert.equal(result.hasMore, true);
      throw new Error('提交后断网');
    }
    return result;
  }, async () => true), /提交后断网/);
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM bookmark_sync_folders').get().n, folders.length);
  assert.match(f.db.prepare('SELECT folder_id FROM bookmark_sync_clients').get().folder_id, /^pending:/);
  await f.sync();
  assert.equal(f.db.prepare('SELECT folder_id FROM bookmark_sync_clients').get().folder_id, folders.join(','));
});

test('两个浏览器内置根目录均保留名称，不向原生 API 提交改名', async t => {
  const f = await twoWayFixture();
  t.after(() => f.db.close());
  const second = await f.folder('其他书签', '0');
  f.config.folderIds = ['root', second.id];
  await f.sync();
  f.db.prepare("UPDATE category SET catelog=catelog || '新名称'").run();
  const preview = await f.preview();
  assert.equal(preview.skipped.filter(item => item.reason.includes('内置根文件夹')).length, 2);
  await f.sync();
  assert.equal(f.nodes.get('root').title, '我的书签');
  assert.equal(f.nodes.get(second.id).title, '其他书签');
});

test('后台多选保存去重，旧配置保留基线；已绑定范围变化或只读目录不保存', async t => {
  const f = await twoWayFixture();
  t.after(() => f.db.close());
  const listeners = {};
  const event = name => ({ addListener(listener) { listeners[name] = listener; } });
  chrome.runtime = { id: 'multiple-folders-test', onInstalled: event('installed'), onStartup: event('startup'), onMessage: event('message') };
  chrome.alarms = { onAlarm: event('alarm'), async create() {} };
  chrome.action = { onClicked: event('clicked') };
  chrome.permissions = { async contains() { return true; } };
  for (const name of ['onCreated', 'onChanged', 'onMoved', 'onRemoved', 'onChildrenReordered', 'onImportEnded']) {
    chrome.bookmarks[name] = event(name);
  }
  await import('../extension/background.js?multiple-folders-test');
  const send = folderIds => new Promise(resolve => listeners.message({ action: 'save', ...f.config, folderIds,
    autoDelete: false, newBookmarksPrivate: true }, { id: chrome.runtime.id }, resolve));
  f.storage.config = { ...f.config, version: 2, active: true, autoDelete: false, newBookmarksPrivate: true };
  f.storage.twoWayState = { links: { folders: { root: 'existing-category' } } };
  assert.equal((await send(['root'])).ok, true);
  assert.equal(f.storage.config.active, true);
  assert.deepEqual(f.storage.twoWayState.links.folders, { root: 'existing-category' });
  const a = await f.folder('工作', '0');
  const child = await f.folder('子文件夹', a.id);
  const b = await f.folder('生活', '0');
  assert.equal((await send([a.id, b.id])).ok, false, '同一授权码不能改变已绑定范围');
  assert.deepEqual(f.storage.config.folderIds, ['root']);
  f.config.token = 'iori_' + 'b'.repeat(64);
  assert.equal((await send([b.id, child.id, a.id])).ok, true);
  assert.deepEqual(f.storage.config.folderIds, [a.id, b.id].sort());
  assert.equal(f.storage.config.active, false);
  assert.equal(f.storage.twoWayState, undefined);
  f.storage.config.active = true;
  assert.equal((await send([b.id, a.id])).ok, true, '只调整选择顺序仍是同一范围');
  assert.equal(f.storage.config.active, true);
  f.nodes.get(b.id).unmodifiable = 'managed';
  assert.match((await send([a.id, b.id])).message, /受浏览器管理/);
  assert.equal((await send([])).ok, false);
});
