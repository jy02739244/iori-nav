import { buildSyncFolderStatements } from './bookmark-sync-folder-store';
import { buildBookmarkSyncStatements, syncSitePayload } from './bookmark-sync-store';
import { syncError } from './bookmark-sync-model';

// db.batch() 只占一次 D1 查询额度；这里独立控制常规批次的写入语句数。
const SYNC_WRITE_STATEMENT_LIMIT = 24;

function siteActionChunks(plan, iconApi, statementBudget, allowOversizedGroup) {
  const groups = new Map();
  for (const action of plan.siteActions) {
    const key = action.urlGroup ?? action.key;
    if (!groups.has(key)) groups.set(key, []);
    const site = syncSitePayload(action, iconApi);
    groups.get(key).push({ site, bytes: new TextEncoder().encode(JSON.stringify(site)).byteLength + 1 });
  }
  let chunks = [];
  let chunk = [];
  let bytes = 2;
  let count = 0;
  let totalBytes = 2;
  for (const group of groups.values()) {
    const size = group.reduce((sum, item) => sum + item.bytes, 0);
    if (count && (count + group.length > 200 || totalBytes + size > 1500000)) break;
    // 依赖组不能拆成多次提交，大组只拆 SQL 绑定，仍在同一 D1 事务内写入。
    const nextChunks = [...chunks];
    let nextChunk = [...chunk];
    let nextBytes = bytes;
    for (const item of group) {
      if (nextChunk.length && (nextChunk.length >= 200 || nextBytes + item.bytes > 1500000)) {
        nextChunks.push(nextChunk);
        nextChunk = [];
        nextBytes = 2;
      }
      nextChunk.push(item.site);
      nextBytes += item.bytes;
    }
    const statements = [...nextChunks, nextChunk].reduce((total, actions) => total + Number(actions.length > 0)
      + Number(actions.some(item => item.action === 'update' && item.urlChanged))
      + Number(actions.some(item => item.action === 'update')) + Number(actions.some(item => item.action === 'add')), 0);
    // 超预算的依赖组独占一批，否则下次重试仍无法提交。
    if (statements > statementBudget && (!allowOversizedGroup || count)) break;
    chunks = nextChunks;
    chunk = nextChunk;
    bytes = nextBytes;
    count += group.length;
    totalBytes += size;
  }
  if (chunk.length) chunks.push(chunk);
  return { chunks, count };
}

