import { buildPrivateDescendantStatements } from './privacy-guard';

const categoryIdSql = 'COALESCE(?, (SELECT id FROM category WHERE sync_key = ?))';
const refValues = ref => [typeof ref === 'number' ? ref : null, typeof ref === 'string' ? ref : null];

export function preserveInitialSyncRoots(db, clientId, snapshot, rootIds) {
  const roots = snapshot.folders.filter(folder => folder.parentId === null && rootIds[folder.id])
    .map(folder => ({ key: `${clientId}:${folder.id}`, categoryId: Number(rootIds[folder.id]),
      data: { ...folder, parentCategoryId: 0 } }));
  if (!roots.length) return [];
  return [db.prepare(`INSERT INTO bookmark_sync_folders (sync_key, category_id, sync_data)
    SELECT json_extract(value, '$.key'), json_extract(value, '$.categoryId'), json_extract(value, '$.data')
    FROM json_each(?) WHERE true ON CONFLICT(sync_key) DO NOTHING`).bind(JSON.stringify(roots))];
}

export function buildSyncFolderStatements(db, actions) {
  const statements = [];
  for (const folder of actions) {
    if (folder.kind === 'create') {
      statements.push(db.prepare(`INSERT INTO category (catelog, parent_id, sort_order, is_private, sync_key)
        VALUES (?, ${categoryIdSql}, ?, MAX(?, COALESCE(
          (SELECT is_private FROM category WHERE id = ${categoryIdSql}), 0)), ?)
        ON CONFLICT(sync_key) DO NOTHING`)
        .bind(folder.name, ...refValues(folder.parent), folder.index, Number(folder.isPrivate !== false),
          ...refValues(folder.parent), folder.key));
    } else if (folder.kind === 'map') {
      const separator = folder.key.indexOf(':') + 1;
      const prefix = folder.key.slice(0, separator);
      const chromeId = folder.key.slice(separator);
      // 保存子级原来的父来源，父级分批改名/分离后仍能继续搬迁子级。
      statements.push(db.prepare(`UPDATE bookmark_sync_folders SET sync_data = json_set(sync_data, '$.parentCategoryId',
        (SELECT category_id FROM bookmark_sync_folders WHERE sync_key = ?))
        WHERE substr(sync_key, 1, ?) = ? AND json_extract(sync_data, '$.parentId') = ?
          AND json_type(sync_data, '$.parentCategoryId') IS NULL`)
        .bind(folder.key, prefix.length, prefix, chromeId));
      statements.push(db.prepare(`UPDATE sites SET catelog_id = ${categoryIdSql},
        catelog_name = (SELECT catelog FROM category WHERE id = ${categoryIdSql}),
        is_private = MAX(COALESCE(is_private, 0), COALESCE((SELECT is_private FROM category WHERE id = ${categoryIdSql}), 0)),
        update_time = CURRENT_TIMESTAMP
        WHERE substr(sync_key, 1, ?) = ? AND json_extract(sync_data, '$.parentId') = ?
          AND catelog_id = (SELECT category_id FROM bookmark_sync_folders WHERE sync_key = ?)
          AND catelog_id != ${categoryIdSql}`)
        .bind(...refValues(folder.target), ...refValues(folder.target), ...refValues(folder.target),
          prefix.length, prefix, chromeId, folder.key, ...refValues(folder.target)));
      statements.push(db.prepare(`INSERT INTO bookmark_sync_folders (sync_key, category_id, sync_data)
        VALUES (?, ${categoryIdSql}, json_set(?, '$.parentCategoryId', ${categoryIdSql})) ON CONFLICT(sync_key) DO UPDATE SET
          category_id = excluded.category_id, sync_data = excluded.sync_data`)
        .bind(folder.key, ...refValues(folder.target), folder.data, ...refValues(folder.parentSource)));
    } else if (folder.kind === 'update') {
      statements.push(db.prepare(`UPDATE category SET catelog = ?, parent_id = ${categoryIdSql},
        sort_order = CASE WHEN ? THEN ? ELSE sort_order END, is_private = MAX(COALESCE(is_private, 0), ?),
        update_time = CURRENT_TIMESTAMP WHERE id = ?`)
        .bind(folder.name, ...refValues(folder.parent), Number(folder.indexChanged), folder.index,
          Number(folder.isPrivate), folder.localId));
      statements.push(db.prepare('UPDATE sites SET catelog_name = ? WHERE catelog_id = ?').bind(folder.name, folder.localId));
      statements.push(db.prepare('UPDATE pending_sites SET catelog_name = ? WHERE catelog_id = ?').bind(folder.name, folder.localId));
      if (folder.isPrivate) statements.push(...buildPrivateDescendantStatements(db, folder.localId));
    } else if (folder.kind === 'merge') {
      const target = refValues(folder.target);
      statements.push(db.prepare(`UPDATE sites SET catelog_id = ${categoryIdSql},
        catelog_name = (SELECT catelog FROM category WHERE id = ${categoryIdSql}),
        is_private = MAX(COALESCE(is_private, 0), COALESCE((SELECT is_private FROM category WHERE id = ?), 0),
          COALESCE((SELECT is_private FROM category WHERE id = ${categoryIdSql}), 0)),
        update_time = CURRENT_TIMESTAMP WHERE catelog_id = ?`)
        .bind(...target, ...target, folder.fromId, ...target, folder.fromId));
      statements.push(db.prepare(`UPDATE pending_sites SET catelog_id = ${categoryIdSql},
        catelog_name = (SELECT catelog FROM category WHERE id = ${categoryIdSql}) WHERE catelog_id = ?`)
        .bind(...target, ...target, folder.fromId));
      statements.push(db.prepare(`UPDATE category SET parent_id = ${categoryIdSql},
        is_private = MAX(COALESCE(is_private, 0), COALESCE((SELECT is_private FROM category WHERE id = ${categoryIdSql}), 0)),
        update_time = CURRENT_TIMESTAMP WHERE parent_id = ?`).bind(...target, ...target, folder.fromId));
      const descendants = `WITH RECURSIVE descendants(id) AS (
        SELECT id FROM category WHERE id = ${categoryIdSql} AND is_private = 1
        UNION SELECT c.id FROM category c JOIN descendants d ON c.parent_id = d.id)`;
      statements.push(db.prepare(`${descendants} UPDATE category SET is_private = 1
        WHERE id IN (SELECT id FROM descendants)`).bind(...target));
      statements.push(db.prepare(`${descendants} UPDATE sites SET is_private = 1
        WHERE catelog_id IN (SELECT id FROM descendants)`).bind(...target));
      statements.push(db.prepare(`UPDATE bookmark_sync_folders SET
        category_id = CASE WHEN category_id = ? THEN ${categoryIdSql} ELSE category_id END,
        sync_data = CASE WHEN json_extract(sync_data, '$.parentCategoryId') = ?
          THEN json_set(sync_data, '$.parentCategoryId', ${categoryIdSql}) ELSE sync_data END
        WHERE category_id = ? OR json_extract(sync_data, '$.parentCategoryId') = ?`)
        .bind(folder.fromId, ...target, folder.fromId, ...target, folder.fromId, folder.fromId));
      statements.push(db.prepare('DELETE FROM category WHERE id = ?').bind(folder.fromId));
    }
  }
  return statements;
}
