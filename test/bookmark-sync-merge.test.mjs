import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchBookmarkExport, validateBookmarkExportForImport } from '../functions/lib/bookmark-export.js';
import { fixture, pair, snapshot, preview, apply } from './helpers/bookmark-sync-fixture.mjs';

test('同名项目分类和 Chrome 同级文件夹直接合并，设置保留且备份可恢复', async () => {
  const { db, env } = fixture();
  const { token } = await pair(env);
  db.exec("INSERT INTO category (catelog, sort_order) VALUES ('我的书签', 99); INSERT INTO sites (name, url, desc, catelog_id) VALUES ('原书签', 'https://manual.example', '保留描述', 1)");
  const data = snapshot([
    { id: 'one', name: '工作一', url: 'https://one.example', parentId: 'child-1' },
    { id: 'two', name: '工作二', url: 'https://two.example', parentId: 'child-2' },
    { id: 'nested', name: '嵌套', url: 'https://nested.example', parentId: 'nested-2' },
  ], [
    { id: 'root', name: '我的书签', index: 0 },
    { id: 'child-1', name: '工作', parentId: 'root', index: 0 },
    { id: 'child-2', name: '工作', parentId: 'root', index: 1 },
    { id: 'nested-1', name: '资料', parentId: 'child-1', index: 0 },
    { id: 'nested-2', name: '资料', parentId: 'child-2', index: 0 },
  ]);
  const current = await preview(env, token, data);
  assert.deepEqual(current.details.filter(item => item.kind === 'folder').map(item => item.name), ['我的书签', '工作', '工作', '资料', '资料']);
  assert.equal(current.details[0].action, 'merge');
  assert.equal((await apply(env, token, data, [], current)).status, 200);
  const root = db.prepare('SELECT * FROM category WHERE id = 1').get();
  assert.equal(root.catelog, '我的书签');
  assert.equal(root.sync_key, null);
  assert.equal(root.is_private, 0);
  assert.equal(root.sort_order, 99);
  assert.equal(db.prepare('SELECT COUNT(*) AS total FROM category').get().total, 3);
  assert.equal(db.prepare('SELECT COUNT(*) AS total FROM bookmark_sync_folders').get().total, 5);
  const work = db.prepare("SELECT id FROM category WHERE catelog = '工作'").get();
  assert.equal(db.prepare("SELECT COUNT(*) AS total FROM sites WHERE catelog_id = ?").get(work.id).total, 2);
  assert.equal(db.prepare('SELECT is_private, desc FROM sites WHERE id = 1').get().desc, '保留描述');
  assert.equal(db.prepare('SELECT is_private FROM sites WHERE id = 1').get().is_private, 0);
  assert.equal(validateBookmarkExportForImport(await fetchBookmarkExport(env, { includePrivate: true })).ok, true);
  assert.equal((await preview(env, token, data)).updated, 0);
  assert.equal((await apply(env, token, data)).status, 200);
  assert.equal(db.prepare('SELECT COUNT(*) AS total FROM sites').get().total, 4);
  db.close();
});

test('共享文件夹改名只调整该来源，子分类和书签随来源移动', async () => {
  const { db, env } = fixture();
  const { token } = await pair(env);
  const data = snapshot([
    { id: 'one', name: '工作一', url: 'https://one.example', parentId: 'child-1' },
    { id: 'two', name: '工作二', url: 'https://two.example', parentId: 'child-2' },
    { id: 'nested', name: '嵌套', url: 'https://nested.example', parentId: 'nested-1' },
  ], [
    { id: 'root', name: '我的书签', index: 0 },
    { id: 'child-1', name: '工作', parentId: 'root', index: 0 },
    { id: 'child-2', name: '工作', parentId: 'root', index: 1 },
    { id: 'nested-1', name: '资料', parentId: 'child-1', index: 0 },
  ]);
  await apply(env, token, data);
  const workId = db.prepare("SELECT id FROM category WHERE catelog = '工作'").get().id;
  data.folders[1].name = '生活';
  assert.equal((await apply(env, token, data)).status, 200);
  const lifeId = db.prepare("SELECT id FROM category WHERE catelog = '生活'").get().id;
  assert.notEqual(lifeId, workId);
  assert.equal(db.prepare("SELECT catelog_id FROM sites WHERE name = '工作一'").get().catelog_id, lifeId);
  assert.equal(db.prepare("SELECT catelog_id FROM sites WHERE name = '工作二'").get().catelog_id, workId);
  assert.equal(db.prepare("SELECT parent_id FROM category WHERE catelog = '资料'").get().parent_id, lifeId);
  assert.equal((await preview(env, token, data)).updated, 0);
  db.close();
});

