import { DB_SCHEMA, SCHEMA_VERSION, PREVIOUS_SCHEMA_VERSION } from '../constants';
import { normalizeUrlKey } from './utils';

const BASE_SCHEMA_STATEMENTS = DB_SCHEMA.split(';').map(sql => sql.trim()).filter(Boolean);
let schemaReady = false;
let schemaReadyPromise = null;

export const PRIVACY_GUARD_TRIGGER_STATEMENTS = [
  `CREATE TRIGGER IF NOT EXISTS trg_privacy_category_insert
  BEFORE INSERT ON category
  WHEN COALESCE(NEW.is_private, 0) = 0
    AND NEW.parent_id IS NOT NULL
    AND NEW.parent_id != 0
    AND EXISTS (
      SELECT 1 FROM category
      WHERE id = NEW.parent_id AND COALESCE(is_private, 0) = 1
    )
  BEGIN
    SELECT RAISE(ABORT, 'privacy_guard_private_parent');
  END`,
  `CREATE TRIGGER IF NOT EXISTS trg_privacy_category_update
  BEFORE UPDATE OF is_private, parent_id ON category
  WHEN COALESCE(NEW.is_private, 0) = 0
    AND NEW.parent_id IS NOT NULL
    AND NEW.parent_id != 0
    AND EXISTS (
      SELECT 1 FROM category
      WHERE id = NEW.parent_id AND COALESCE(is_private, 0) = 1
    )
  BEGIN
    SELECT RAISE(ABORT, 'privacy_guard_private_parent');
  END`,
  `CREATE TRIGGER IF NOT EXISTS trg_privacy_site_insert
  BEFORE INSERT ON sites
  WHEN COALESCE(NEW.is_private, 0) = 0
    AND EXISTS (
      SELECT 1 FROM category
      WHERE id = NEW.catelog_id AND COALESCE(is_private, 0) = 1
    )
  BEGIN
    SELECT RAISE(ABORT, 'privacy_guard_private_category');
  END`,
  `CREATE TRIGGER IF NOT EXISTS trg_privacy_site_update
  BEFORE UPDATE OF is_private, catelog_id ON sites
  WHEN COALESCE(NEW.is_private, 0) = 0
    AND EXISTS (
      SELECT 1 FROM category
      WHERE id = NEW.catelog_id AND COALESCE(is_private, 0) = 1
    )
  BEGIN
    SELECT RAISE(ABORT, 'privacy_guard_private_category');
  END`,
];

export const PRIVACY_GUARD_REPAIR_STATEMENTS = [
  `WITH RECURSIVE private_categories(id) AS (
    SELECT id FROM category WHERE COALESCE(is_private, 0) = 1
    UNION
    SELECT c.id
    FROM category c
    INNER JOIN private_categories p ON c.parent_id = p.id
  )
  UPDATE category
  SET is_private = 1
  WHERE id IN (SELECT id FROM private_categories)
    AND COALESCE(is_private, 0) = 0`,
  `UPDATE sites
  SET is_private = 1
  WHERE COALESCE(is_private, 0) = 0
    AND EXISTS (
      SELECT 1 FROM category
      WHERE category.id = sites.catelog_id
        AND COALESCE(category.is_private, 0) = 1
    )`,
];

// 分类树防环：parent_id 指向自己的后代时直接终止事务。
//
// API 层已经用递归 CTE 拦过一次（api/categories/[id].js），这里再守一道数据库层，
// 是为了兜住导入、批量以及以后新增的写入口。环数据的代价不是报错，而是
// 「环上的分类同时从首页导航和后台列表里消失，且删不掉也搬不动」——只能进 D1 手改，
// 所以值得在数据库层再挡一次。
//
// 两条触发器各管一条路径：
//   UPDATE —— 只监听 parent_id，避免历史环阻断普通排序和私密标记更新；
//   INSERT —— 显式指定 id 的插入（INSERT INTO category (id, ...)）同样能一步写出自环，
//             自动分配 id 时 NEW.id 为 NULL，WHEN 里显式排除，不会误伤正常插入。
// UNION（不是 UNION ALL）保证库中已有环数据时，这两条判定自身也能终止。
//
// 先 DROP 再 CREATE：CREATE TRIGGER IF NOT EXISTS 遇到同名触发器会静默跳过，
// 库里就会一直留着别人的旧定义，而迁移照常报告成功。
export const CATEGORY_CYCLE_GUARD_ERROR = 'category_cycle_guard';

