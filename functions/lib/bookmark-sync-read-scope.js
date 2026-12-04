import { getSyncProjectScope } from './bookmark-sync-project';
import { buildSyncFolderPlan } from './bookmark-sync-folders';
import { getUrlMatchCandidates } from './utils';

function jsonChunks(values) {
  const chunks = [];
  let chunk = [];
  let bytes = 2;
  for (const value of values) {
    const size = new TextEncoder().encode(JSON.stringify(value)).byteLength + 1;
    if (bytes + size > 1500000 && chunk.length) {
      chunks.push(JSON.stringify(chunk));
      chunk = [];
      bytes = 2;
    }
    chunk.push(value);
    bytes += size;
  }
  chunks.push(JSON.stringify(chunk));
  return chunks;
}

export function buildSyncReadScope(client, snapshot, data) {
  const prefix = `${client.id}:`;
  const upper = `${client.id};`;
  const { ids } = getSyncProjectScope(client, snapshot, data);
  // 分类合并可能修改目标子树；先用分类元数据确定候选，保留冲突延后时的来源子树。
  const folders = buildSyncFolderPlan(prefix, snapshot, data.categories, data.mappings, true);
  for (const ref of folders.targets.values()) if (typeof ref === 'number') ids.add(ref);
  for (const action of folders.actions) {
    for (const ref of [action.localId, action.fromId, action.target, action.parent]) {
      if (typeof ref === 'number' && ref) ids.add(ref);
    }
  }
  const children = new Map();
  for (const row of data.categories) {
    if (!children.has(row.parent_id)) children.set(row.parent_id, []);
    children.get(row.parent_id).push(row.id);
  }
  const queue = [...ids];
  for (let i = 0; i < queue.length; i++) {
    for (const child of children.get(queue[i]) || []) {
      if (!ids.has(child)) { ids.add(child); queue.push(child); }
    }
  }
  const categories = jsonChunks(ids);
  // 事务回读还需包含本批新建、尚未完成关联的分类。
  const categoryIds = `${categories.map(() => 'SELECT value FROM json_each(?)').join(' UNION ')}
    UNION SELECT category_id FROM bookmark_sync_folders WHERE sync_key >= ? AND sync_key < ?
    UNION SELECT id FROM category WHERE sync_key >= ? AND sync_key < ?`;
  const categoryParams = [...categories, prefix, upper, prefix, upper];
  const candidates = new Set(snapshot.bookmarks.flatMap(item => getUrlMatchCandidates(item.url)));
  const matchedUrls = new Set(candidates);
  // 输入 URL 的候选列表未必包含已有原始地址，按双方候选交集补齐。
  for (const row of data.siteUrls) {
    if (getUrlMatchCandidates(row.url).some(url => candidates.has(url))) matchedUrls.add(row.url);
  }
  const urls = jsonChunks(matchedUrls);
  // D1 限制单个 UNION 的 SELECT 项数；独立的 IN 保持每块都能走 URL 索引。
  const urlFilter = urls.map(() => 'url IN (SELECT value FROM json_each(?))').join(' OR ');
  return {
    sites: { where: `catelog_id IN (${categoryIds})
      OR (sync_key >= ? AND sync_key < ?)
      OR id IN (SELECT site_id FROM bookmark_sync_sites WHERE sync_key >= ? AND sync_key < ?)
      OR ${urlFilter}`,
    params: [...categoryParams, prefix, upper, prefix, upper, ...urls] },
    siteMappings: { where: 'sync_key >= ? AND sync_key < ?', params: [prefix, upper] },
    pendingSites: { where: `catelog_id IN (${categoryIds})`, params: categoryParams },
  };
}