test('重名改名合并整棵分类，原有书签、待审核项及私密状态保留', async () => {
  const { db, env } = fixture();
  const { token } = await pair(env);
  const data = snapshot([{ id: 'one', name: '来源书签', url: 'https://source.example', parentId: 'nested' }], [
    { id: 'root', name: '我的书签', index: 0 },
    { id: 'child', name: '工作', parentId: 'root', index: 0 },
    { id: 'nested', name: '资料', parentId: 'child', index: 0 },
  ]);
  await apply(env, token, data);
  const rootId = db.prepare("SELECT id FROM category WHERE catelog = '我的书签'").get().id;
  db.prepare('UPDATE category SET is_private = 0 WHERE id = ?').run(rootId);
  const workId = db.prepare("SELECT id FROM category WHERE catelog = '工作'").get().id;
  db.prepare("INSERT INTO category (catelog, parent_id) VALUES ('生活', ?)").run(rootId);
  const lifeId = Number(db.prepare('SELECT last_insert_rowid() AS id').get().id);
  db.prepare("INSERT INTO category (catelog, parent_id) VALUES ('资料', ?)").run(lifeId);
  const targetId = Number(db.prepare('SELECT last_insert_rowid() AS id').get().id);
  db.prepare("INSERT INTO sites (name, url, desc, logo, catelog_id, is_private) VALUES ('手动书签', 'https://manual.example', '原描述', 'https://icons.example/logo', ?, 0)").run(targetId);
  db.prepare("INSERT INTO sites (name, url, catelog_id, is_private) VALUES ('来源手动书签', 'https://source-manual.example', ?, 1)").run(workId);
  db.prepare("INSERT INTO pending_sites (name, url, catelog_id) VALUES ('待审核', 'https://pending.example', ?)").run(workId);
  data.folders[1].name = '生活';
  let result = await apply(env, token, data);
  for (let pass = 0; result.body.data.hasMore && pass < 10; pass++) result = await apply(env, token, data);
  assert.equal(result.status, 200);
  assert.equal(result.body.data.hasMore, false);
  assert.equal(db.prepare("SELECT COUNT(*) AS total FROM category WHERE catelog = '资料'").get().total, 1);
  assert.equal(db.prepare("SELECT catelog_id FROM sites WHERE name = '来源书签'").get().catelog_id, targetId);
  assert.equal(db.prepare("SELECT is_private FROM sites WHERE name = '来源书签'").get().is_private, 1);
  const manual = db.prepare("SELECT * FROM sites WHERE name = '手动书签'").get();
  assert.equal(manual.desc, '原描述');
  assert.equal(manual.logo, 'https://icons.example/logo');
  assert.equal(db.prepare("SELECT catelog_id FROM sites WHERE name = '来源手动书签'").get().catelog_id, lifeId);
  assert.equal(db.prepare('SELECT catelog_id FROM pending_sites').get().catelog_id, lifeId);
  assert.equal(db.prepare('SELECT id FROM category WHERE id = ?').get(workId), undefined);
  assert.equal((await preview(env, token, data)).updated, 0);
  assert.equal(validateBookmarkExportForImport(await fetchBookmarkExport(env, { includePrivate: true })).ok, true);
  db.close();
});

