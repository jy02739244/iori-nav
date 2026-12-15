import { buildBookmarkSyncPlan, syncError } from './bookmark-sync-model';
import { getSyncProjectScope } from './bookmark-sync-project';
import { getUrlMatchCandidates, normalizeUrlKey } from './utils';
import { buildDownloadedBindings } from './bookmark-sync-downloads';
import { resolveSyncUrlPlan } from './bookmark-sync-url-plan';
import { matchBookmarkUrls, normalizedUrl } from '../../extension/sync-url-match.js';

function previousData(row) {
  try { return JSON.parse(row?.sync_data || '{}') || {}; } catch { return {}; }
}

// 旧扩展合并过、站点尚未关联的书签只能更新本轮稳定匹配到的同一条记录。
function getMatchUpdates(updates, matches, siteMappings, prefix) {
  if (!Array.isArray(updates) || updates.length > matches.size + siteMappings.size) throw syncError('书签匹配更新列表无效');
  const fieldsById = new Map();
  for (const item of updates) {
    if (typeof item?.chromeId !== 'string' || fieldsById.has(item.chromeId)
      || !Array.isArray(item.fields) || !item.fields.length || item.fields.length > 4
      || new Set(item.fields).size !== item.fields.length
      || item.fields.some(field => !['name', 'url', 'parentId', 'index'].includes(field))) throw syncError('书签匹配更新字段无效');
    // 多批提交时，较早批次可能已经写入关联。
    const id = siteMappings.get(prefix + item.chromeId)?.site_id ?? matches.get(item.chromeId)?.id;
    if (!id || String(id) !== item.projectId) throw syncError('书签匹配已变化，请重新预览', 409);
    fieldsById.set(item.chromeId, item.fields);
  }
  return fieldsById;
}

