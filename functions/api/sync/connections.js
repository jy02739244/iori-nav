import { isAdminAuthenticated, errorResponse, jsonResponse } from '../../_middleware';
import { normalizeRequiredText } from '../../lib/validators';
import { digestSyncValue } from '../../lib/bookmark-sync-auth';

export async function onRequestGet({ request, env }) {
  if (!(await isAdminAuthenticated(request, env))) return errorResponse('Unauthorized', 401);
  const { results } = await env.NAV_DB.prepare(`SELECT id, name, folder_id, last_sync, create_time
    FROM bookmark_sync_clients ORDER BY create_time DESC`).all();
  return jsonResponse({ code: 200, data: results });
}

export async function onRequestPost({ request, env }) {
  if (!(await isAdminAuthenticated(request, env))) return errorResponse('Unauthorized', 401);
  const body = await request.json().catch(() => null);
  const name = normalizeRequiredText(body?.name, '连接名称', 80);
  if (!name.ok) return errorResponse(name.message, 400);
  const count = await env.NAV_DB.prepare('SELECT COUNT(*) AS total FROM bookmark_sync_clients').first();
  if (count.total >= 20) return errorResponse('最多保留 20 个连接，请先撤销不用的连接', 400);
  const id = crypto.randomUUID();
  const token = 'iori_' + [...crypto.getRandomValues(new Uint8Array(32))]
    .map(byte => byte.toString(16).padStart(2, '0')).join('');
  await env.NAV_DB.prepare('INSERT INTO bookmark_sync_clients (id, name, token_hash) VALUES (?, ?, ?)')
    .bind(id, name.value, await digestSyncValue(token)).run();
  return jsonResponse({ code: 201, data: { id, token, siteUrl: new URL(request.url).origin } }, 201);
}

export async function onRequestDelete({ request, env }) {
  if (!(await isAdminAuthenticated(request, env))) return errorResponse('Unauthorized', 401);
  const id = new URL(request.url).searchParams.get('id');
  if (!id || id.length > 64) return errorResponse('连接标识无效', 400);
  const prefix = `${id}:`;
  // 保留书签与分类，只清理来源关联及迁移可能重新读取的旧元数据。
  await env.NAV_DB.batch([
    env.NAV_DB.prepare('DELETE FROM bookmark_sync_clients WHERE id = ?').bind(id),
    ...['bookmark_sync_folders', 'bookmark_sync_sites'].map(table =>
      env.NAV_DB.prepare(`DELETE FROM ${table} WHERE substr(sync_key, 1, ?) = ?`).bind(prefix.length, prefix)),
    ...['category', 'sites'].map(table =>
      env.NAV_DB.prepare(`UPDATE ${table} SET sync_key = NULL, sync_data = NULL
        WHERE substr(sync_key, 1, ?) = ?`).bind(prefix.length, prefix)),
  ]);
  return jsonResponse({ code: 200, message: '连接已撤销，已同步的书签仍保留在项目中' });
}
