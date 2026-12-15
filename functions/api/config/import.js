// functions/api/config/import.js
import { isAdminAuthenticated, errorResponse, jsonResponse, normalizeSortOrder, markHomeCacheDirty } from '../../_middleware';
import { buildFaviconUrl, normalizeUrlKey } from '../../lib/utils';
import { findSitesByUrlKeys, isSiteUrlConflict, normalizeStoredBookmarkUrl } from '../../lib/site-url';
import {
    normalizeBookmarkDesc,
    normalizeBookmarkLogo,
    normalizeBookmarkName,
    normalizeCategoryName,
    IMPORT_BODY_MAX_BYTES,
    IMPORT_BODY_MAX_MB,
    validateImportSizes,
} from '../../lib/validators';
import { buildPrivateDescendantStatements } from '../../lib/privacy-guard';
import { insertImportCategories, isPrivateParentConflict } from '../../lib/category-write';

function getImportIdKey(value) {
    return String(value ?? '');
}

function getImportParentIdKey(value) {
    const key = getImportIdKey(value);
    return key === '' ? '0' : key;
}

const ROOT_IMPORT_CATEGORY_NAME = '默认';

// 每个键只保留第一条可导入的记录，避免无效行或后续重复行影响覆盖目标。
function prepareImportSites(sites, categoryIds) {
    const prepared = new Map();
    for (const site of sites) {
        const name = normalizeBookmarkName(site?.name);
        if (!name.ok) continue;
        const url = normalizeStoredBookmarkUrl(site.url);
        const logo = normalizeBookmarkLogo(site.logo);
        const desc = normalizeBookmarkDesc(site.desc, { nullIfEmpty: true });
        if (!url.ok || !logo.ok || !desc.ok) continue;

        let categoryKey;
        if (categoryIds) {
            categoryKey = getImportIdKey(site.catelog_id);
            if (site.catelog_id == null || !categoryIds.has(categoryKey)) continue;
        } else {
            const category = normalizeCategoryName(site.catelog || 'Default');
            if (!category.ok) continue;
            categoryKey = category.value;
        }

        const key = normalizeUrlKey(url.value);
        if (!key || prepared.has(key)) continue;
        prepared.set(key, {
            categoryKey, rawUrl: site.url, url: url.value,
            name: name.value, logo: logo.value, desc: desc.value,
            sort_order: site.sort_order, is_private: site.is_private,
        });
    }
    return prepared;
}

