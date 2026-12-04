import { listBookmarkFolders, readBookmarkRoots, snapshotDigest } from './bookmark-tree.js';

const bootstrapConnectionId = ({ siteUrl, token }) => snapshotDigest([siteUrl, token]);

export async function getBootstrapProjectRoots(bootstrap, connection, folderIds) {
  if (!bootstrap || bootstrap.pendingFolderIds || bootstrap.connectionId !== await bootstrapConnectionId(connection)) return;
  const entries = Object.entries(bootstrap.roots);
  if (entries.length !== bootstrap.categoryIds.length || entries.length !== folderIds.length) return;
  const projectRoots = Object.fromEntries(entries.map(([categoryId, folderId]) => [folderId, categoryId]));
  if (folderIds.every(id => Object.hasOwn(projectRoots, id))) return projectRoots;
}

export function hasUnrecordedBootstrapFolder(bootstrap, folders) {
  if (!bootstrap.pendingFolderIds) return false;
  const known = new Set([...bootstrap.pendingFolderIds, ...Object.values(bootstrap.roots)]);
  return folders.some(folder => !known.has(folder.id));
}

export async function createBootstrapFolders(connection, destinationId, categoryIds, categories, assertCurrent) {
  if (!Array.isArray(categoryIds) || !categoryIds.length || categoryIds.length > 2000
    || new Set(categoryIds).size !== categoryIds.length
    || categoryIds.some(id => !categories.some(category => category.id === id))) {
    throw new Error('请至少选择一个有效的站点分类');
  }
  const [destination] = await readBookmarkRoots([destinationId]);
  const selected = categories.filter(category => categoryIds.includes(category.id));
  const stored = (await chrome.storage.local.get('bootstrap')).bootstrap;
  const selection = new Set(categoryIds);
  const connectionId = await bootstrapConnectionId(connection);
  const isSame = stored?.connectionId === connectionId
    && stored.destinationId === destinationId && Array.isArray(stored.categoryIds) && stored.categoryIds.length === selection.size
    && stored.categoryIds.every(id => selection.has(id));
  const children = new Set((destination.children || []).filter(node => node.url === undefined).map(node => node.id));
  // 只在旧目录已移除时放弃其记录，否则旧连接可能误上传。
  const discardedIds = new Set(Object.values(stored?.roots || {}).filter(id => !isSame || !children.has(id)));
  const folders = listBookmarkFolders(await chrome.bookmarks.getTree());
  if (stored && hasUnrecordedBootstrapFolder(stored, folders)) {
    throw new Error('上一次初始化中断，无法确认新文件夹的归属。请先备份并移除中断时新建的文件夹，再重试；扩展不会自动认领或删除它们');
  }
  if (folders.some(folder => discardedIds.has(folder.id))) {
    throw new Error('上一次初始化创建的文件夹仍存在，请用原连接、分类和位置重试；如文件夹已移动，请先移回。要更改设置，请先备份其中需要的书签，再移除这些文件夹');
  }
  const bootstrap = isSame ? stored : { connectionId, destinationId, categoryIds, roots: {} };
  const missing = selected.filter(category => !children.has(bootstrap.roots[category.id]));
  // 创建与保存 ID 无法原子完成；记录全树已有的 ID，移动或改名也不会掩盖未记录的新目录。
  if (missing.length) bootstrap.pendingFolderIds = folders.map(folder => folder.id);
  else delete bootstrap.pendingFolderIds;
  assertCurrent?.();
  await chrome.storage.local.set({ bootstrap });
  for (const [index, category] of missing.entries()) {
    // 同名目录可能是用户后来创建的，只复用已保存的创建结果。
    assertCurrent?.();
    let folder;
    try {
      folder = await chrome.bookmarks.create({ parentId: destinationId, title: category.name });
    } catch (error) {
      delete bootstrap.pendingFolderIds;
      await chrome.storage.local.set({ bootstrap });
      assertCurrent?.();
      throw error;
    }
    // 断开不会取消已经发出的创建请求，先记下成功创建的 ID，再停止初始化。
    bootstrap.roots[category.id] = folder.id;
    if (index === missing.length - 1) delete bootstrap.pendingFolderIds;
    await chrome.storage.local.set({ bootstrap });
    assertCurrent?.();
  }
  const projectRoots = Object.fromEntries(selected.map(category => [bootstrap.roots[category.id], category.id]));
  return { folderIds: Object.keys(projectRoots).sort(), projectRoots };
}
