import { isSyncableBookmark, matchBookmarkUrls, normalizedUrl, sameBookmarkUrl } from './sync-url-match.js';

const fieldsFor = kind => kind === 'bookmarks' ? ['name', 'url', 'parentId', 'index'] : ['name', 'parentId', 'index'];
const fieldLabels = { name: '名称', url: '网址', parentId: '位置', index: '顺序' };
const byId = items => new Map((items || []).map(item => [item.id, item]));

export function copyBrowserLinks(links) {
  const forKind = kind => Object.fromEntries(Object.entries(links?.[kind] || {}).filter(([id]) => !id.startsWith('remote-')));
  return { folders: forKind('folders'), bookmarks: forKind('bookmarks') };
}

function reconcileLinks(local, project, downloaded = []) {
  if (!project.bindings) return copyBrowserLinks(local);
  // 暂存的文件夹配对仍可用于识别跨级移动。目标消失后，只有站点绑定和实际下载凭据能确认删除。
  const links = copyBrowserLinks({ folders: local?.folders });
  const visibleFolders = new Set(project.folders.map(item => item.id));
  for (const [id, projectId] of Object.entries(links.folders)) {
    if (!visibleFolders.has(projectId)) delete links.folders[id];
  }
  const bound = new Set(project.bindings.bookmarks.map(item => item.projectId));
  for (const item of downloaded) {
    if (item.kind === 'folders' || !bound.has(item.projectId)) links[item.kind][item.chrome.id] = item.projectId;
  }
  for (const kind of ['folders', 'bookmarks']) {
    for (const binding of project.bindings[kind]) links[kind][binding.chromeId] = binding.projectId;
  }
  return links;
}

// 提交中断后，只有站点确认了同一对 ID 才恢复绑定。未提交的快照只能用于重新匹配。
export function recoverConfirmedMatches(previous, project) {
  if (!previous.pendingMatches?.length) return previous;
  const { pendingMatches, ...baseline } = previous;
  const confirmed = new Map(project.bindings.bookmarks.map(item => [item.chromeId, item.projectId]));
  const bound = new Set(confirmed.values());
  const legacyLinks = { ...previous.legacyLinks };
  const links = copyBrowserLinks(previous.links);
  // 首次连接可能连父级关联也未落盘。只补齐缺失项，以免覆盖已有的移动基线。
  for (const { chromeId, projectId } of project.bindings.folders) links.folders[chromeId] ??= projectId;
  const local = byId(previous.chrome?.bookmarks);
  const remote = byId(previous.project?.bookmarks);
  for (const { chrome: bookmark, project: site, fields = [] } of pendingMatches) {
    if (confirmed.get(bookmark.id) !== site.id) {
      if (confirmed.has(bookmark.id) || bound.has(site.id)) continue;
      // 已下载的字段从浏览器写入后开始比较。未提交的上传字段仍用上轮基线，
      // 避免重试时把待上传的修改误记为已同步。
      const oldChrome = local.get(bookmark.id);
      const oldProject = remote.get(site.id);
      if (fields.length && (!oldChrome || !oldProject)) continue;
      const localBase = { ...bookmark };
      const remoteBase = { ...site };
      for (const field of fields) {
        localBase[field] = oldChrome[field];
        remoteBase[field] = oldProject[field];
      }
      delete links.bookmarks[bookmark.id];
      legacyLinks[bookmark.id] = site.id;
      local.set(bookmark.id, localBase);
      remote.set(site.id, remoteBase);
      continue;
    }
    links.bookmarks[bookmark.id] = site.id;
    local.set(bookmark.id, bookmark);
    // 旧配对的修改与关联在同一事务内提交。以提交值为基线，保留响应丢失后的再次编辑。
    const committed = { ...site };
    if (fields.includes('name')) committed.name = (bookmark.name || '未命名').trim();
    if (fields.includes('url')) committed.url = normalizedUrl(bookmark.url);
    if (fields.includes('parentId')) committed.parentId = links.folders[bookmark.parentId];
    if (fields.includes('index')) committed.index = bookmark.index;
    remote.set(site.id, committed);
  }
  return { ...baseline, links, legacyLinks, chrome: { ...previous.chrome, bookmarks: [...local.values()] },
    project: { ...previous.project, bookmarks: [...remote.values()] } };
}

