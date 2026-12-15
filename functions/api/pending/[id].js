// functions/api/pending/[id].js
import { isAdminAuthenticated, errorResponse, jsonResponse, clearGraphCache, markHomeCacheDirty, normalizeSortOrder } from '../../_middleware';
import { buildFaviconUrl, normalizeUrlKey } from '../../lib/utils';
import { findSitesByUrlKeys, isSiteUrlConflict, normalizeStoredBookmarkUrl } from '../../lib/site-url';
import { normalizeBookmarkDesc, normalizeBookmarkLogo, normalizeBookmarkName } from '../../lib/validators';

export async function onRequestPut(context) {
  const { request, env, params } = context;
  const id = params.id;
  
  if (!(await isAdminAuthenticated(request, env))) {
    return errorResponse('Unauthorized', 401);
  }

  try {
    const { results } = await env.NAV_DB.prepare('SELECT * FROM pending_sites WHERE id = ?').bind(id).all();
    
    if (results.length === 0) {
      return errorResponse('Pending config not found', 404);
    }

    const config = results[0];
    let updateData = {};
    const contentType = request.headers.get('Content-Type') || '';
    if (contentType.includes('application/json')) {
      try {
        updateData = await request.json();
      } catch {
        updateData = {};
      }
    }
    if (!updateData || typeof updateData !== 'object' || Array.isArray(updateData)) {
      updateData = {};
    }

    const hasField = (field) => Object.prototype.hasOwnProperty.call(updateData, field);
    const getField = (field, fallback) => hasField(field) ? updateData[field] : fallback;
    const catelogId = hasField('catelog_id')
      ? updateData.catelog_id
      : getField('catelogId', config.catelog_id);

    const nameResult = normalizeBookmarkName(getField('name', config.name));
    if (!nameResult.ok) return errorResponse(nameResult.message, 400);

    const urlResult = normalizeStoredBookmarkUrl(getField('url', config.url));
    if (!urlResult.ok) return errorResponse(urlResult.message, 400);

    const logoResult = normalizeBookmarkLogo(getField('logo', config.logo), { nullIfEmpty: true });
    if (!logoResult.ok) return errorResponse(logoResult.message, 400);

    const descResult = normalizeBookmarkDesc(getField('desc', config.desc), { nullIfEmpty: true });
    if (!descResult.ok) return errorResponse(descResult.message, 400);

    const sanitizedName = nameResult.value;
    const sanitizedUrl = urlResult.value;
    let sanitizedLogo = logoResult.value;
    const sanitizedDesc = descResult.value;
    const sortOrderValue = hasField('sort_order') ? normalizeSortOrder(updateData.sort_order) : 9999;
    const isPrivateValue = getField('is_private', false) ? 1 : 0;

    if (!catelogId) {
      return errorResponse('Catelog is required', 400);
    }

    const urlKey = normalizeUrlKey(sanitizedUrl);
    const matches = await findSitesByUrlKeys(env.NAV_DB, [urlKey]);
    if (matches.has(urlKey)) {
      return errorResponse('该 URL 已存在，请勿重复添加', 409);
    }

    const iconAPI = env.ICON_API || 'https://faviconsnap.com/api/favicon?url=';
    sanitizedLogo = buildFaviconUrl(sanitizedUrl, sanitizedLogo, iconAPI);
    const category = await env.NAV_DB.prepare('SELECT catelog, is_private FROM category WHERE id = ?').bind(catelogId).first();
    if (!category) {
      return errorResponse('Category not found.', 400);
    }
    const finalIsPrivate = category.is_private === 1 ? 1 : isPrivateValue;

    // 入库与移出待审队列必须同时生效：D1 的 batch 是隐式单事务，失败即全部回滚。
    // 若拆成两次 run()，DELETE 失败会让书签已入库但条目永久卡在待审队列，
    // 且部分变更没有打脏标记，首页缓存会滞留到 TTL 耗尽。
    // 两个管理员可能同时处理同一条投稿，入库时还要确认投稿和目标分类都在。
    const [insert] = await env.NAV_DB.batch([
      env.NAV_DB.prepare(`
        INSERT INTO sites (name, url, logo, desc, catelog_id, catelog_name, sort_order, is_private, url_key)
        SELECT ?, ?, ?, ?, id, catelog, ?, MAX(?, COALESCE(is_private, 0)), ?
        FROM category WHERE id = ? AND EXISTS (SELECT 1 FROM pending_sites WHERE id = ?)
      `).bind(sanitizedName, sanitizedUrl, sanitizedLogo, sanitizedDesc, sortOrderValue,
        finalIsPrivate, urlKey, catelogId, id),
      env.NAV_DB.prepare(`DELETE FROM pending_sites WHERE id = ?
        AND EXISTS (SELECT 1 FROM category WHERE id = ?)`).bind(id, catelogId),
    ]);
    if (insert.meta?.changes === 0) return errorResponse('投稿或目标分类已变化，请刷新后重试', 409);

    await markHomeCacheDirty(env, finalIsPrivate ? 'private' : 'all');

    return jsonResponse({
      code: 200,
      message: 'Pending config approved successfully'
    });
  } catch (e) {
    if (isSiteUrlConflict(e)) return errorResponse('该 URL 已存在，请勿重复添加', 409);
    console.error('Error approving pending config:', e);
    return errorResponse(`Failed to approve pending config: ${e.message}`, 500);
  }
}

export async function onRequestDelete(context) {
  const { request, env, params } = context;
  const id = params.id;
  
  if (!(await isAdminAuthenticated(request, env))) {
    return errorResponse('Unauthorized', 401);
  }

  try {
    const result = await env.NAV_DB.prepare('DELETE FROM pending_sites WHERE id = ?').bind(id).run();
    // 只有确定「0 行受影响」才返回 404；meta 缺失时不要误判成删除失败，
    // 否则真实删除成功也会被前端当成「条目已不存在」。
    if (result?.meta?.changes === 0) {
      return errorResponse('Pending config not found', 404);
    }

    // 驳回可能解除同步分类的删除保护，只更新 D1 版本，不写 KV 脏标记。
    await clearGraphCache(env);

    return jsonResponse({
      code: 200,
      message: 'Pending config rejected successfully',
    });
  } catch (e) {
    return errorResponse(`Failed to reject pending config: ${e.message}`, 500);
  }
}
