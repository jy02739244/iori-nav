// functions/api/config/[id].js
import { isAdminAuthenticated, errorResponse, jsonResponse, normalizeSortOrder, markHomeCacheDirty } from '../../_middleware';
import { buildFaviconUrl, normalizeUrlKey } from '../../lib/utils';
import { findSitesByUrlKeys, isSiteUrlConflict, normalizeStoredBookmarkUrl } from '../../lib/site-url';
import { normalizeBookmarkDesc, normalizeBookmarkLogo, normalizeBookmarkName } from '../../lib/validators';


export async function onRequestGet(context) {
  const { request, env, params } = context;
  const id = params.id;
  const { results } = await env.NAV_DB.prepare(`SELECT id, name, url, logo, desc, catelog_id,
    catelog_name, sort_order, is_private, create_time, update_time FROM sites WHERE id = ?`).bind(id).all();
  if (results.length === 0) {
    return errorResponse('config not found', 404);
  }
  const config = results[0];
  
  // 私密站点需要认证才能访问
  if (config.is_private && !(await isAdminAuthenticated(request, env))) {
    return errorResponse('config not found', 404);
  }
  
  return jsonResponse({
    code: 200,
    data: config
  });
}

export async function onRequestPut(context) {
  const { request, env, params } = context;
  const id = params.id;

  if (!(await isAdminAuthenticated(request, env))) {
    return errorResponse('Unauthorized', 401);
  }
  
  try {
    const existing = await env.NAV_DB.prepare('SELECT url, is_private FROM sites WHERE id = ?').bind(id).first();
    if (!existing) {
      return errorResponse('config not found', 404);
    }

    const config = await request.json();
    const { name, url, logo, desc, catelog_id, sort_order, is_private } = config;

    const nameResult = normalizeBookmarkName(name);
    if (!nameResult.ok) return errorResponse(nameResult.message, 400);

    const urlResult = normalizeStoredBookmarkUrl(url);
    if (!urlResult.ok) return errorResponse(urlResult.message, 400);

    const logoResult = normalizeBookmarkLogo(logo, { nullIfEmpty: true });
    if (!logoResult.ok) return errorResponse(logoResult.message, 400);

    const descResult = normalizeBookmarkDesc(desc, { nullIfEmpty: true });
    if (!descResult.ok) return errorResponse(descResult.message, 400);

    const sanitizedName = nameResult.value;
    const sanitizedUrl = urlResult.value;
    let sanitizedLogo = logoResult.value;
    const sanitizedDesc = descResult.value;
    const sortOrderValue = normalizeSortOrder(sort_order);
    const isPrivateValue = is_private ? 1 : 0;

    if (!catelog_id) {
      return errorResponse('Catelog is required', 400);
    }

    // 原样提交时保留历史原文和键（包括 NULL）。显式修正默认端口、空格等也要落库。
    const isUrlChanged = url !== existing.url && sanitizedUrl !== existing.url;
    const urlKey = isUrlChanged ? normalizeUrlKey(sanitizedUrl) : null;
    if (isUrlChanged) {
      const matches = await findSitesByUrlKeys(env.NAV_DB, [urlKey], id);
      if (matches.has(urlKey)) {
        return errorResponse('该 URL 已存在，请勿重复添加', 409);
      }
    }

    const iconAPI = env.ICON_API || 'https://faviconsnap.com/api/favicon?url=';
    sanitizedLogo = buildFaviconUrl(sanitizedUrl, sanitizedLogo, iconAPI);

    const categoryResult = await env.NAV_DB.prepare('SELECT is_private FROM category WHERE id = ?').bind(catelog_id).first();
    if (!categoryResult) {
      return errorResponse('Category not found.', 400);
    }

    // If category is private, force site to be private
    let finalIsPrivate = isPrivateValue;
    if (categoryResult.is_private === 1) {
        finalIsPrivate = 1;
    }

    const update = await env.NAV_DB.prepare(`
      UPDATE sites
      SET name = ?, logo = ?, desc = ?, catelog_id = c.id, catelog_name = c.catelog, sort_order = ?,
        is_private = MAX(?, COALESCE(c.is_private, 0)),
        ${isUrlChanged ? 'url = ?, url_key = ?,' : ''} update_time = CURRENT_TIMESTAMP
      FROM category c WHERE sites.id = ? AND sites.url = ? AND c.id = ?
    `).bind(sanitizedName, sanitizedLogo, sanitizedDesc,
      sortOrderValue, finalIsPrivate, ...(isUrlChanged ? [sanitizedUrl, urlKey] : []), id, existing.url, catelog_id).run();
    if (update.meta?.changes === 0) return errorResponse('书签已变化，请刷新后重试', 409);

    const dirtyScope = (existing.is_private === 1 && finalIsPrivate === 1) ? 'private' : 'all';
    await markHomeCacheDirty(env, dirtyScope);

    return jsonResponse({
      code: 200,
      message: 'Config updated successfully',
      update
    });
  } catch (e) {
    if (isSiteUrlConflict(e)) return errorResponse('该 URL 已存在，请勿重复添加', 409);
    return errorResponse(`Failed to update config: ${e.message}`, 500);
  }
}

export async function onRequestDelete(context) {
  const { request, env, params } = context;
  const id = params.id;

  if (!(await isAdminAuthenticated(request, env))) {
    return errorResponse('Unauthorized', 401);
  }

  try {
    const existing = await env.NAV_DB.prepare('SELECT id, is_private FROM sites WHERE id = ?').bind(id).first();
    if (!existing) {
      return errorResponse('config not found', 404);
    }

    const del = await env.NAV_DB.prepare('DELETE FROM sites WHERE id = ?').bind(id).run();

    await markHomeCacheDirty(env, existing.is_private ? 'private' : 'all');

    return jsonResponse({
      code: 200,
      message: 'Config deleted successfully',
      del
    });
  } catch (e) {
    return errorResponse(`Failed to delete config: ${e.message}`, 500);
  }
}
