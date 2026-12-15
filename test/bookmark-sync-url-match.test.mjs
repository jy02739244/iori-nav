import test from 'node:test';
import assert from 'node:assert/strict';
import { applyTwoWay, previewTwoWay } from '../extension/sync-engine.js';
import { twoWayFixture } from './helpers/sync-chrome-fixture.mjs';

const base = 'https://example.com/a';

async function withSite(t, index = 0) {
  const f = await twoWayFixture();
  t.after(() => f.db.close());
  await f.sync();
  const root = f.storage.twoWayState.links.folders.root;
  const site = f.db.prepare(`INSERT INTO sites (name,url,url_key,catelog_id,is_private,sort_order)
    VALUES ('站点原名',?,?,?,1,?) RETURNING id`).get(base, base, root, index);
  return { f, root, siteId: String(site.id) };
}

test('首次同步重排后，只有预览选中的浏览器书签接收改名和自动删除', async t => {
  for (const [firstUrl, secondUrl] of [[base + '//', base + '///'], [base, base]]) {
    await t.test(`${firstUrl} 和 ${secondUrl}`, async t => {
      const { f, root, siteId } = await withSite(t, 2);
      f.config.autoDelete = true;
      const first = await f.bookmark('待关联', firstUrl);
      const second = await f.bookmark('独立副本', secondUrl);
      for (let index = 0; index < 2; index++) {
        const url = `https://example.com/other${index}`;
        f.db.prepare('INSERT INTO sites (name,url,catelog_id,is_private,sort_order) VALUES (?,?,?,1,?)')
          .run(url, url, root, index);
        await f.bookmark(url, url);
      }
      const preview = await f.preview();
      assert.equal(preview.details.find(item => item.name === '站点原名').id, first.id);
      await f.sync({ digest: preview.chromeDigest, projectDigest: preview.projectDigest });
      const order = f.nodes.get('root').children;
      assert.ok(order.indexOf(second.id) < order.indexOf(first.id), '同步改变了两个副本的遍历顺序');
      const links = f.storage.twoWayState.links.bookmarks;
      assert.equal(links[first.id], siteId);
      assert.equal(links[second.id], undefined);
      const bindings = f.db.prepare('SELECT sync_data FROM bookmark_sync_sites WHERE site_id=?').all(siteId);
      assert.deepEqual(bindings.map(row => JSON.parse(row.sync_data).id), [first.id]);

      await chrome.bookmarks.update(first.id, { title: '浏览器改名' });
      await f.sync();
      assert.equal(f.db.prepare('SELECT name FROM sites WHERE id=?').get(siteId).name, '浏览器改名');
      f.db.prepare('DELETE FROM sites WHERE id=?').run(siteId);
      assert.deepEqual((await f.preview()).pendingDeletions.map(item => item.chromeId), [first.id]);
      await f.sync();
      assert.equal(f.nodes.has(first.id), false);
      assert.equal(f.nodes.get(second.id).title, '独立副本');
    });
  }
});

test('本地遗留重复关联时，站点确认的关联优先于本地推断，自动删除不会波及副本', async t => {
  const { f, siteId } = await withSite(t);
  const copy = await f.bookmark('独立副本', base + '///');
  const bound = await f.bookmark('站点原名', base);
  await f.sync();
  f.storage.twoWayState.links.bookmarks[copy.id] = siteId;
  f.config.autoDelete = true;
  f.db.prepare('DELETE FROM sites WHERE id=?').run(siteId);
  assert.deepEqual((await f.preview()).pendingDeletions.map(item => item.chromeId), [bound.id]);
  await f.sync();
  assert.equal(f.nodes.has(bound.id), false);
  assert.equal(f.nodes.get(copy.id).title, '独立副本');
});

function legacyRequest(f) {
  return async (config, body) => {
    const response = await f.request(config, body);
    delete response.stableUrlMatchingSupported;
    return response;
  };
}

