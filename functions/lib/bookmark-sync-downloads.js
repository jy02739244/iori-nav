import { syncError } from './bookmark-sync-model';
import { normalizeBookmarkName, normalizeBookmarkUrl, normalizeCategoryName } from './validators';
import { normalizeUrlForStorage } from './utils';

// 下载完成但整轮未提交时，携带创建时的基线恢复关联，不能把离线编辑当作首次合并。
export function buildDownloadedBindings(prefix, snapshot, data, scopeIds, downloaded = []) {
  if (!Array.isArray(downloaded) || downloaded.length > 12000) throw syncError('下载关联列表无效');
  const folders = [];
  const sites = [];
  const seen = new Set();
  // 已确认的绑定优先于旧下载日志。不同浏览器仍可分别关联同一站点书签。
  const bound = new Set(data.siteMappings.filter(row => row.sync_key.startsWith(prefix)).map(row => row.site_id));
  for (const item of downloaded) {
    const value = item?.chrome;
    if (!['folders', 'bookmarks'].includes(item?.kind) || !value
      || typeof value.id !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(value.id)
      || (snapshot.folderIds || [snapshot.folderId]).includes(value.id) || seen.has(value.id)
      || typeof value.parentId !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(value.parentId)
      || !Number.isInteger(value.index) || value.index < 0
      || typeof item.projectId !== 'string' || !/^[1-9]\d*$/.test(item.projectId) || !Number.isSafeInteger(Number(item.projectId))) {
      throw syncError('下载关联无效');
    }
    seen.add(value.id);
    const isFolder = item.kind === 'folders';
    const name = isFolder ? normalizeCategoryName(value.name) : normalizeBookmarkName(value.name);
    const url = isFolder ? null : normalizeBookmarkUrl(value.url);
    const normalizedUrl = url?.ok ? normalizeUrlForStorage(url.value) : '';
    if (!name.ok || !isFolder && (!url.ok || !normalizedUrl)) throw syncError('下载关联基线无效');
    const key = prefix + value.id;
    const existingFolder = data.mappings.find(row => row.sync_key === key);
    const existingSite = data.siteMappings.find(row => row.sync_key === key);
    if (isFolder ? existingSite : existingFolder) throw syncError('下载关联类型不匹配');
    if (existingFolder || existingSite) continue;
    const row = (isFolder ? data.categories : data.sites).find(row => String(row.id) === item.projectId);
    if (!row || !scopeIds.has(isFolder ? row.id : row.catelog_id)) continue;
    if (!isFolder) {
      if (bound.has(row.id)) continue;
      bound.add(row.id);
    }
    const baseline = isFolder ? { id: value.id, name: name.value, parentId: value.parentId, index: value.index }
      : { id: value.id, parentId: value.parentId, name: name.value, url: normalizedUrl, index: value.index };
    if (isFolder) folders.push({ sync_key: key, category_id: row.id, sync_data: JSON.stringify(baseline) });
    else sites.push({ sync_key: key, site_id: row.id, sync_data: JSON.stringify(baseline) });
  }
  const mappings = [...data.mappings, ...folders];
  const folderActions = folders.map(mapping => {
    const baseline = JSON.parse(mapping.sync_data);
    const parentSource = mappings.find(row => row.sync_key === prefix + baseline.parentId)?.category_id ?? 0;
    mapping.sync_data = JSON.stringify({ ...baseline, parentCategoryId: parentSource });
    return { kind: 'map', key: mapping.sync_key, target: mapping.category_id, parentSource, data: JSON.stringify(baseline) };
  });
  const siteActions = sites.map(mapping => ({ key: mapping.sync_key, localId: mapping.site_id,
    action: 'link', data: mapping.sync_data }));
  return { data: { ...data, mappings, siteMappings: [...data.siteMappings, ...sites] }, folderActions, siteActions };
}
