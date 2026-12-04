import { buildBookmarkSyncPlan, syncError } from './bookmark-sync-model';
import { getSyncProjectScope } from './bookmark-sync-project';
import { getUrlMatchCandidates } from './utils';
import { buildDownloadedBindings } from './bookmark-sync-downloads';
import { resolveSyncUrlPlan } from './bookmark-sync-url-plan';

function previousData(row) {
  try { return JSON.parse(row?.sync_data || '{}') || {}; } catch { return {}; }
}

export function buildTwoWaySyncPlan(client, snapshot, data, ignoreIds = [], newBookmarksPrivate = true, downloaded) {
  if (!Array.isArray(ignoreIds) || ignoreIds.length > 12000 || ignoreIds.some(id => typeof id !== 'string')) {
    throw syncError('忽略列表无效');
  }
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
  const ignored = new Set(ignoreIds);
  const unavailableFolders = new Set();
  const folders = [];
  for (const folder of snapshot.folders) {
    const mapping = folderMappings.get(prefix + folder.id);
    if (unavailableFolders.has(folder.parentId) || mapping && !ids.has(mapping.category_id)) {
      unavailableFolders.add(folder.id);
      continue;
    }
    if (ignored.has(folder.parentId)) ignored.add(folder.id);
    folders.push(folder);
  }
  const bookmarks = snapshot.bookmarks.filter(item => !unavailableFolders.has(item.parentId) && !ignored.has(item.parentId) && !ignored.has(item.id));
  const effective = { ...snapshot, folders, bookmarks: [] };
  const protectedCategoryIds = new Set([...siteMappings.values()]
    .filter(mapping => ignored.has(mapping.sync_key.slice(prefix.length)))
    .map(mapping => siteById.get(mapping.site_id)?.catelog_id));
  const plan = buildBookmarkSyncPlan(client, effective, data.categories, data.sites, data.mappings, true,
    newBookmarksPrivate, { ignoredIds: ignored, protectedCategoryIds });
  plan.categoryActions.unshift(...rootActions, ...downloads.folderActions);
  plan.pendingDeletions = plan.pendingDeletions.filter(item => {
    if (item.kind !== 'folder') return false;
    const mapping = folderMappings.get(item.key);
    if (!mapping || !categoryById.has(mapping.category_id) || !ids.has(mapping.category_id)) return false;
    return ![...folderMappings.values()].some(other => other.category_id === mapping.category_id
      && other.sync_key !== item.key && snapshot.seen.has(other.sync_key.slice(prefix.length)));
  });
  const entries = [];
  for (const bookmark of bookmarks) {
    const key = prefix + bookmark.id;
    const mapping = siteMappings.get(key);
    const row = mapping ? siteById.get(mapping.site_id) : data.sites.find(item => item.sync_key === key);
    if (mapping && (!row || !ids.has(row.catelog_id))) continue;
    const candidates = getUrlMatchCandidates(bookmark.url);
    const old = previousData(mapping || row);
    const targetParent = plan.folderTargets.get(bookmark.parentId);
    const parentChanged = old.parentId !== bookmark.parentId
      || Boolean(row && targetParent !== undefined && row.catelog_id !== targetParent);
    entries.push({ row, needsWrite: !mapping || JSON.stringify(bookmark) !== mapping.sync_data || parentChanged,
      action: { id: bookmark.id, key, parentKey: prefix + bookmark.parentId, name: bookmark.name, url: bookmark.url,
        index: bookmark.index, data: JSON.stringify(bookmark), candidates, localId: row?.id ?? null,
        nameChanged: old.name !== bookmark.name, urlChanged: old.url !== bookmark.url,
        parentChanged, indexChanged: old.index !== bookmark.index, action: row ? 'update' : 'add' } });
  }
  const urls = resolveSyncUrlPlan(entries, data.sites, ids,
    new Set([...siteMappings.values()].map(mapping => mapping.site_id)));
  plan.siteActions.push(...urls.actions);
  plan.skipped.push(...urls.skipped);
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