test('旧站点无法确认斜杠别名时，预览和自动同步都在写入前提示升级', async t => {
  const { f } = await withSite(t);
  f.config.autoDelete = true;
  const bookmark = await f.bookmark('浏览器原名', base + '///');
  const previous = structuredClone(f.storage.twoWayState);
  const operations = f.operations.length;
  const request = legacyRequest(f);
  await assert.rejects(previewTwoWay(f.config, f.read, request), /请更新站点.*网址/);
  await assert.rejects(applyTwoWay(f.config, f.read, request, async () => true), /请更新站点.*网址/);
  assert.equal(f.operations.length, operations);
  assert.equal(f.nodes.get(bookmark.id).title, '浏览器原名');
  assert.deepEqual(f.storage.twoWayState, previous);
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM bookmark_sync_sites').get().n, 0);
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM sites').get().n, 1);
});

test('旧站点因范围外重复网址跳过精确匹配时，预览和同步都保留本机内容', async t => {
  for (const [label, title, renameParent] of [
    ['同名', '站点原名', false], ['本机已改名', '本机改名', false], ['父级待更新', '站点原名', true],
  ]) await t.test(label, async t => {
    const f = await twoWayFixture();
    t.after(() => f.db.close());
    const folder = await f.folder('文件夹');
    await f.sync();
    const parent = f.storage.twoWayState.links.folders[folder.id];
    if (renameParent) f.db.prepare("UPDATE category SET catelog='站点新名称' WHERE id=?").run(parent);
    f.db.prepare("INSERT INTO sites (name,url,catelog_id,is_private) VALUES ('站点原名',?,?,1)").run(base, parent);
    const bookmark = await f.bookmark(title, base, folder.id);
    await f.bookmark('其他待上传项', 'https://other.example/');
    const previous = structuredClone(f.storage.twoWayState);
    const operations = f.operations.length;
    const legacy = legacyRequest(f);
    const request = async (config, body) => {
      assert.notEqual(body.mode, 'apply');
      const result = await legacy(config, body);
      if (body.mode === 'preview') {
        // 旧站点会屏蔽被忽略文件夹的整棵子树，只有参与上传的书签才会报告重复。
        if (!body.ignoreIds.includes(bookmark.id) && !body.ignoreIds.includes(folder.id)) {
          result.skipped.push({ id: bookmark.id, name: title, reason: '同一网址已存在，保留已有书签' });
        }
      }
      return result;
    };
    await assert.rejects(previewTwoWay(f.config, f.read, request), /请更新站点.*网址/);
    await assert.rejects(applyTwoWay(f.config, f.read, request, async () => true), /请更新站点.*网址/);
    assert.equal(f.operations.length, operations);
    assert.equal(f.nodes.get(bookmark.id).title, title);
    assert.deepEqual(f.storage.twoWayState, previous);
  });
});

test('旧扩展遇到范围外等价网址时先提示升级，新扩展仍可安全同步范围内记录', async t => {
  const { f, root, siteId } = await withSite(t);
  const outside = f.db.prepare("INSERT INTO category (catelog) VALUES ('范围外') RETURNING id").get().id;
  f.db.prepare('INSERT INTO sites (name,url,catelog_id,is_private) VALUES (?,?,?,1)')
    .run('范围外重复项', base + '/', outside);
  const local = await f.bookmark('站点原名', base);
  const snapshot = await f.read();
  await assert.rejects(f.request(f.config, { mode: 'project', version: 2, snapshot }), /请更新浏览器扩展.*网址/);

  const { preview } = await f.sync();
  assert.deepEqual(preview.conflicts, []);
  assert.equal(f.storage.twoWayState.links.bookmarks[local.id], siteId);
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM bookmark_sync_sites').get().n, 1);
  assert.equal(f.db.prepare('SELECT name FROM sites WHERE catelog_id=?').get(outside).name, '范围外重复项');
  assert.equal(String(f.db.prepare('SELECT catelog_id FROM sites WHERE id=?').get(Number(siteId)).catelog_id), root);
});

