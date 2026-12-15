import { errorResponse, jsonResponse, markHomeCacheDirty, getGraphCacheGeneration } from '../../_middleware';
import { IMPORT_BODY_MAX_BYTES, INPUT_LIMITS } from '../../lib/validators';
import { digestSyncValue, getBookmarkSyncClient } from '../../lib/bookmark-sync-auth';
import { normalizeSyncSnapshot, buildBookmarkSyncPlan, publicSyncPlan, syncError, syncFolderScopeId, restoreSyncProjectRoots } from '../../lib/bookmark-sync-model';
import { readBookmarkSyncPlanData, buildBookmarkSyncStatements, syncPlanReadStatements, syncPlanDataFromResults } from '../../lib/bookmark-sync-store';
import { buildSyncProjectState, checkLegacyUrlMatching, readBootstrapCategories } from '../../lib/bookmark-sync-project';
import { buildTwoWaySyncPlan } from '../../lib/bookmark-sync-two-way';
import { buildTwoWaySyncStatements } from '../../lib/bookmark-sync-two-way-store';
import { buildSyncWriteGuards, buildSyncScopeLimitGuard, SYNC_DELETE_GUARD_ERROR, SYNC_SCOPE_LIMIT_ERROR } from '../../lib/bookmark-sync-delete-guard';
import { preserveInitialSyncRoots } from '../../lib/bookmark-sync-folder-store';
import { isSiteUrlConflict } from '../../lib/site-url';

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
    if (!body || !['preview', 'apply', 'project', 'categories', 'version'].includes(body.mode)) throw syncError('同步操作无效');
    const isTwoWay = body.version === 2;
    if (body.mode === 'version') {
      if (!isTwoWay) throw syncError('同步操作无效');
      // 缓存版本写入是 best-effort；扩展每小时核对实际数据，兜底写入失败和直接 SQL 修改。
      const projectVersion = await getGraphCacheGeneration(env);
      if (projectVersion === null) throw syncError('无法读取站点数据版本，请稍后重试', 503);
      return jsonResponse({ code: 200, data: { projectVersion } });
    }
    if (body.mode === 'categories') {
      if (!isTwoWay) throw syncError('同步操作无效');
      if (client.source_id) throw syncError('此授权码已绑定同步范围，请在后台创建新的连接', 409);
      return jsonResponse({ code: 200, data: await readBootstrapCategories(env.NAV_DB, body.categoryIds) });
    }
    if (body.newBookmarksPrivate !== undefined && typeof body.newBookmarksPrivate !== 'boolean') {
      throw syncError('新同步书签的私密选项必须是布尔值');
    }
    const newBookmarksPrivate = !isTwoWay || body.newBookmarksPrivate !== false;
    if (body.mode === 'project' && !isTwoWay) throw syncError('同步操作无效');
    const normalized = normalizeSyncSnapshot(body.snapshot);
    const snapshot = isTwoWay ? restoreSyncProjectRoots(client, normalized) : normalized;
    if (snapshot.projectRoots && !isTwoWay) throw syncError('站点分类关联需要双向同步');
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
    // 先记版本再读数据，读取期间的修改会触发下一轮检查，不能在读取后认领新版本。
    const projectVersion = body.mode === 'project' ? await getGraphCacheGeneration(env) : undefined;
    if (projectVersion === null) throw syncError('无法读取站点数据版本，请稍后重试', 503);
    const planData = await readBookmarkSyncPlanData(env.NAV_DB, isTwoWay ? client : undefined, snapshot);
    const project = isTwoWay ? await buildSyncProjectState(client, snapshot, planData) : null;
    if (body.mode === 'project') {
      if (body.stableUrlMatchingSupported !== true) checkLegacyUrlMatching(body.snapshot, project, planData.siteUrls);
      return jsonResponse({ code: 200, data: { ...project, projectVersion } });
    }
    if (isTwoWay && body.projectDigest !== project.digest) throw syncError('项目书签已变化，请重新预览', 409);
    const plan = isTwoWay ? buildTwoWaySyncPlan(client, snapshot, planData, body.ignoreIds, newBookmarksPrivate, body.downloaded,
      body.mode === 'preview' ? body.updatingFolderIds : undefined, body.matchUpdates)
      : buildBookmarkSyncPlan(client, snapshot, planData.categories, planData.sites, planData.mappings);
    if (body.mode === 'preview') return jsonResponse({ code: 200, data: {
      ...publicSyncPlan(plan, client.revision, digest),
      ...(isTwoWay && client.folder_id?.startsWith('pending:') ? { hasChanges: true } : {}),
      ...(isTwoWay ? { projectDigest: project.digest, newBookmarksPrivate, downloadsSupported: true } : {}),
    } });

    const confirmed = body.confirmDeletions ?? [];
    if (!Array.isArray(confirmed) || confirmed.length > 12000 || confirmed.some(value => typeof value !== 'string')) {
      throw syncError('删除确认列表无效');
    }
    const pending = new Set(plan.pendingDeletions.map(item => item.id));
    if (confirmed.some(value => !pending.has(value))) throw syncError('待删除书签已变化，请重新预览', 409);
    const guards = buildSyncWriteGuards(env.NAV_DB, client, planData, lease);
    const readStatements = isTwoWay ? syncPlanReadStatements(env.NAV_DB, planData.readScope) : [];
    const buildStatements = isTwoWay ? buildTwoWaySyncStatements : buildBookmarkSyncStatements;
    const { statements, hasMore } = buildStatements(env.NAV_DB, plan, new Set(confirmed),
      env.ICON_API || 'https://faviconsnap.com/api/favicon?url=');
    const hasWrites = statements.length > 0;
    // 在首批事务内保留按名称找到的根；后续分类合并也会同步改写这些关联。
    const initialRoots = isTwoWay && !client.source_id && hasMore && snapshot.folderIds && !snapshot.projectRoots
      ? preserveInitialSyncRoots(env.NAV_DB, client.id, snapshot, project.rootIds) : [];
    statements.unshift(...guards, ...initialRoots);
    const planEnd = statements.length;
    // 多根目录首次合并可能分批创建；未完成时仍绑定完整范围，断网后可安全续传。
    const isPending = isTwoWay && (snapshot.folderIds || snapshot.projectRoots) && hasMore
      && (!client.source_id || client.folder_id.startsWith('pending:'));
    const folderScopeId = `${isPending ? 'pending:' : ''}${syncFolderScopeId(snapshot)}`;
    if (isTwoWay && hasWrites) statements.push(buildSyncScopeLimitGuard(env.NAV_DB, client.id, lease, snapshot, isPending));
    statements.push(env.NAV_DB.prepare('DELETE FROM bookmark_sync_delete_guards WHERE id = ?').bind(lease));
    statements.push(env.NAV_DB.prepare(`UPDATE bookmark_sync_clients SET source_id = ?, folder_id = ?,
      revision = revision + 1, last_sync = CURRENT_TIMESTAMP, lock_token = NULL, lock_until = 0
      WHERE id = ? AND lock_token = ?`)
      .bind(snapshot.sourceId, folderScopeId, client.id, lease));
    // 在同一事务内读取实际写入的状态，提交后的编辑留给下一轮对账。
    const results = await env.NAV_DB.batch([...statements, ...readStatements]);
    if (results.slice(guards.length, planEnd).some(result => result.meta?.changes !== 0)) {
      await markHomeCacheDirty(env, 'all');
    }
    const nextProject = isTwoWay ? await buildSyncProjectState({ ...client, source_id: snapshot.sourceId, folder_id: folderScopeId },
      snapshot, syncPlanDataFromResults(results.slice(-readStatements.length))) : null;
    return jsonResponse({ code: 200, data: { ...publicSyncPlan(plan, client.revision + 1, digest), hasMore,
      ...(isTwoWay ? { projectDigest: nextProject.digest, ...(!hasMore ? { committedProject: nextProject } : {}) } : {}),
    } });
  } catch (error) {
    const message = String(error?.message || '');
    if (message.includes(SYNC_SCOPE_LIMIT_ERROR)) {
      return errorResponse(`合并后的同步范围不能超过 ${INPUT_LIMITS.importCategories} 个分类或 ${INPUT_LIMITS.importSites} 条书签，请减少同步范围后重试`, 413);
    }
    if (isSiteUrlConflict(error) || DELETE_GUARD_ERROR_PATTERN.test(message)) {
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
