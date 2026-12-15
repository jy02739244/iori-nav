import { snapshotDigest } from './bookmark-tree.js';
import { buildSyncMerge, buildSyncBaseline, recoverConfirmedMatches } from './sync-merge.js';
import { applyChromeChanges } from './sync-chrome.js';
import { BOOKMARK_URL_LIMIT, parseBookmarkUrl } from './sync-url-match.js';

// 与服务端验证同步快照的上限一致。
const MAX_SYNC_FOLDERS = 2000;
const MAX_SYNC_BOOKMARKS = 10000;
const MAX_SYNC_BODY_BYTES = 10 * 1024 * 1024;

function assertSyncWriteBudget(body, actions) {
  const { folders, bookmarks } = body.snapshot;
  const creates = new Set();
  let folderCount = folders.length;
  let bookmarkCount = bookmarks.length;
  // 先下载、后删除；即使中途停止，快照也不能超出条目上限。
  for (const { action, kind, id } of actions) {
    if (action !== 'create') continue;
    creates.add(id);
    if (kind === 'folder') folderCount++;
    else bookmarkCount++;
  }
  if (folderCount > MAX_SYNC_FOLDERS) throw new Error(`本轮同步后文件夹数量预计超过 ${MAX_SYNC_FOLDERS} 个，请减少所选同步范围后重新预览`);
  if (bookmarkCount > MAX_SYNC_BOOKMARKS) throw new Error(`本轮同步后书签数量预计超过 ${MAX_SYNC_BOOKMARKS} 条，请减少所选同步范围后重新预览`);

  const encoder = new TextEncoder();
  const size = value => encoder.encode(JSON.stringify(value)).byteLength;
  const longerUrl = url => {
    const canonical = new URL(url).href;
    return size(canonical) > size(url) ? canonical : url;
  };
  // shortcut: 预留尚未分配的 ID 和索引，不扣除可能未完成的删除；更大范围需分批提交。
  const futureId = '0'.repeat(64);
  const items = [...folders, ...bookmarks];
  const maxIndex = folderCount + bookmarkCount;
  const indexDigits = String(maxIndex).length;
  let bytes = size({ ...body, revision: Number.MAX_SAFE_INTEGER, downloaded: body.downloaded || [] });
  if (actions.length) {
    for (const item of items) bytes += Math.max(0, indexDigits - String(item.index).length);
  }
  for (const action of actions) {
    const parentId = creates.has(action.parentId) ? futureId : action.parentId;
    if (action.action === 'create') {
      const kind = action.kind === 'folder' ? 'folders' : 'bookmarks';
      const chrome = { id: futureId, parentId, name: action.name, index: maxIndex,
        ...(kind === 'bookmarks' ? { url: longerUrl(action.url) } : {}) };
      bytes += size(chrome) + size({ kind, projectId: action.projectId, chrome }) + 2;
    } else {
      for (const [key, value] of Object.entries(action.changes)) {
        if (key === 'index') continue;
        const next = key === 'url' ? longerUrl(value) : key === 'parentId' ? parentId : value;
        bytes += Math.max(0, size(next) - size(action.expected[key]));
      }
    }
  }
  if (bytes > MAX_SYNC_BODY_BYTES) throw new Error('本轮同步数据预计超过 10 MB，请减少所选同步范围后重新预览');
}

