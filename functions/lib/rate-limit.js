export const RATE_LIMIT_UNAVAILABLE_MESSAGE = '限流服务暂时不可用，请稍后重试';

export function getClientIp(request) {
  return request.headers.get('CF-Connecting-IP')?.trim() || 'unknown';
}

// 判断与占用必须在同一条写语句内完成，不能先读计数再写回。
export async function consumeRateLimit(env, key, maxRequests, windowSeconds) {
  let row;
  try {
    row = await env.NAV_DB.prepare(`
      INSERT INTO rate_limits (key, attempts, expires_at, window_id)
      VALUES (?, 1, unixepoch() + ?, ?)
      ON CONFLICT(key) DO UPDATE SET
        attempts = CASE WHEN rate_limits.expires_at <= unixepoch() THEN 1 ELSE rate_limits.attempts + 1 END,
        expires_at = excluded.expires_at,
        window_id = CASE WHEN rate_limits.expires_at <= unixepoch() THEN excluded.window_id ELSE rate_limits.window_id END
      WHERE rate_limits.expires_at <= unixepoch() OR rate_limits.attempts < ?
      RETURNING attempts, window_id
    `).bind(key, windowSeconds, crypto.randomUUID(), maxRequests).first();
  } catch (error) {
    console.error('Rate limit unavailable:', error);
    return { allowed: false, remaining: 0, unavailable: true };
  }

  // 概率清理摊薄查询成本；过期判断不依赖清理，失败也不改变本次额度结果。
  if (Math.random() < 0.01) {
    try {
      await env.NAV_DB.prepare(`DELETE FROM rate_limits WHERE key IN (
        SELECT key FROM rate_limits WHERE expires_at <= unixepoch() ORDER BY expires_at LIMIT 200
      )`).run();
    } catch (error) {
      console.warn('Rate limit cleanup failed:', error);
    }
  }

  return row
    ? { allowed: true, remaining: maxRequests - row.attempts, key, attempts: row.attempts, windowId: row.window_id }
    : { allowed: false, remaining: 0 };
}

export async function clearRateLimitIfUnchanged(env, grant) {
  try {
    // 旧登录成功只能清自己的计数，不能删除后续尝试或新窗口。
    await env.NAV_DB.prepare('DELETE FROM rate_limits WHERE key = ? AND window_id = ? AND attempts = ?')
      .bind(grant.key, grant.windowId, grant.attempts).run();
    return true;
  } catch (error) {
    console.error('Rate limit reset failed:', error);
    return false;
  }
}
