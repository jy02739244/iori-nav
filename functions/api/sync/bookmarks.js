import { errorResponse, jsonResponse, markHomeCacheDirty } from '../../_middleware';
import { IMPORT_BODY_MAX_BYTES } from '../../lib/validators';
import { digestSyncValue, getBookmarkSyncClient } from '../../lib/bookmark-sync-auth';
import { normalizeSyncSnapshot, buildBookmarkSyncPlan, publicSyncPlan, syncError } from '../../lib/bookmark-sync-model';
import { readBookmarkSyncPlanData, buildBookmarkSyncStatements, syncPlanReadStatements, syncPlanDataFromResults } from '../../lib/bookmark-sync-store';
import { buildSyncProjectState } from '../../lib/bookmark-sync-project';
import { buildTwoWaySyncPlan } from '../../lib/bookmark-sync-two-way';
import { buildTwoWaySyncStatements } from '../../lib/bookmark-sync-two-way-store';
import { buildSyncWriteGuards, SYNC_DELETE_GUARD_ERROR } from '../../lib/bookmark-sync-delete-guard';

const DELETE_GUARD_ERROR_PATTERN = new RegExp(`(?:^|:\\s*)${SYNC_DELETE_GUARD_ERROR}(?=:|\\s|$)`);

async function readBody(request) {
  if (!request.body) throw syncError('缺少同步数据');
  const reader = request.body.getReader();
  const chunks = [];
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > IMPORT_BODY_MAX_BYTES) {
        await reader.cancel();
        throw syncError('同步数据不能超过 10MB', 413);
      }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  try { return JSON.parse(new TextDecoder().decode(bytes)); }
  catch { throw syncError('同步数据必须是有效 JSON'); }
}

export async function onRequestPost({ request, env, data = {} }) {
  let lease = null;
  let client = null;
  try {
    client = data.bookmarkSyncClient || await getBookmarkSyncClient(request, env);
    if (!client) return errorResponse('授权码无效或连接已撤销', 401);
    const body = await readBody(request);
    if (!body || !['preview', 'apply', 'project'].includes(body.mode)) throw syncError('同步操作无效');
    const isTwoWay = body.version === 2;
    if (body.newBookmarksPrivate !== undefined && typeof body.newBookmarksPrivate !== 'boolean') {
      throw syncError('新同步书签的私密选项必须是布尔值');
    }
    const newBookmarksPrivate = !isTwoWay || body.newBookmarksPrivate !== false;
    if (body.mode === 'project' && !isTwoWay) throw syncError('同步操作无效');
    const snapshot = normalizeSyncSnapshot(body.snapshot);
    const digest = await digestSyncValue(JSON.stringify(body.snapshot));
    if (body.mode === 'apply') {
      if (!Number.isInteger(body.revision) || body.revision !== client.revision || body.digest !== digest) {
        throw syncError('书签或同步状态已变化，请重新预览', 409);
      }
      lease = crypto.randomUUID();
      const lock = await env.NAV_DB.prepare(`UPDATE bookmark_sync_clients SET lock_token = ?, lock_until = unixepoch() + 60
        WHERE id = ? AND token_hash = ? AND revision = ? AND lock_until < unixepoch()
          AND NOT EXISTS (SELECT 1 FROM bookmark_sync_clients active WHERE active.lock_until >= unixepoch())`)
        .bind(lease, client.id, client.token_hash, client.revision).run();
      if (!lock.meta.changes) throw syncError('另一轮同步正在进行，请稍后重试', 409);
    }
    const planData = await readBookmarkSyncPlanData(env.NAV_DB);
    const project = isTwoWay ? await buildSyncProjectState(client, snapshot, planData) : null;
    if (body.mode === 'project') return jsonResponse({ code: 200, data: project });
    if (isTwoWay && body.projectDigest !== project.digest) throw syncError('项目书签已变化，请重新预览', 409);
    const plan = isTwoWay ? buildTwoWaySyncPlan(client, snapshot, planData, body.ignoreIds, newBookmarksPrivate, body.downloaded)
      : buildBookmarkSyncPlan(client, snapshot, planData.categories, planData.sites, planData.mappings);
    if (body.mode === 'preview') return jsonResponse({ code: 200, data: {
      ...publicSyncPlan(plan, client.revision, digest), ...(isTwoWay ? { projectDigest: project.digest, newBookmarksPrivate, downloadsSupported: true } : {}),
    } });

    const confirmed = body.confirmDeletions ?? [];
    if (!Array.isArray(confirmed) || confirmed.length > 12000 || confirmed.some(value => typeof value !== 'string')) {
      throw syncError('删除确认列表无效');
    }
    const pending = new Set(plan.pendingDeletions.map(item => item.id));
    if (confirmed.some(value => !pending.has(value))) throw syncError('待删除书签已变化，请重新预览', 409);
    const buildStatements = isTwoWay ? buildTwoWaySyncStatements : buildBookmarkSyncStatements;
    const { statements, hasMore } = buildStatements(env.NAV_DB, plan, new Set(confirmed),
      env.ICON_API || 'https://faviconsnap.com/api/favicon?url=');
    const hasWrites = statements.length > 0;
    statements.unshift(...buildSyncWriteGuards(env.NAV_DB, client, planData, lease));
    statements.push(env.NAV_DB.prepare('DELETE FROM bookmark_sync_delete_guards WHERE id = ?').bind(lease));
    statements.push(env.NAV_DB.prepare(`UPDATE bookmark_sync_clients SET source_id = ?, folder_id = ?,
      revision = revision + 1, last_sync = CURRENT_TIMESTAMP, lock_token = NULL, lock_until = 0
      WHERE id = ? AND lock_token = ?`)
      .bind(snapshot.sourceId, snapshot.folderId, client.id, lease));
    const readStatements = isTwoWay ? syncPlanReadStatements(env.NAV_DB) : [];
    // 在同一事务内读取实际写入的状态，提交后的编辑留给下一轮对账。
    const results = await env.NAV_DB.batch([...statements, ...readStatements]);
    if (hasWrites) await markHomeCacheDirty(env, 'all');
    const nextProject = isTwoWay ? await buildSyncProjectState({ ...client, source_id: snapshot.sourceId, folder_id: snapshot.folderId },
      snapshot, syncPlanDataFromResults(results.slice(-readStatements.length))) : null;
    return jsonResponse({ code: 200, data: { ...publicSyncPlan(plan, client.revision + 1, digest), hasMore,
      ...(isTwoWay ? { projectDigest: nextProject.digest, ...(!hasMore ? { committedProject: nextProject } : {}) } : {}),
    } });
  } catch (error) {
    if (DELETE_GUARD_ERROR_PATTERN.test(String(error?.message || ''))) {
      return errorResponse('项目书签、分类或同步关联已变化，请重新预览', 409);
    }
    if (!error.status) console.error('Bookmark sync failed:', error);
    return errorResponse(error.status ? error.message : '同步失败，请稍后重试', error.status || 500);
  } finally {
    if (lease && client) {
      await env.NAV_DB.prepare('UPDATE bookmark_sync_clients SET lock_token = NULL, lock_until = 0 WHERE id = ? AND lock_token = ?')
        .bind(client.id, lease).run().catch(error => console.error('Failed to release bookmark sync lock:', error));
    }
  }
}
