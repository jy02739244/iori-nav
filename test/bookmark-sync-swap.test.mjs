import test from 'node:test';
import assert from 'node:assert/strict';
import { twoWayFixture } from './helpers/sync-chrome-fixture.mjs';
import { applyTwoWay } from '../extension/sync-engine.js';
import { fixture, pair, snapshot, apply, preview } from './helpers/bookmark-sync-fixture.mjs';

test('离线互换文件夹名称保留分类 ID、内容和关联，重复同步收敛', async () => {
  const f = await twoWayFixture();
  const a = await f.folder('A');
  const b = await f.folder('B');
  const one = await f.bookmark('A内容', 'https://folder-swap.example/a', a.id);
  const two = await f.bookmark('B内容', 'https://folder-swap.example/b', b.id);
  await f.sync();
  const links = structuredClone(f.storage.twoWayState.links);
  await chrome.bookmarks.update(a.id, { title: '临时' });
  await chrome.bookmarks.update(b.id, { title: 'A' });
  await chrome.bookmarks.update(a.id, { title: 'B' });
  for (let pass = 0; pass < 2; pass++) {
    await f.sync();
    assert.equal(f.db.prepare('SELECT catelog FROM category WHERE id=?').get(links.folders[a.id]).catelog, 'B');
    assert.equal(f.db.prepare('SELECT catelog FROM category WHERE id=?').get(links.folders[b.id]).catelog, 'A');
    assert.equal(f.db.prepare('SELECT catelog_id FROM sites WHERE id=?').get(links.bookmarks[one.id]).catelog_id, Number(links.folders[a.id]));
    assert.equal(f.db.prepare('SELECT catelog_id FROM sites WHERE id=?').get(links.bookmarks[two.id]).catelog_id, Number(links.folders[b.id]));
    assert.deepEqual(f.storage.twoWayState.links, links);
  }
  assert.equal((await f.preview()).conflicts.length, 0);
  f.db.close();
});

test('离线互换书签网址保留 ID 和项目元数据，重复同步收敛', async () => {
  const f = await twoWayFixture();
  const a = await f.bookmark('A', 'https://url-swap.example/a');
  const b = await f.bookmark('B', 'https://url-swap.example/b');
  await f.sync();
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM sites WHERE url_key = url').get().n, 2);
  const links = structuredClone(f.storage.twoWayState.links.bookmarks);
  f.db.prepare('UPDATE sites SET desc=?,logo=? WHERE id=?').run('保留描述', 'https://icon.example/a', links[a.id]);
  await chrome.bookmarks.update(a.id, { url: 'https://url-swap.example/tmp' });
  await chrome.bookmarks.update(b.id, { url: a.url });
  await chrome.bookmarks.update(a.id, { url: b.url });
  for (let pass = 0; pass < 2; pass++) {
    await f.sync();
    assert.equal(f.db.prepare('SELECT url FROM sites WHERE id=?').get(links[a.id]).url, b.url);
    assert.equal(f.db.prepare('SELECT url FROM sites WHERE id=?').get(links[b.id]).url, a.url);
    assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM sites WHERE url_key = url').get().n, 2);
    assert.deepEqual(f.storage.twoWayState.links.bookmarks, links);
  }
  assert.equal(f.db.prepare('SELECT desc,logo,is_private FROM sites WHERE id=?').get(links[a.id]).desc, '保留描述');
  assert.equal(f.db.prepare('SELECT logo FROM sites WHERE id=?').get(links[a.id]).logo, 'https://icon.example/a');
  assert.equal(f.db.prepare('SELECT is_private FROM sites WHERE id=?').get(links[a.id]).is_private, 1);
  f.db.close();
});

