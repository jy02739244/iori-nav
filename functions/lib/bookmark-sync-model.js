import { INPUT_LIMITS, normalizeBookmarkName, normalizeBookmarkUrl, normalizeCategoryName, validateImportSizes } from './validators';
import { getUrlMatchCandidates, normalizeUrlForStorage } from './utils';
import { buildSyncFolderPlan } from './bookmark-sync-folders';

export function syncError(message, status = 400) {
  return Object.assign(new Error(message), { status });
}

function id(value) {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(value)) {
    throw syncError('书签或客户端标识无效');
  }
  return value;
}

export function normalizeSyncSnapshot(snapshot) {
  if (!snapshot || !Array.isArray(snapshot.folders) || !Array.isArray(snapshot.bookmarks)) {
    throw syncError('同步数据格式不正确');
  }
  const size = validateImportSizes(snapshot.folders, snapshot.bookmarks);
  if (!size.ok) throw syncError(size.message);
  const sourceId = id(snapshot.sourceId);
  const folderId = id(snapshot.folderId);
  const seen = new Set();
  const folders = new Map();
  for (const folder of snapshot.folders) {
    const folderKey = id(folder.id);
    const name = normalizeCategoryName(folder.name || '未命名文件夹');
    if (!name.ok) throw syncError(name.message);
    if (seen.has(folderKey)) throw syncError('同步数据包含重复标识');
    seen.add(folderKey);
    folders.set(folderKey, {
      id: folderKey, name: name.value,
      parentId: folderKey === folderId ? null : id(folder.parentId),
      index: Number.isInteger(folder.index) && folder.index >= 0 ? folder.index : 0,
    });
  }
  if (!folders.has(folderId)) throw syncError('所选文件夹不存在，已停止同步');

  // 父级先于子级，重新挂载时也不会产生暂时的分类环。
  const orderedFolders = [];
  const visiting = new Set();
  const visited = new Set();
  function visit(key) {
    if (visited.has(key)) return;
    if (visiting.has(key)) throw syncError('文件夹层级存在循环');
    const folder = folders.get(key);
    if (!folder) throw syncError('文件夹引用了不存在的父级');
    visiting.add(key);
    if (folder.parentId !== null) visit(folder.parentId);
    visiting.delete(key);
    visited.add(key);
    orderedFolders.push(folder);
  }
  for (const key of folders.keys()) visit(key);

  const bookmarks = [];
  const skipped = [];
  for (const bookmark of snapshot.bookmarks) {
    const bookmarkId = id(bookmark.id);
    if (seen.has(bookmarkId)) throw syncError('同步数据包含重复标识');
    // 无效网址仍算作存在，不能被误判为浏览器删除。
    seen.add(bookmarkId);
    const parentId = id(bookmark.parentId);
    if (!folders.has(parentId)) throw syncError('书签引用了不存在的文件夹');
    const name = normalizeBookmarkName(bookmark.name || '未命名');
    const url = normalizeBookmarkUrl(bookmark.url);
    const normalizedUrl = url.ok ? normalizeUrlForStorage(url.value) : '';
    if (!name.ok || !url.ok || !normalizedUrl) {
      skipped.push({ id: bookmarkId, name: String(bookmark.name || '未命名').slice(0, INPUT_LIMITS.bookmarkName),
        reason: !name.ok ? name.message : !url.ok ? url.message : '仅支持 http/https 网址' });
      continue;
    }
    bookmarks.push({ id: bookmarkId, parentId, name: name.value, url: normalizedUrl,
      index: Number.isInteger(bookmark.index) && bookmark.index >= 0 ? bookmark.index : 0 });
  }
  return { sourceId, folderId, folders: orderedFolders, bookmarks, seen, skipped };
}

function previousData(row) {
  try { return JSON.parse(row?.sync_data || '{}') || {}; } catch { return {}; }
}

