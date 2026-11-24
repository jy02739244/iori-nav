import { SYNC_PLAN_TABLES } from './bookmark-sync-store';

// 复用现有 CHECK 约束保护每批写入，校验与写入之间没有并发窗口。
export const SYNC_DELETE_GUARD_ERROR = 'bookmark_sync_delete_current';

export function buildSyncWriteGuards(db, client, data, lease) {
  const statements = [db.prepare(`INSERT INTO bookmark_sync_delete_guards (id, is_current)
    SELECT ?, EXISTS (SELECT 1 FROM bookmark_sync_clients WHERE id = ? AND token_hash = ?
      AND revision = ? AND lock_token = ? AND lock_until >= unixepoch())`)
    .bind(lease, client.id, client.token_hash, client.revision, lease)];
  for (const { key, table, columns } of SYNC_PLAN_TABLES) {
    const rows = data[key];
    // 行数校验也阻止新内容在分类合并或关联前悄悄加入计划。
    statements.push(db.prepare(`UPDATE bookmark_sync_delete_guards SET is_current =
      ((SELECT COUNT(*) FROM ${table}) = ?) WHERE id = ?`).bind(rows.length, lease));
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
