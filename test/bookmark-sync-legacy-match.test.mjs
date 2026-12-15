import test from 'node:test';
import assert from 'node:assert/strict';
import { twoWayFixture } from './helpers/sync-chrome-fixture.mjs';
import { applyTwoWay } from '../extension/sync-engine.js';

// 旧站点先命中范围外的重复项，扩展已保存双方快照，但站点没有写入关联。
async function legacyMatch(t) {
  const f = await twoWayFixture();
  t.after(() => f.db.close());
  f.config.autoDelete = true;
  await f.sync();
  const root = f.storage.twoWayState.links.folders.root;
  const outside = f.db.prepare("INSERT INTO category (catelog) VALUES ('范围外') RETURNING id").get().id;
  const insert = f.db.prepare('INSERT INTO sites (name,url,catelog_id,is_private,sort_order) VALUES (?,?,?,1,0) RETURNING id');
  const url = 'https://example.com/a/';
  const other = insert.get('范围外书签', url + '/', outside);
  const site = insert.get('原名', url, root);
  f.db.prepare('UPDATE sites SET url_key=? WHERE id=?').run(url.slice(0, -1), other.id);
  const local = await f.bookmark('原名', url);
  await f.sync();
  f.db.exec('DELETE FROM bookmark_sync_sites');
  const name = id => f.db.prepare('SELECT name FROM sites WHERE id=?').get(id).name;
  return { f, local, site, other, name, root };
}

async function interruptSync(f, afterCommit) {
  await assert.rejects(applyTwoWay(f.config, f.read, async (config, body) => {
    if (body.mode === 'apply' && !afterCommit) throw new Error('断网');
    const result = await f.request(config, body);
    if (body.mode === 'apply') throw new Error('响应丢失');
    return result;
  }, async () => true), afterCommit ? /响应丢失/ : /断网/);
}

test('旧版已记录两端不同的名称，升级后保留冲突直到用户选择', async t => {
  for (const choice of ['chrome', 'project']) await t.test(choice, async t => {
    const { f, local, site, other, name } = await legacyMatch(t);
    await chrome.bookmarks.update(local.id, { title: '未上传的改名' });
    f.storage.twoWayState.chrome.bookmarks[0].name = '未上传的改名';
    const id = `bookmarks:${local.id}:name`;
    for (let pass = 0; pass < 2; pass++) {
      const { preview } = await f.sync();
      assert.deepEqual(preview.conflicts.map(item => item.id), [id]);
      assert.equal(f.nodes.get(local.id).title, '未上传的改名');
      assert.equal(name(site.id), '原名');
      assert.equal(f.storage.twoWayState.links.bookmarks[local.id], undefined);
      assert.equal(f.storage.twoWayState.legacyLinks[local.id], String(site.id));
    }
    if (choice === 'project') {
      await chrome.bookmarks.update(local.id, { title: '再次改名' });
      f.db.prepare("UPDATE sites SET name='项目改名' WHERE id=?").run(site.id);
      assert.deepEqual((await f.preview()).conflicts.map(item => [item.chromeValue, item.projectValue]), [['再次改名', '项目改名']]);
    }
    const { preview } = await f.sync({ resolutions: { [id]: choice } });
    const expected = choice === 'chrome' ? '未上传的改名' : '项目改名';
    assert.equal(f.nodes.get(local.id).title, expected);
    assert.equal(name(site.id), expected);
    assert.equal(name(other.id), '范围外书签');
    assert.equal(f.storage.twoWayState.links.bookmarks[local.id], String(site.id));
    assert.deepEqual(preview.conflicts, []);
    assert.deepEqual(preview.details, []);
    assert.equal(preview.hasChanges, false);
  });
});

test('首次升级同步遇到重复网址歧义时保留 1.0.0 配对基线', async t => {
  const { f, local, site, name, root } = await legacyMatch(t);
  await chrome.bookmarks.update(local.id, { title: '本机离线改名' });
  const duplicate = f.db.prepare('INSERT INTO sites (name,url,catelog_id,is_private,sort_order) VALUES (?,?,?,1,0) RETURNING id')
    .get('重复候选', local.url, root);

  for (let pass = 0; pass < 2; pass++) {
    const { preview } = await f.sync();
    assert.deepEqual(preview.pendingDeletions, []);
    assert.equal(f.storage.twoWayState.links.bookmarks[local.id], undefined);
    assert.deepEqual(f.storage.twoWayState.legacyLinks, { [local.id]: String(site.id) });
    assert.equal(f.storage.twoWayState.chrome.bookmarks.find(item => item.id === local.id).name, '原名');
  }

  f.db.prepare('DELETE FROM sites WHERE id=?').run(duplicate.id);
  await f.sync();
  assert.equal(f.nodes.get(local.id).title, '本机离线改名');
  assert.equal(name(site.id), '本机离线改名');
  assert.equal(f.storage.twoWayState.links.bookmarks[local.id], String(site.id));
  assert.equal(f.storage.twoWayState.legacyLinks, undefined);
});