test('跨分类批次的名称和父级轮换在提交响应丢失后仍保留独立分类', async t => {
  for (const field of ['name', 'parent']) {
    await t.test(field, async () => {
      const f = await twoWayFixture();
      const parents = [];
      const folders = [];
      const bookmarks = [];
      for (let i = 0; i < 12; i++) {
        if (field === 'parent') parents.push(await f.folder(`父级${i}`));
        folders.push(await f.folder(field === 'name' ? `分类${i}` : '同名子级', parents[i]?.id));
        bookmarks.push(await f.bookmark(`内容${i}`, `https://folder-rotate.example/${i}`, folders[i].id));
      }
      await f.sync();
      const baseline = structuredClone(f.storage.twoWayState);
      const links = baseline.links;
      for (let i = 0; i < folders.length; i++) {
        if (field === 'name') await chrome.bookmarks.update(folders[i].id, { title: `分类${(i + 1) % folders.length}` });
        else await chrome.bookmarks.move(folders[i].id, { parentId: parents[(i + 1) % parents.length].id });
      }
      let interrupted = false;
      await assert.rejects(applyTwoWay(f.config, f.read, async (config, body) => {
        const result = await f.request(config, body);
        if (body.mode === 'apply' && !interrupted) {
          interrupted = true;
          assert.equal(result.hasMore, true);
          throw new Error('提交响应丢失');
        }
        return result;
      }, async () => true), /提交响应丢失/);
      assert.deepEqual(f.storage.twoWayState, baseline);
      for (let pass = 0; pass < 2; pass++) {
        await f.sync();
        for (let i = 0; i < folders.length; i++) {
          const row = f.db.prepare('SELECT * FROM category WHERE id=?').get(links.folders[folders[i].id]);
          assert.ok(row);
          if (field === 'name') assert.equal(row.catelog, `分类${(i + 1) % folders.length}`);
          else assert.equal(row.parent_id, Number(links.folders[parents[(i + 1) % parents.length].id]));
          assert.equal(f.db.prepare('SELECT catelog_id FROM sites WHERE id=?').get(links.bookmarks[bookmarks[i].id]).catelog_id, row.id);
        }
        assert.deepEqual(f.storage.twoWayState.links, links);
      }
      assert.equal((await f.preview()).details.length, 0);
      f.db.close();
    });
  }
});

test('旧版同步同样按最终名称处理文件夹互换', async () => {
  const { db, env } = fixture();
  const { token } = await pair(env);
  const data = snapshot([], [
    { id: 'root', name: '我的书签', index: 0 },
    { id: 'a', name: 'A', parentId: 'root', index: 0 },
    { id: 'b', name: 'B', parentId: 'root', index: 1 },
  ]);
  assert.equal((await apply(env, token, data)).status, 200);
  const a = db.prepare("SELECT id FROM category WHERE catelog='A'").get().id;
  const b = db.prepare("SELECT id FROM category WHERE catelog='B'").get().id;
  data.folders[1].name = 'B';
  data.folders[2].name = 'A';
  assert.equal((await apply(env, token, data)).status, 200);
  assert.equal(db.prepare('SELECT catelog FROM category WHERE id=?').get(a).catelog, 'B');
  assert.equal(db.prepare('SELECT catelog FROM category WHERE id=?').get(b).catelog, 'A');
  assert.equal((await preview(env, token, data)).updated, 0);
  db.close();
});