// 两条触发器共用同一段祖先判定，只是 NEW 的来源不同（UPDATE / INSERT）。
//
// 起点直接取 NEW.parent_id 这个字面值，而不是回表查它：BEFORE INSERT 时新行还不在表里，
// 回表查会得到空集，自环就漏过去了（`INSERT INTO category (id, parent_id) VALUES (7, 7)`）。
// 用字面值作种子后，「新父节点自己就是新行」和「新父节点的祖先里包含新行」都能命中。
// INSERT 额外要求 NEW.id > 0：自动分配 id 时 BEFORE INSERT 里 NEW.id 是哨兵值 -1，
// 不能被当成真实 id 参与判断。
// 没有根或断开引用的祖先链本身有环，同样不能作为新父分类。
const cycleGuardBody = (event) => `CREATE TRIGGER trg_category_no_cycle_${event.toLowerCase()}
  BEFORE ${event === 'UPDATE' ? 'UPDATE OF parent_id' : event} ON category
  WHEN NEW.parent_id IS NOT NULL
    AND NEW.parent_id != 0
    ${event === 'INSERT' ? 'AND NEW.id > 0' : ''}
    AND EXISTS (
      WITH RECURSIVE ancestors(id) AS (
        SELECT NEW.parent_id
        UNION
        SELECT c.parent_id FROM category c
        INNER JOIN ancestors a ON c.id = a.id
        WHERE c.parent_id IS NOT NULL AND c.parent_id != 0
      )
      SELECT 1 FROM ancestors WHERE id = NEW.id
        OR NOT EXISTS (
          SELECT 1 FROM ancestors a
          LEFT JOIN category c ON c.id = a.id
          WHERE c.id IS NULL OR c.parent_id IS NULL OR c.parent_id = 0
        )
    )
  BEGIN
    SELECT RAISE(ABORT, '${CATEGORY_CYCLE_GUARD_ERROR}');
  END`;

export const CATEGORY_CYCLE_GUARD_TRIGGER_NAMES = [
  'trg_category_no_cycle_update',
  'trg_category_no_cycle_insert',
];

export const CATEGORY_CYCLE_GUARD_TRIGGER_STATEMENTS = [
  'DROP TRIGGER IF EXISTS trg_category_no_cycle_update',
  'DROP TRIGGER IF EXISTS trg_category_no_cycle_insert',
  cycleGuardBody('UPDATE'),
  cycleGuardBody('INSERT'),
];

// 仅在本版首次初始化时释放旧键，跨请求续跑时保留已回填的键。
const URL_KEY_CURSOR = `schema_site_url_key_cursor_${SCHEMA_VERSION}`;
const URL_KEY_PAGES_PER_REQUEST = 3;

// 直接 SQL 改址而未同步更新键时释放旧键，后续查重会检查所有空键记录。
const SITE_URL_KEY_TRIGGER = `CREATE TRIGGER trg_sites_clear_stale_url_key
  AFTER UPDATE OF url ON sites
  WHEN NEW.url <> OLD.url AND NEW.url_key IS NOT (
    SELECT rtrim(substr(NEW.url, 1, suffix - 1), '/') || substr(NEW.url, suffix)
    FROM (SELECT min(instr(NEW.url || '?', '?'), instr(NEW.url || '#', '#')) AS suffix)
  )
  BEGIN
    UPDATE sites SET url_key = NULL WHERE id = NEW.id;
  END`;