test('旧配对目标已绑定给另一书签时不恢复旧项目快照', async t => {
  const { f, local, site, name } = await legacyMatch(t);
  await chrome.bookmarks.update(local.id, { title: 'A 本机修改', url: 'https://example.com/a' });
  f.db.prepare("UPDATE sites SET name='站点改名' WHERE id=?").run(site.id);
  await f.sync();
  assert.equal(f.storage.twoWayState.legacyLinks[local.id], String(site.id));

  const other = await f.bookmark('B', local.url);
  await f.sync();
  assert.equal(f.storage.twoWayState.links.bookmarks[other.id], String(site.id));
  assert.equal(f.storage.twoWayState.legacyLinks, undefined);
  assert.equal(f.storage.twoWayState.project.bookmarks.find(item => item.id === String(site.id)).name, '站点改名');

  await chrome.bookmarks.update(other.id, { title: '仅 B 本机修改' });
  assert.deepEqual((await f.preview()).conflicts, []);
  await f.sync();
  assert.equal(name(site.id), '仅 B 本机修改');
  assert.equal(f.nodes.get(local.id).title, 'A 本机修改');
});

test('升级后重新匹配旧版同一对书签，保留本机改名和未解决的双方冲突', async t => {
  for (const choice of ['仅本机改名', 'chrome', 'project']) await t.test(choice, async t => {
    const { f, local, site, other, name } = await legacyMatch(t);
    await chrome.bookmarks.update(local.id, { title: '离线改名' });
    const conflict = `bookmarks:${local.id}:name`;
    if (choice !== '仅本机改名') {
      f.db.prepare("UPDATE sites SET name='站点改名' WHERE id=?").run(site.id);
      for (let pass = 0; pass < 2; pass++) {
        assert.deepEqual((await f.preview()).conflicts.map(item => item.id), [conflict]);
        const { preview } = await f.sync();
        assert.deepEqual(preview.conflicts.map(item => item.id), [conflict]);
        assert.equal(f.nodes.get(local.id).title, '离线改名');
        assert.equal(name(site.id), '站点改名');
        assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM bookmark_sync_sites').get().n, 0);
      }
    }
    const { preview } = await f.sync(choice === '仅本机改名' ? {} : { resolutions: { [conflict]: choice } });
    const expected = choice === 'project' ? '站点改名' : '离线改名';
    assert.equal(f.nodes.get(local.id).title, expected);
    assert.equal(name(site.id), expected);
    assert.equal(name(other.id), '范围外书签');
    assert.deepEqual(f.storage.twoWayState.links.bookmarks, { [local.id]: String(site.id) });
    assert.equal(f.storage.twoWayState.legacyLinks, undefined);
    assert.deepEqual(preview.conflicts, []);
    assert.deepEqual(preview.details, []);
    assert.equal(preview.hasChanges, false);
  });
});

test('旧版两端基线仅有等价尾斜杠差异时仍保留改名基线', async t => {
  for (const conflict of [false, true]) await t.test(conflict ? '双方改名' : '仅本机改名', async t => {
    const { f, local, site, name } = await legacyMatch(t);
    // 模拟旧快照保存了一边带尾斜杠、另一边不带的等价网址。
    f.storage.twoWayState.chrome.bookmarks[0].url = local.url.slice(0, -1);
    await chrome.bookmarks.update(local.id, { title: '离线改名' });
    if (conflict) f.db.prepare("UPDATE sites SET name='站点改名' WHERE id=?").run(site.id);
    const id = `bookmarks:${local.id}:name`;
    const { preview } = await f.sync();
    assert.deepEqual(preview.conflicts.map(item => item.id), conflict ? [id] : []);
    assert.equal(f.nodes.get(local.id).title, '离线改名');
    assert.equal(name(site.id), conflict ? '站点改名' : '离线改名');
    if (conflict) assert.deepEqual(f.storage.twoWayState.legacyLinks, { [local.id]: String(site.id) });
  });
});