test('旧站点暂缓冲突文件夹下的首次匹配时，保留冲突供用户处理', async t => {
  const f = await twoWayFixture();
  t.after(() => f.db.close());
  const folder = await f.folder('文件夹');
  await f.sync();
  const parent = f.storage.twoWayState.links.folders[folder.id];
  f.db.prepare("UPDATE category SET catelog='站点改名' WHERE id=?").run(parent);
  f.db.prepare("INSERT INTO sites (name,url,catelog_id,is_private) VALUES ('站点原名',?,?,1)").run(base, parent);
  await chrome.bookmarks.update(folder.id, { title: '本机改名' });
  const bookmark = await f.bookmark('本机书签', base, folder.id);
  const { preview } = await previewTwoWay(f.config, f.read, legacyRequest(f));
  assert.deepEqual(preview.conflicts.map(item => item.chromeId), [folder.id]);
  assert.deepEqual(preview.details, []);
  assert.equal(f.nodes.get(bookmark.id).title, '本机书签');
});

test('旧站点仍能同步无歧义的相同网址和后续改名', async t => {
  const { f, siteId } = await withSite(t);
  const bookmark = await f.bookmark('浏览器原名', base);
  const sync = () => applyTwoWay(f.config, f.read, legacyRequest(f), async () => true);
  await sync();
  assert.equal(f.nodes.get(bookmark.id).title, '站点原名');
  assert.deepEqual(f.storage.twoWayState.links.bookmarks, { [bookmark.id]: siteId });
  await chrome.bookmarks.update(bookmark.id, { title: '浏览器改名' });
  await sync();
  assert.equal(f.db.prepare('SELECT name FROM sites WHERE id=?').get(siteId).name, '浏览器改名');
});

test('旧扩展按遍历顺序选择副本时，新站点在返回合并数据前提示升级', async t => {
  const { f } = await withSite(t);
  await f.bookmark('先创建', base);
  const requestProject = async () => f.request(f.config, { mode: 'project', version: 2, snapshot: await f.read() });
  assert.equal((await requestProject()).bookmarks.length, 1, '旧扩展的普通书签仍可同步');
  const second = await f.bookmark('排在前面的副本', base);
  await chrome.bookmarks.move(second.id, { parentId: 'root', index: 0 });
  await assert.rejects(requestProject(), /请更新浏览器扩展.*网址/);
  await chrome.bookmarks.update(second.id, { url: base + '///' });
  await assert.rejects(requestProject(), /请更新浏览器扩展.*网址/);
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM bookmark_sync_sites').get().n, 0);
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM sites').get().n, 1);
});

test('文件夹冲突期间保留精确匹配，解决后只关联和删除该书签', async t => {
  const f = await twoWayFixture();
  t.after(() => f.db.close());
  f.config.autoDelete = true;
  const a = await f.folder('A');
  const b = await f.folder('B');
  await f.sync();
  const category = f.storage.twoWayState.links.folders[a.id];
  f.db.prepare("UPDATE category SET catelog='站点改名' WHERE id=?").run(category);
  await chrome.bookmarks.update(a.id, { title: '本地改名' });
  const { id } = f.db.prepare(`INSERT INTO sites (name,url,url_key,catelog_id,is_private,sort_order)
    VALUES ('站点原名',?,?,?,1,0) RETURNING id`).get(base, base, category);
  const alias = await f.bookmark('独立副本', base + '///', b.id);
  const exact = await f.bookmark('精确副本', base, a.id);
  const conflict = `folders:${a.id}:name`;
  for (let pass = 0; pass < 2; pass++) {
    const { preview } = await f.sync();
    assert.deepEqual(preview.conflicts.map(item => item.id), [conflict]);
    assert.deepEqual(f.storage.twoWayState.links.bookmarks, {});
    assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM bookmark_sync_sites').get().n, 0);
    assert.equal(String(f.db.prepare('SELECT catelog_id FROM sites WHERE id=?').get(id).catelog_id), category);
    assert.equal(f.nodes.get(exact.id).title, '精确副本');
  }
  await f.sync({ resolutions: { [conflict]: 'project' } });
  assert.deepEqual(f.storage.twoWayState.links.bookmarks, { [exact.id]: String(id) });
  assert.equal(f.nodes.get(exact.id).title, '站点原名');
  f.db.prepare('DELETE FROM sites WHERE id=?').run(id);
  assert.deepEqual((await f.preview()).pendingDeletions.map(item => item.chromeId), [exact.id]);
  await f.sync();
  assert.equal(f.nodes.has(exact.id), false);
  assert.equal(f.nodes.get(alias.id).title, '独立副本');
});