test('网址轮换跨 200 条及绑定大小限制时整组原子提交，失败后整组回滚', async t => {
  for (const largeUrls of [false, true]) {
    await t.test(largeUrls ? '绑定大小' : '200条边界', async () => {
      const f = await twoWayFixture();
      const bookmarks = [];
      const count = largeUrls ? 180 : 405;
      for (let i = 0; i < count; i++) bookmarks.push(await f.bookmark(largeUrls ? '长'.repeat(200) : `书签${i}`,
        `https://url-rotate.example/${i}${largeUrls ? 'x'.repeat(1900) : ''}`));
      await f.sync();
      const baseline = structuredClone(f.storage.twoWayState);
      for (let i = 0; i < count; i++) await chrome.bookmarks.update(bookmarks[i].id, { url: bookmarks[(i + 1) % count].url });
      const prepare = f.env.NAV_DB.prepare;
      const writes = new Map();
      f.env.NAV_DB.prepare = sql => {
        const statement = prepare(sql);
        if (/^UPDATE sites SET\s+name = CASE/.test(sql)) {
          const bind = statement.bind;
          statement.bind = (...values) => {
            assert.ok(Buffer.byteLength(values[0]) <= 1500000);
            writes.set(statement, JSON.parse(values[0]).length);
            return bind.call(statement, ...values);
          };
        }
        return statement;
      };
      const batch = f.env.NAV_DB.batch;
      let failed = false;
      f.env.NAV_DB.batch = statements => {
        const indexes = statements.flatMap((statement, index) => writes.has(statement) ? [index] : []);
        assert.ok(indexes.length > 1);
        assert.equal(indexes.reduce((sum, index) => sum + writes.get(statements[index]), 0), count);
        if (!failed) {
          failed = true;
          statements.splice(indexes[1], 0, prepare("INSERT INTO bookmark_sync_delete_guards (id,is_current) VALUES ('swap-test',0)"));
        }
        return batch(statements);
      };
      await assert.rejects(f.sync(), /已变化，请重新预览/);
      assert.deepEqual(f.storage.twoWayState, baseline);
      assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM sites WHERE url_key = url').get().n, count);
      for (const bookmark of bookmarks) assert.equal(f.db.prepare('SELECT url FROM sites WHERE id=?')
        .get(baseline.links.bookmarks[bookmark.id]).url, bookmark.url);
      await f.sync();
      f.env.NAV_DB.batch = batch;
      for (let i = 0; i < count; i++) assert.equal(f.db.prepare('SELECT url FROM sites WHERE id=?')
        .get(baseline.links.bookmarks[bookmarks[i].id]).url, bookmarks[(i + 1) % count].url);
      assert.equal(f.db.prepare('SELECT COUNT(DISTINCT url) AS n FROM sites').get().n, count);
      assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM sites WHERE url_key = url').get().n, count);
      await f.sync();
      assert.equal((await f.preview()).details.length, 0);
      f.db.close();
    });
  }
});

test('新增书签可使用依赖链释放的旧网址，更新和新增跨批次一起提交', async () => {
  const f = await twoWayFixture();
  const bookmarks = [];
  for (let i = 0; i < 205; i++) bookmarks.push(await f.bookmark(`原书签${i}`, `https://url-chain.example/${i}`));
  await f.sync();
  const links = structuredClone(f.storage.twoWayState.links.bookmarks);
  for (let i = 0; i < bookmarks.length; i++) await chrome.bookmarks.update(bookmarks[i].id,
    { url: bookmarks[i + 1]?.url || 'https://url-chain.example/free' });
  const added = await f.bookmark('新书签', bookmarks[0].url);
  await f.sync();
  for (let i = 0; i < bookmarks.length; i++) assert.equal(f.db.prepare('SELECT url FROM sites WHERE id=?')
    .get(links[bookmarks[i].id]).url, bookmarks[i + 1]?.url || 'https://url-chain.example/free');
  assert.notEqual(f.storage.twoWayState.links.bookmarks[added.id], links[bookmarks[0].id]);
  assert.equal(f.db.prepare('SELECT COUNT(DISTINCT url) AS n FROM sites').get().n, 206);
  await f.sync();
  assert.equal((await f.preview()).details.length, 0);
  f.db.close();
});

test('冲突阻止释放旧网址时整条依赖链保留，解决冲突后继续同步', async () => {
  const f = await twoWayFixture();
  const bookmarks = [];
  for (let i = 0; i < 3; i++) bookmarks.push(await f.bookmark(`书签${i}`, `https://blocked-chain.example/${i}`));
  await f.sync();
  const links = structuredClone(f.storage.twoWayState.links.bookmarks);
  for (let i = 0; i < bookmarks.length; i++) await chrome.bookmarks.update(bookmarks[i].id,
    { url: bookmarks[i + 1]?.url || 'https://blocked-chain.example/free' });
  await chrome.bookmarks.update(bookmarks[2].id, { title: 'Chrome名称' });
  f.db.prepare('UPDATE sites SET name=? WHERE id=?').run('项目名称', links[bookmarks[2].id]);
  for (let pass = 0; pass < 2; pass++) {
    await f.sync();
    for (const bookmark of bookmarks) assert.equal(f.db.prepare('SELECT url FROM sites WHERE id=?').get(links[bookmark.id]).url, bookmark.url);
    assert.equal((await f.preview()).conflicts.length, 1);
  }
  const conflict = (await f.preview()).conflicts[0];
  await f.sync({ resolutions: { [conflict.id]: 'chrome' } });
  for (let i = 0; i < bookmarks.length; i++) assert.equal(f.db.prepare('SELECT url FROM sites WHERE id=?')
    .get(links[bookmarks[i].id]).url, bookmarks[i + 1]?.url || 'https://blocked-chain.example/free');
  assert.equal((await f.preview()).conflicts.length, 0);
  f.db.close();
});