test('旧版改名已提交但响应丢失，再次改名以实际上传的名称为基线', async t => {
  const { f, local, site, name } = await legacyMatch(t);
  await chrome.bookmarks.update(local.id, { title: '第一次改名' });
  await interruptSync(f, true);
  assert.equal(name(site.id), '第一次改名');
  await chrome.bookmarks.update(local.id, { title: '第二次改名' });
  const { preview } = await f.sync();
  assert.deepEqual(preview.conflicts, []);
  assert.equal(name(site.id), '第二次改名');
  assert.equal(f.storage.twoWayState.pendingMatches, undefined);
});

test('缺少旧版配对或两端没有共同基线时仍使用首次关联规则', async t => {
  for (const change of ['无配对', '配对不同', '缺少快照', '旧网址不同']) await t.test(change, async t => {
    const { f, local, site, other, name } = await legacyMatch(t);
    const state = f.storage.twoWayState;
    if (change === '无配对') delete state.links.bookmarks[local.id];
    if (change === '配对不同') state.links.bookmarks[local.id] = String(other.id);
    if (change === '缺少快照') state.project.bookmarks = [];
    if (change === '旧网址不同') state.chrome.bookmarks[0].url = 'https://example.com/other';
    await chrome.bookmarks.update(local.id, { title: '新名称' });
    await f.sync();
    assert.equal(f.nodes.get(local.id).title, '原名');
    assert.equal(name(site.id), '原名');
    assert.deepEqual(f.storage.twoWayState.links.bookmarks, { [local.id]: String(site.id) });
  });
});

test('旧版重新匹配时同步单方改址，双方改址等待选择，保留范围外重复项的唯一键', async t => {
  const base = 'https://example.com/a';
  for (const choice of ['仅本机', '仅站点', 'chrome', 'project']) await t.test(choice, async t => {
    const { f, local, site, other } = await legacyMatch(t);
    const id = `bookmarks:${local.id}:url`;
    const localUrl = base + '///';
    const remoteUrl = base;
    if (choice !== '仅站点') await chrome.bookmarks.update(local.id, { url: localUrl });
    if (choice !== '仅本机') f.db.prepare('UPDATE sites SET url=? WHERE id=?').run(remoteUrl, site.id);
    const rows = () => f.db.prepare('SELECT id,url,url_key FROM sites ORDER BY id').all().map(Object.values);
    const isConflict = choice === 'chrome' || choice === 'project';
    if (isConflict) {
      for (let pass = 0; pass < 2; pass++) {
        assert.deepEqual((await f.preview()).conflicts.map(item => item.id), [id]);
        await f.sync();
        assert.equal(f.nodes.get(local.id).url, localUrl);
        assert.deepEqual(rows(), [[other.id, base + '//', base], [site.id, remoteUrl, null]]);
        assert.equal(f.storage.twoWayState.links.bookmarks[local.id], undefined);
      }
    } else {
      const before = await f.preview();
      assert.deepEqual(before.details.map(item => item.direction), [choice === '仅本机' ? 'project' : 'chrome']);
    }
    const { preview } = await f.sync(isConflict ? { resolutions: { [id]: choice } } : {});
    const expected = choice === 'project' || choice === '仅站点' ? remoteUrl : localUrl;
    assert.equal(f.nodes.get(local.id).url, expected);
    assert.deepEqual(rows(), [[other.id, base + '//', base], [site.id, expected, null]]);
    assert.equal(f.storage.twoWayState.links.bookmarks[local.id], String(site.id));
    assert.deepEqual(preview.conflicts, []);
    assert.deepEqual(preview.details, []);
    assert.deepEqual(preview.skipped, []);
    assert.equal(preview.hasChanges, false);
  });
});

test('旧版等价改址已提交但响应丢失，按实际提交的网址识别后续本机修改', async t => {
  const { f, local, site } = await legacyMatch(t);
  const base = 'https://example.com/a';
  f.db.prepare('UPDATE sites SET url_key=NULL').run();
  f.db.prepare('UPDATE sites SET url_key=? WHERE id=?').run(base, site.id);
  await chrome.bookmarks.update(local.id, { url: base + '///' });
  await interruptSync(f, true);
  const row = () => f.db.prepare('SELECT url,url_key FROM sites WHERE id=?').get(site.id);
  assert.deepEqual(Object.values(row()), [base + '///', base]);
  await chrome.bookmarks.update(local.id, { url: 'https://example.com/b' });
  const { preview } = await f.sync();
  assert.deepEqual(preview.conflicts, []);
  assert.equal(row().url, 'https://example.com/b');
  assert.equal(f.storage.twoWayState.pendingMatches, undefined);
});