// 旧版可能已下载编码后超长的地址。只在创建时的站点原文能精确还原 Chrome 地址时
// 用原文恢复下载凭据，保留本机实际快照与关联，站点删除后仍可等待用户确认。
function recoverDownloads(previous, project) {
  if (!previous.downloaded?.length) return previous;
  // 与合并时采用相同的归属，避免旧站点把过期的下载日志写成第二条绑定。
  const bound = new Set(project.bindings.bookmarks.map(item => item.projectId));
  const pending = previous.downloaded.filter(item => {
    if (item.kind !== 'bookmarks') return true;
    if (bound.has(item.projectId)) return false;
    bound.add(item.projectId);
    return true;
  });
  const isTooLong = item => item?.kind === 'bookmarks' && item.chrome?.url?.length > BOOKMARK_URL_LIMIT;
  if (!pending.some(isTooLong)) return { ...previous, downloaded: pending };
  const originals = new Map((previous.project?.bookmarks || []).map(item => [item.id, item.url]));
  const downloaded = pending.map(item => {
    if (!isTooLong(item)) return item;
    const original = originals.get(item.projectId);
    if (typeof original !== 'string' || original.trim().length > BOOKMARK_URL_LIMIT
      || parseBookmarkUrl(original)?.href !== item.chrome.url) return item;
    return { ...item, chrome: { ...item.chrome, url: original } };
  });
  return { ...previous, downloaded };
}

