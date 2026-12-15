import { jsonChunks, normalizeUrlForStorage, normalizeUrlKey } from './utils';
import { normalizeBookmarkUrl } from './validators';

// 原文和实际存储值都必须能通过导入校验。同步日志仍按下载当时的原文单独校验。
export function normalizeStoredBookmarkUrl(value, invalidUrlMessage = 'URL must be a valid http or https URL') {
  const raw = normalizeBookmarkUrl(value);
  if (!raw.ok) return raw;
  const url = normalizeUrlForStorage(raw.value);
  if (!url) return { ok: false, message: invalidUrlMessage };
  return normalizeBookmarkUrl(url);
}

// 正常记录走唯一索引。历史重复项和直接用 SQL 改址的记录可能没有键，需要按原文
// 重新计算这些地址。导入分块时只在首块读取一次空键记录，并对照整批目标键。
// 按键保留所有候选，普通查重只需检查 has(key)，覆盖导入还要按 URL 原文确定目标。
export async function findSitesByUrlKeys(db, keys, excludeId) {
  const wanted = new Set(keys);
  const uniqueKeys = [...wanted];
  const matches = new Map();
  if (!uniqueKeys.length) return matches;
  // D1 的变量上限针对单条语句。批量查重每块只绑定一个 JSON 数组，避免耗尽请求查询额度。
  const chunks = uniqueKeys.length === 1 ? uniqueKeys : jsonChunks(uniqueKeys);
  const lookup = uniqueKeys.length === 1 ? '?' : 'SELECT value FROM json_each(?)';
  for (const [index, chunk] of chunks.entries()) {
    const { results } = await db.prepare(`SELECT id, url FROM sites
      WHERE (url_key IN (${lookup})${index === 0 ? ' OR url_key IS NULL' : ''})
      ${excludeId === undefined ? '' : 'AND id != ?'}`)
      .bind(chunk, ...(excludeId === undefined ? [] : [excludeId])).all();
    for (const site of results) {
      const key = normalizeUrlKey(site.url);
      if (!wanted.has(key)) continue;
      // 首块读到的空键可能在下一块查询前完成回填。按 ID 去重，保留真正的历史重复项。
      if (!matches.has(key)) matches.set(key, new Map());
      matches.get(key).set(site.id, site);
    }
  }
  for (const [key, sites] of matches) matches.set(key, [...sites.values()]);
  return matches;
}

// 只将书签网址的唯一约束转成业务冲突，sync_key 等其它约束仍须报错。
export function isSiteUrlConflict(error) {
  return [error, error?.cause].some(e => /(?:^|:\s*)UNIQUE constraint failed:\s*sites\.url_key(?=:|\s|$)/i.test(e?.message || ''));
}
