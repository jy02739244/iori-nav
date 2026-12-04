import { snapshotDigest } from './bookmark-tree.js';
import { buildSyncMerge, buildSyncBaseline } from './sync-merge.js';
import { applyChromeChanges } from './sync-chrome.js';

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

export async function previewTwoWay(config, readSnapshot, request, resolutions = {}) {
  const newBookmarksPrivate = config.newBookmarksPrivate !== false;
  const snapshot = await readSnapshot(config);
  const previous = (await chrome.storage.local.get('twoWayState')).twoWayState || {};
  const project = await request(config, { mode: 'project', version: 2, snapshot });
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
  const upload = await request(config, { mode: 'preview', version: 2, snapshot,
    ignoreIds: merge.ignoreIds, projectDigest: project.digest, newBookmarksPrivate, downloaded: previous.downloaded });
  if (previous.downloaded?.length && upload.downloadsSupported !== true) {
    throw new Error('请更新站点以支持下载关联恢复');
  }
  if (!newBookmarksPrivate && upload.newBookmarksPrivate !== false) {
    throw new Error('站点尚未支持公开同步，请更新站点后再试');
  }
  const details = [...upload.details.map(item => ({ ...item, direction: 'project' })),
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

export async function applyTwoWay(config, readSnapshot, request, isCurrent, options = {}) {
  const { confirmedIds: selectedIds = [], resolutions = {} } = options;
  const state = await previewTwoWay(config, readSnapshot, request, resolutions);
  if (options.digest && options.digest !== state.preview.chromeDigest) throw new Error('浏览器书签已变化，请重新预览');
  if (options.projectDigest && options.projectDigest !== state.project.digest) throw new Error('项目书签已变化，请重新预览');
  const pendingIds = new Set(state.preview.pendingDeletions.map(item => item.id));
  if (selectedIds.some(id => !pendingIds.has(id))) throw new Error('待删除内容已变化，请重新预览');
  const confirmedIds = config.autoDelete === true ? [...pendingIds] : selectedIds;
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
    newBookmarksPrivate: config.newBookmarksPrivate !== false, downloaded: state.previous.downloaded };
  assertSyncWriteBudget(applyBody, state.merge.actions);
  const changes = await applyChromeChanges(config, { ...state.merge, chromeDigest: state.preview.chromeDigest,
    pendingDeletions: state.preview.pendingDeletions }, confirmedIds, async (links, created) => {
    if (!(await isCurrent())) throw new Error('连接已更改，同步已停止');
    const kind = created.kind;
    const projectItem = state.project[kind].find(item => item.id === created.projectId);
    state.previous = { ...state.previous, links, downloaded: [...(state.previous.downloaded || []), created],
      chrome: { ...state.previous.chrome, [kind]: [...(state.previous.chrome?.[kind] || []), created.chrome] },
      project: { ...state.previous.project, [kind]: [...(state.previous.project?.[kind] || [])
        .filter(item => item.id !== projectItem.id), projectItem] },
    };
    await chrome.storage.local.set({ twoWayState: state.previous });
  }, isCurrent);
  const snapshot = await readSnapshot(config);
  const completed = new Set(changes.completed);
  const ignored = state.merge.ignoreIds.filter(id => !completed.has(id));
  let upload;
  let project;
  let passes = 0;
  const canReusePreview = await snapshotDigest(snapshot) === state.preview.chromeDigest;
  do {
    if (!(await isCurrent())) throw new Error('连接已更改，同步已停止');
    upload = passes === 0 && canReusePreview ? state.upload : await request(config, { mode: 'preview', version: 2, snapshot, ignoreIds: ignored, projectDigest,
      newBookmarksPrivate: config.newBookmarksPrivate !== false, downloaded: state.previous.downloaded });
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
  const links = changes.links;
  for (const kind of ['folders', 'bookmarks']) {
    for (const binding of project.bindings[kind]) links[kind][binding.chromeId] = binding.projectId;
  }
  const preservedIds = [...ignored, ...(upload.deferredIds || []), ...changes.preservedDeletions,
    ...state.preview.pendingDeletions.filter(item => !confirmedIds.includes(item.id)).map(item => item.id.replace(/^(chrome|project):/, ''))];
  const baseline = buildSyncBaseline(snapshot, project, links, state.previous, preservedIds);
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