export function buildTwoWaySyncPlan(client, snapshot, data, ignoreIds = [], newBookmarksPrivate = true, downloaded,
  updatingFolderIds = [], matchUpdates = []) {
  if (!Array.isArray(ignoreIds) || ignoreIds.length > 12000 || ignoreIds.some(id => typeof id !== 'string')) {
    throw syncError('忽略列表无效');
  }
  if (!Array.isArray(updatingFolderIds) || updatingFolderIds.length > snapshot.folders.length
    || updatingFolderIds.some(id => typeof id !== 'string')) throw syncError('文件夹更新列表无效');
  const prefix = `${client.id}:`;
  const { ids, roots } = getSyncProjectScope(client, snapshot, data);
  const rootActions = [];
  for (const { chromeId, category } of roots) {
    if (!snapshot.projectRoots?.[chromeId] || data.mappings.some(row => row.sync_key === prefix + chromeId)) continue;
    const folder = snapshot.folders.find(row => row.id === chromeId);
    const sync_data = JSON.stringify({ ...folder, parentCategoryId: 0 });
    data = { ...data, mappings: [...data.mappings, { sync_key: prefix + chromeId, category_id: category.id, sync_data }] };
    rootActions.push({ kind: 'map', key: prefix + chromeId, target: category.id, parentSource: 0, data: JSON.stringify(folder) });
  }
  const downloads = buildDownloadedBindings(prefix, snapshot, data, ids, downloaded);
  data = downloads.data;
  const categoryById = new Map(data.categories.map(row => [row.id, row]));
  const siteById = new Map(data.sites.map(row => [row.id, row]));
  const folderMappings = new Map(data.mappings.filter(row => row.sync_key.startsWith(prefix)).map(row => [row.sync_key, row]));
  const siteMappings = new Map(data.siteMappings.filter(row => row.sync_key.startsWith(prefix)).map(row => [row.sync_key, row]));
  const siteByKey = new Map(data.sites.filter(row => row.sync_key?.startsWith(prefix)).map(row => [row.sync_key, row]));
  // 先在完整快照中确定归属。即使选中的书签因冲突暂缓，其他目录的副本也不能代替它。
  const reserved = new Set([...siteMappings.values()].map(mapping => mapping.site_id));
  const unlinked = [];
  for (const item of snapshot.bookmarks) {
    const key = prefix + item.id;
    if (siteMappings.has(key)) continue;
    const row = siteByKey.get(key);
    if (row) reserved.add(row.id);
    else unlinked.push(item);
  }
  const matching = matchBookmarkUrls(unlinked, data.sites.filter(site => ids.has(site.catelog_id)), reserved, snapshot.originalUrls);
  const updates = getMatchUpdates(matchUpdates, matching.matches, siteMappings, prefix);
  const ignored = new Set(ignoreIds);
  const updating = new Set(updatingFolderIds);
  const blockedFolders = new Set();
  const unavailableFolders = new Set();
  const folders = [];
  for (const folder of snapshot.folders) {
    const mapping = folderMappings.get(prefix + folder.id);
    if (unavailableFolders.has(folder.parentId) || mapping && !ids.has(mapping.category_id)) {
      unavailableFolders.add(folder.id);
      continue;
    }
    // 预览时待下载的文件夹改动只屏蔽自身回传，真正的冲突仍然阻止整棵子树。
    if (blockedFolders.has(folder.parentId)) {
      ignored.add(folder.id);
      blockedFolders.add(folder.id);
    } else if (ignored.has(folder.id) && !updating.has(folder.id)) blockedFolders.add(folder.id);
    folders.push(folder);
  }
  const effective = { ...snapshot, folders, bookmarks: [] };
  const protectedCategoryIds = new Set([...siteMappings.values()]
    .filter(mapping => ignored.has(mapping.sync_key.slice(prefix.length)))
    .map(mapping => siteById.get(mapping.site_id)?.catelog_id));
  const plan = buildBookmarkSyncPlan(client, effective, data.categories, data.sites, data.mappings, true,
    newBookmarksPrivate, { ignoredIds: ignored, protectedCategoryIds, updatingFolderIds: updating });
  plan.categoryActions.unshift(...rootActions, ...downloads.folderActions);
  plan.pendingDeletions = plan.pendingDeletions.filter(item => {
    if (item.kind !== 'folder') return false;
    const mapping = folderMappings.get(item.key);
    if (!mapping || !categoryById.has(mapping.category_id) || !ids.has(mapping.category_id)) return false;
    return ![...folderMappings.values()].some(other => other.category_id === mapping.category_id
      && other.sync_key !== item.key && snapshot.seen.has(other.sync_key.slice(prefix.length)));
  });
  const entries = [];
  for (const bookmark of snapshot.bookmarks) {
    if (unavailableFolders.has(bookmark.parentId) || blockedFolders.has(bookmark.parentId) || ignored.has(bookmark.id)) continue;
    const key = prefix + bookmark.id;
    const mapping = siteMappings.get(key);
    const fields = mapping ? undefined : updates.get(bookmark.id);
    const row = mapping ? siteById.get(mapping.site_id)
      : fields ? matching.matches.get(bookmark.id) : siteByKey.get(key);
    if (mapping && (!row || !ids.has(row.catelog_id))) continue;
    const candidates = getUrlMatchCandidates(bookmark.url);
    const old = previousData(mapping || row);
    const changed = field => fields ? fields.includes(field) : old[field] !== bookmark[field];
    // 浏览器已接收站点改址时只推进基线。这里保留非根路径尾斜杠，真实改址仍需查重。
    const urlChanged = changed('url') && normalizedUrl(row?.url) !== bookmark.url;
    // 旧配对只允许同键的路径尾斜杠变化。保留历史重复项的键（可能为 NULL），不参与网址归属转移。
    const matchedUrlChanged = Boolean(fields && urlChanged);
    if (matchedUrlChanged && normalizeUrlKey(row.url) !== normalizeUrlKey(bookmark.url)) {
      throw syncError('书签匹配已变化，请重新预览', 409);
    }
    // 未改址时站点保留原文。按唯一键确认等价后，把原文也交给关联写入的 SQL 校验，兼容历史空键。
    if (row && !urlChanged && !candidates.includes(row.url)
      && normalizeUrlKey(row.url) === normalizeUrlKey(bookmark.url)) {
      candidates.push(row.url);
    }
    const targetParent = plan.folderTargets.get(bookmark.parentId);
    const parentChanged = changed('parentId')
      || Boolean(!fields && row && targetParent !== undefined && row.catelog_id !== targetParent);
    entries.push({ row, needsWrite: !mapping || JSON.stringify(bookmark) !== mapping.sync_data || parentChanged,
      action: { id: bookmark.id, key, parentKey: prefix + bookmark.parentId,
        name: fields && !changed('name') ? row.name : bookmark.name, url: fields && !urlChanged ? row.url : bookmark.url,
        index: bookmark.index, data: JSON.stringify(bookmark), candidates, localId: row?.id ?? null,
        nameChanged: changed('name'), urlChanged: urlChanged && !fields, matchedUrlChanged,
        parentChanged, indexChanged: changed('index'), action: row ? 'update' : 'add' } });
  }
  const urls = resolveSyncUrlPlan(entries, data.sites, matching);
  plan.siteActions.push(...urls.actions);
  plan.skipped.push(...urls.skipped);
  // 改址冲突会跳过整条写入，不能把同一条书签的改名、移动等本机修改记成已同步。
  for (const { id } of urls.skipped) {
    if (siteMappings.has(prefix + id)) plan.deferredIds.push(id);
  }
  plan.details.push(...urls.actions.filter(item => item.action !== 'link').map(item => ({
    id: item.id, kind: 'bookmark', name: item.name, url: item.url, action: item.action,
  })));
  for (const mapping of siteMappings.values()) {
    const chromeId = mapping.sync_key.slice(prefix.length);
    const row = siteById.get(mapping.site_id);
    if (snapshot.seen.has(chromeId) || !row || !ids.has(row.catelog_id)) continue;
    if ([...siteMappings.values()].some(other => other.site_id === mapping.site_id
      && snapshot.seen.has(other.sync_key.slice(prefix.length)))) continue;
    plan.pendingDeletions.push({ id: chromeId, key: mapping.sync_key, kind: 'bookmark', name: row.name, url: row.url, localId: row.id });
  }
  plan.siteActions.unshift(...downloads.siteActions.filter(action => !plan.siteActions.some(item => item.key === action.key)));
  const orphanFolderKeys = [...folderMappings.values()].filter(mapping => !categoryById.has(mapping.category_id)
    && !snapshot.seen.has(mapping.sync_key.slice(prefix.length))).map(mapping => mapping.sync_key);
  const orphanSiteKeys = [...siteMappings.values()].filter(mapping => !siteById.has(mapping.site_id)
    && !snapshot.seen.has(mapping.sync_key.slice(prefix.length))).map(mapping => mapping.sync_key);
  return { ...plan, twoWay: true, newBookmarksPrivate, orphanFolderKeys, orphanSiteKeys };
}
