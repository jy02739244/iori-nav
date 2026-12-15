import test from 'node:test';
import assert from 'node:assert/strict';
import { twoWayFixture } from './helpers/sync-chrome-fixture.mjs';
import { isSyncableBookmark, matchBookmarkUrls } from '../extension/sync-url-match.js';
import { normalizeSyncSnapshot } from '../functions/lib/bookmark-sync-model.js';
import { snapshot } from './helpers/bookmark-sync-fixture.mjs';

const query = 'https://example.com?'.padEnd(2048, 'a');
const unicode = 'https://example.com/' + '字'.repeat(225);
const expanded = unicode + '////';
const boundary = query.slice(0, -1);

async function setup(t) {
  const f = await twoWayFixture();
  t.after(() => f.db.close());
  await f.sync();
  const root = f.storage.twoWayState.links.folders.root;
  const insert = f.db.prepare(`INSERT INTO sites (name, url, catelog_id, is_private, sort_order)
    VALUES (?, ?, ?, 1, ?) RETURNING id`);
  const create = chrome.bookmarks.create;
  chrome.bookmarks.create = opts => create(opts.url ? { ...opts, url: new URL(opts.url).href } : opts);
  return { ...f, root, add: (name, url, index = 0) => String(insert.get(name, url, root, index).id) };
}

test('同步同时检查原文和浏览器序列化网址长度，跳过项仍视为存在', () => {
  const urls = [query, expanded, 'https://EXAMPLE.com:443/'.padEnd(2049, 'a'), boundary];
  const items = urls.map((url, i) => ({ id: String(i), name: '', url, parentId: 'root' }));
  assert.deepEqual(urls.map(url => new URL(url).href.length), [2049, 2049, 2045, 2048]);
  assert.deepEqual(items.map(item => isSyncableBookmark(item, '未命名')), [false, false, false, true]);
  const result = normalizeSyncSnapshot(snapshot(items));
  assert.deepEqual(result.bookmarks.map(item => item.id), ['3']);
  assert.deepEqual(result.skipped.map(item => item.id), ['0', '1', '2']);
  assert.ok(result.skipped.every(item => /2048/.test(item.reason)));
  assert.equal(result.seen.size, 5);
});

test('编码膨胀的等价网址不参与首次匹配，仍提示旧版本升级', () => {
  const sites = [{ id: 'a', name: '有效', url: unicode }, { id: 'b', name: '超长', url: expanded }];
  const local = { id: '1', name: '本地', url: new URL(unicode).href + '/' };
  const { matches, ambiguousIds, requiresStableMatching } = matchBookmarkUrls([local], sites, []);
  assert.equal(matches.get(local.id)?.id, 'a');
  assert.equal(ambiguousIds.size, 0);
  assert.equal(requiresStableMatching, true);
});

test('已有本地副本时跳过会膨胀的站点网址，连续同步只下载一次合法边界项', async t => {
  const f = await setup(t);
  f.add('根路径', query);
  f.add('编码膨胀', expanded, 1);
  const valid = f.add('合法', boundary, 2);
  const local = await f.bookmark('本地副本', query);
  assert.equal(local.url.length, 2049);
  const preview = await f.preview();
  assert.deepEqual(preview.details.map(item => item.name), ['合法']);
  assert.deepEqual(preview.skipped.map(item => item.name), ['本地副本', '根路径', '编码膨胀']);
  await f.sync();
  await f.sync();
  assert.equal(f.nodes.get('root').children.length, 2);
  const downloaded = [...f.nodes.values()].find(node => node.title === '合法');
  assert.equal(downloaded.url.length, 2048);
  assert.deepEqual(f.storage.twoWayState.links.bookmarks, { [downloaded.id]: valid });
  assert.equal(f.storage.twoWayState.downloaded, undefined);
});

test('已绑定站点改为序列化后超长的网址时，保留本地书签和原绑定', async t => {
  const f = await setup(t);
  const local = await f.bookmark('本地', 'https://example.com/saved');
  await f.sync();
  const id = f.storage.twoWayState.links.bookmarks[local.id];
  f.db.prepare("UPDATE sites SET name='站点改名', url=? WHERE id=?").run(query, id);
  assert.deepEqual((await f.preview()).details.map(item => item.id), []);
  await f.sync();
  assert.equal(f.nodes.get(local.id).url, local.url);
  assert.equal(f.nodes.get(local.id).title, local.title);
  assert.equal(f.storage.twoWayState.links.bookmarks[local.id], id);
  assert.equal(f.db.prepare('SELECT url FROM sites WHERE id=?').get(id).url, query);
});