async function checkMixedPreview(f, local, name, url) {
  const preview = await f.preview();
  assert.equal(preview.hasChanges, true);
  const updates = preview.details.filter(item => item.id === local.id && item.kind === 'bookmark');
  assert.deepEqual(updates.map(item => [item.action, item.direction, item.name, item.url]),
    [['update', 'project', name, url], ['update', 'chrome', name, url]]);
}

test('旧版配对只更新重新匹配的记录和本机改动的字段', async t => {
  const { f, local, site, other, root, name } = await legacyMatch(t);
  const category = f.db.prepare("INSERT INTO category (catelog,parent_id,is_private) VALUES ('目标',?,1) RETURNING id").get(root);
  f.db.prepare('UPDATE sites SET catelog_id=? WHERE id=?').run(category.id, site.id);
  await chrome.bookmarks.update(local.id, { title: '本机名称' });
  const snapshot = await f.read();
  const project = await f.request(f.config, { mode: 'project', version: 2, snapshot, stableUrlMatchingSupported: true });
  const request = item => f.request(f.config, { mode: 'preview', version: 2, snapshot, projectDigest: project.digest,
    matchUpdates: [{ chromeId: local.id, projectId: String(site.id), fields: ['name'], ...item }] });
  await assert.rejects(request({ projectId: String(other.id) }), /书签匹配已变化/);
  await assert.rejects(request({ fields: ['unknown'] }), /书签匹配更新字段无效/);
  await assert.rejects(request({ fields: ['url', 'url'] }), /书签匹配更新字段无效/);
  await checkMixedPreview(f, local, '本机名称', local.url);
  const { preview } = await f.sync();
  assert.equal(name(site.id), '本机名称');
  assert.equal(name(other.id), '范围外书签');
  assert.equal(f.db.prepare('SELECT catelog_id FROM sites WHERE id=?').get(site.id).catelog_id, category.id);
  assert.equal(f.storage.twoWayState.links.folders[f.nodes.get(local.id).parentId], String(category.id));
  assert.deepEqual(preview.details, []);
});

test('旧版配对保留本机移动和排序，同时接收站点改名', async t => {
  const { f, local, site } = await legacyMatch(t);
  const folder = await f.folder('本机目标');
  await f.bookmark('第一条', 'https://example.com/b', folder.id);
  await chrome.bookmarks.move(local.id, { parentId: folder.id, index: 1 });
  f.db.prepare("UPDATE sites SET name='站点改名' WHERE id=?").run(site.id);
  await checkMixedPreview(f, local, '站点改名', local.url);
  const { preview } = await f.sync();
  assert.deepEqual(preview.conflicts, []);
  assert.equal(preview.hasChanges, false);
  assert.equal(f.nodes.get(local.id).title, '站点改名');
  const row = f.db.prepare('SELECT catelog_id,sort_order,name FROM sites WHERE id=?').get(site.id);
  assert.equal(String(row.catelog_id), f.storage.twoWayState.links.folders[folder.id]);
  assert.equal(row.sort_order, 1);
  assert.equal(row.name, '站点改名');
});

test('旧版配对本机改名、站点改址，预览两个方向都显示最终名称和网址', async t => {
  const { f, local, site, name } = await legacyMatch(t);
  const url = 'https://example.com/a';
  await chrome.bookmarks.update(local.id, { title: '本机改名' });
  f.db.prepare('UPDATE sites SET url=? WHERE id=?').run(url, site.id);
  await checkMixedPreview(f, local, '本机改名', url);
  const { preview } = await f.sync();
  assert.equal(name(site.id), '本机改名');
  assert.equal(f.nodes.get(local.id).url, url);
  assert.deepEqual(preview.details, []);
});

test('旧版配对不能越过本轮网址匹配去更新非等价地址', async t => {
  const { f, local, site } = await legacyMatch(t);
  await chrome.bookmarks.update(local.id, { url: 'https://example.com/b' });
  const snapshot = await f.read();
  const project = await f.request(f.config, { mode: 'project', version: 2, snapshot, stableUrlMatchingSupported: true });
  await assert.rejects(f.request(f.config, { mode: 'preview', version: 2, snapshot, projectDigest: project.digest,
    matchUpdates: [{ chromeId: local.id, projectId: String(site.id), fields: ['url'] }] }), /书签匹配.*无效|书签匹配已变化/);
  assert.equal(f.db.prepare('SELECT url FROM sites WHERE id=?').get(site.id).url, local.url);
});