export async function onRequestPost(context) {
  const { request, env } = context;

  if (!(await isAdminAuthenticated(request, env))) {
    return errorResponse('Unauthorized', 401);
  }

  // 导入会分多次 db.batch()/run() 提交，属于多事务写入：中途失败时数据库已部分变更。
  // 打脏标记统一放在 finally 里执行一次，原因有两点：
  //   1. KV 对同一个 key 限制每秒一次写入，超频的后续写入可能被静默丢弃，
  //      因此同一请求内不能对同一个 dirty key 写两次；
  //   2. finally 能同时覆盖成功、抛错和参数校验早返回三种出口。
  // 这里的标志表示「数据库可能已变更」，在每次写库前置位，好让中途失败也能被标记。
  let dbMayHaveChanged = false;

  try {
    // 限制请求体大小
    const contentLength = parseInt(request.headers.get('Content-Length') || '0', 10);
    if (contentLength > IMPORT_BODY_MAX_BYTES) {
      return errorResponse(`请求体过大，最大允许 ${IMPORT_BODY_MAX_MB}MB`, 413);
    }

    const payload = await request.json();
    let categoriesToImport = [];
    let sitesToImport = [];
    let isNewFormat = false;
    // 获取 override 参数，默认 false
    const override = !!payload?.override;

    if (payload && typeof payload === 'object' && Array.isArray(payload.category) && Array.isArray(payload.sites)) {
      categoriesToImport = payload.category;
      sitesToImport = payload.sites;
      isNewFormat = true;
    } else if (Array.isArray(payload)) { // Legacy format support (raw array)
      sitesToImport = payload;
    } else {
      return errorResponse('Invalid JSON format. Expected { "category": [...], "sites": [...] } or an array of sites.', 400);
    }

    const importSizeCheck = validateImportSizes(categoriesToImport, sitesToImport);
    if (!importSizeCheck.ok) {
      return errorResponse(importSizeCheck.message, 400);
    }

    if (sitesToImport.length === 0 && categoriesToImport.length === 0) {
      return jsonResponse({ code: 200, message: 'Import successful, but no sites were found to import.' });
    }

    const db = env.NAV_DB;
    // 每条写入语句独立绑定参数，按批控制 D1 往返次数。
    const BATCH_SIZE = 1000;
    const categoriesByKey = new Map();
    const normalizedImportCategoryNames = new Map();
    const { results: existingCategories } = await db.prepare('SELECT id, catelog, parent_id, is_private FROM category').all();

    const importCategoryIds = new Set(['0']);
    for (const cat of categoriesToImport) {
        const categoryNameResult = normalizeCategoryName(cat?.catelog);
        if (!categoryNameResult.ok) {
            return errorResponse(`导入失败：${categoryNameResult.message}`, 400);
        }
        normalizedImportCategoryNames.set(cat, categoryNameResult.value);
        importCategoryIds.add(getImportIdKey(cat.id));
    }

    // 在创建分类或传播私密标记前排除歧义，避免导入失败时留下部分修改。
    const preparedSites = prepareImportSites(sitesToImport, isNewFormat ? importCategoryIds : null);
    const matches = await findSitesByUrlKeys(db, preparedSites.keys());
    for (const [key, candidates] of matches) {
        if (!override) {
            preparedSites.delete(key);
            continue;
        }
        const site = preparedSites.get(key);
        const targets = candidates.length === 1 ? candidates : candidates.filter(row => row.url === site.rawUrl);
        if (targets.length !== 1) {
            return errorResponse(`网址 ${site.rawUrl} 对应多条历史书签，请先清理重复书签再覆盖导入`, 409);
        }
        site.existing = targets[0];
    }

    if (isNewFormat) {
        // Sort categories to ensure parents are processed before children (Topological Sort)
        let sortedCats = [];
        let remaining = [...categoriesToImport];
        let processedJsonIds = new Set(['0']);
        
        let lastRemainingCount = -1;
        while(remaining.length > 0) {
            if (remaining.length === lastRemainingCount) {
                sortedCats.push(...remaining);
                break;
            }
            lastRemainingCount = remaining.length;
            
            const [ready, notReady] = remaining.reduce((acc, cat) => {
                const pid = getImportParentIdKey(cat.parent_id);
                if (processedJsonIds.has(pid)) {
                    acc[0].push(cat);
                } else {
                    acc[1].push(cat);
                }
                return acc;
            }, [[], []]);
            
            ready.sort((a, b) => (a.id || 0) - (b.id || 0));
            ready.forEach(cat => processedJsonIds.add(getImportIdKey(cat.id)));
            sortedCats.push(...ready);
            remaining = notReady;
        }
        const privateCategoryIds = new Set();
        const newCategories = [];
        const batchKey = `import:${crypto.randomUUID()}:`;
        const siblings = new Map();
        const siblingKey = (parent, name) => `${parent || 0}\0${name}`;
        for (const category of existingCategories) {
            const key = siblingKey(category.parent_id, category.catelog);
            if (!siblings.has(key)) siblings.set(key, category);
        }
        // 先合并同级同名分类。引用同一对象，写入成功后所有来源 ID 都能得到真实的分类 ID。
        if ([...preparedSites.values()].some(site => site.categoryKey === '0')) {
            const root = { id: 0 };
            normalizedImportCategoryNames.set(root, ROOT_IMPORT_CATEGORY_NAME);
            sortedCats.push(root);
        }
        for (const cat of sortedCats) {
            const name = normalizedImportCategoryNames.get(cat);
            const parentKey = getImportParentIdKey(cat.parent_id);
            const parent = parentKey === '0' ? null : categoriesByKey.get(parentKey);
            const parentId = parent?.id ?? 0;
            const key = siblingKey(parentId, name);
            const isPrivate = parent?.is_private === 1 || cat.is_private ? 1 : 0;
            let target = siblings.get(key);
            if (!target) {
                target = { id: batchKey + newCategories.length, catelog: name, parent_id: parentId,
                    sort_order: normalizeSortOrder(cat.sort_order), is_private: isPrivate };
                siblings.set(key, target);
                newCategories.push(target);
            } else if (isPrivate && !target.is_private) {
                target.is_private = 1;
                privateCategoryIds.add(target);
            }
            categoriesByKey.set(getImportIdKey(cat.id), target);
        }
        if (newCategories.length) {
            dbMayHaveChanged = true;
            if (!await insertImportCategories(db, newCategories)) {
                return errorResponse('导入期间父分类已变化，部分内容可能已导入，请刷新后重试', 409);
            }
        }
        if (privateCategoryIds.size) {
            dbMayHaveChanged = true;
            await db.batch([...privateCategoryIds].flatMap(category => buildPrivateDescendantStatements(db, category.id)));
        }
    } else {
        for (const category of existingCategories) categoriesByKey.set(category.catelog, category);
        const names = [...new Set([...preparedSites.values()].map(site => site.categoryKey))]
            .filter(name => !categoriesByKey.has(name));
        for (let i = 0; i < names.length; i += BATCH_SIZE) {
            const chunk = names.slice(i, i + BATCH_SIZE);
            dbMayHaveChanged = true;
            const results = await db.batch(chunk.map(name =>
                db.prepare('INSERT INTO category (catelog, is_private) VALUES (?, 0)').bind(name)));
            chunk.forEach((name, index) => categoriesByKey.set(name, { id: results[index].meta.last_row_id, is_private: 0 }));
        }
    }

    // --- Site Processing ---
    const batchStmts = [];
    let itemsAdded = 0;
    let itemsUpdated = 0;
    let itemsSkipped = sitesToImport.length - preparedSites.size;
    const iconAPI = env.ICON_API || 'https://faviconsnap.com/api/favicon?url=';

    for (const [dedupKey, site] of preparedSites) {
        const { existing, url: sanitizedUrl, name: sanitizedName, desc: sanitizedDesc } = site;
        const category = categoriesByKey.get(site.categoryKey);
        if (!category) {
            itemsSkipped++;
            continue;
        }
        const newCatId = category.id;
        const sanitizedLogo = buildFaviconUrl(sanitizedUrl, site.logo, iconAPI);

        const sortOrderValue = normalizeSortOrder(site.sort_order);
        // 覆盖更新时，若导入数据未提供排序值，则保留已有书签的排序值
        const sortOrderUpdate = (site.sort_order === undefined || site.sort_order === null)
            ? null
            : sortOrderValue;
        
        // Handle Privacy Logic
        let finalIsPrivate = site.is_private ? 1 : 0;
        // Force private if category is private
        if (category.is_private === 1) {
            finalIsPrivate = 1;
        }

        if (existing) {
            // Update
            batchStmts.push(
                db.prepare(`UPDATE sites SET name=?, logo=?, desc=?, catelog_id=c.id,
                  catelog_name=c.catelog, sort_order=COALESCE(?, sites.sort_order),
                  is_private=MAX(?, COALESCE(c.is_private, 0)), update_time=CURRENT_TIMESTAMP
                  FROM category c WHERE sites.id=? AND sites.url=? AND c.id=?`)
                  .bind(sanitizedName, sanitizedLogo, sanitizedDesc,
                    sortOrderUpdate, finalIsPrivate, existing.id, existing.url, newCatId)
            );
            itemsUpdated++;
        } else {
            // Insert
            batchStmts.push(
                db.prepare(`INSERT INTO sites (name, url, logo, desc, catelog_id, catelog_name, sort_order, is_private, url_key)
                  SELECT ?, ?, ?, ?, id, catelog, ?, MAX(?, COALESCE(is_private, 0)), ? FROM category WHERE id = ?`)
                  .bind(sanitizedName, sanitizedUrl, sanitizedLogo, sanitizedDesc, sortOrderValue,
                    finalIsPrivate, dedupKey, newCatId)
            );
            itemsAdded++;
        }
    }

    if (batchStmts.length > 0) {
        // Execute in batches to respect D1 limits
        dbMayHaveChanged = true;
        for (let i = 0; i < batchStmts.length; i += BATCH_SIZE) {
            const chunk = batchStmts.slice(i, i + BATCH_SIZE);
            const results = await db.batch(chunk);
            // 每条语句应写入一条书签。目标被删除、改址或替换时，覆盖条件会匹配零行。
            if (results?.some(result => result.meta?.changes === 0)) {
                return errorResponse('导入期间目标书签已变化，部分内容可能已导入，请刷新后重试', 409);
            }
        }
    }

    let msg = `导入完成。`;
    if (itemsAdded > 0) msg += ` 新增 ${itemsAdded} 个`;
    if (itemsUpdated > 0) msg += ` 更新 ${itemsUpdated} 个`;
    if (itemsSkipped > 0) msg += ` 跳过 ${itemsSkipped} 个`;

    return jsonResponse({
        code: 201,
        message: msg
    }, 201);

  } catch (error) {
    if (isPrivateParentConflict(error)) return errorResponse('导入期间父分类已转为私密，部分内容可能已导入，请刷新后重试', 409);
    if (isSiteUrlConflict(error)) return errorResponse('导入期间有相同 URL 写入，请刷新后重试', 409);
    return errorResponse(`Failed to import config: ${error.message}`, 500);
  } finally {
    // 成功、抛错、早返回三种出口共用这一次打标：
    // 失败时数据库可能已部分变更，成功时要让写入期间读到中间态的首页渲染失效。
    // markHomeCacheDirty 内部已吞掉异常，不会掩盖原始错误或影响响应。
    if (dbMayHaveChanged) {
      await markHomeCacheDirty(env, 'all');
    }
  }
}
