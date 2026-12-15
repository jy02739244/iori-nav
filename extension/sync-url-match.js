// 扩展预览和服务端写入共用，不能依赖 Chrome API。
export const BOOKMARK_URL_LIMIT = 2048;

export function parseBookmarkUrl(value) {
  if (typeof value !== 'string') return null;
  const raw = value.trim();
  if (!/^https?:\/\//i.test(raw)) return null;
  try {
    const { href, pathname } = new URL(raw);
    // Chrome 会补根路径斜杠并编码非 ASCII 字符，长度按实际写入浏览器的地址检查。
    return { href, normalized: pathname === '/' ? href.replace(/\/(?=[?#]|$)/, '') : href,
      isTooLong: raw.length > BOOKMARK_URL_LIMIT || href.length > BOOKMARK_URL_LIMIT };
  } catch { return null; }
}

export function normalizedUrl(value) {
  return parseBookmarkUrl(value)?.normalized || '';
}

// 与 normalizeSyncSnapshot 的输入限制一致。Chrome 允许空标题，纯空白标题仍然无效。
function validBookmarkFields(name, parsed) {
  const title = typeof name === 'string' && name.trim();
  return Boolean(title && title.length <= 200 && parsed && !parsed.isTooLong);
}

export function isSyncableBookmark({ name, url }, fallbackName = '') {
  return validBookmarkFields(name || fallbackName, parseBookmarkUrl(url));
}

// 与站点的 normalizeUrlKey 一致，只在首次匹配时忽略路径末尾斜杠。
function bookmarkUrlKey(url) {
  const suffix = url.search(/[?#]/);
  const end = suffix === -1 ? url.length : suffix;
  return url.slice(0, end).replace(/\/+$/, '') + url.slice(end);
}

export function sameBookmarkUrl(first, second) {
  const a = parseBookmarkUrl(first);
  const b = parseBookmarkUrl(second);
  return Boolean(a && b && bookmarkUrlKey(a.normalized) === bookmarkUrlKey(b.normalized));
}

export function matchBookmarkUrls(bookmarks, sites, reservedIds, originalUrls) {
  const matches = new Map();
  const ambiguousIds = new Set();
  const duplicateIds = new Set();
  let requiresStableMatching = false;
  if (!bookmarks.length) return { matches, ambiguousIds, duplicateIds, requiresStableMatching };

  const originals = new Map();
  const normalized = new Map();
  const equivalent = new Map();
  const reserved = new Set(reservedIds);
  const availableKeys = new Set();
  const invalidKeys = new Set();
  function indexUnique(index, url, site) {
    index.set(url, index.has(url) ? null : site);
  }
  // 已占用的记录也参与消歧，不能因为它已被关联就把它的副本配给另一条历史记录。
  for (const site of sites) {
    const parsed = parseBookmarkUrl(site.url);
    if (!parsed) continue;
    const url = parsed.normalized;
    const key = bookmarkUrlKey(url);
    if (!validBookmarkFields(site.name, parsed)) {
      // 旧版可能把无效记录当成匹配目标。全站查重仍由服务端按所有记录判断。
      invalidKeys.add(key);
      continue;
    }
    if (!reserved.has(site.id)) availableKeys.add(key);
    indexUnique(originals, site.url, site);
    indexUnique(normalized, url, site);
    indexUnique(equivalent, key, site);
  }

  const winners = new Map();
  const additions = new Map();
  const ambiguousKeys = new Set();
  for (const bookmark of bookmarks) {
    const raw = originalUrls?.get(bookmark.id) ?? bookmark.url;
    const parsed = parseBookmarkUrl(raw);
    if (!parsed) continue;
    const url = parsed.normalized;
    const key = bookmarkUrlKey(url);
    const candidate = equivalent.get(key);
    if (invalidKeys.has(key) || candidate === null) requiresStableMatching = true;
    if (!validBookmarkFields(bookmark.name || '未命名', parsed)) {
      // 旧扩展可能先认领站点书签，再跳过无效项。
      if (availableKeys.has(key)) requiresStableMatching = true;
      continue;
    }
    // 同批新增（含已关联项改址后释放的旧网址）也要在文件夹重排前选定一个副本。
    if (!availableKeys.has(key)) {
      const first = additions.get(key);
      if (first !== undefined) {
        requiresStableMatching = true;
        duplicateIds.add(bookmark.id < first ? first : bookmark.id);
      }
      if (first === undefined || bookmark.id < first) additions.set(key, bookmark.id);
      continue;
    }
    const original = originals.get(raw.trim());
    const exact = normalized.get(url);
    if (!exact) requiresStableMatching = true;
    const site = original || exact || candidate;
    if (!site) {
      ambiguousKeys.add(key);
      continue;
    }
    if (reserved.has(site.id)) continue;
    // 扩展写入后会重读书签树，不能用可能已改变的先后顺序决定归属。
    // 先比原文，再比规范地址，最后比斜杠别名。同级按 Chrome ID 字符串比较。
    const winner = winners.get(site.id);
    const rank = original ? 2 : exact ? 1 : 0;
    if (winner) requiresStableMatching = true;
    if (!winner || rank > winner.rank || rank === winner.rank && bookmark.id < winner.id) {
      winners.set(site.id, { id: bookmark.id, site, rank });
    }
  }
  for (const { id, site } of winners.values()) matches.set(id, site);
  if (ambiguousKeys.size) {
    for (const site of sites) {
      if (reserved.has(site.id) || winners.has(site.id)) continue;
      const parsed = parseBookmarkUrl(site.url);
      if (validBookmarkFields(site.name, parsed) && ambiguousKeys.has(bookmarkUrlKey(parsed.normalized))) ambiguousIds.add(site.id);
    }
  }
  return { matches, ambiguousIds, duplicateIds, requiresStableMatching };
}