test('旧版自动后缀在下次同步恢复原名或递归合并，不误改 Chrome 原本的名称', async () => {
  const { db, env } = fixture();
  const { id, token } = await pair(env);
  const data = snapshot([{ id: 'link', name: '旧版书签', url: 'https://old.example', parentId: 'child' }], [
    { id: 'root', name: '我的书签', parentId: null, index: 0 },
    { id: 'child', name: '工作', parentId: 'root', index: 0 },
    { id: 'real-suffix', name: '资料（同步）', parentId: 'root', index: 1 },
  ]);
  db.exec("INSERT INTO category (catelog) VALUES ('我的书签'); INSERT INTO category (catelog, parent_id) VALUES ('工作', 1)");
  db.prepare('INSERT INTO category (catelog, is_private, sync_key, sync_data) VALUES (?, 1, ?, ?)').run('我的书签（同步）', id + ':root', JSON.stringify(data.folders[0]));
  const rootId = Number(db.prepare('SELECT last_insert_rowid() AS id').get().id);
  db.prepare('INSERT INTO category (catelog, parent_id, is_private, sync_key, sync_data) VALUES (?, ?, 1, ?, ?)').run('工作（同步2）', rootId, id + ':child', JSON.stringify(data.folders[1]));
  const childId = Number(db.prepare('SELECT last_insert_rowid() AS id').get().id);
  db.prepare('INSERT INTO sites (name, url, catelog_id, is_private, sync_key, sync_data) VALUES (?, ?, ?, 1, ?, ?)').run('旧版书签', 'https://old.example', childId, id + ':link', JSON.stringify({ ...data.bookmarks[0], index: 0 }));
  const current = await preview(env, token, data);
  assert.ok(db.prepare("SELECT id FROM category WHERE catelog = '我的书签（同步）'").get());
  assert.equal((await apply(env, token, data, [], current)).status, 200);
  assert.equal(db.prepare('SELECT COUNT(*) AS total FROM category').get().total, 3);
  assert.equal(db.prepare('SELECT catelog_id FROM sites').get().catelog_id, 2);
  assert.equal(db.prepare('SELECT is_private FROM sites').get().is_private, 1);
  assert.ok(db.prepare("SELECT id FROM category WHERE catelog = '资料（同步）'").get());
  assert.equal((await preview(env, token, data)).updated, 0);
  db.close();
});

