// 父级预检与实际写入之间可能发生删除。新增和导入都需要在写入语句内再次检查。
export function insertCategory(db, name, sortOrder, parentId, isPrivate) {
  return db.prepare(`INSERT INTO category (catelog, sort_order, parent_id, is_private)
    SELECT ?, ?, ?, ? WHERE ? = 0 OR EXISTS (SELECT 1 FROM category WHERE id = ?)`)
    .bind(name, sortOrder, parentId, isPrivate, parentId, parentId).run();
}

// 父级在预检后转为私密时，数据库触发器会中止整次写入。
export function isPrivateParentConflict(error) {
  return [error, error?.cause].some(e => /(?:^|:\s*)privacy_guard_private_parent(?=:|\s|$)/.test(e?.message || ''));
}

// 新分类已经按父级在前的顺序排列。用仅在本事务内存在的临时键引用新父级，
// 避免每个分类都单独往返 D1，也不依据自增 ID 猜测本批的父子关系。
export async function insertImportCategories(db, categories) {
  if (categories.length === 1) {
    const [item] = categories;
    const { meta } = await insertCategory(db, item.catelog, item.sort_order, item.parent_id, item.is_private);
    if (meta.changes === 0) return false;
    item.id = meta.last_row_id;
    return true;
  }
  const statements = categories.map(item => {
    const parent = item.parent_id;
    const insert = 'INSERT INTO category (catelog, sort_order, parent_id, is_private, sync_key)';
    if (typeof parent === 'string') {
      return db.prepare(`${insert} SELECT ?, ?, id, ?, ? FROM category WHERE sync_key = ?`)
        .bind(item.catelog, item.sort_order, item.is_private, item.id, parent);
    }
    return db.prepare(`${insert} SELECT ?, ?, ?, ?, ? WHERE ? = 0 OR EXISTS (SELECT 1 FROM category WHERE id = ?)`)
      .bind(item.catelog, item.sort_order, parent, item.is_private, item.id, parent, parent);
  });
  statements.push(db.prepare('UPDATE category SET sync_key = NULL WHERE sync_key IN (SELECT value FROM json_each(?))')
    .bind(JSON.stringify(categories.map(item => item.id))));
  const results = await db.batch(statements);
  for (const [index, item] of categories.entries()) {
    if (results[index].meta.changes === 0) return false;
    item.id = results[index].meta.last_row_id;
  }
  return true;
}