test('真实重复和范围外网址仍被保护，末尾斜杠也算重复', async () => {
  const f = await twoWayFixture();
  const a = await f.bookmark('A', 'https://actual-duplicate.example/a');
  const b = await f.bookmark('B', 'https://actual-duplicate.example/b');
  const c = await f.bookmark('C', 'https://actual-duplicate.example/c');
  await f.sync();
  const links = structuredClone(f.storage.twoWayState.links.bookmarks);
  const outside = f.db.prepare("INSERT INTO category (catelog) VALUES ('范围外') RETURNING id").get().id;
  f.db.prepare('INSERT INTO sites (name,url,catelog_id) VALUES (?,?,?)').run('范围外书签', 'https://outside-duplicate.example/path/', outside);
  await chrome.bookmarks.update(a.id, { url: 'https://actual-duplicate.example/new' });
  await chrome.bookmarks.update(b.id, { url: 'https://actual-duplicate.example/new/' });
  await chrome.bookmarks.update(c.id, { url: 'https://outside-duplicate.example/path' });
  await f.sync();
  assert.equal(f.db.prepare('SELECT url FROM sites WHERE id=?').get(links[a.id]).url, 'https://actual-duplicate.example/new');
  assert.equal(f.db.prepare('SELECT url FROM sites WHERE id=?').get(links[b.id]).url, b.url);
  assert.equal(f.db.prepare('SELECT url FROM sites WHERE id=?').get(links[c.id]).url, c.url);
  assert.equal(f.db.prepare('SELECT url FROM sites WHERE catelog_id=?').get(outside).url, 'https://outside-duplicate.example/path/');
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM sites').get().n, 4);
  f.db.close();
});

test('等价网址冲突跳过整条更新时，本机改名仍参与下一轮冲突判断', async t => {
  for (const hasOtherWrite of [false, true]) await t.test(hasOtherWrite ? '同时提交其他项' : '没有其他写入', async t => {
    const f = await twoWayFixture();
    t.after(() => f.db.close());
    const local = await f.bookmark('原名', 'https://duplicate.example/old');
    const owner = await f.bookmark('占用', 'https://duplicate.example/taken');
    await f.sync();
    const siteId = f.storage.twoWayState.links.bookmarks[local.id];
    await chrome.bookmarks.update(local.id, { title: '本机改名', url: owner.url + '///' });
    if (hasOtherWrite) await f.bookmark('其他书签', 'https://other.example/');
    const result = await f.sync();
    assert.ok(result.preview.skipped.some(item => item.id === local.id));
    assert.equal(f.db.prepare('SELECT name FROM sites WHERE id=?').get(siteId).name, '原名');
    f.db.prepare("UPDATE sites SET name='项目改名' WHERE id=?").run(siteId);
    const { preview } = await f.sync();
    assert.deepEqual(preview.conflicts.map(item => item.id), [`bookmarks:${local.id}:name`]);
    assert.equal(f.nodes.get(local.id).title, '本机改名');
    await chrome.bookmarks.update(local.id, { url: local.url });
    await f.sync({ resolutions: { [`bookmarks:${local.id}:name`]: 'chrome' } });
    assert.equal(f.db.prepare('SELECT name FROM sites WHERE id=?').get(siteId).name, '本机改名');
    assert.deepEqual((await f.preview()).conflicts, []);
  });
});