test('超长网址和无效名称不参与匹配，只有符合长度上限的副本接收更新和删除', async t => {
  const { f, siteId } = await withSite(t);
  f.config.autoDelete = true;
  const url = base.padEnd(2047, 'a');
  f.db.prepare('UPDATE sites SET url=?, url_key=? WHERE id=?').run(url, url, siteId);
  const tooLong = await f.bookmark('超长网址', url + '//');
  const badName = await f.bookmark('字'.repeat(201), url);
  const blank = await f.bookmark('  ', url);
  const valid = await f.bookmark('字'.repeat(200), url + '/');
  const preview = await f.preview();
  assert.deepEqual(preview.skipped.map(item => item.id), [tooLong.id, badName.id, blank.id]);
  assert.deepEqual(preview.details.map(item => item.id), [valid.id]);
  await f.sync();
  assert.deepEqual(f.storage.twoWayState.links.bookmarks, { [valid.id]: siteId });
  assert.equal(f.nodes.get(valid.id).title, '站点原名');
  f.db.prepare('DELETE FROM sites WHERE id=?').run(siteId);
  await f.sync();
  assert.equal(f.nodes.has(valid.id), false);
  for (const item of [tooLong, badName, blank]) assert.equal(f.nodes.get(item.id).title, item.title);
});

test('超长站点网址跳过下载，已关联的本地超长网址也不会被站点改名', async t => {
  const { f, root, siteId } = await withSite(t);
  const local = await f.bookmark('站点原名', base);
  await f.sync();
  await chrome.bookmarks.update(local.id, { url: base.padEnd(2049, 'a') });
  f.db.prepare("UPDATE sites SET name='站点改名' WHERE id=?").run(siteId);
  f.db.prepare("INSERT INTO sites (name,url,catelog_id,is_private) VALUES ('超长',?,?,1)").run(base.padEnd(2049, 'b'), root);
  const preview = await f.preview();
  assert.deepEqual(preview.details, []);
  assert.equal(preview.skipped.length, 2);
  await f.sync();
  assert.deepEqual(f.nodes.get('root').children, [local.id]);
  assert.equal(f.nodes.get(local.id).title, '站点原名');
});

test('历史根路径按原文关联，保留带斜杠的原始 Chrome ID', async t => {
  for (const suffix of ['', '?a=1', '#page']) {
    await t.test(suffix || '根路径', async t => {
      const f = await twoWayFixture();
      t.after(() => f.db.close());
      await f.sync();
      const root = f.storage.twoWayState.links.folders.root;
      const plain = 'https://example.com' + suffix;
      const slash = 'https://example.com/' + suffix;
      const add = f.db.prepare('INSERT INTO sites (name,url,url_key,catelog_id,sort_order,is_private) VALUES (?,?,?,?,?,1) RETURNING id');
      const original = add.get('带斜杠', slash, plain, root, 0);
      const other = add.get('无斜杠', plain, null, root, 1);
      const local = await f.bookmark('带斜杠', slash);
      const preview = await f.preview();
      assert.deepEqual(preview.details.map(item => item.name), ['无斜杠']);
      await f.sync();
      const second = f.nodes.get('root').children[1];
      assert.deepEqual(f.storage.twoWayState.links.bookmarks, { [local.id]: String(original.id), [second]: String(other.id) });
      assert.equal(f.nodes.get(second).url, plain);
      f.config.autoDelete = true;
      f.db.prepare('DELETE FROM sites WHERE id=?').run(original.id);
      await f.sync();
      assert.equal(f.nodes.has(local.id), false);
      assert.equal(f.nodes.get(second).title, '无斜杠');
    });
  }
});