test('站点仅支持关联时先提示升级，避免本机改名被记成已同步', async t => {
  const { f, local, site, name } = await legacyMatch(t);
  await chrome.bookmarks.update(local.id, { title: '离线改名' });
  const previous = structuredClone(f.storage.twoWayState);
  const request = async (config, body) => {
    assert.equal(body.mode, 'project');
    const project = await f.request(config, body);
    delete project.matchUpdatesSupported;
    return project;
  };
  await assert.rejects(applyTwoWay(f.config, f.read, request, async () => true), /请更新站点/);
  assert.deepEqual(f.storage.twoWayState, previous);
  assert.equal(f.nodes.get(local.id).title, '离线改名');
  assert.equal(name(site.id), '原名');
});

test('旧版冲突未确认时遇到其他下载和断网，仍保留冲突且不会自动删除本机书签', async t => {
  const { f, local, site, root } = await legacyMatch(t);
  await chrome.bookmarks.update(local.id, { title: '离线改名' });
  f.db.prepare("UPDATE sites SET name='站点改名' WHERE id=?").run(site.id);
  f.db.prepare("INSERT INTO sites (name,url,catelog_id,is_private,sort_order) VALUES ('下载','https://example.com/b',?,1,1)").run(root);
  await interruptSync(f, false);
  assert.equal(f.storage.twoWayState.links.bookmarks[local.id], undefined);
  assert.deepEqual((await f.preview()).conflicts.map(item => item.id), [`bookmarks:${local.id}:name`]);
  f.db.prepare('DELETE FROM sites WHERE id=?').run(site.id);
  assert.deepEqual((await f.preview()).pendingDeletions, []);
  await f.sync();
  assert.equal(f.nodes.get(local.id).title, '离线改名');
});

test('旧配对下载标题并上传网址期间再次改名，停止提交并在重试时上传两项本机修改', async t => {
  const { f, local, site, root, name } = await legacyMatch(t);
  const newUrl = 'https://example.com/a';
  await chrome.bookmarks.update(local.id, { url: newUrl });
  f.db.prepare("UPDATE sites SET name='站点改名' WHERE id=?").run(site.id);
  f.db.prepare('INSERT INTO sites (name,url,catelog_id,is_private,sort_order) VALUES (?,?,?,1,1)')
    .run('站点乙', 'https://example.com/b', root);
  const second = await f.bookmark('本机乙', 'https://example.com/b/');
  const update = chrome.bookmarks.update;
  const mock = t.mock.method(chrome.bookmarks, 'update', async (id, changes) => {
    if (id === second.id) await update(local.id, { title: '同步中的本机改名' });
    return update(id, changes);
  });
  await assert.rejects(f.sync(), /浏览器书签已变化/);
  mock.mock.restore();
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM bookmark_sync_sites').get().n, 0);
  assert.equal(name(site.id), '站点改名');
  const { preview } = await f.sync();
  assert.deepEqual(preview.conflicts, []);
  assert.deepEqual(preview.details, []);
  assert.equal(f.nodes.get(local.id).title, '同步中的本机改名');
  assert.equal(name(site.id), '同步中的本机改名');
  assert.equal(f.db.prepare('SELECT url FROM sites WHERE id=?').get(site.id).url, newUrl);
});

test('旧站点会丢掉根路径空查询或空片段，上传和下载都应在本机写入前提示升级', async t => {
  for (const side of ['chrome', 'project']) await t.test(side, async t => {
    const f = await twoWayFixture();
    t.after(() => f.db.close());
    await f.sync();
    const root = f.storage.twoWayState.links.folders.root;
    const old = async (config, body) => {
      const result = await f.request(config, body);
      delete result.stableUrlMatchingSupported;
      return result;
    };
    const sync = () => applyTwoWay(f.config, f.read, old, async () => true);
    let id;
    for (const suffix of ['?', '#', '?#top', '?a=1#']) {
      const url = `https://example.com/${suffix}`;
      if (side === 'chrome') {
        if (id) await chrome.bookmarks.update(id, { url });
        else id = (await f.bookmark('本机', url)).id;
      } else {
        if (id) f.db.prepare('UPDATE sites SET url=? WHERE id=?').run(url, id);
        else id = f.db.prepare("INSERT INTO sites (name, url, catelog_id, is_private) VALUES ('站点', ?, ?, 1) RETURNING id").get(url, root).id;
      }
      const before = f.operations.length;
      await assert.rejects(sync(), /请更新站点/);
      assert.equal(f.operations.length, before);
      assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM bookmark_sync_sites').get().n, 0);
    }
    await f.sync();
    assert.equal(f.db.prepare('SELECT url FROM sites').get().url, side === 'chrome' ? 'https://example.com?a=1#' : 'https://example.com/?a=1#');
  });
});
