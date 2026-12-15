import { buildFaviconUrl, normalizeUrlKey } from './utils';
import { buildSyncFolderStatements } from './bookmark-sync-folder-store';
import { buildSyncReadScope } from './bookmark-sync-read-scope';

export const SYNC_PLAN_TABLES = [
  { key: 'categories', table: 'category', columns: ['id', 'catelog', 'parent_id', 'sort_order', 'is_private', 'sync_key', 'sync_data'] },
  { key: 'sites', table: 'sites', columns: ['id', 'name', 'url', 'catelog_id', 'catelog_name', 'sort_order', 'is_private', 'sync_key', 'sync_data'] },
  { key: 'mappings', table: 'bookmark_sync_folders', columns: ['sync_key', 'category_id', 'sync_data'] },
  { key: 'siteMappings', table: 'bookmark_sync_sites', columns: ['sync_key', 'site_id', 'sync_data'] },
  { key: 'pendingSites', table: 'pending_sites', columns: ['id', 'catelog_id', 'catelog_name'] },
];

export function syncPlanReadStatements(db, scope = {}) {
  return SYNC_PLAN_TABLES.map(({ key, table, columns }) => {
    const filter = scope[key];
    return db.prepare(`SELECT ${columns.join(', ')} FROM ${table}${filter ? ` WHERE ${filter.where}` : ''} ORDER BY ${columns[0]}`)
      .bind(...(filter?.params || []));
  });
}

export function syncPlanDataFromResults(results) {
  return Object.fromEntries(SYNC_PLAN_TABLES.map(({ key }, index) => [key, results[index].results || []]));
}

export async function readBookmarkSyncPlanData(db, client, snapshot) {
  if (!client) return syncPlanDataFromResults(await Promise.all(syncPlanReadStatements(db).map(statement => statement.all())));
  // shortcut: 分类、文件夹关联和 URL 元数据仍全量读取，量大时再缩小合并依赖并维护等价 URL 索引。
  const metadata = syncPlanReadStatements(db);
  const [categories, mappings, siteUrls] = await Promise.all([metadata[0].all(), metadata[2].all(),
    db.prepare('SELECT id, url FROM sites ORDER BY url, id').all()]);
  const data = { categories: categories.results || [], mappings: mappings.results || [], siteUrls: siteUrls.results || [] };
  const readScope = buildSyncReadScope(client, snapshot, data);
  const statements = syncPlanReadStatements(db, readScope);
  const [sites, siteMappings, pendingSites] = await Promise.all([statements[1].all(), statements[3].all(), statements[4].all()]);
  return { ...data, sites: sites.results || [], siteMappings: siteMappings.results || [], pendingSites: pendingSites.results || [], readScope };
}

// 两种同步都按最终写入的 JSON 大小分块，包含派生的图标和 URL 键。
export function syncSitePayload({ urlGroup, ...site }, iconApi) {
  if (site.action === 'add') site.logo = buildFaviconUrl(site.url, null, iconApi);
  if (site.action === 'add' || site.urlChanged) site.urlKey = normalizeUrlKey(site.url);
  return site;
}