export function buildTwoWaySyncStatements(db, plan, confirmedIds, iconApi, statementBudget = SYNC_WRITE_STATEMENT_LIMIT) {
  const statements = [];
  function partial() {
    if (!statements.length) throw syncError('单组同步写入超过单批语句预算', 413);
    return { statements, hasMore: true };
  }
  function append(next, allowOversizedGroup = false) {
    if (next.length && statements.length + next.length > statementBudget
      && (!allowOversizedGroup || statements.length)) return false;
    statements.push(...next);
    return true;
  }
  // 分类创建/更新与其关联一起提交，避免低预算下反复重做未保存基线的操作。
  for (let index = 0; index < plan.categoryActions.length; index++) {
    const folder = plan.categoryActions[index];
    const next = plan.categoryActions[index + 1];
    const actions = [folder];
    if (folder.mergeGroup !== undefined) {
      while (plan.categoryActions[index + 1]?.mergeGroup === folder.mergeGroup) {
        actions.push(plan.categoryActions[++index]);
      }
    } else if (['create', 'update'].includes(folder.kind) && next?.kind === 'map') {
      actions.push(next);
      index++;
    }
    // 超预算的递归合并独占一批，不能拆开或永远延后。
    if (!append(buildSyncFolderStatements(db, actions), folder.mergeGroup !== undefined)) return partial();
  }
  const { chunks, count } = siteActionChunks(plan, iconApi, statementBudget - statements.length, statements.length === 0);
  // SQLite 逐行检查唯一性。先在同一事务内释放所有参与轮换的旧键，再写各块的最终网址。
  // 与后面的 UPDATE 使用相同的分类关联，避免未能更新的行失去原有的键。
  for (const actions of chunks) {
    const moves = actions.filter(item => item.action === 'update' && item.urlChanged);
    if (moves.length) {
      statements.push(db.prepare(`UPDATE sites SET url_key = NULL WHERE id IN (
        SELECT json_extract(j.value, '$.localId') FROM json_each(?) j
        JOIN bookmark_sync_folders f ON f.sync_key = json_extract(j.value, '$.parentKey')
        JOIN category c ON c.id = f.category_id
      )`).bind(JSON.stringify(moves.map(({ localId, parentKey }) => ({ localId, parentKey })))));
    }
  }
  for (const actions of chunks) {
    const updates = actions.filter(item => item.action === 'update');
    if (updates.length) {
      statements.push(db.prepare(`UPDATE sites SET
        name = CASE WHEN json_extract(j.value, '$.nameChanged') THEN json_extract(j.value, '$.name') ELSE sites.name END,
        url = CASE WHEN json_extract(j.value, '$.urlChanged') OR json_extract(j.value, '$.matchedUrlChanged')
          THEN json_extract(j.value, '$.url') ELSE sites.url END,
        url_key = CASE WHEN json_extract(j.value, '$.urlChanged') THEN json_extract(j.value, '$.urlKey') ELSE sites.url_key END,
        catelog_id = CASE WHEN json_extract(j.value, '$.parentChanged') THEN c.id ELSE sites.catelog_id END,
        catelog_name = CASE WHEN json_extract(j.value, '$.parentChanged') THEN c.catelog ELSE sites.catelog_name END,
        sort_order = CASE WHEN json_extract(j.value, '$.indexChanged') THEN json_extract(j.value, '$.index') ELSE sites.sort_order END,
        is_private = CASE WHEN json_extract(j.value, '$.parentChanged')
          THEN MAX(COALESCE(sites.is_private, 0), COALESCE(c.is_private, 0)) ELSE sites.is_private END,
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
      statements.push(db.prepare(`INSERT INTO sites (name, url, logo, catelog_id, catelog_name, sort_order, is_private, sync_key, sync_data, url_key)
        SELECT json_extract(j.value, '$.name'), json_extract(j.value, '$.url'), json_extract(j.value, '$.logo'),
          c.id, c.catelog, json_extract(j.value, '$.index'), MAX(?, COALESCE(c.is_private, 0)), json_extract(j.value, '$.key'), json_extract(j.value, '$.data'),
          json_extract(j.value, '$.urlKey')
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
  if (count < plan.siteActions.length) return partial();
  const deletions = [];
  const bookmarkDeletions = plan.pendingDeletions.filter(item => item.kind === 'bookmark' && confirmedIds.has(item.id));
  if (bookmarkDeletions.length) {
    deletions.push(db.prepare('DELETE FROM sites WHERE id IN (SELECT value FROM json_each(?))')
      .bind(JSON.stringify(bookmarkDeletions.map(item => item.localId))));
    deletions.push(db.prepare('DELETE FROM bookmark_sync_sites WHERE sync_key IN (SELECT value FROM json_each(?))')
      .bind(JSON.stringify(bookmarkDeletions.map(item => item.key))));
  }
  const folderDeletions = buildBookmarkSyncStatements(db, { categoryActions: [], siteActions: [],
    pendingDeletions: plan.pendingDeletions.filter(item => item.kind === 'folder'), twoWay: true }, confirmedIds, iconApi);
  deletions.push(...folderDeletions.statements);
  if (plan.orphanSiteKeys.length) deletions.push(db.prepare('DELETE FROM bookmark_sync_sites WHERE sync_key IN (SELECT value FROM json_each(?))')
    .bind(JSON.stringify(plan.orphanSiteKeys)));
  if (plan.orphanFolderKeys.length) deletions.push(db.prepare('DELETE FROM bookmark_sync_folders WHERE sync_key IN (SELECT value FROM json_each(?))')
    .bind(JSON.stringify(plan.orphanFolderKeys)));
  if (!append(deletions)) return partial();
  return { statements, hasMore: false };
}
