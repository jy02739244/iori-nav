import { digestSyncValue } from './bookmark-sync-auth';
import { syncError, matchesSyncFolderScope } from './bookmark-sync-model';
import { IMPORT_BODY_MAX_BYTES, IMPORT_BODY_MAX_MB, INPUT_LIMITS, validateImportCounts, validateImportSizes } from './validators';
import { hasNestedSyncRoots } from './bookmark-sync-folders';
import { normalizeUrlKey, sanitizeUrl } from './utils';
import { matchBookmarkUrls, parseBookmarkUrl } from '../../extension/sync-url-match.js';

export async function readBootstrapCategories(db, categoryIds) {
  const roots = 'SELECT id, catelog, sort_order FROM category WHERE (parent_id IS NULL OR parent_id = 0)';
  const isSelection = categoryIds !== undefined;
  if (isSelection && (!Array.isArray(categoryIds) || !categoryIds.length || categoryIds.length > INPUT_LIMITS.importCategories
    || new Set(categoryIds).size !== categoryIds.length || categoryIds.some(id => typeof id !== 'string'
      || !/^[1-9]\d*$/.test(id) || !Number.isSafeInteger(Number(id))))) {
    throw syncError('请至少选择一个有效的站点分类');
  }
  const scope = `WITH RECURSIVE
      roots AS (${roots} AND id IN (SELECT value FROM json_each(?))),
      scope(id) AS (SELECT id FROM roots UNION SELECT c.id FROM category c JOIN scope s ON c.parent_id = s.id)`;
  const { results } = await (isSelection ? db.prepare(`${scope},
      totals AS (SELECT (SELECT COUNT(*) FROM scope) AS category_count,
        (SELECT COUNT(*) FROM sites WHERE catelog_id IN (SELECT id FROM scope)) AS site_count)
      SELECT roots.id, roots.catelog, totals.* FROM roots CROSS JOIN totals ORDER BY roots.sort_order, roots.id`)
    .bind(JSON.stringify(categoryIds)) : db.prepare(`${roots} ORDER BY sort_order, id`)).all();
  if (isSelection) {
    if (results.length !== categoryIds.length) throw syncError('所选站点分类已删除或不再是顶层分类，请重新选择', 409);
    const size = validateImportCounts(results[0].category_count, results[0].site_count);
    if (!size.ok) throw syncError(`${size.message}，请减少所选站点分类`);

    // 先在 D1 按原始字节筛掉大范围，避免为了估算而把超限内容全部传给 Worker。
    const { results: items } = await db.prepare(`${scope},
        items(name, url) AS (
          SELECT catelog, NULL FROM category WHERE id IN (SELECT id FROM scope)
          UNION ALL SELECT name, url FROM sites WHERE catelog_id IN (SELECT id FROM scope))
        SELECT name, url FROM items WHERE (SELECT COUNT(*) <= ? AND
          SUM(LENGTH(CAST(name AS BLOB)) + COALESCE(LENGTH(CAST(url AS BLOB)), 0)) <= ? FROM items)`)
      .bind(JSON.stringify(categoryIds), INPUT_LIMITS.importCategories + INPUT_LIMITS.importSites, IMPORT_BODY_MAX_BYTES / 2).all();
    const tooLarge = () => syncError(`所选范围的同步数据预计超过 ${IMPORT_BODY_MAX_MB} MB，请减少所选站点分类`, 413);
    if (!items.length) throw tooLarge();
    const encoder = new TextEncoder();
    const jsonBytes = value => encoder.encode(JSON.stringify(value)).byteLength;
    // shortcut: 按全量下载保守估算，需支持更大范围时分批提交恢复记录。
    // 请求封装预留 1 KiB，每项预留 512 B，覆盖快照和恢复记录的字段、两个最长 64 字节的 ID 和索引。
    let bytes = 1024;
    for (const { name, url } of items) {
      const urlBytes = url === null ? 0 : Math.max(jsonBytes(url), jsonBytes(sanitizeUrl(url)));
      bytes += 512 + 2 * (jsonBytes(name) + urlBytes);
      if (bytes > IMPORT_BODY_MAX_BYTES) throw tooLarge();
    }
  }
  return { bootstrapSupported: true, ...(isSelection ? { bootstrapValidated: true } : {}),
    categories: results.map(row => ({ id: String(row.id), name: row.catelog })) };
}