test('同批新增等价网址，文件夹改名和重排不改变预览选中的上传对象', async t => {
  for (const reorder of [false, true]) {
    await t.test(reorder ? '重排' : '改名', async t => {
      const f = await twoWayFixture();
      t.after(() => f.db.close());
      if (reorder) await f.folder('C');
      const first = await f.folder(reorder ? 'B' : 'A');
      const second = await f.folder(reorder ? 'A' : 'B');
      await f.sync();
      if (reorder) f.db.exec("UPDATE category SET sort_order=2-sort_order WHERE catelog IN ('A','C')");
      else f.db.exec("UPDATE category SET catelog='站点改名' WHERE catelog='A'");
      const winner = await f.bookmark('先建', base + '///', first.id);
      const copy = await f.bookmark('后建', base, second.id);
      const preview = await f.preview();
      const uploads = preview.details.filter(item => item.kind === 'bookmark' && item.direction === 'project');
      assert.deepEqual(uploads.map(item => [item.id, item.name, item.url]), [[winner.id, winner.title, winner.url]]);
      assert.deepEqual(preview.skipped.map(item => item.id), [copy.id]);
      await f.sync({ digest: preview.chromeDigest, projectDigest: preview.projectDigest });
      const { links } = f.storage.twoWayState;
      const sites = f.db.prepare('SELECT id,name,url,catelog_id FROM sites').all();
      assert.deepEqual(sites.map(row => [row.name, row.url, String(row.catelog_id)]),
        [[winner.title, winner.url, links.folders[winner.parentId]]]);
      assert.deepEqual(links.bookmarks, { [winner.id]: String(sites[0].id) });
      assert.equal(f.nodes.get(copy.id).title, copy.title);
      assert.deepEqual((await f.preview()).details, []);
    });
  }
});

test('超长别名不能抢占合法别名，旧扩展也会在改动前收到提示', async t => {
  const { f, siteId } = await withSite(t);
  const url = base.padEnd(2047, 'a');
  f.db.prepare('UPDATE sites SET url=?, url_key=? WHERE id=?').run(url, url, siteId);
  const invalid = await f.bookmark('过长', url + '//');
  const valid = await f.bookmark('正常', url + '/');
  await assert.rejects(f.request(f.config, { mode: 'project', version: 2, snapshot: await f.read() }), /请更新浏览器扩展/);
  await f.sync();
  assert.equal(f.nodes.get(invalid.id).title, '过长');
  assert.equal(f.nodes.get(valid.id).title, '站点原名');
  assert.deepEqual(f.storage.twoWayState.links.bookmarks, { [valid.id]: siteId });
});

test('空标题沿用服务端未命名规则，不支持的协议跳过同步', async t => {
  const { f, siteId } = await withSite(t);
  const local = await f.bookmark('', base);
  const invalid = await f.bookmark('本地地址', 'file:///local');
  const preview = await f.preview();
  assert.deepEqual(preview.skipped.map(item => item.id), [invalid.id]);
  await f.sync();
  assert.equal(f.nodes.get(local.id).title, '站点原名');
  assert.equal(f.nodes.get(invalid.id).url, invalid.url);
  assert.deepEqual(f.storage.twoWayState.links.bookmarks, { [local.id]: siteId });
});

test('根路径原文优先于规范化相同的早建副本，无法区分历史记录时不猜测', async t => {
  const { f, siteId, root } = await withSite(t);
  const slash = 'https://example.com/';
  const plain = 'https://example.com';
  f.db.prepare('UPDATE sites SET url=?,url_key=? WHERE id=?').run(slash, plain, siteId);
  const normalized = await f.bookmark('规范化相同', 'https://EXAMPLE.com:443/');
  const exact = await f.bookmark('原文相同', slash);
  assert.deepEqual((await f.preview()).details.map(item => item.id), [exact.id]);
  await f.sync();
  assert.deepEqual(f.storage.twoWayState.links.bookmarks, { [exact.id]: siteId });
  f.db.prepare("INSERT INTO sites (name,url,catelog_id,is_private) VALUES ('无斜杠',?,?,1)").run(plain, root);
  const preview = await f.preview();
  assert.deepEqual(preview.details, []);
  assert.ok(preview.skipped.some(item => /无法确认/.test(item.reason)));
  await f.sync();
  assert.deepEqual(f.storage.twoWayState.links.bookmarks, { [exact.id]: siteId });
  assert.equal(f.nodes.get(normalized.id).title, '规范化相同');
});