export function buildBookmarkSyncPlan(client, snapshot, categories, sites, mappings, canEditExisting = false, newItemsPrivate = true, protection) {
  if (client.source_id && (client.source_id !== snapshot.sourceId || client.folder_id !== snapshot.folderId)) {
    throw syncError('此授权码已绑定其他浏览器或文件夹，请在后台创建新的连接', 409);
  }
  const prefix = `${client.id}:`;
  const keyFor = chromeId => prefix + chromeId;
  const folders = buildSyncFolderPlan(prefix, snapshot, categories, mappings, canEditExisting, newItemsPrivate, protection);
  const siteByKey = new Map(sites.filter(row => row.sync_key?.startsWith(prefix)).map(row => [row.sync_key, row]));
  const categoryActions = folders.actions;
  const siteActions = [];
  const skipped = [...snapshot.skipped, ...folders.skipped];
  const details = [...folders.details];

  const occupiedUrls = new Map();
  for (const site of sites) {
    for (const candidate of getUrlMatchCandidates(site.url)) occupiedUrls.set(candidate, site.sync_key || `site:${site.id}`);
  }
  // 同一网址出现多次时优先保留已经同步的那条，避免文件夹重排改变归属。
  const orderedBookmarks = [...snapshot.bookmarks].sort((a, b) =>
    Number(siteByKey.has(keyFor(b.id))) - Number(siteByKey.has(keyFor(a.id))));
  for (const bookmark of orderedBookmarks) {
    const key = keyFor(bookmark.id);
    const row = siteByKey.get(key);
    const candidates = getUrlMatchCandidates(bookmark.url);
    const conflict = candidates.some(candidate => occupiedUrls.has(candidate) && occupiedUrls.get(candidate) !== key);
    if (conflict) {
      skipped.push({ id: bookmark.id, name: bookmark.name, reason: '同一网址已存在，保留已有书签' });
      continue;
    }
    for (const candidate of candidates) occupiedUrls.set(candidate, key);
    const old = previousData(row);
    const oldCategory = folders.mappings.get(keyFor(bookmark.parentId))?.category_id;
    const parentChanged = old.parentId !== bookmark.parentId
      || Boolean(oldCategory && row?.catelog_id === oldCategory
        && folders.resolve(oldCategory) !== folders.resolve(folders.targets.get(bookmark.parentId)));
    if (!row || JSON.stringify(bookmark) !== row.sync_data || parentChanged) {
      siteActions.push({ key, parentKey: keyFor(bookmark.parentId), name: bookmark.name, url: bookmark.url,
        index: bookmark.index, data: JSON.stringify(bookmark), candidates,
        nameChanged: old.name !== bookmark.name, urlChanged: old.url !== bookmark.url,
        parentChanged, indexChanged: old.index !== bookmark.index,
        action: row ? 'update' : 'add' });
      details.push({ id: bookmark.id, kind: 'bookmark', name: bookmark.name, url: bookmark.url, action: row ? 'update' : 'add' });
    }
  }

  const pendingDeletions = [];
  const categoryById = new Map(categories.map(row => [row.id, row]));
  const folderRows = new Map(mappings.filter(row => row.sync_key.startsWith(prefix))
    .map(mapping => [mapping.sync_key, { ...categoryById.get(mapping.category_id), ...mapping }]));
  for (const [kind, rows] of [['bookmark', siteByKey], ['folder', folderRows]]) {
    for (const row of rows.values()) {
      const chromeId = row.sync_key.slice(prefix.length);
      if (!snapshot.seen.has(chromeId)) {
        pendingDeletions.push({ id: chromeId, kind, name: row.name || row.catelog || previousData(row).name, url: row.url,
          key: row.sync_key, localId: row.id, parentId: row.parent_id });
      }
    }
  }
  return { categoryActions, siteActions, pendingDeletions, skipped, details,
    deferredIds: folders.deferredIds, folderTargets: folders.targets };
}

export function publicSyncPlan(plan, revision, digest) {
  return {
    revision, digest,
    added: plan.details.filter(item => item.action === 'add').length,
    updated: plan.details.filter(item => item.action !== 'add').length,
    details: plan.details,
    skipped: plan.skipped,
    deferredIds: plan.deferredIds,
    pendingDeletions: plan.pendingDeletions.map(({ id, kind, name, url }) => ({ id, kind, name, url })),
  };
}
