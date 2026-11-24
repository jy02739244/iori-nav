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

export async function snapshotDigest(snapshot) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(snapshot)));
  return [...new Uint8Array(hash)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}