async function runBaseSchema(db) {
  const statements = BASE_SCHEMA_STATEMENTS
    .filter(sql => sql.startsWith('CREATE TABLE'))
    .map(sql => db.prepare(sql));

  if (statements.length > 0) {
    await db.batch(statements);
  }
}

// 先建可空唯一索引，再按 id 回填。每个网址只给第一条记录分配键，重复项和
// 无法解析的历史地址保留原文。重试或并发迁移时不覆盖已被编辑过的行。
async function backfillSiteUrlKeys(db, lastId) {
  const pageSize = 1000;
  const encoder = new TextEncoder();
  let skipped = 0;
  let isComplete = false;
  // 每页一次读和一次 batch，给同一请求后续的业务操作保留查询额度。
  for (let page = 0; page < URL_KEY_PAGES_PER_REQUEST; page++) {
    const { results } = await db.prepare(`SELECT id, url FROM sites
      WHERE url_key IS NULL AND id > ? ORDER BY id LIMIT ?`).bind(lastId, pageSize).all();
    isComplete = results.length < pageSize;
    if (!results.length) break;

    const seen = new Set();
    const statements = [];
    let chunk = [];
    let bytes = 2;
    function flush() {
      if (!chunk.length) return;
      // 避免 SQLite 先遍历所有空键、逐行重扫 JSON。目标表按主键定位，owner 仍用唯一索引。
      statements.push(db.prepare(`UPDATE sites NOT INDEXED SET url_key = json_extract(j.value, '$.key')
        FROM json_each(?) j
        WHERE sites.id = json_extract(j.value, '$.id') AND sites.url = json_extract(j.value, '$.url')
          AND sites.url_key IS NULL
          AND NOT EXISTS (SELECT 1 FROM sites owner WHERE owner.url_key = json_extract(j.value, '$.key'))`)
        .bind(JSON.stringify(chunk)));
      chunk = [];
      bytes = 2;
    }
    for (const { id, url } of results) {
      const key = normalizeUrlKey(url);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      const row = { id, url, key };
      const size = encoder.encode(JSON.stringify(row)).byteLength + 1;
      if (bytes + size > 1500000) flush();
      chunk.push(row);
      bytes += size;
    }
    flush();
    // 即使整页无有效键也要推进游标。和本页写入一起提交，并发请求抢先完成时不回退。
    const nextId = results.at(-1).id;
    statements.push(db.prepare('UPDATE settings SET value = ? WHERE key = ? AND value = ?')
      .bind(String(nextId), URL_KEY_CURSOR, String(lastId)));
    const writes = await db.batch(statements);
    const cursorUpdate = writes.pop();
    if (cursorUpdate.meta.changes === 0) return false;
    skipped += results.length - writes.reduce((sum, write) => sum + write.meta.changes, 0);
    if (isComplete) break;
    lastId = nextId;
  }
  if (skipped) console.warn(`书签 URL 迁移保留了 ${skipped} 条重复、无效或已变更的记录`);
  return isComplete;
}

