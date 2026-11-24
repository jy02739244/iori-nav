import { buildFaviconUrl } from './utils';
import { buildSyncFolderStatements } from './bookmark-sync-folder-store';
import { buildBookmarkSyncStatements } from './bookmark-sync-store';

function siteActionChunks(plan, iconApi) {
  const groups = new Map();
  for (const action of plan.siteActions) {
    const key = action.urlGroup ?? action.key;
    if (!groups.has(key)) groups.set(key, []);
    const { urlGroup, ...site } = action;
    site.logo = action.action === 'add' ? buildFaviconUrl(action.url, null, iconApi) : null;
    groups.get(key).push({ site, bytes: new TextEncoder().encode(JSON.stringify(site)).byteLength + 1 });
  }
  const chunks = [];
  let chunk = [];
  let bytes = 2;
  let count = 0;
  let totalBytes = 2;
  for (const group of groups.values()) {
    const size = group.reduce((sum, item) => sum + item.bytes, 0);
    if (count && (count + group.length > 200 || totalBytes + size > 1500000)) break;
    // 依赖组不能拆成多次提交，大组只拆 SQL 绑定，仍在同一 D1 事务内写入。
    for (const item of group) {
      if (chunk.length && (chunk.length >= 200 || bytes + item.bytes > 1500000)) {
        chunks.push(chunk);
        chunk = [];
        bytes = 2;
      }
      chunk.push(item.site);
      bytes += item.bytes;
    }
    count += group.length;
    totalBytes += size;
  }
  if (chunk.length) chunks.push(chunk);
  return { chunks, count };
}

export function buildTwoWaySyncStatements(db, plan, confirmedIds, iconApi) {
  const folders = plan.categoryActions.slice(0, 8);
  const statements = buildSyncFolderStatements(db, folders);
  if (folders.length < plan.categoryActions.length) return { statements, hasMore: true };
  const { chunks, count } = siteActionChunks(plan, iconApi);
  // 计划已校验最终网址归属，API 的事务内快照保护阻止并发写入使计划失效。
  for (const actions of chunks) {
    const updates = actions.filter(item => item.action === 'update');
    if (updates.length) {
      statements.push(db.prepare(`UPDATE sites SET
        name = CASE WHEN json_extract(j.value, '$.nameChanged') THEN json_extract(j.value, '$.name') ELSE sites.name END,
        url = CASE WHEN json_extract(j.value, '$.urlChanged') THEN json_extract(j.value, '$.url') ELSE sites.url END,
        catelog_id = CASE WHEN json_extract(j.value, '$.parentChanged') THEN c.id ELSE sites.catelog_id END,
        catelog_name = CASE WHEN json_extract(j.value, '$.parentChanged') THEN c.catelog ELSE sites.catelog_name END,
        sort_order = CASE WHEN json_extract(j.value, '$.indexChanged') THEN json_extract(j.value, '$.index') ELSE sites.sort_order END,
        is_private = CASE WHEN json_extract(j.value, '$.parentChanged') THEN MAX(sites.is_private, c.is_private) ELSE sites.is_private END,
        sync_data = CASE WHEN sites.sync_key = json_extract(j.value, '$.key') THEN json_extract(j.value, '$.data') ELSE sites.sync_data END,
        update_time = CURRENT_TIMESTAMP
        FROM json_each(?) j JOIN bookmark_sync_folders f ON f.sync_key = json_extract(j.value, '$.parentKey')
          JOIN category c ON c.id = f.category_id
        WHERE sites.id = json_extract(j.value, '$.localId')`).bind(JSON.stringify(updates)));
    }
  }
  for (const actions of chunks) {
    const additions = actions.filter(item => item.action === 'add');
    if (additions.length) {
      statements.push(db.prepare(`INSERT INTO sites (name, url, logo, catelog_id, catelog_name, sort_order, is_private, sync_key, sync_data)
        SELECT json_extract(j.value, '$.name'), json_extract(j.value, '$.url'), json_extract(j.value, '$.logo'),
          c.id, c.catelog, json_extract(j.value, '$.index'), MAX(?, c.is_private), json_extract(j.value, '$.key'), json_extract(j.value, '$.data')
        FROM json_each(?) j JOIN bookmark_sync_folders f ON f.sync_key = json_extract(j.value, '$.parentKey')
          JOIN category c ON c.id = f.category_id
        WHERE NOT EXISTS (SELECT 1 FROM sites s WHERE s.url IN (SELECT value FROM json_each(json_extract(j.value, '$.candidates'))))
        ON CONFLICT(sync_key) DO NOTHING`).bind(Number(plan.newBookmarksPrivate !== false), JSON.stringify(additions)));
    }
  }
  for (const actions of chunks) {
    if (actions.length) {
      statements.push(db.prepare(`INSERT INTO bookmark_sync_sites (sync_key, site_id, sync_data)
        SELECT json_extract(j.value, '$.key'), s.id, json_extract(j.value, '$.data') FROM json_each(?) j JOIN sites s ON
          (s.id = json_extract(j.value, '$.localId') OR s.sync_key = json_extract(j.value, '$.key'))
        WHERE (json_extract(j.value, '$.action') = 'link' OR s.url IN
          (SELECT value FROM json_each(json_extract(j.value, '$.candidates'))))
        ON CONFLICT(sync_key) DO UPDATE SET site_id = excluded.site_id, sync_data = excluded.sync_data`)
        .bind(JSON.stringify(actions)));
    }
  }
  if (count < plan.siteActions.length) return { statements, hasMore: true };
  const bookmarkDeletions = plan.pendingDeletions.filter(item => item.kind === 'bookmark' && confirmedIds.has(item.id));
  if (bookmarkDeletions.length) {
    statements.push(db.prepare('DELETE FROM sites WHERE id IN (SELECT value FROM json_each(?))')
      .bind(JSON.stringify(bookmarkDeletions.map(item => item.localId))));
    statements.push(db.prepare('DELETE FROM bookmark_sync_sites WHERE sync_key IN (SELECT value FROM json_each(?))')
      .bind(JSON.stringify(bookmarkDeletions.map(item => item.key))));
  }
  const folderDeletions = buildBookmarkSyncStatements(db, { categoryActions: [], siteActions: [],
    pendingDeletions: plan.pendingDeletions.filter(item => item.kind === 'folder'), twoWay: true }, confirmedIds, iconApi);
  statements.push(...folderDeletions.statements);
  if (plan.orphanSiteKeys.length) statements.push(db.prepare('DELETE FROM bookmark_sync_sites WHERE sync_key IN (SELECT value FROM json_each(?))')
    .bind(JSON.stringify(plan.orphanSiteKeys)));
  if (plan.orphanFolderKeys.length) statements.push(db.prepare('DELETE FROM bookmark_sync_folders WHERE sync_key IN (SELECT value FROM json_each(?))')
    .bind(JSON.stringify(plan.orphanFolderKeys)));
  return { statements, hasMore: false };
}