test('已关联书签争用同一新网址时，重排文件夹不会改变预览选中的书签', async t => {
  const f = await twoWayFixture();
  t.after(() => f.db.close());
  const a = await f.folder('A');
  const b = await f.folder('B');
  const first = await f.bookmark('先建', 'https://example.com/a', a.id);
  const second = await f.bookmark('后建', 'https://example.com/b', b.id);
  await f.sync();
  const links = f.storage.twoWayState.links.bookmarks;
  const target = 'https://example.com/new';
  await chrome.bookmarks.update(first.id, { url: target });
  await chrome.bookmarks.update(second.id, { url: target + '/' });
  f.db.exec('UPDATE category SET sort_order=1-sort_order WHERE parent_id>0');
  const before = await f.preview();
  assert.deepEqual(before.details.filter(item => item.kind === 'bookmark').map(item => item.id), [first.id]);
  assert.deepEqual(before.skipped.map(item => item.id), [second.id]);
  const { preview } = await f.sync({ digest: before.chromeDigest, projectDigest: before.projectDigest });
  assert.deepEqual(f.nodes.get('root').children, [b.id, a.id]);
  const site = f.db.prepare('SELECT url FROM sites WHERE id=?');
  assert.equal(site.get(links[first.id]).url, target);
  assert.equal(site.get(links[second.id]).url, second.url);
  assert.deepEqual(preview.skipped.map(item => item.id), [second.id]);
});

test('本机改址被占用时，预览和提交都延后同一书签的站点改名和移动', async t => {
  const f = await twoWayFixture();
  t.after(() => f.db.close());
  const local = await f.bookmark('原名', 'https://example.com/a');
  const owner = await f.bookmark('占用', 'https://example.com/b');
  const folder = await f.folder('目标');
  await f.sync();
  const links = f.storage.twoWayState.links;
  const id = links.bookmarks[local.id];
  await chrome.bookmarks.update(local.id, { url: owner.url + '/' });
  f.db.prepare("UPDATE sites SET name='站点改名',catelog_id=? WHERE id=?").run(links.folders[folder.id], id);
  const before = await f.preview();
  assert.ok(before.skipped.some(item => item.id === local.id));
  assert.ok(!before.details.some(item => item.id === local.id));
  await f.sync();
  assert.equal(f.nodes.get(local.id).title, local.title);
  assert.equal(f.nodes.get(local.id).parentId, local.parentId);
  f.db.prepare("UPDATE sites SET name='站点再次改名' WHERE id=?").run(id);
  await chrome.bookmarks.update(local.id, { url: local.url });
  const { preview } = await f.sync();
  assert.deepEqual(preview.conflicts, []);
  assert.equal(f.nodes.get(local.id).title, '站点再次改名');
  assert.equal(f.nodes.get(local.id).parentId, folder.id);
  await chrome.bookmarks.update(local.id, { title: local.title });
  await f.sync();
  assert.equal(f.db.prepare('SELECT name FROM sites WHERE id=?').get(id).name, local.title);
});

test('已关联书签同时上传和下载时，两个方向都预览合并后的名称和网址', async t => {
  for (const uploadUrl of [false, true]) await t.test(uploadUrl ? '本机改址' : '本机改名', async t => {
    const f = await twoWayFixture();
    t.after(() => f.db.close());
    const local = await f.bookmark('原名', 'https://example.com/old');
    await f.sync();
    const title = '新名称';
    const url = 'https://example.com/new';
    await chrome.bookmarks.update(local.id, uploadUrl ? { url } : { title });
    if (uploadUrl) f.db.prepare('UPDATE sites SET name=?').run(title);
    else f.db.prepare('UPDATE sites SET url=?').run(url);
    const before = await f.preview();
    assert.deepEqual(before.details.map(item => [item.direction, item.name, item.url]),
      [['project', title, url], ['chrome', title, url]]);
    assert.equal(before.updated, 2);
    const { preview } = await f.sync({ digest: before.chromeDigest, projectDigest: before.projectDigest });
    assert.deepEqual(preview.details, []);
    assert.deepEqual(Object.values(f.db.prepare('SELECT name,url FROM sites').get()), [title, url]);
    assert.equal(f.nodes.get(local.id).title, title);
    assert.equal(f.nodes.get(local.id).url, url);
  });
});