async function runIncrementalMigrations(env) {
  const [sitesColumns, categoryColumns, pendingColumns] = await Promise.all([
    env.NAV_DB.prepare('PRAGMA table_info(sites)').all(),
    env.NAV_DB.prepare('PRAGMA table_info(category)').all(),
    env.NAV_DB.prepare('PRAGMA table_info(pending_sites)').all(),
  ]);
  const sitesCols = new Set((sitesColumns.results || []).map(column => column.name));
  const categoryCols = new Set((categoryColumns.results || []).map(column => column.name));
  const pendingCols = new Set((pendingColumns.results || []).map(column => column.name));

  const alterStatements = [];

  if (!sitesCols.has('url_key')) {
    alterStatements.push(env.NAV_DB.prepare('ALTER TABLE sites ADD COLUMN url_key TEXT'));
  }
  if (!sitesCols.has('is_private')) {
    alterStatements.push(env.NAV_DB.prepare('ALTER TABLE sites ADD COLUMN is_private INTEGER DEFAULT 0'));
  }
  if (!sitesCols.has('catelog_name')) {
    alterStatements.push(env.NAV_DB.prepare('ALTER TABLE sites ADD COLUMN catelog_name TEXT'));
  }
  if (!pendingCols.has('catelog_name')) {
    alterStatements.push(env.NAV_DB.prepare('ALTER TABLE pending_sites ADD COLUMN catelog_name TEXT'));
  }
  if (!categoryCols.has('is_private')) {
    alterStatements.push(env.NAV_DB.prepare('ALTER TABLE category ADD COLUMN is_private INTEGER DEFAULT 0'));
  }
  if (!categoryCols.has('parent_id')) {
    alterStatements.push(env.NAV_DB.prepare('ALTER TABLE category ADD COLUMN parent_id INTEGER DEFAULT 0'));
  }
  for (const [table, columns] of [['sites', sitesCols], ['category', categoryCols]]) {
    for (const column of ['sync_key', 'sync_data']) {
      if (!columns.has(column)) {
        alterStatements.push(env.NAV_DB.prepare(`ALTER TABLE ${table} ADD COLUMN ${column} TEXT`));
      }
    }
  }

  for (const statement of alterStatements) {
    try {
      await statement.run();
    } catch (error) {
      console.warn('Schema alter skipped:', error.message);
    }
  }

  // 旧表补齐字段后才能创建依赖这些字段的索引。
  await env.NAV_DB.batch([
    ...BASE_SCHEMA_STATEMENTS.filter(sql => sql.startsWith('CREATE INDEX')).map(sql => env.NAV_DB.prepare(sql)),
    env.NAV_DB.prepare('CREATE UNIQUE INDEX IF NOT EXISTS idx_sites_sync_key ON sites(sync_key)'),
    env.NAV_DB.prepare('CREATE UNIQUE INDEX IF NOT EXISTS idx_category_sync_key ON category(sync_key)'),
    env.NAV_DB.prepare(`INSERT OR IGNORE INTO bookmark_sync_folders (sync_key, category_id, sync_data)
      SELECT sync_key, id, COALESCE(sync_data, '{}') FROM category WHERE sync_key IS NOT NULL AND sync_data IS NOT NULL`),
    env.NAV_DB.prepare('UPDATE category SET sync_data = NULL WHERE sync_data IS NOT NULL'),
    env.NAV_DB.prepare(`INSERT OR IGNORE INTO bookmark_sync_sites (sync_key, site_id, sync_data)
      SELECT sync_key, id, sync_data FROM sites WHERE sync_key IS NOT NULL AND sync_data IS NOT NULL`),
    // 中断后重试时字段可能已经存在，按缺失的数据补齐，保留已有名称。
    env.NAV_DB.prepare(`UPDATE sites SET catelog_name = c.catelog FROM category c
      WHERE sites.catelog_name IS NULL AND sites.catelog_id = c.id`),
    env.NAV_DB.prepare(`UPDATE pending_sites SET catelog_name = c.catelog FROM category c
      WHERE pending_sites.catelog_name IS NULL AND pending_sites.catelog_id = c.id`),
    env.NAV_DB.prepare('DROP TRIGGER IF EXISTS trg_sites_clear_stale_url_key'),
    env.NAV_DB.prepare(SITE_URL_KEY_TRIGGER),
  ]);

  await env.NAV_DB.batch(
    [
      ...PRIVACY_GUARD_REPAIR_STATEMENTS,
      ...PRIVACY_GUARD_TRIGGER_STATEMENTS,
      ...CATEGORY_CYCLE_GUARD_TRIGGER_STATEMENTS,
    ]
      .map(sql => env.NAV_DB.prepare(sql))
  );

  if (!(await hasCurrentCycleGuards(env.NAV_DB))) {
    throw new Error('category cycle guard triggers missing or stale after migration');
  }

  // SQL 无法判断 url_key = url 的旧记录是否已规范化。先释放旧键，再建唯一索引，
  // 兼容只有字段却尚未建索引的旧库。清理、建索引和游标占位必须在同一事务。
  await env.NAV_DB.batch([
    env.NAV_DB.prepare(`UPDATE sites SET url_key = NULL
      WHERE url_key IS NOT NULL AND NOT EXISTS (SELECT 1 FROM settings WHERE key = ?)`).bind(URL_KEY_CURSOR),
    ...BASE_SCHEMA_STATEMENTS.filter(sql => sql.startsWith('CREATE UNIQUE INDEX')).map(sql => env.NAV_DB.prepare(sql)),
    env.NAV_DB.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES (?, '0')").bind(URL_KEY_CURSOR),
  ]);
}

