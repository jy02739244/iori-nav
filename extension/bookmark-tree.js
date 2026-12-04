export function normalizeSiteUrl(value) {
  let url;
  try { url = new URL(value.trim()); } catch { throw new Error('请输入有效的站点地址'); }
  const isLocal = ['localhost', '127.0.0.1'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !(isLocal && url.protocol === 'http:')) || url.username || url.password
    || url.search || url.hash || url.pathname !== '/') {
    throw new Error('请填写 HTTPS 站点根地址；本地开发可使用 http://localhost 或 http://127.0.0.1');
  }
  return { siteUrl: url.origin, permission: `${url.protocol}//${url.hostname}/*` };
}

export function listBookmarkFolders(tree) {
  const folders = [];
  function visit(node, path) {
    if (node.url) return;
    const name = node.title || '未命名文件夹';
    const nextPath = node.id === '0' ? path : [...path, name];
    if (node.id !== '0') folders.push({ id: node.id, path: nextPath.join(' / '), unmodifiable: node.unmodifiable });
    for (const child of node.children || []) visit(child, nextPath);
  }
  for (const root of tree) visit(root, []);
  return folders;
}

export function flattenBookmarkFolder(root, sourceId) {
  if (!root || root.url) throw new Error('请选择一个书签文件夹');
  const snapshot = { sourceId, folderId: root.id, rootIsPermanent: root.parentId === '0', folders: [], bookmarks: [] };
  function visit(node, parentId, index) {
    const item = { id: node.id, parentId, name: node.title, index };
    if (node.url !== undefined) snapshot.bookmarks.push({ ...item, url: node.url });
    else {
      snapshot.folders.push(item);
      (node.children || []).forEach((child, childIndex) => visit(child, node.id, childIndex));
    }
  }
  visit(root, null, 0);
  return snapshot;
}

export function getBookmarkFolderIds(config) {
  const ids = config.folderIds ?? [config.folderId];
  if (!Array.isArray(ids) || !ids.length || ids.length > 2000
    || ids.some(value => typeof value !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(value) || value === '0')) {
    throw new Error('请至少选择一个有效的书签文件夹');
  }
  return [...new Set(ids)].sort();
}

export function independentBookmarkRoots(roots) {
  const nested = new Set();
  function visit(node) {
    for (const child of node.children || []) { nested.add(child.id); visit(child); }
  }
  roots.forEach(visit);
  return roots.filter(root => !nested.has(root.id)).sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

export async function readBookmarkRoots(folderIds) {
  let tree;
  // 多根目录必须来自同一次读取，跨目录移动不能被误判成删除。
  try { tree = await (folderIds.length === 1 ? chrome.bookmarks.getSubTree(folderIds[0]) : chrome.bookmarks.getTree()); }
  catch { throw new Error('所选文件夹已删除或无法读取，已停止同步；项目书签会保留'); }
  const nodes = new Map();
  function visit(node) {
    nodes.set(node.id, node);
    for (const child of node.children || []) visit(child);
  }
  tree.forEach(visit);
  return folderIds.map(id => {
    const node = nodes.get(id);
    if (!node || node.url !== undefined) throw new Error('所选文件夹已删除或无法读取，已停止同步；项目书签会保留');
    if (node.unmodifiable) throw new Error('受浏览器管理的文件夹不能参与双向同步');
    return node;
  });
}

export function flattenBookmarkFolders(roots, sourceId) {
  const selected = independentBookmarkRoots(roots);
  if (!selected.length) throw new Error('请至少选择一个书签文件夹');
  const snapshots = selected.map(root => flattenBookmarkFolder(root, sourceId));
  if (snapshots.length === 1) return snapshots[0];
  return { ...snapshots[0], folderIds: selected.map(root => root.id),
    permanentFolderIds: selected.filter(root => root.parentId === '0').map(root => root.id),
    folders: snapshots.flatMap(snapshot => snapshot.folders), bookmarks: snapshots.flatMap(snapshot => snapshot.bookmarks) };
}

export async function readBookmarkSnapshot(config) {
  const roots = await readBookmarkRoots(getBookmarkFolderIds(config));
  if (independentBookmarkRoots(roots).length !== roots.length) {
    throw new Error('同步根文件夹已变为父子关系，已停止同步，请创建新的连接');
  }
  return { ...flattenBookmarkFolders(roots, config.sourceId),
    ...(config.projectRoots ? { projectRoots: config.projectRoots } : {}) };
}

export async function snapshotDigest(snapshot) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(snapshot)));
  return [...new Uint8Array(hash)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}