export function buildSyncMerge(chromeSnapshot, project, previous = {}, resolutions = {}) {
  const rootIds = new Set(chromeSnapshot.folderIds || [chromeSnapshot.folderId]);
  const permanentIds = new Set(chromeSnapshot.permanentFolderIds || (chromeSnapshot.rootIsPermanent ? [chromeSnapshot.folderId] : []));
  const links = reconcileLinks(previous.links, project, previous.downloaded);
  if (project.rootIds) {
    for (const [chromeId, projectId] of Object.entries(project.rootIds)) {
      if (projectId) links.folders[chromeId] = projectId;
    }
  } else if (project.rootId) links.folders[chromeSnapshot.folderId] = project.rootId;
  const chromeFolders = byId(chromeSnapshot.folders);
  const remote = { folders: byId(project.folders), bookmarks: byId(project.bookmarks) };
  const actions = [];
  const conflicts = [];
  const pendingDeletions = [];
  const ignoreIds = new Set();
  const skipped = [];
  function displayValue(value, field) {
    if (field === 'parentId') return value === null ? '同步根目录' : remote.folders.get(value)?.name
      || chromeFolders.get(String(value).replace(/^chrome:/, ''))?.name || '范围外的位置';
    return field === 'index' ? `第 ${value + 1} 项` : value;
  }
  for (const folder of chromeSnapshot.folders) {
    if (links.folders[folder.id] || rootIds.has(folder.id)) continue;
    const parentId = links.folders[folder.parentId];
    const match = project.folders.find(item => item.parentId === parentId && item.name === folder.name.trim());
    if (match) links.folders[folder.id] = match.id;
  }
  const { matches: matchedBookmarks, ambiguousIds, requiresStableMatching } = matchBookmarkUrls(
    chromeSnapshot.bookmarks.filter(item => !links.bookmarks[item.id]), project.bookmarks, Object.values(links.bookmarks));
  const legacyLinks = {};
  const matchUpdates = [];
  const mixedBookmarkIds = new Set();
  if (requiresStableMatching && project.stableUrlMatchingSupported !== true) {
    throw new Error('请更新站点以支持重复或等价网址的书签匹配，然后重新预览');
  }
  const chromeParent = projectId => Object.entries(links.folders)
    .find(([chromeId, id]) => id === projectId && chromeFolders.has(chromeId))?.[0];
  const representedFolders = new Set(Object.values(links.folders));
  const representedBookmarks = new Set(Object.values(links.bookmarks));
  // 推断只供本次合并使用，不能随其他书签的下载日志写进 links。
  for (const site of matchedBookmarks.values()) representedBookmarks.add(site.id);
  const visiting = new Set();
  const visited = new Set();
  function addFolder(folder) {
    if (visited.has(folder.id)) return;
    if (visiting.has(folder.id)) throw new Error('项目分类层级存在循环，已停止同步');
    visiting.add(folder.id);
    if (folder.parentId && remote.folders.has(folder.parentId)) addFolder(remote.folders.get(folder.parentId));
    visiting.delete(folder.id);
    visited.add(folder.id);
    if (representedFolders.has(folder.id)) return;
    const parentId = chromeParent(folder.parentId);
    if (!parentId || !folder.name?.trim() || folder.name.trim().length > 80) return;
    const id = `remote-folder-${folder.id}`;
    const item = { id, name: folder.name, parentId, index: folder.index };
    links.folders[id] = folder.id;
    chromeFolders.set(id, item);
    actions.push({ action: 'create', kind: 'folder', ...item, projectId: folder.id });
  }
  for (const folder of project.folders) addFolder(folder);
  for (const bookmark of project.bookmarks) {
    if (representedBookmarks.has(bookmark.id)) continue;
    if (ambiguousIds.has(bookmark.id)) {
      skipped.push({ name: bookmark.name, reason: '存在多条等价网址，无法确认对应书签，已跳过下载', direction: 'chrome' });
      continue;
    }
    const parentId = chromeParent(bookmark.parentId);
    if (!parentId || !isSyncableBookmark(bookmark)) {
      skipped.push({ name: bookmark.name, reason: '位置不可用或名称、网址不符合要求', direction: 'chrome' });
      continue;
    }
    const id = `remote-bookmark-${bookmark.id}`;
    const item = { id, name: bookmark.name, url: bookmark.url, parentId, index: bookmark.index };
    actions.push({ action: 'create', kind: 'bookmark', ...item, projectId: bookmark.id });
  }
  function values(item, kind, sourceLinks, isProject) {
    if (!item) return null;
    return { ...item, name: item.name.trim(), ...(kind === 'bookmarks' ? { url: normalizedUrl(item.url) } : {}),
      parentId: item.parentId === null ? null : isProject ? item.parentId : sourceLinks?.folders?.[item.parentId] || `chrome:${item.parentId}` };
  }
  for (const kind of ['folders', 'bookmarks']) {
    const baseChrome = byId(previous.chrome?.[kind]);
    const baseProject = byId(previous.project?.[kind]);
    for (const current of chromeSnapshot[kind]) {
      const match = kind === 'bookmarks' && matchedBookmarks.get(current.id);
      const boundId = links[kind][current.id];
      const projectId = match ? match.id : boundId;
      const isUnboundBookmark = kind === 'bookmarks' && !boundId;
      const oldProjectId = previous.links?.[kind]?.[current.id]
        ?? (isUnboundBookmark ? previous.legacyLinks?.[current.id] : undefined);
      const oldChrome = baseChrome.get(current.id);
      const oldProject = baseProject.get(oldProjectId || projectId);
      // 1.0.0 的未确认配对也在 links 中。网址暂时有歧义时保留旧快照，但不据此推断绑定或删除。
      if (isUnboundBookmark && oldProjectId && (!match || match.id === oldProjectId)
        && oldChrome && oldProject && isSyncableBookmark(oldChrome, '未命名') && isSyncableBookmark(oldProject)
        && sameBookmarkUrl(oldChrome.url, oldProject.url)) legacyLinks[current.id] = oldProjectId;
      if (!projectId) continue;
      if (kind === 'bookmarks' && !isSyncableBookmark(current, '未命名')) {
        ignoreIds.add(current.id);
        continue;
      }
      const projectItem = remote[kind].get(projectId);
      if (!projectItem) {
        if (rootIds.has(current.id)) continue;
        ignoreIds.add(current.id);
        pendingDeletions.push({ id: `chrome:${current.id}`, chromeId: current.id,
          kind: kind === 'folders' ? 'folder' : 'bookmark', name: current.name, url: current.url,
          direction: 'chrome', expected: current });
        continue;
      }
      if (kind === 'folders' && (!current.name?.trim() || current.name.trim().length > 80)) {
        ignoreIds.add(current.id);
        continue;
      }
      if (kind === 'bookmarks' && !isSyncableBookmark(projectItem)) {
        skipped.push({ name: projectItem.name, reason: '名称、网址不符合要求', direction: 'chrome' });
        ignoreIds.add(current.id);
        continue;
      }
      const c = values(current, kind, links, false);
      const p = values(projectItem, kind, links, true);
      const isRematched = match && legacyLinks[current.id] === projectId;
      const hasBaseline = !match || isRematched;
      const bc = hasBaseline ? values(oldChrome, kind, previous.links, false) : null;
      const bp = hasBaseline ? values(oldProject, kind, previous.links, true) : null;
      // 首次提交前父级也可能尚未绑定。相同的浏览器父级不能因本轮补齐映射而被判为移动。
      if (isRematched && oldChrome.parentId === current.parentId && !previous.links?.folders?.[oldChrome.parentId]) {
        bc.parentId = c.parentId;
      }
      const changes = {};
      const uploadFields = [];
      let isConflicted = false;
      for (const field of fieldsFor(kind)) {
        // 初次关联保留双方的地址原文，之后的显式改址仍参与双向同步。
        if (field === 'url' && match && !isRematched) continue;
        if (permanentIds.has(current.id) && field === 'name') {
          if (c.name !== p.name) skipped.push({ name: current.name, reason: 'Chrome 内置根文件夹名称不能修改，保留浏览器名称', direction: 'chrome' });
          continue;
        }
        // 旧版可能记下了未上传的改名。旧名称不一致时，两边都有待确认的值。
        const hasUnresolvedName = isRematched && field === 'name' && bc.name !== bp.name;
        const chromeChanged = hasUnresolvedName || (bc ? c[field] !== bc[field] : false);
        const projectChanged = hasUnresolvedName || (bp ? p[field] !== bp[field] : true);
        let useProject = projectChanged && !chromeChanged;
        if (chromeChanged && projectChanged && c[field] !== p[field]) {
          const id = `${kind}:${current.id}:${field}`;
          const choice = resolutions[id];
          if (choice !== 'chrome' && choice !== 'project') {
            conflicts.push({ id, chromeId: current.id, kind, field, label: fieldLabels[field],
              name: current.name, chromeValue: c[field], projectValue: p[field],
              chromeDisplay: displayValue(c[field], field), projectDisplay: displayValue(p[field], field) });
            isConflicted = true;
            continue;
          }
          useProject = choice === 'project';
        }
        if (kind === 'bookmarks' && chromeChanged && !useProject && c[field] !== p[field]) uploadFields.push(field);
        if (useProject && c[field] !== p[field]) {
          const value = field === 'parentId' ? p.parentId === null ? null : chromeParent(p.parentId) : projectItem[field];
          if (field === 'parentId' && value === undefined) { isConflicted = true; continue; }
          changes[field] = value;
        }
      }
      if (isConflicted) { ignoreIds.add(current.id); continue; }
      if (isRematched && uploadFields.length) matchUpdates.push({ chromeId: current.id, projectId, fields: uploadFields });
      if (Object.keys(changes).length) {
        if (boundId && uploadFields.length) mixedBookmarkIds.add(current.id);
        actions.push({ action: 'update', kind: kind === 'folders' ? 'folder' : 'bookmark',
          id: current.id, projectId, name: changes.name || current.name, url: changes.url || current.url,
          parentId: changes.parentId === undefined ? current.parentId : changes.parentId,
          index: changes.index === undefined ? current.index : changes.index, changes, expected: current });
      }
    }
  }
  // 冲突阻止整个子树，待下载的更新只需暂缓回传自身。
  const blocked = new Set(ignoreIds);
  for (const action of actions) if (action.action === 'update') ignoreIds.add(action.id);
  for (const folder of [...chromeSnapshot.folders, ...actions.filter(action => action.kind === 'folder')]) {
    if (blocked.has(folder.parentId)) blocked.add(folder.id);
  }
  for (const bookmark of [...chromeSnapshot.bookmarks, ...actions.filter(action => action.kind === 'bookmark')]) {
    if (blocked.has(bookmark.parentId)) blocked.add(bookmark.id);
  }
  for (const id of blocked) {
    ignoreIds.add(id);
    // 冲突子树仍占用候选，但本轮不预检或记录其中的首次关联。
    matchedBookmarks.delete(id);
    mixedBookmarkIds.delete(id);
  }
  const updates = matchUpdates.filter(item => !blocked.has(item.chromeId));
  if (updates.length && project.matchUpdatesSupported !== true) {
    throw new Error('请更新站点以保留重新匹配书签的本机修改，然后重新预览');
  }
  return { actions: actions.filter(action => !blocked.has(action.id)), conflicts, pendingDeletions,
    ignoreIds: [...ignoreIds], links, matchedBookmarks, skipped, legacyLinks, mixedBookmarkIds,
    matchUpdates: updates.length ? updates : undefined };
}