test('同批新增重复网址时，任一端缺少稳定匹配能力都在写入前提示升级', async t => {
  const f = await twoWayFixture();
  t.after(() => f.db.close());
  await f.bookmark('先建', base + '//');
  await f.bookmark('后建', base);
  await assert.rejects(f.request(f.config, { mode: 'project', version: 2, snapshot: await f.read() }), /请更新浏览器扩展/);
  await assert.rejects(previewTwoWay(f.config, f.read, legacyRequest(f)), /请更新站点/);
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM sites').get().n, 0);
});

async function loseApplyResponse(f) {
  await assert.rejects(applyTwoWay(f.config, f.read, async (config, body) => {
    const result = await f.request(config, body);
    if (body.mode === 'apply') throw new Error('响应丢失');
    return result;
  }, async () => true), /响应丢失/);
}

test('等价网址首次关联已提交但响应丢失，重试保留双方原址并识别离线改址', async t => {
  for (const change of ['无修改', '浏览器改址', '站点改址', '两边改址']) {
    await t.test(change, async t => {
      const { f, siteId } = await withSite(t);
      const local = await f.bookmark('站点原名', base + '/');
      await loseApplyResponse(f);
      const row = f.db.prepare('SELECT site_id, sync_data FROM bookmark_sync_sites').get();
      assert.equal(String(row.site_id), siteId);
      assert.equal(JSON.parse(row.sync_data).url, local.url);
      const siteUrl = () => f.db.prepare('SELECT url FROM sites WHERE id=?').get(siteId).url;
      const editSite = url => f.db.prepare('UPDATE sites SET url=? WHERE id=?').run(url, siteId);
      if (change === '浏览器改址' || change === '两边改址') await chrome.bookmarks.update(local.id, { url: base + '//' });
      if (change === '站点改址' || change === '两边改址') editSite(base + '///');
      const preview = await f.preview();
      if (change === '无修改') assert.deepEqual(preview.details, []);
      if (change === '两边改址') {
        const conflict = `bookmarks:${local.id}:url`;
        assert.deepEqual(preview.conflicts.map(item => item.id), [conflict]);
        assert.deepEqual((await f.sync()).preview.conflicts.map(item => item.id), [conflict]);
        assert.equal(f.nodes.get(local.id).url, base + '//');
        assert.equal(siteUrl(), base + '///');
        await f.sync({ resolutions: { [conflict]: 'chrome' } });
      } else await f.sync();
      const edited = change === '站点改址' ? base + '///' : base + '//';
      assert.equal(f.nodes.get(local.id).url, change === '无修改' ? local.url : edited);
      assert.equal(siteUrl(), change === '无修改' ? base : edited);
      assert.deepEqual(f.storage.twoWayState.links.bookmarks, { [local.id]: siteId });
      assert.equal(f.storage.twoWayState.pendingMatches, undefined);
      assert.deepEqual((await f.preview()).details, []);
      editSite(base + '/new');
      await f.sync();
      assert.equal(f.nodes.get(local.id).url, base + '/new');
    });
  }
});

test('首次连接提交后响应丢失，恢复原父级后能识别站点单方移动', async t => {
  const f = await twoWayFixture();
  t.after(() => f.db.close());
  const root = f.db.prepare("INSERT INTO category (catelog,is_private) VALUES ('我的书签',1) RETURNING id").get().id;
  const target = f.db.prepare("INSERT INTO category (catelog,parent_id,is_private,sort_order) VALUES ('目标',?,1,0) RETURNING id")
    .get(root).id;
  const site = f.db.prepare("INSERT INTO sites (name,url,catelog_id,is_private,sort_order) VALUES ('书签',?,?,1,1) RETURNING id")
    .get(base, root);
  const folder = await f.folder('目标');
  const bookmark = await f.bookmark('书签', base + '/');
  await loseApplyResponse(f);
  f.db.prepare('UPDATE sites SET catelog_id=?,sort_order=0 WHERE id=?').run(target, site.id);
  assert.deepEqual((await f.preview()).conflicts, []);
  await f.sync();
  assert.equal(f.nodes.get(bookmark.id).parentId, folder.id);
  assert.equal(f.nodes.get(bookmark.id).url, bookmark.url);
  assert.deepEqual((await f.preview()).details, []);
});