// 旧站点用 URL.search + URL.hash 重组根地址，会丢失空的 ? 或 #。
function losesLegacySuffix({ url }) {
  const parsed = parseBookmarkUrl(url);
  if (!parsed || parsed.isTooLong || parsed.normalized === parsed.href) return false;
  const { search, hash } = new URL(parsed.href);
  const suffix = parsed.href.search(/[?#]/);
  return suffix !== -1 && parsed.href.slice(suffix) !== search + hash;
}

async function verifyLegacyMatches(config, request, body, upload, matches) {
  // 旧站点按全站顺序查重，范围外的记录可能让精确匹配也被跳过。旧版还会屏蔽
  // 待更新文件夹的整棵子树，必要时单独预览匹配项及其祖先，不改变实际上传计划。
  const required = new Set(matches.keys());
  const { folders, bookmarks } = body.snapshot;
  for (const { id, parentId } of [...folders, ...bookmarks].reverse()) {
    if (parentId && required.has(id)) required.add(parentId);
  }
  const ignoreIds = body.ignoreIds.filter(id => !required.has(id));
  const plan = ignoreIds.length === body.ignoreIds.length ? upload : await request(config, { ...body, ignoreIds });
  // 旧站点的关联计入 hasChanges，但不会作为新增或更新出现在 details 里。
  if (plan.hasChanges === false || plan.skipped.some(item => matches.has(item.id))
    || plan.details.some(item => matches.has(item.id))) {
    throw new Error('请更新站点后重新预览，当前站点无法确认相同网址的书签关联');
  }
}

export async function previewTwoWay(config, readSnapshot, request, resolutions = {}) {
  const newBookmarksPrivate = config.newBookmarksPrivate !== false;
  const snapshot = await readSnapshot(config);
  const { twoWayState } = await chrome.storage.local.get('twoWayState');
  const project = await request(config, { mode: 'project', version: 2, snapshot, stableUrlMatchingSupported: true });
  const previous = recoverConfirmedMatches(recoverDownloads(twoWayState || {}, project), project);
  if (previous.downloaded?.length) {
    const boundFolders = new Set(project.bindings.folders.map(item => item.chromeId));
    const projectRoots = project.rootIds ?? { [snapshot.folderId]: project.rootId };
    for (const id of snapshot.folderIds || [snapshot.folderId]) {
      const previousRoot = previous.links?.folders?.[id];
      // 首次提交前从名称推断的根也已记录在下载日志中，范围变化不等于删除。
      if (previousRoot && !boundFolders.has(id) && projectRoots[id] !== previousRoot) {
        throw new Error('下载中断后无法匹配原站点同步根分类，请恢复原分类名称后重试');
      }
    }
  }
  const merge = buildSyncMerge(snapshot, project, previous, resolutions);
  if (project.stableUrlMatchingSupported !== true
    && (snapshot.bookmarks.some(losesLegacySuffix) || merge.actions.some(losesLegacySuffix))) {
    throw new Error('请更新站点以保留网址中的空查询或空片段，然后重新预览');
  }
  const updatingFolderIds = merge.actions.filter(item => item.kind === 'folder' && item.action === 'update').map(item => item.id);
  // 同一书签可以下载站点改动并上传其他字段。预览只放行已通过冲突检查的字段更新，提交仍等下载完成。
  const uploading = new Set(merge.mixedBookmarkIds);
  for (const item of merge.matchUpdates || []) uploading.add(item.chromeId);
  const body = { mode: 'preview', version: 2, snapshot,
    ignoreIds: merge.ignoreIds.filter(id => !uploading.has(id)), updatingFolderIds, projectDigest: project.digest, newBookmarksPrivate,
    downloaded: previous.downloaded, matchUpdates: merge.matchUpdates };
  const upload = await request(config, body);
  if (previous.downloaded?.length && upload.downloadsSupported !== true) {
    throw new Error('请更新站点以支持下载关联恢复');
  }
  if (!newBookmarksPrivate && upload.newBookmarksPrivate !== false) {
    throw new Error('站点尚未支持公开同步，请更新站点后再试');
  }
  if (project.stableUrlMatchingSupported !== true && merge.matchedBookmarks.size) {
    await verifyLegacyMatches(config, request, body, upload, merge.matchedBookmarks);
  }
  // 改址被拒会保留整条旧基线。同步延后该书签的下载，避免将已下载的改名误判为本机编辑。
  const deferred = new Set(upload.skipped.map(item => item.id));
  merge.actions = merge.actions.filter(item => !merge.mixedBookmarkIds.has(item.id) || !deferred.has(item.id));
  const mixed = new Map(merge.actions.filter(item => merge.mixedBookmarkIds.has(item.id)).map(item => [item.id, item]));
  const details = [...upload.details.map(item => {
    const action = mixed.get(item.id);
    return { ...item, name: action?.name ?? item.name, url: action?.url ?? item.url, direction: 'project' };
  }),
    ...merge.actions.map(item => ({ id: item.id, kind: item.kind, name: item.name, url: item.url,
      action: item.action === 'create' ? 'add' : 'update', direction: 'chrome' }))];
  const preview = { ...upload, newBookmarksPrivate, autoDelete: config.autoDelete === true, chromeDigest: await snapshotDigest(snapshot), projectDigest: project.digest,
    details, added: details.filter(item => item.action === 'add').length,
    updated: details.filter(item => item.action !== 'add').length, conflicts: merge.conflicts,
    skipped: [...upload.skipped, ...merge.skipped],
    pendingDeletions: [...upload.pendingDeletions.map(item => ({ ...item, id: `project:${item.id}`, direction: 'project' })),
      ...merge.pendingDeletions],
  };
  return { preview, snapshot, project, previous, merge, upload };
}

function syncResult(state, config, blockedDeletions) {
  const { preview, project } = state;
  const status = { message: preview.conflicts.length ? '同步完成，冲突等待处理' : '同步完成',
    lastSync: new Date().toISOString(), pendingCount: preview.pendingDeletions.length,
    skippedCount: preview.skipped.length, conflictCount: preview.conflicts.length };
  const hasRemainingChanges = preview.hasChanges === true || preview.added > 0 || preview.updated > 0
    || config.autoDelete === true && preview.pendingDeletions.some(item => item.kind !== 'folder' || !blockedDeletions?.has(item.id));
  const checkpoint = !hasRemainingChanges && typeof project.projectVersion === 'string'
    ? { chromeDigest: preview.chromeDigest, projectVersion: project.projectVersion } : null;
  return { preview, status, checkpoint };
}

// 不能把同步期间的手动编辑当作本轮确认值，尤其是只关联、不回写标题的首次匹配。
function assertExpectedSnapshot(snapshot, expected) {
  if (expected.size !== snapshot.folders.length + snapshot.bookmarks.length
    || [...snapshot.folders, ...snapshot.bookmarks].some(item => {
      const target = expected.get(item.id);
      return !target || target.name !== item.name || target.url !== item.url
        || target.parentId !== item.parentId || target.index !== item.index;
    })) throw new Error('浏览器书签已变化，请重新预览');
}

async function applyLocalChanges(config, state, confirmedIds, isCurrent) {
  const { matchedBookmarks, matchUpdates } = state.merge;
  const uploads = new Map(matchUpdates?.map(item => [item.chromeId, item.fields]));
  const pending = new Map();
  let partialOrder;
  function recordMatch(node, parentId, expectedChildren) {
    if (!matchedBookmarks.has(node.id)) return;
    partialOrder = expectedChildren;
    const site = { ...matchedBookmarks.get(node.id) };
    // 尚未完成的移动留到重试时继续下载，不能把站点目标位置记成已同步。
    if (node.parentId !== parentId) site.parentId = state.merge.links.folders[node.parentId] ?? null;
    pending.set(node.id, { project: site, chrome: { id: node.id, name: node.title, url: node.url,
      parentId: node.parentId, index: node.index } });
  }
  async function saveCreated(links, created) {
    if (!(await isCurrent())) throw new Error('连接已更改，同步已停止');
    const kind = created.kind;
    const projectItem = state.project[kind].find(item => item.id === created.projectId);
    state.previous = { ...state.previous, links, downloaded: [...(state.previous.downloaded || []), created],
      chrome: { ...state.previous.chrome, [kind]: [...(state.previous.chrome?.[kind] || []), created.chrome] },
      project: { ...state.previous.project, [kind]: [...(state.previous.project?.[kind] || [])
        .filter(item => item.id !== projectItem.id), projectItem] },
    };
    await chrome.storage.local.set({ twoWayState: state.previous });
  }
  try {
    const changes = await applyChromeChanges(config, { ...state.merge, chromeDigest: state.preview.chromeDigest,
      pendingDeletions: state.preview.pendingDeletions }, confirmedIds, saveCreated, isCurrent, recordMatch);
    // 整批成功后，以自己的写入结果为准，包括无需写入的匹配和最终排序。
    partialOrder = undefined;
    for (const [id, project] of matchedBookmarks) pending.set(id, { chrome: changes.expected.get(id), project });
    return changes;
  } finally {
    // 批次中断时也要保留已写入的项目。集中落盘，避免每改一条都重写整个快照。
    if (pending.size && await isCurrent()) {
      // 兄弟项的移动会改变先前写入项的位置。中断时按已完成的顺序重新计算剩余排序。
      for (const children of partialOrder?.values() || []) {
        children.forEach((id, index) => {
          const item = pending.get(id);
          if (item) item.chrome.index = item.project.index = index;
        });
      }
      const pendingMatches = [...pending.values()].map(item => {
        const fields = uploads.get(item.chrome.id);
        return fields ? { ...item, fields } : item;
      });
      await chrome.storage.local.set({ twoWayState: { ...state.previous, pendingMatches } });
    }
  }
}

export async function applyTwoWay(config, readSnapshot, request, isCurrent, options = {}) {
  const { confirmedIds: selectedIds = [], resolutions = {} } = options;
  const state = await previewTwoWay(config, readSnapshot, request, resolutions);
  if (options.digest && options.digest !== state.preview.chromeDigest) throw new Error('浏览器书签已变化，请重新预览');
  if (options.projectDigest && options.projectDigest !== state.project.digest) throw new Error('项目书签已变化，请重新预览');
  const pendingIds = new Set(state.preview.pendingDeletions.map(item => item.id));
  if (selectedIds.some(id => !pendingIds.has(id))) throw new Error('待删除内容已变化，请重新预览');
  const confirmedIds = config.autoDelete === true ? [...pendingIds] : selectedIds;
  state.previous.legacyLinks = state.merge.legacyLinks;
  if (state.upload.hasChanges === false && !state.merge.actions.length && !confirmedIds.length
    && await snapshotDigest(await readSnapshot(config)) === state.preview.chromeDigest) {
    if (!(await isCurrent())) throw new Error('连接已更改，同步已停止');
    const preservedIds = [...state.merge.ignoreIds, ...(state.upload.deferredIds || []),
      ...state.preview.pendingDeletions.map(item => item.id.replace(/^(chrome|project):/, ''))];
    await chrome.storage.local.set({ twoWayState: buildSyncBaseline(state.snapshot, state.project,
      state.merge.links, state.previous, preservedIds) });
    return syncResult(state, config);
  }
  let projectDigest = state.project.digest;
  let deletionIds = confirmedIds.filter(id => id.startsWith('project:')).map(id => id.slice(8));
  const applyBody = { mode: 'apply', version: 2, snapshot: state.snapshot, ignoreIds: state.merge.ignoreIds,
    projectDigest, digest: state.upload.digest, revision: state.upload.revision, confirmDeletions: deletionIds,
    newBookmarksPrivate: config.newBookmarksPrivate !== false, downloaded: state.previous.downloaded,
    matchUpdates: state.merge.matchUpdates };
  assertSyncWriteBudget(applyBody, state.merge.actions);
  const changes = await applyLocalChanges(config, state, confirmedIds, isCurrent);
  const snapshot = await readSnapshot(config);
  assertExpectedSnapshot(snapshot, changes.expected);
  const completed = new Set(changes.completed);
  const ignored = state.merge.ignoreIds.filter(id => !completed.has(id));
  let upload;
  let project;
  let passes = 0;
  const canReusePreview = ignored.length === state.merge.ignoreIds.length && await snapshotDigest(snapshot) === state.preview.chromeDigest;
  do {
    if (!(await isCurrent())) throw new Error('连接已更改，同步已停止');
    upload = passes === 0 && canReusePreview ? state.upload : await request(config, { mode: 'preview', version: 2, snapshot, ignoreIds: ignored, projectDigest,
      newBookmarksPrivate: config.newBookmarksPrivate !== false, downloaded: state.previous.downloaded,
      matchUpdates: state.merge.matchUpdates });
    if (state.previous.downloaded?.length && upload.downloadsSupported !== true) {
      throw new Error('请更新站点以支持下载关联恢复');
    }
    deletionIds = deletionIds.filter(id => upload.pendingDeletions.some(item => item.id === id));
    const result = await request(config, { ...applyBody, snapshot, ignoreIds: ignored,
      projectDigest, digest: upload.digest, revision: upload.revision, confirmDeletions: deletionIds,
      downloaded: state.previous.downloaded });
    projectDigest = result.projectDigest;
    project = result.committedProject;
    if (!result.hasMore) break;
    if (++passes > 1000) throw new Error('本轮同步量过大，请稍后重试');
  } while (true);
  if (!project || project.digest !== projectDigest) throw new Error('请更新站点以支持事务内同步状态');
  if (!(await isCurrent())) throw new Error('连接已更改，同步已停止');
  const preservedIds = [...ignored, ...(upload.deferredIds || []), ...changes.preservedDeletions,
    ...state.preview.pendingDeletions.filter(item => !confirmedIds.includes(item.id)).map(item => item.id.replace(/^(chrome|project):/, ''))];
  const baseline = buildSyncBaseline(snapshot, project, changes.links, state.previous, preservedIds);
  await chrome.storage.local.set({ twoWayState: baseline });
  const final = await previewTwoWay(config, readSnapshot, request);
  const blockedDeletions = new Set();
  if (changes.preservedDeletions.length) {
    const nonEmptyFolders = new Set([...final.snapshot.folders, ...final.snapshot.bookmarks].map(item => item.parentId));
    for (const id of changes.preservedDeletions) if (nonEmptyFolders.has(id)) blockedDeletions.add(`chrome:${id}`);
  }
  // 没有新站点版本时，提交过但仍待删除的分类可等数据变化或下一次完整核对。
  if (final.project.digest === project.digest && final.project.projectVersion === state.project.projectVersion) {
    for (const id of deletionIds) blockedDeletions.add(`project:${id}`);
  }
  return syncResult(final, config, blockedDeletions);
}
