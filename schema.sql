-- 网站配置表
CREATE TABLE IF NOT EXISTS sites (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  url TEXT NOT NULL,
  url_key TEXT,
  logo TEXT,
  desc TEXT,
  catelog_id INTEGER NOT NULL,
  catelog_name TEXT,
  sort_order INTEGER NOT NULL DEFAULT 9999,
  is_private INTEGER DEFAULT 0,
  sync_key TEXT,
  sync_data TEXT,
  create_time TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  update_time TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_sites_catelog_id ON sites(catelog_id);
CREATE INDEX IF NOT EXISTS idx_sites_sort_order ON sites(sort_order);
CREATE INDEX IF NOT EXISTS idx_sites_private_sort ON sites(is_private, sort_order);
CREATE INDEX IF NOT EXISTS idx_sites_catelog_name ON sites(catelog_name);
CREATE INDEX IF NOT EXISTS idx_sites_url ON sites(url);
CREATE UNIQUE INDEX IF NOT EXISTS idx_sites_url_key ON sites(url_key);
CREATE UNIQUE INDEX IF NOT EXISTS idx_sites_sync_key ON sites(sync_key);

-- 直接改址时释放过期键。仅路径末尾斜杠变化时保留原键，查询参数和片段原样比较。
DROP TRIGGER IF EXISTS trg_sites_clear_stale_url_key;
CREATE TRIGGER trg_sites_clear_stale_url_key
AFTER UPDATE OF url ON sites
WHEN NEW.url <> OLD.url AND NEW.url_key IS NOT (
  SELECT rtrim(substr(NEW.url, 1, suffix - 1), '/') || substr(NEW.url, suffix)
  FROM (SELECT min(instr(NEW.url || '?', '?'), instr(NEW.url || '#', '#')) AS suffix)
)
BEGIN
  UPDATE sites SET url_key = NULL WHERE id = NEW.id;
END;

-- 待审核网站表
CREATE TABLE IF NOT EXISTS pending_sites (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  url TEXT NOT NULL,
  logo TEXT,
  desc TEXT,
  catelog_id INTEGER NOT NULL,
  catelog_name TEXT,
  create_time TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_pending_sites_catelog_id ON pending_sites(catelog_id);

-- 分类表
CREATE TABLE IF NOT EXISTS category (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  catelog TEXT  NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 9999,
  parent_id INTEGER DEFAULT 0,
  is_private INTEGER DEFAULT 0,
  sync_key TEXT,
  sync_data TEXT,
  create_time TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  update_time TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- 设置表
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT
);

-- 请求开始前原子占用额度，过期记录按索引限量清理
CREATE TABLE IF NOT EXISTS rate_limits (
  key TEXT PRIMARY KEY,
  attempts INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  window_id TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_rate_limits_expires_at ON rate_limits(expires_at);

CREATE UNIQUE INDEX IF NOT EXISTS idx_category_sync_key ON category(sync_key);

-- 每个扩展安装使用独立连接；授权码仅保存 SHA-256 摘要
CREATE TABLE IF NOT EXISTS bookmark_sync_clients (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  source_id TEXT,
  folder_id TEXT,
  revision INTEGER NOT NULL DEFAULT 0,
  lock_token TEXT,
  lock_until INTEGER NOT NULL DEFAULT 0,
  last_sync TEXT,
  create_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- 同级同名文件夹合并，各来源保留独立同步记录
CREATE TABLE IF NOT EXISTS bookmark_sync_folders (
  sync_key TEXT PRIMARY KEY,
  category_id INTEGER NOT NULL,
  sync_data TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sync_folders_category ON bookmark_sync_folders(category_id);

CREATE TABLE IF NOT EXISTS bookmark_sync_sites (
  sync_key TEXT PRIMARY KEY,
  site_id INTEGER NOT NULL,
  sync_data TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sync_sites_site ON bookmark_sync_sites(site_id);

-- 删除事务中的临时校验记录，成功后清除，失败由 CHECK 约束回滚整批
CREATE TABLE IF NOT EXISTS bookmark_sync_delete_guards (
  id TEXT PRIMARY KEY,
  is_current INTEGER NOT NULL CONSTRAINT bookmark_sync_delete_current CHECK (is_current = 1)
);
