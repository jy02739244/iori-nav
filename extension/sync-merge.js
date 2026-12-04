function normalizedUrl(value) {
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol)) return '';
    return url.pathname === '/' && !url.search && !url.hash ? url.href.replace(/\/$/, '') : url.href;
  } catch { return ''; }
}

const fieldsFor = kind => kind === 'bookmarks' ? ['name', 'url', 'parentId', 'index'] : ['name', 'parentId', 'index'];
const fieldLabels = { name: '名称', url: '网址', parentId: '位置', index: '顺序' };
const byId = items => new Map((items || []).map(item => [item.id, item]));

export function copyBrowserLinks(links) {
  const forKind = kind => Object.fromEntries(Object.entries(links?.[kind] || {}).filter(([id]) => !id.startsWith('remote-')));
  return { folders: forKind('folders'), bookmarks: forKind('bookmarks') };
}

export function buildSyncMerge(chromeSnapshot, project, previous = {}, resolutions = {}) {
  const rootIds = new Set(chromeSnapshot.folderIds || [chromeSnapshot.folderId]);
  const permanentIds = new Set(chromeSnapshot.permanentFolderIds || (chromeSnapshot.rootIsPermanent ? [chromeSnapshot.folderId] : []));
  const links = copyBrowserLinks(previous.links);
  for (const kind of ['folders', 'bookmarks']) {
    for (const binding of project.bindings[kind]) links[kind][binding.chromeId] = binding.projectId;
  }
  if (project.rootIds) {
    for (const [chromeId, projectId] of Object.entries(project.rootIds)) {
      if (projectId) links.folders[chromeId] = projectId;
    }
  } else if (project.rootId) links.folders[chromeSnapshot.folderId] = project.rootId;
  const chrome = { folders: byId(chromeSnapshot.folders), bookmarks: byId(chromeSnapshot.bookmarks) };
  const remote = { folders: byId(project.folders), bookmarks: byId(project.bookmarks) };
  const actions = [];
  const conflicts = [];
  const pendingDeletions = [];
  const ignoreIds = new Set();
  const skipped = [];
  function displayValue(value, field) {
    if (field === 'parentId') return value === null ? '同步根目录' : remote.folders.get(value)?.name
      || chrome.folders.get(String(value).replace(/^chrome:/, ''))?.name || '范围外的位置';
    return field === 'index' ? `第 ${value + 1} 项` : value;
  }
  for (const folder of chromeSnapshot.folders) {
    if (links.folders[folder.id] || rootIds.has(folder.id)) continue;
    const parentId = links.folders[folder.parentId];
    const match = project.folders.find(item => item.parentId === parentId && item.name === folder.name.trim());
    if (match) links.folders[folder.id] = match.id;
  }
  const linkedBookmarkIds = new Set(Object.values(links.bookmarks));
  for (const bookmark of chromeSnapshot.bookmarks) {
    if (links.bookmarks[bookmark.id]) continue;
    const url = normalizedUrl(bookmark.url);
    const match = url && project.bookmarks.find(item => !linkedBookmarkIds.has(item.id) && normalizedUrl(item.url) === url);
    if (match) {
      links.bookmarks[bookmark.id] = match.id;
      linkedBookmarkIds.add(match.id);
    }
  }
  const chromeParent = projectId => Object.entries(links.folders)
    .find(([chromeId, id]) => id === projectId && chrome.folders.has(chromeId))?.[0];
  const represented = kind => new Set(Object.values(links[kind]));
  const visiting = new Set();
  const visited = new Set();
  function addFolder(folder) {
    if (visited.has(folder.id)) return;
    if (visiting.has(folder.id)) throw new Error('项目分类层级存在循环，已停止同步');
    visiting.add(folder.id);
    if (folder.parentId && remote.folders.has(folder.parentId)) addFolder(remote.folders.get(folder.parentId));
    visiting.delete(folder.id);
    visited.add(folder.id);
    if (represented('folders').has(folder.id)) return;
    const parentId = chromeParent(folder.parentId);
    if (!parentId || !folder.name?.trim() || folder.name.trim().length > 80) return;
    const id = `remote-folder-${folder.id}`;
    const item = { id, name: folder.name, parentId, index: folder.index };
    links.folders[id] = folder.id;
    chrome.folders.set(id, item);
    actions.push({ action: 'create', kind: 'folder', ...item, projectId: folder.id });
  }
  for (const folder of project.folders) addFolder(folder);
  for (const bookmark of project.bookmarks) {
    if (represented('bookmarks').has(bookmark.id)) continue;
    const parentId = chromeParent(bookmark.parentId);
    if (!parentId || !bookmark.name?.trim() || bookmark.name.trim().length > 200 || !normalizedUrl(bookmark.url)) {
      skipped.push({ name: bookmark.name, reason: '位置不可用或名称、网址不符合要求', direction: 'chrome' });
      continue;
    }
    const id = `remote-bookmark-${bookmark.id}`;
    const item = { id, name: bookmark.name, url: bookmark.url, parentId, index: bookmark.index };
    links.bookmarks[id] = bookmark.id;
    chrome.bookmarks.set(id, item);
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
      const projectId = links[kind][current.id];
      if (!projectId) continue;
      const projectItem = remote[kind].get(projectId);
      if (!projectItem) {
        if (rootIds.has(current.id)) continue;
        ignoreIds.add(current.id);
        pendingDeletions.push({ id: `chrome:${current.id}`, chromeId: current.id,
          kind: kind === 'folders' ? 'folder' : 'bookmark', name: current.name, url: current.url,
          direction: 'chrome', expected: current });
        continue;
      }
      if (!current.name?.trim() || current.name.trim().length > (kind === 'folders' ? 80 : 200)
        || kind === 'bookmarks' && !normalizedUrl(current.url)) {
        ignoreIds.add(current.id);
        continue;
      }
      const c = values(current, kind, links, false);
      const p = values(projectItem, kind, links, true);
      const bc = values(baseChrome.get(current.id), kind, previous.links, false);
      const oldProjectId = previous.links?.[kind]?.[current.id] || projectId;
      const bp = values(baseProject.get(oldProjectId), kind, previous.links, true);
      const changes = {};
      let isConflicted = false;
      for (const field of fieldsFor(kind)) {
        if (permanentIds.has(current.id) && field === 'name') {
          if (c.name !== p.name) skipped.push({ name: current.name, reason: 'Chrome 内置根文件夹名称不能修改，保留浏览器名称', direction: 'chrome' });
          continue;
        }
        const chromeChanged = bc ? c[field] !== bc[field] : false;
        const projectChanged = bp ? p[field] !== bp[field] : true;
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
        if (useProject && c[field] !== p[field]) {
          const value = field === 'parentId' ? p.parentId === null ? null : chromeParent(p.parentId) : projectItem[field];
          if (field === 'parentId' && value === undefined) { isConflicted = true; continue; }
          changes[field] = value;
        }
      }
      if (isConflicted) { ignoreIds.add(current.id); continue; }
      if (Object.keys(changes).length) {
        ignoreIds.add(current.id);
        actions.push({ action: 'update', kind: kind === 'folders' ? 'folder' : 'bookmark',
          id: current.id, projectId, name: changes.name || current.name, url: changes.url || current.url,
          parentId: changes.parentId === undefined ? current.parentId : changes.parentId,
          index: changes.index === undefined ? current.index : changes.index, changes, expected: current });
      }
    }
  }
  const blocked = new Set([...ignoreIds].filter(id => !actions.some(action => action.action === 'update' && action.id === id)));
  for (const folder of [...chromeSnapshot.folders, ...actions.filter(action => action.kind === 'folder')]) {
    if (blocked.has(folder.parentId)) blocked.add(folder.id);
  }
  for (const bookmark of [...chromeSnapshot.bookmarks, ...actions.filter(action => action.kind === 'bookmark')]) {
    if (blocked.has(bookmark.parentId)) blocked.add(bookmark.id);
  }
  for (const id of blocked) ignoreIds.add(id);
  return { actions: actions.filter(action => !blocked.has(action.id)), conflicts, pendingDeletions, ignoreIds: [...ignoreIds], links, skipped };
}

export function buildSyncBaseline(chrome, project, links, previous = {}, preservedIds = []) {
  const next = { chrome: { folders: [...chrome.folders], bookmarks: [...chrome.bookmarks] },
    project: { folders: [...project.folders], bookmarks: [...project.bookmarks] }, links: copyBrowserLinks(links) };
  const preserved = new Set(preservedIds);
  for (const kind of ['folders', 'bookmarks']) {
    // 两边分别记录实际完成的状态，别名、跳过项导致的索引差异也不会被吞掉。
    for (const id of preserved) {
      const oldChrome = previous.chrome?.[kind]?.find(item => item.id === id);
      const projectId = previous.links?.[kind]?.[id];
      const oldProject = previous.project?.[kind]?.find(item => item.id === projectId);
      if (oldChrome) next.chrome[kind] = [...next.chrome[kind].filter(item => item.id !== id), oldChrome];
      if (oldProject) next.project[kind] = [...next.project[kind].filter(item => item.id !== projectId), oldProject];
    }
  }
  return next;
}