test('删除一个共享来源只删除确认的书签，其他来源及项目分类保留', async () => {
  const { db, env } = fixture();
  const { token } = await pair(env);
  const data = snapshot([
    { id: 'one', name: '一', url: 'https://one.example', parentId: 'child-1' },
    { id: 'two', name: '二', url: 'https://two.example', parentId: 'child-2' },
  ], [
    { id: 'root', name: '我的书签', index: 0 },
    { id: 'child-1', name: '工作', parentId: 'root', index: 0 },
    { id: 'child-2', name: '工作', parentId: 'root', index: 1 },
  ]);
  await apply(env, token, data);
  data.folders.splice(1, 1);
  data.bookmarks.splice(0, 1);
  assert.equal((await apply(env, token, data, ['one', 'child-1'])).status, 200);
  assert.equal(db.prepare('SELECT name FROM sites').get().name, '二');
  assert.equal(db.prepare("SELECT COUNT(*) AS total FROM category WHERE catelog = '工作'").get().total, 1);
  assert.equal((await preview(env, token, data)).pendingDeletions.length, 0);
  data.folders.splice(1, 1);
  data.bookmarks.splice(0, 1);
  assert.equal((await apply(env, token, data, ['two', 'child-2'])).status, 200);
  assert.equal(db.prepare('SELECT COUNT(*) AS total FROM category').get().total, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS total FROM bookmark_sync_folders').get().total, 1);
  db.close();
});

test('不同连接可以合并同名分类，各自更新及确认删除互不影响', async () => {
  const { db, env } = fixture();
  const first = await pair(env);
  const second = await pair(env);
  const data1 = snapshot();
  const data2 = snapshot([{ id: 'second', name: '另一来源', url: 'https://second.example', parentId: 'root' }]);
  data2.sourceId = 'browser-2';
  await apply(env, first.token, data1);
  assert.equal((await apply(env, second.token, data2)).status, 200);
  assert.equal(db.prepare('SELECT COUNT(*) AS total FROM category').get().total, 1);
  data1.bookmarks = [];
  await apply(env, first.token, data1, ['link']);
  assert.equal(db.prepare('SELECT name FROM sites').get().name, '另一来源');
  data2.bookmarks[0].name = '另一来源改名';
  await apply(env, second.token, data2);
  assert.equal(db.prepare('SELECT name FROM sites').get().name, '另一来源改名');
  db.close();
});

test('共享来源分批改名后继续搬迁书签和子分类，重复同步保持幂等', async () => {
  const { db, env } = fixture();
  const { token } = await pair(env);
  const data = snapshot([
    { id: 'one', name: '一', url: 'https://one.example', parentId: 'child-1' },
    { id: 'two', name: '二', url: 'https://two.example', parentId: 'child-2' },
  ], [
    { id: 'root', name: '我的书签', index: 0 },
    { id: 'child-1', name: '工作', parentId: 'root', index: 0 },
    { id: 'child-2', name: '工作', parentId: 'root', index: 1 },
  ]);
  for (let i = 0; i < 12; i++) {
    data.folders.push({ id: `nested-${i}`, name: `子级${i}`, parentId: 'child-1', index: i });
    data.bookmarks.push({ id: `nested-site-${i}`, name: `子级书签${i}`, url: `https://nested${i}.example`, parentId: `nested-${i}` });
  }
  async function finish() {
    let result;
    for (let pass = 0; pass < 20; pass++) {
      result = await apply(env, token, data);
      assert.equal(result.status, 200);
      if (!result.body.data.hasMore) return;
    }
    assert.fail('同步未能完成');
  }
  await finish();
  data.folders[1].name = '生活';
  await finish();
  const lifeId = db.prepare("SELECT id FROM category WHERE catelog = '生活'").get().id;
  const workId = db.prepare("SELECT id FROM category WHERE catelog = '工作'").get().id;
  assert.equal(db.prepare("SELECT catelog_id FROM sites WHERE name = '一'").get().catelog_id, lifeId);
  assert.equal(db.prepare("SELECT catelog_id FROM sites WHERE name = '二'").get().catelog_id, workId);
  assert.equal(db.prepare("SELECT COUNT(*) AS total FROM category WHERE parent_id = ?").get(lifeId).total, 12);
  assert.equal(db.prepare('SELECT COUNT(*) AS total FROM sites').get().total, 14);
  assert.equal((await preview(env, token, data)).updated, 0);
  assert.equal(validateBookmarkExportForImport(await fetchBookmarkExport(env, { includePrivate: true })).ok, true);
  db.close();
});

test('公开分类合并到私密分类时，书签和整棵子树保持私密约束', async () => {
  const { db, env } = fixture();
  const { token } = await pair(env);
  const data = snapshot([{ id: 'link', name: '公开来源', url: 'https://public-source.example', parentId: 'nested' }], [
    { id: 'root', name: '我的书签', index: 0 },
    { id: 'child', name: '公开来源', parentId: 'root', index: 0 },
    { id: 'nested', name: '子级', parentId: 'child', index: 0 },
  ]);
  await apply(env, token, data);
  db.exec('UPDATE category SET is_private = 0; UPDATE sites SET is_private = 0');
  const rootId = db.prepare("SELECT id FROM category WHERE catelog = '我的书签'").get().id;
  const sourceId = db.prepare("SELECT id FROM category WHERE catelog = '公开来源'").get().id;
  db.prepare("INSERT INTO category (catelog, parent_id, is_private) VALUES ('私密目标', ?, 1)").run(rootId);
  db.prepare("INSERT INTO sites (name, url, catelog_id, is_private) VALUES ('根书签', 'https://source-root.example', ?, 0)").run(sourceId);
  data.folders[1].name = '私密目标';
  assert.equal((await apply(env, token, data)).status, 200);
  assert.equal(db.prepare("SELECT is_private FROM category WHERE catelog = '子级'").get().is_private, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS total FROM sites WHERE is_private = 0').get().total, 0);
  assert.equal((await preview(env, token, data)).updated, 0);
  db.close();
});

test('合并到历史 NULL 标记的分类时保留来源分类及书签的私密设置', async t => {
  const { db, env } = fixture();
  t.after(() => db.close());
  const { token } = await pair(env);
  const data = snapshot([{ id: 'link', name: '书签', url: 'https://example.com', parentId: 'child' }], [
    { id: 'root', name: '我的书签', index: 0 },
    { id: 'child', name: '私密来源', parentId: 'root', index: 0 },
    { id: 'nested', name: '私密子级', parentId: 'child', index: 0 },
  ]);
  assert.equal((await apply(env, token, data)).status, 200);
  db.exec(`UPDATE category SET is_private=0 WHERE parent_id=0;
    INSERT INTO category (catelog, parent_id, is_private) SELECT '历史目标', id, NULL FROM category WHERE parent_id=0`);
  data.folders[1].name = '历史目标';
  assert.equal((await apply(env, token, data)).status, 200);
  assert.deepEqual(Object.values(db.prepare('SELECT catelog_name, is_private FROM sites').get()), ['历史目标', 1]);
  assert.equal(db.prepare("SELECT is_private FROM category WHERE catelog='私密子级'").get().is_private, 1);
});
