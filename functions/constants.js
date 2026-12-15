/**
 * 项目里有 3 套不同用途的“版本机制”，不要混用：
 *
 * 1. SCHEMA_VERSION
 *    - 用途：数据库 Schema 迁移版本号
 *    - 何时修改：新增/修改表、字段、索引等 D1 结构时
 *    - 生效方式：变更后会触发 ensureSchema()/schema-migration 重新执行迁移
 *
 * 2. HOME_CACHE_VERSION
 *    - 用途：首页 HTML 的 KV 缓存版本号
 *    - 何时修改：首页结构或服务端渲染结果变化，且希望强制刷新已缓存首页时
 *    - 生效方式：参与 home_html_public/home_html_private 的缓存 key 生成
 *
 * 3. 静态资源 ?v=hash
 *    - 用途：浏览器侧 CSS/JS/favicon 缓存刷新
 *    - 何时修改：无需手动修改，相关文件内容变化后自动更新
 *    - 生效方式：由 scripts/update-versions.js 计算文件哈希，并在 pre-commit 时自动写回 HTML
 */

// 数据库 Schema 版本 - 同一批尚未部署的迁移共用一个版本号
// v14：新增 sites.url_key 和唯一索引，分批回填历史书签的规范化网址键
export const SCHEMA_VERSION = 'v14';

// 上一个数据库 Schema 版本 - 仅用于首次迁移成功后 best-effort 清理旧迁移标记
export const PREVIOUS_SCHEMA_VERSION = 'v13';

// 首页 HTML 缓存版本 - 修改此值会强制刷新首页缓存
// v53：站外搜索支持横向标签和下拉菜单，默认横向显示。
export const HOME_CACHE_VERSION = 'v53';

// 首页 HTML 缓存与 dirty 标记 TTL（6 小时）
//
// 不变式：HTML 缓存与 dirty 标记必须共用同一个 TTL。dirty 标记的写入时间总是
// 晚于被它标记的 HTML，两者 TTL 相同即可保证「dirty 过期之前 HTML 一定先过期」，
// 不会出现「旧 HTML 还活着但已无 dirty 标记」的脏读。
//
// 之所以不再用 30 天：markHomeCacheDirty 在 KV 写入失败时会退化为直接删除 HTML，
// 此时若 D1 generation 轮换也失败，旧请求仍可能在原版本下回填。TTL 限制这类
// 故障下的陈旧窗口；正常写入靠版本键隔离旧请求，不依赖 dirty 的条件清除。
export const HOME_CACHE_TTL = 21600;

// 数据库表结构定义
export const DB_SCHEMA = `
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
  create_time TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  update_time TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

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

CREATE TABLE IF NOT EXISTS category (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  catelog TEXT  NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 9999,
  parent_id INTEGER DEFAULT 0,
  is_private INTEGER DEFAULT 0,
  create_time TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  update_time TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT
);

CREATE TABLE IF NOT EXISTS rate_limits (
  key TEXT PRIMARY KEY,
  attempts INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  window_id TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_rate_limits_expires_at ON rate_limits(expires_at);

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

CREATE TABLE IF NOT EXISTS bookmark_sync_delete_guards (
  id TEXT PRIMARY KEY,
  is_current INTEGER NOT NULL CONSTRAINT bookmark_sync_delete_current CHECK (is_current = 1)
);

CREATE INDEX IF NOT EXISTS idx_sites_catelog_id ON sites(catelog_id);
CREATE INDEX IF NOT EXISTS idx_sites_sort_order ON sites(sort_order);
CREATE INDEX IF NOT EXISTS idx_sites_private_sort ON sites(is_private, sort_order);
CREATE INDEX IF NOT EXISTS idx_sites_catelog_name ON sites(catelog_name);
CREATE INDEX IF NOT EXISTS idx_sites_url ON sites(url);
CREATE UNIQUE INDEX IF NOT EXISTS idx_sites_url_key ON sites(url_key);
CREATE INDEX IF NOT EXISTS idx_pending_sites_catelog_id ON pending_sites(catelog_id);
`;

// 字体映射表
export const FONT_MAP = {
  // System Fonts (无需引入)
  'sans-serif': null,
  'serif': null,
  'monospace': null,
  "'Microsoft YaHei', sans-serif": null,
  "'SimSun', serif": null,
  "'PingFang SC', sans-serif": null,
  "'Segoe UI', sans-serif": null,
  
  // Web Fonts (fonts.loli.net)
  "'Noto Sans SC', sans-serif": "https://fonts.loli.net/css2?family=Noto+Sans+SC:wght@300;400;500;700&display=swap",
  "'Noto Serif SC', serif": "https://fonts.loli.net/css2?family=Noto+Serif+SC:wght@400;700&display=swap",
  "'Ma Shan Zheng', cursive": "https://fonts.loli.net/css2?family=Ma+Shan+Zheng&display=swap", // 书法
  "'ZCOOL KuaiLe', cursive": "https://fonts.loli.net/css2?family=ZCOOL+KuaiLe&display=swap", // 快乐体
  "'Long Cang', cursive": "https://fonts.loli.net/css2?family=Long+Cang&display=swap", // 草书
  "'Roboto', sans-serif": "https://fonts.loli.net/css2?family=Roboto:wght@300;400;500;700&display=swap",
  "'Open Sans', sans-serif": "https://fonts.loli.net/css2?family=Open+Sans:wght@400;600;700&display=swap",
  "'Lato', sans-serif": "https://fonts.loli.net/css2?family=Lato:wght@400;700&display=swap",
  "'Montserrat', sans-serif": "https://fonts.loli.net/css2?family=Montserrat:wght@400;700&display=swap"
};