test('历史等价网址的持有者全部改址，文件夹重排后仍上传预览选中的副本', async t => {
  const f = await twoWayFixture();
  t.after(() => f.db.close());
  await f.folder('C');
  const b = await f.folder('B');
  const a = await f.folder('A');
  const other = await f.folder('固定');
  const first = await f.bookmark('原1', base, other.id);
  await f.sync();
  const category = f.storage.twoWayState.links.folders[other.id];
  f.db.prepare("INSERT INTO sites (name,url,catelog_id,is_private,sort_order) VALUES ('原2',?,?,1,1)")
    .run(base + '///', category);
  await f.sync();
  const second = [...f.nodes.values()].find(item => item.title === '原2');
  await chrome.bookmarks.update(first.id, { url: 'https://example.com/b' });
  await chrome.bookmarks.update(second.id, { url: 'https://example.com/c' });
  const winner = await f.bookmark('先建', base, b.id);
  const copy = await f.bookmark('后建', base + '///', a.id);
  f.db.exec("UPDATE category SET sort_order=2-sort_order WHERE catelog IN ('A','C')");
  const preview = await f.preview();
  assert.deepEqual(preview.details.filter(item => item.action === 'add').map(item => item.id), [winner.id]);
  assert.deepEqual(preview.skipped.map(item => item.id), [copy.id]);
  await f.sync({ digest: preview.chromeDigest, projectDigest: preview.projectDigest });
  const links = f.storage.twoWayState.links.bookmarks;
  const row = f.db.prepare('SELECT id, name, url FROM sites WHERE url_key=?').get(base);
  assert.deepEqual([row.name, row.url], [winner.title, winner.url]);
  assert.equal(links[winner.id], String(row.id));
  assert.equal(links[copy.id], undefined);
  assert.deepEqual((await f.preview()).details, []);
  f.config.autoDelete = true;
  f.db.prepare('DELETE FROM sites WHERE id=?').run(row.id);
  await f.sync();
  assert.equal(f.nodes.has(winner.id), false);
  assert.equal(f.nodes.get(copy.id).title, copy.title);
});

test('无效站点记录不抢占首次关联，也不参与等价网址消歧', async t => {
  for (const [label, url, invalidName, invalidUrl] of [
    ['超长名称', 'https://example.com', '字'.repeat(201), 'https://example.com/'],
    ['超长网址', base, '过长', base.padEnd(2049, '/')],
  ]) await t.test(label, async t => {
    const f = await twoWayFixture();
    t.after(() => f.db.close());
    await f.sync();
    const root = f.storage.twoWayState.links.folders.root;
    const add = f.db.prepare('INSERT INTO sites (name,url,catelog_id,is_private,sort_order) VALUES (?,?,?,1,?) RETURNING id');
    const valid = add.get('有效', url, root, 0);
    add.get(invalidName, invalidUrl, root, 1);
    const local = await f.bookmark('本地', url + '/');
    const preview = await f.preview();
    assert.deepEqual(preview.details.map(item => item.id), [local.id]);
    assert.deepEqual(preview.skipped.map(item => item.name), [invalidName]);
    await assert.rejects(f.request(f.config, { mode: 'project', version: 2, snapshot: await f.read() }), /请更新浏览器扩展/);
    await assert.rejects(previewTwoWay(f.config, f.read, legacyRequest(f)), /请更新站点/);
    await f.sync();
    assert.deepEqual(f.nodes.get('root').children, [local.id]);
    assert.equal(f.nodes.get(local.id).title, '有效');
    assert.deepEqual(f.storage.twoWayState.links.bookmarks, { [local.id]: String(valid.id) });
    assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM sites').get().n, 2);
  });
});

test('仅有无效站点记录时仍保留网址占用，避免重复新增', async t => {
  const { f, siteId } = await withSite(t);
  f.db.prepare('UPDATE sites SET name=? WHERE id=?').run('字'.repeat(201), siteId);
  const local = await f.bookmark('本地', base);
  const { preview } = await f.sync();
  assert.ok(preview.skipped.some(item => item.id === local.id && /已存在/.test(item.reason)));
  assert.deepEqual(f.storage.twoWayState.links.bookmarks, {});
  assert.deepEqual(f.nodes.get('root').children, [local.id]);
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM sites').get().n, 1);
});
