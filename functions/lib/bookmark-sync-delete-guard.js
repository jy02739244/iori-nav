import { SYNC_PLAN_TABLES } from './bookmark-sync-store';
import { INPUT_LIMITS } from './validators';

// 复用现有 CHECK 约束保护每批写入，校验与写入之间没有并发窗口。
export const SYNC_DELETE_GUARD_ERROR = 'bookmark_sync_delete_current';
export const SYNC_SCOPE_LIMIT_ERROR = 'NOT NULL constraint failed: bookmark_sync_delete_guards.is_current';

export function buildSyncWriteGuards(db, client, data, lease) {
  const statements = [db.prepare(`INSERT INTO bookmark_sync_delete_guards (id, is_current)
    SELECT ?, EXISTS (SELECT 1 FROM bookmark_sync_clients WHERE id = ? AND token_hash = ?
      AND revision = ? AND lock_token = ? AND lock_until >= unixepoch())`)
    .bind(lease, client.id, client.token_hash, client.revision, lease)];
  // 全站 URL 元数据也需保护，避免事务前新增或改写历史等价地址绕过去重。
  const tables = data.siteUrls ? [...SYNC_PLAN_TABLES, { key: 'siteUrls', table: 'sites', columns: ['id', 'url'] }] : SYNC_PLAN_TABLES;
  for (const { key, table, columns } of tables) {
    const rows = data[key];
    const filter = data.readScope?.[key];
    // 行数校验也阻止新内容在分类合并或关联前悄悄加入计划。
    statements.push(db.prepare(`UPDATE bookmark_sync_delete_guards SET is_current =
      ((SELECT COUNT(*) FROM ${table}${filter ? ` WHERE ${filter.where}` : ''}) = ?) WHERE id = ?`)
      .bind(...(filter?.params || []), rows.length, lease));
    const mismatch = columns.map(column =>
      `actual.${column} IS NOT json_extract(expected.value, '$.${column}')`).join(' OR ');
    let chunk = [];
    let bytes = 0;
    function flush() {
      if (!chunk.length) return;
      statements.push(db.prepare(`UPDATE bookmark_sync_delete_guards SET is_current = NOT EXISTS (
        SELECT 1 FROM json_each(?) expected LEFT JOIN ${table} actual
          ON actual.${columns[0]} = json_extract(expected.value, '$.${columns[0]}')
        WHERE ${mismatch}) WHERE id = ?`).bind(JSON.stringify(chunk), lease));
      chunk = [];
      bytes = 0;
    }
    for (const row of rows) {
      const size = new TextEncoder().encode(JSON.stringify(row)).byteLength + 1;
      if (bytes + size > 1500000) flush();
      chunk.push(row);
      bytes += size;
    }
    flush();
  }
  return statements;
}

export function buildSyncScopeLimitGuard(db, clientId, lease, snapshot, isPending) {
  const roots = (snapshot.folderIds || [snapshot.folderId]).map(id => ({
    key: `${clientId}:${id}`, initialId: isPending ? snapshot.projectRoots?.[id] : undefined,
  }));
  // 用同一保护行的 NOT NULL 约束回滚超限写入，与过期计划的 CHECK 失败区分开。
  return db.prepare(`WITH RECURSIVE scope(id) AS (
      SELECT c.id FROM json_each(?) j
      LEFT JOIN bookmark_sync_folders f ON f.sync_key = json_extract(j.value, '$.key')
      JOIN category c ON c.id = COALESCE(f.category_id, json_extract(j.value, '$.initialId'))
      WHERE f.sync_key IS NOT NULL OR COALESCE(c.parent_id, 0) = 0
      UNION SELECT c.id FROM category c JOIN scope s ON c.parent_id = s.id
    )
    UPDATE bookmark_sync_delete_guards SET is_current = CASE
      WHEN NOT EXISTS (SELECT 1 FROM scope LIMIT 1 OFFSET ?)
        AND NOT EXISTS (SELECT 1 FROM sites WHERE catelog_id IN (SELECT id FROM scope) LIMIT 1 OFFSET ?)
      THEN 1 END WHERE id = ?`)
    .bind(JSON.stringify(roots), INPUT_LIMITS.importCategories, INPUT_LIMITS.importSites, lease);
}