export function buildBookmarkSyncStatements(db, plan, confirmedIds, iconApi) {
  const statements = [];
  // 分页提交并返回剩余操作，重试通过唯一 sync_key 保持幂等；兼容 D1 免费版查询上限。
  const folders = plan.categoryActions.slice(0, 8);
  statements.push(...buildSyncFolderStatements(db, folders));
  if (plan.categoryActions.length > folders.length) return { statements, hasMore: true };

  const sites = [];
  let payloadBytes = 2;
  for (const action of plan.siteActions.slice(0, 200)) {
    const site = syncSitePayload(action, iconApi);
    // D1 单个绑定值上限为 2MB，长网址也必须按字节分块。
    const bytes = new TextEncoder().encode(JSON.stringify(site)).byteLength + 1;
    if (payloadBytes + bytes > 1500000) break;
    payloadBytes += bytes;
    sites.push(site);
  }
  const additions = sites.filter(site => site.action === 'add');
  if (additions.length) {
    statements.push(db.prepare(`
      INSERT INTO sites (name, url, logo, desc, catelog_id, catelog_name, sort_order, is_private, sync_key, sync_data, url_key)
      SELECT json_extract(j.value, '$.name'), json_extract(j.value, '$.url'), json_extract(j.value, '$.logo'), NULL,
        c.id, c.catelog, json_extract(j.value, '$.index'), 1,
        json_extract(j.value, '$.key'), json_extract(j.value, '$.data'), json_extract(j.value, '$.urlKey')
      FROM json_each(?) j JOIN bookmark_sync_folders f ON f.sync_key = json_extract(j.value, '$.parentKey')
        JOIN category c ON c.id = f.category_id
      WHERE NOT EXISTS (SELECT 1 FROM sites s WHERE s.url IN
        (SELECT value FROM json_each(json_extract(j.value, '$.candidates'))))
      ON CONFLICT(sync_key) DO NOTHING
    `).bind(JSON.stringify(additions)));
  }
  const updates = sites.filter(site => site.action === 'update');
  if (updates.length) {
    statements.push(db.prepare(`
      UPDATE sites SET
        name = CASE WHEN json_extract(j.value, '$.nameChanged') THEN json_extract(j.value, '$.name') ELSE sites.name END,
        url = CASE WHEN json_extract(j.value, '$.urlChanged') THEN json_extract(j.value, '$.url') ELSE sites.url END,
        url_key = CASE WHEN json_extract(j.value, '$.urlChanged') THEN json_extract(j.value, '$.urlKey') ELSE sites.url_key END,
        catelog_id = CASE WHEN json_extract(j.value, '$.parentChanged') THEN c.id ELSE sites.catelog_id END,
        catelog_name = CASE WHEN json_extract(j.value, '$.parentChanged') THEN c.catelog ELSE sites.catelog_name END,
        sort_order = CASE WHEN json_extract(j.value, '$.indexChanged') THEN json_extract(j.value, '$.index') ELSE sites.sort_order END,
        is_private = CASE WHEN json_extract(j.value, '$.parentChanged')
          THEN MAX(COALESCE(sites.is_private, 0), COALESCE(c.is_private, 0)) ELSE sites.is_private END,
        sync_data = json_extract(j.value, '$.data'), update_time = CURRENT_TIMESTAMP
      FROM json_each(?) j JOIN bookmark_sync_folders f ON f.sync_key = json_extract(j.value, '$.parentKey')
        JOIN category c ON c.id = f.category_id
      WHERE sites.sync_key = json_extract(j.value, '$.key')
        AND NOT EXISTS (SELECT 1 FROM sites s WHERE s.id != sites.id AND s.url IN
          (SELECT value FROM json_each(json_extract(j.value, '$.candidates'))))
    `).bind(JSON.stringify(updates)));
  }
  if (sites.length) {
    // 旧版扩展仍可连接新版站点，提前留下关联供升级后的双向删除对账。
    statements.push(db.prepare(`INSERT INTO bookmark_sync_sites (sync_key, site_id, sync_data)
      SELECT s.sync_key, s.id, s.sync_data FROM json_each(?) j JOIN sites s ON s.sync_key = j.value
      WHERE s.sync_data IS NOT NULL
      ON CONFLICT(sync_key) DO UPDATE SET site_id = excluded.site_id, sync_data = excluded.sync_data`)
      .bind(JSON.stringify(sites.map(site => site.key))));
  }
  if (plan.siteActions.length > sites.length) return { statements, hasMore: true };

  const deletions = plan.pendingDeletions.filter(item => confirmedIds.has(item.id));
  const bookmarkKeys = deletions.filter(item => item.kind === 'bookmark').map(item => item.key);
  if (bookmarkKeys.length) {
    statements.push(db.prepare('DELETE FROM sites WHERE sync_key IN (SELECT value FROM json_each(?))')
      .bind(JSON.stringify(bookmarkKeys)));
  }
  const folderKeys = deletions.filter(item => item.kind === 'folder').map(item => item.key);
  if (folderKeys.length) {
    // 含项目内容或未确认子分类的分类及其祖先保留，其余空子树一次删除。
    statements.push(db.prepare(`WITH RECURSIVE
      confirmed AS (SELECT value AS key FROM json_each(?)),
      candidates AS (SELECT c.id, c.parent_id FROM category c WHERE ${plan.twoWay ? '' : 'c.sync_key IS NOT NULL AND '}
        EXISTS (SELECT 1 FROM bookmark_sync_folders f WHERE f.category_id = c.id AND f.sync_key IN (SELECT key FROM confirmed))
        AND NOT EXISTS (SELECT 1 FROM bookmark_sync_folders f WHERE f.category_id = c.id AND f.sync_key NOT IN (SELECT key FROM confirmed))),
      blocked(id) AS (
        SELECT c.id FROM candidates c WHERE EXISTS (SELECT 1 FROM sites WHERE catelog_id = c.id)
          OR EXISTS (SELECT 1 FROM pending_sites WHERE catelog_id = c.id)
          OR EXISTS (SELECT 1 FROM category child WHERE child.parent_id = c.id AND child.id NOT IN (SELECT id FROM candidates))
        UNION
        SELECT c.parent_id FROM candidates c JOIN blocked b ON c.id = b.id
      )
      DELETE FROM category WHERE id IN (SELECT id FROM candidates) AND id NOT IN (SELECT id FROM blocked)`)
      .bind(JSON.stringify(folderKeys)));
    if (plan.twoWay) {
      statements.push(db.prepare(`DELETE FROM bookmark_sync_folders WHERE sync_key IN (SELECT value FROM json_each(?))
        AND NOT EXISTS (SELECT 1 FROM category c WHERE c.id = category_id)`).bind(JSON.stringify(folderKeys)));
    } else {
      statements.push(db.prepare(`DELETE FROM bookmark_sync_folders WHERE sync_key IN (SELECT value FROM json_each(?))
        AND (NOT EXISTS (SELECT 1 FROM category c WHERE c.id = category_id)
          OR EXISTS (SELECT 1 FROM category c WHERE c.id = category_id AND c.sync_key IS NULL)
          OR EXISTS (SELECT 1 FROM bookmark_sync_folders other WHERE other.category_id = bookmark_sync_folders.category_id
            AND other.sync_key NOT IN (SELECT value FROM json_each(?))))`)
        .bind(JSON.stringify(folderKeys), JSON.stringify(folderKeys)));
    }
  }
  return { statements, hasMore: false };
}