// 模拟旧扩展在 Chrome 创建成功、上传前保存在本机的两份基线和下载凭据。
async function recordDownload(f, name, url, index) {
  const projectId = f.add(name, url, index);
  const node = await f.bookmark(name, url);
  const state = f.storage.twoWayState;
  const item = { id: node.id, parentId: node.parentId, index, name, url: node.url };
  state.links.bookmarks[node.id] = projectId;
  state.chrome.bookmarks.push(item);
  state.project.bookmarks.push({ id: projectId, parentId: f.root, index, name, url });
  (state.downloaded ??= []).push({ kind: 'bookmarks', projectId, chrome: item });
  return { id: node.id, projectId };
}

test('恢复旧版的超长下载凭据并保留同轮正常下载的离线编辑', async t => {
  const f = await setup(t);
  const a = await recordDownload(f, '根路径', query, 0);
  const b = await recordDownload(f, '编码膨胀', expanded, 1);
  const normal = await recordDownload(f, '正常', 'https://normal.example/', 2);
  await chrome.bookmarks.update(normal.id, { title: '离线编辑' });
  await f.sync();
  await f.sync();
  assert.equal(f.storage.twoWayState.downloaded, undefined);
  assert.deepEqual(f.storage.twoWayState.links.bookmarks, { [a.id]: a.projectId, [b.id]: b.projectId, [normal.id]: normal.projectId });
  assert.equal(f.db.prepare('SELECT name FROM sites WHERE id=?').get(normal.projectId).name, '离线编辑');
  assert.deepEqual(f.nodes.get('root').children, [a.id, b.id, normal.id]);
});

test('旧下载日志的站点记录已删除时仍能重试，本地网址修正后保留手动删除确认', async t => {
  const f = await setup(t);
  const item = await recordDownload(f, '历史下载', query, 0);
  f.db.exec('DELETE FROM sites');
  await f.sync();
  await f.sync();
  assert.ok(f.nodes.has(item.id));
  await chrome.bookmarks.update(item.id, { url: 'https://example.com/short' });
  const { preview } = await f.sync();
  assert.deepEqual(preview.pendingDeletions.map(row => row.id), [`chrome:${item.id}`]);
  assert.ok(f.nodes.has(item.id));
  await f.sync({ confirmedIds: [`chrome:${item.id}`] });
  assert.equal(f.nodes.has(item.id), false);
  assert.equal(f.storage.twoWayState.downloaded, undefined);
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM sites').get().n, 0);
});

test('下载日志中的超长地址与站点基线不相符时仍由服务端拒绝', async t => {
  const f = await setup(t);
  await recordDownload(f, '历史下载', expanded, 0);
  f.storage.twoWayState.project.bookmarks[0].url = 'https://unrelated.example';
  await assert.rejects(f.sync(), /下载关联基线无效/);
});

test('无本地副本时旧扩展也必须在下载编码超长网址前升级', async t => {
  const f = await setup(t);
  f.add('超长下载', query);
  const snapshot = await f.read();
  await assert.rejects(f.request(f.config, { version: 2, mode: 'project', snapshot }), /更新浏览器扩展/);
  const { preview } = await f.sync();
  assert.deepEqual(preview.skipped.map(item => item.name), ['超长下载']);
  assert.equal(f.nodes.get('root').children.length, 0);
});

test('旧扩展提交非字符串网址时仍跳过无效项，其他书签可预览', async t => {
  const f = await setup(t);
  await f.bookmark('正常', 'https://example.com/valid');
  const snapshot = await f.read();
  snapshot.bookmarks.push({ id: 'bad', name: '无效', parentId: 'root', index: 1, url: 123 });
  const project = await f.request(f.config, { version: 2, mode: 'project', snapshot });
  const preview = await f.request(f.config, { version: 2, mode: 'preview', snapshot, projectDigest: project.digest });
  assert.deepEqual(preview.skipped.map(item => item.id), ['bad']);
  assert.deepEqual(preview.details.map(item => item.name), ['正常']);
});

test('已绑定项目改为超长网址时，旧扩展写入前提示升级，本机已移除时仍能预览', async t => {
  const f = await setup(t);
  const local = await f.bookmark('本地', 'https://example.com/path');
  await f.sync();
  const siteId = f.storage.twoWayState.links.bookmarks[local.id];
  f.db.prepare('UPDATE sites SET url=? WHERE id=?').run(query, siteId);
  const project = async () => f.request(f.config, { mode: 'project', version: 2, snapshot: await f.read() });
  await assert.rejects(project(), /更新浏览器扩展.*超长网址/);
  assert.equal(f.nodes.get(local.id).url, local.url);
  await chrome.bookmarks.remove(local.id);
  assert.equal((await project()).bookmarks[0].id, siteId);
});
