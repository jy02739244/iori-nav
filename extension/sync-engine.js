import { snapshotDigest } from './bookmark-tree.js';
import { buildSyncMerge, buildSyncBaseline } from './sync-merge.js';
import { applyChromeChanges } from './sync-chrome.js';

export async function previewTwoWay(config, readSnapshot, request, resolutions = {}) {
  const newBookmarksPrivate = config.newBookmarksPrivate !== false;
  const snapshot = await readSnapshot(config);
  const previous = (await chrome.storage.local.get('twoWayState')).twoWayState || {};
  const project = await request(config, { mode: 'project', version: 2, snapshot });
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
  return { preview, snapshot, project, previous, merge };
}

export async function applyTwoWay(config, readSnapshot, request, isCurrent, options = {}) {
  const { confirmedIds: selectedIds = [], resolutions = {} } = options;
  const state = await previewTwoWay(config, readSnapshot, request, resolutions);
  if (options.digest && options.digest !== state.preview.chromeDigest) throw new Error('Chrome 书签已变化，请重新预览');
  if (options.projectDigest && options.projectDigest !== state.project.digest) throw new Error('项目书签已变化，请重新预览');
  const pendingIds = new Set(state.preview.pendingDeletions.map(item => item.id));
  if (selectedIds.some(id => !pendingIds.has(id))) throw new Error('待删除内容已变化，请重新预览');
  const confirmedIds = config.autoDelete === true ? [...pendingIds] : selectedIds;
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
  let projectDigest = state.project.digest;
  let deletionIds = confirmedIds.filter(id => id.startsWith('project:')).map(id => id.slice(8));
  let upload;
  let project;
  let passes = 0;
  do {
    if (!(await isCurrent())) throw new Error('连接已更改，同步已停止');
    upload = await request(config, { mode: 'preview', version: 2, snapshot, ignoreIds: ignored, projectDigest,
      newBookmarksPrivate: config.newBookmarksPrivate !== false, downloaded: state.previous.downloaded });
    if (state.previous.downloaded?.length && upload.downloadsSupported !== true) {
      throw new Error('请更新站点以支持下载关联恢复');
    }
    deletionIds = deletionIds.filter(id => upload.pendingDeletions.some(item => item.id === id));
    const result = await request(config, { mode: 'apply', version: 2, snapshot, ignoreIds: ignored,
      projectDigest, digest: upload.digest, revision: upload.revision, confirmDeletions: deletionIds,
      newBookmarksPrivate: config.newBookmarksPrivate !== false, downloaded: state.previous.downloaded });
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
  const status = { message: final.preview.conflicts.length ? '同步完成，冲突等待处理' : '同步完成',
    lastSync: new Date().toISOString(), pendingCount: final.preview.pendingDeletions.length,
    skippedCount: final.preview.skipped.length, conflictCount: final.preview.conflicts.length };
  return { preview: final.preview, status };
}