async function hasCurrentCycleGuards(db) {
  // 迁移自检：守卫触发器必须真的在库里，而且必须是「我们这一份」定义。
  // 只校验触发器名字不够——库里若躺着同名但逻辑不同的旧定义，光看名字同样会误判为已生效。
  // 这里检查两条触发器的定义文本都带守卫标记；不满足就抛错，让迁移标记写不进去
  // （下次请求重试），而不是接受一个「看起来迁移过了」的假象。
  const cycleGuards = await db
    .prepare("SELECT name, sql FROM sqlite_master WHERE type = 'trigger' AND name IN ('trg_category_no_cycle_update', 'trg_category_no_cycle_insert')")
    .all();
  const guardRows = cycleGuards?.results || [];
  const guardNames = new Set(guardRows.map(row => row.name));
  return guardRows.length === CATEGORY_CYCLE_GUARD_TRIGGER_NAMES.length
    && CATEGORY_CYCLE_GUARD_TRIGGER_NAMES.every(name => guardNames.has(name))
    && guardRows.every(row => String(row.sql || '').includes(CATEGORY_CYCLE_GUARD_ERROR));
}

export async function ensureSchemaReady(env) {
  if (!env || !env.NAV_DB) return;
  if (schemaReady) return;
  if (schemaReadyPromise) {
    await schemaReadyPromise;
    return;
  }

  schemaReadyPromise = (async () => {
    const kv = env.NAV_AUTH;

    if (kv) {
      try {
        const migrated = await kv.get(`schema_migrated_${SCHEMA_VERSION}`);
        if (migrated) {
          schemaReady = true;
          return;
        }
      } catch (error) {
        console.warn('Schema version check failed:', error);
      }
    }

    try {
      await runBaseSchema(env.NAV_DB);
      const cursor = await env.NAV_DB.prepare('SELECT value FROM settings WHERE key = ?').bind(URL_KEY_CURSOR).first();
      if (!cursor || !(await hasCurrentCycleGuards(env.NAV_DB))) await runIncrementalMigrations(env);
      const isComplete = await backfillSiteUrlKeys(env.NAV_DB, Number(cursor?.value ?? 0));
      if (!isComplete) return;

      if (kv) {
        await kv.put(`schema_migrated_${SCHEMA_VERSION}`, 'true');

        if (PREVIOUS_SCHEMA_VERSION && PREVIOUS_SCHEMA_VERSION !== SCHEMA_VERSION) {
          try {
            await kv.delete(`schema_migrated_${PREVIOUS_SCHEMA_VERSION}`);
          } catch (cleanupError) {
            console.warn('Previous schema marker cleanup failed:', cleanupError);
          }
        }
      }

      schemaReady = true;
    } catch (error) {
      console.error('Schema migration failed:', error);
    }
  })().finally(() => {
    schemaReadyPromise = null;
  });

  await schemaReadyPromise;
}