export function buildSyncBaseline(chrome, project, links, previous = {}, preservedIds = []) {
  const next = { chrome: { folders: [...chrome.folders], bookmarks: [...chrome.bookmarks] },
    project: { folders: [...project.folders], bookmarks: [...project.bookmarks] }, links: reconcileLinks(links, project) };
  const localIds = new Set(chrome.bookmarks.map(item => item.id));
  const bound = new Set(Object.values(next.links.bookmarks));
  // 下载后、提交前站点已删除的条目没有服务端绑定，保留下载凭据直到用户确认删除。
  if (previous.downloaded?.length) {
    const folderIds = new Set(chrome.folders.map(item => item.id));
    const pending = previous.downloaded.filter(({ kind, chrome, projectId }) => !next.links[kind][chrome.id]
      && (kind === 'folders' ? folderIds.has(chrome.id) : localIds.has(chrome.id) && !bound.has(projectId)));
    if (pending.length) {
      next.downloaded = pending;
      for (const item of pending) {
        next.links[item.kind][item.chrome.id] = item.projectId;
        if (item.kind === 'bookmarks') bound.add(item.projectId);
      }
    }
  }
  const preserved = new Set(preservedIds);
  // 以提交后的绑定为准。另一副本可能在本轮精确匹配成功，不能用旧配对回退它的站点快照。
  for (const [id, projectId] of Object.entries(previous.legacyLinks || {})) {
    if (!localIds.has(id) || next.links.bookmarks[id] || bound.has(projectId)) continue;
    (next.legacyLinks ??= {})[id] = projectId;
    preserved.add(id);
  }
  for (const kind of ['folders', 'bookmarks']) {
    // 两边分别记录实际完成的状态，别名、跳过项导致的索引差异也不会被吞掉。
    for (const id of preserved) {
      const projectId = previous.links?.[kind]?.[id] || (kind === 'bookmarks' && next.legacyLinks?.[id]);
      if (kind === 'bookmarks' && projectId && !next.legacyLinks?.[id] && next.links.bookmarks[id] !== projectId) continue;
      const oldChrome = previous.chrome?.[kind]?.find(item => item.id === id);
      const oldProject = previous.project?.[kind]?.find(item => item.id === projectId);
      if (oldChrome) next.chrome[kind] = [...next.chrome[kind].filter(item => item.id !== id), oldChrome];
      if (oldProject) next.project[kind] = [...next.project[kind].filter(item => item.id !== projectId), oldProject];
    }
  }
  return next;
}