export function getSyncProjectScope(client, snapshot, data) {
  if (client.source_id && (client.source_id !== snapshot.sourceId || !matchesSyncFolderScope(client, snapshot))) {
    throw syncError('此授权码已绑定其他浏览器或文件夹，请创建新的连接', 409);
  }
  const roots = (snapshot.folderIds || [snapshot.folderId]).map(chromeId => {
    const mapping = data.mappings.find(item => item.sync_key === `${client.id}:${chromeId}`);
    const name = snapshot.folders.find(folder => folder.id === chromeId).name;
    const initialId = snapshot.projectRoots?.[chromeId];
    const canInitialize = !client.source_id || client.folder_id.startsWith('pending:');
    const category = mapping ? data.categories.find(row => row.id === mapping.category_id)
      : initialId && canInitialize ? data.categories.find(row => !row.parent_id && String(row.id) === initialId)
        : !client.source_id && !initialId ? data.categories.find(row => !row.parent_id && row.catelog === name) : null;
    if (initialId && !mapping && !category) throw syncError('所选站点分类已删除或不再是顶层分类，请重新选择', 409);
    if (client.source_id && !category && (mapping || !client.folder_id.startsWith('pending:'))) {
      throw syncError('项目中的同步根分类已删除，已停止同步，请创建新的连接', 409);
    }
    return { chromeId, category };
  });
  const root = roots[0].category;
  const ids = new Set(roots.filter(item => item.category).map(item => item.category.id));
  if (ids.size > 1) {
    const parents = new Map(data.categories.map(row => [row.id, row.parent_id]));
    if (hasNestedSyncRoots(ids, id => parents.get(id))) {
      throw syncError('站点同步根分类已形成祖先与后代关系，已停止同步。请将根分类移回彼此独立的位置后重试', 409);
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
  return { root, roots, ids };
}

// 旧扩展会在提交前按浏览器顺序选定并修改副本，必须在返回项目数据前拦截不兼容的合并。
export function checkLegacyUrlMatching(snapshot, project, allSiteUrls = []) {
  const bound = new Map(project.bindings.bookmarks.map(item => [item.chromeId, item.projectId]));
  // 旧扩展会先下载再提交。新建和已绑定书签的改址都可能把超长地址写入浏览器。
  const linked = new Set(bound.values());
  const localUrls = new Map(snapshot.bookmarks.filter(item => bound.has(item.id))
    .map(item => [bound.get(item.id), parseBookmarkUrl(item.url)?.href]));
  if (project.bookmarks.some(item => {
    const parsed = parseBookmarkUrl(item.url);
    if (!parsed?.isTooLong) return false;
    if (linked.has(item.id)) return localUrls.has(item.id) && localUrls.get(item.id) !== parsed.href;
    return item.name?.trim() && item.name.trim().length <= INPUT_LIMITS.bookmarkName;
  })) {
    throw syncError('请更新浏览器扩展以跳过超长网址的书签，然后重新预览', 409);
  }
  const unlinked = snapshot.bookmarks.filter(item => !bound.has(item.id));
  const scopedUrlKeys = new Set(project.bookmarks.map(item => normalizeUrlKey(item.url)).filter(Boolean));
  const inScopeIds = new Set(project.bookmarks.map(item => item.id));
  const outsideUrlKeys = new Set(allSiteUrls.filter(item => !inScopeIds.has(String(item.id)))
    .map(item => normalizeUrlKey(item.url)).filter(Boolean));
  const hasOutOfScopeDuplicates = unlinked.some(item => {
    const key = normalizeUrlKey(item.url);
    return key && scopedUrlKeys.has(key) && outsideUrlKeys.has(key);
  });
  if (hasOutOfScopeDuplicates || matchBookmarkUrls(unlinked, project.bookmarks, linked).requiresStableMatching) {
    throw syncError('请更新浏览器扩展以支持重复或等价网址的书签匹配，然后重新预览', 409);
  }
}

export async function buildSyncProjectState(client, snapshot, data) {
  const { root, roots, ids } = getSyncProjectScope(client, snapshot, data);
  const rootIds = new Set(roots.filter(item => item.category).map(item => item.category.id));
  const prefix = `${client.id}:`;
  const folders = data.categories.filter(row => ids.has(row.id)).map(row => ({
    id: String(row.id), name: row.catelog, parentId: rootIds.has(row.id) ? null : String(row.parent_id),
    index: rootIds.has(row.id) ? 0 : row.sort_order,
  }));
  const bookmarks = data.sites.filter(row => ids.has(row.catelog_id)).map(row => ({
    id: String(row.id), name: row.name, url: row.url, parentId: String(row.catelog_id), index: row.sort_order,
  }));
  const size = validateImportSizes(folders, bookmarks);
  if (!size.ok) throw syncError(size.message);
  const siblings = new Map();
  for (const item of [...folders, ...bookmarks]) {
    if (item.parentId === null) continue;
    if (!siblings.has(item.parentId)) siblings.set(item.parentId, []);
    siblings.get(item.parentId).push(item);
  }
  for (const items of siblings.values()) {
    items.sort((a, b) => a.index - b.index || Number(a.id) - Number(b.id));
    items.forEach((item, index) => { item.index = index; });
  }
  const bindings = {
    folders: data.mappings.filter(row => row.sync_key.startsWith(prefix)).map(row => ({
      chromeId: row.sync_key.slice(prefix.length), projectId: String(row.category_id),
    })).sort((a, b) => a.chromeId.localeCompare(b.chromeId)),
    bookmarks: data.siteMappings.filter(row => row.sync_key.startsWith(prefix)).map(row => ({
      chromeId: row.sync_key.slice(prefix.length), projectId: String(row.site_id),
    })).sort((a, b) => a.chromeId.localeCompare(b.chromeId)),
  };
  // 匹配能力参与摘要，避免站点切换版本后继续提交旧规则生成的预览。
  const state = { stableUrlMatchingSupported: true, matchUpdatesSupported: true, rootId: root ? String(root.id) : null,
    ...(snapshot.folderIds ? { rootIds: Object.fromEntries(roots.map(item => [item.chromeId, item.category ? String(item.category.id) : null])) } : {}),
    folders, bookmarks, bindings };
  return { ...state, digest: await digestSyncValue(JSON.stringify(state)) };
}
