// functions/api/config/submit.js
import { isSubmissionEnabled, errorResponse, jsonResponse } from '../../_middleware';
import { consumeRateLimit, getClientIp, RATE_LIMIT_UNAVAILABLE_MESSAGE } from '../../lib/rate-limit';
import { normalizeStoredBookmarkUrl } from '../../lib/site-url';
import { verifyTurnstileToken } from '../../lib/turnstile';
import { normalizeBookmarkDesc, normalizeBookmarkLogo, normalizeBookmarkName } from '../../lib/validators';

export async function onRequestPost(context) {
  const { request, env } = context;

  if (!isSubmissionEnabled(env)) {
    return errorResponse('Public submission disabled', 403);
  }

  // 获准请求刷新 60 秒过期时间；超额请求不延长等待。
  const ip = getClientIp(request);
  const grant = await consumeRateLimit(env, `submit_rate_${ip}`, 5, 60);
  if (grant.unavailable) return errorResponse(RATE_LIMIT_UNAVAILABLE_MESSAGE, 503);
  if (!grant.allowed) {
    return errorResponse('提交过于频繁，请稍后再试', 429);
  }

  try {
    const config = await request.json();
    const { name, url, logo, desc, catelog_id, turnstileToken } = config;

    const turnstileResult = await verifyTurnstileToken(turnstileToken, env, ip);
    if (!turnstileResult.ok) {
      return errorResponse(turnstileResult.message, 403);
    }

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
    const sanitizedLogo = logoResult.value;
    const sanitizedDesc = descResult.value;

    if (!catelog_id) {
      return errorResponse('Category is required', 400);
    }

    // 在同一条语句中验证公开分类并写入，避免刚被删除或设为私密的分类收到投稿。
    const inserted = await env.NAV_DB.prepare(`
      INSERT INTO pending_sites (name, url, logo, desc, catelog_id, catelog_name)
      SELECT ?, ?, ?, ?, id, catelog FROM category WHERE id = ? AND COALESCE(is_private, 0) = 0
    `).bind(sanitizedName, sanitizedUrl, sanitizedLogo, sanitizedDesc, catelog_id).run();
    if (inserted.meta?.changes === 0) {
      return errorResponse('Category not found', 400);
    }

    return jsonResponse({
      code: 201,
      message: 'Config submitted successfully, waiting for admin approve',
    }, 201);
  } catch (e) {
    return errorResponse(`Failed to submit config: ${e.message}`, 500);
  }
}
