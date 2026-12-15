import { getBookmarkFolderIds, readBookmarkSnapshot, snapshotDigest } from './bookmark-tree.js';
import { copyBrowserLinks } from './sync-merge.js';
import { isSyncableBookmark } from './sync-url-match.js';

export async function applyChromeChanges(config, plan, confirmedIds, saveLinks, isCurrent, recordMatch) {
  const aliases = new Map();
  const links = copyBrowserLinks(plan.links);
  const rootIds = new Set(getBookmarkFolderIds(config));
  const start = await readBookmarkSnapshot(config);
  if (await snapshotDigest(start) !== plan.chromeDigest) throw new Error('浏览器书签已变化，请重新预览');
  const expectedChildren = new Map(start.folders.map(folder => [folder.id, []]));
  for (const item of [...start.folders, ...start.bookmarks]) {
    if (item.parentId !== null) expectedChildren.get(item.parentId).push(item);
  }
  for (const [id, items] of expectedChildren) {
    expectedChildren.set(id, items.sort((a, b) => a.index - b.index).map(item => item.id));
  }
  async function checkOrder(parentId) {
    const children = await chrome.bookmarks.getChildren(parentId);
    const expected = expectedChildren.get(parentId);
    if (!expected || expected.length !== children.length || children.some((child, index) => child.id !== expected[index])) {
      throw new Error('浏览器书签已变化，请重新预览');
    }
    return children;
  }
  function forgetPosition(node) {
    const siblings = expectedChildren.get(node.parentId);
    siblings.splice(siblings.indexOf(node.id), 1);
  }
  // 按原生 API 返回的实际位置记录自身变更，额外的排序变化必须重新对账。
  function rememberPosition(node, oldParentId) {
    if (oldParentId) forgetPosition({ id: node.id, parentId: oldParentId });
    expectedChildren.get(node.parentId).splice(node.index, 0, node.id);
    if (node.url === undefined && !expectedChildren.has(node.id)) expectedChildren.set(node.id, []);
  }
  async function assertScope(id) {
    let currentId = id;
    const seen = new Set();
    while (currentId && !seen.has(currentId)) {
      if (rootIds.has(currentId)) return;
      seen.add(currentId);
      const [node] = await chrome.bookmarks.get(currentId);
      currentId = node?.parentId;
    }
    throw new Error('书签已移出所选文件夹，已停止同步，请重新预览');
  }
  async function checkExpected(action) {
    await assertScope(action.id);
    const [node] = await chrome.bookmarks.get(action.id);
    const expected = action.expected;
    if (expected && (node.title !== expected.name || node.url !== expected.url
      || !rootIds.has(action.id) && (node.parentId !== expected.parentId
        || node.index !== expectedChildren.get(node.parentId)?.indexOf(node.id)))) {
      throw new Error('浏览器书签已变化，请重新预览');
    }
    return node;
  }
  const completed = [];
  const targets = new Map([...start.folders, ...start.bookmarks].map(item => [item.id, item]));
  const orderedParents = new Set();
  const parents = new Map(start.folders.map(folder => [folder.id, folder.parentId]));
  for (const action of plan.actions.filter(item => item.kind === 'folder')) parents.set(action.id, action.parentId);
  const depths = new Map([[null, 0]]);
  const visiting = new Set();
  function targetDepth(id) {
    if (depths.has(id)) return depths.get(id);
    if (visiting.has(id)) throw new Error('目标文件夹层级存在循环，已停止同步');
    if (!parents.has(id)) throw new Error('目标文件夹不存在，请重新预览');
    visiting.add(id);
    const value = targetDepth(parents.get(id)) + 1;
    visiting.delete(id);
    depths.set(id, value);
    return value;
  }
  // 先将目标树的祖先移到位，再挂载子级；父子关系对调时也不会产生临时环。
  const actions = [...plan.actions].sort((a, b) => targetDepth(a.parentId) - targetDepth(b.parentId)
    || String(a.parentId).localeCompare(String(b.parentId)) || a.index - b.index);
  for (const action of actions) {
    if (!(await isCurrent())) throw new Error('连接已更改，同步已停止');
    const kind = action.kind === 'folder' ? 'folders' : 'bookmarks';
    const parentId = aliases.get(action.parentId) || action.parentId;
    let applied;
    if (parentId) await assertScope(parentId);
    if (action.action === 'create') {
      const children = await checkOrder(parentId);
      const node = await chrome.bookmarks.create({ parentId, title: action.name,
        ...(action.kind === 'bookmark' ? { url: action.url } : {}), index: Math.min(action.index, children.length) });
      rememberPosition(node);
      aliases.set(action.id, node.id);
      applied = node;
      links[kind][node.id] = action.projectId;
      // 只记录实际创建成功项，重试既不重复下载，也能识别其离线修改。
      await saveLinks(links, { kind, projectId: action.projectId, chrome: {
        id: node.id, name: node.title, parentId: node.parentId, index: node.index,
        ...(kind === 'bookmarks' ? { url: node.url } : {}),
      } });
    } else {
      let node = await checkExpected(action);
      const changes = {};
      if (action.changes.name !== undefined) changes.title = action.changes.name;
      if (action.kind === 'bookmark' && action.changes.url !== undefined) changes.url = action.changes.url;
      if (Object.keys(changes).length) {
        const updated = await chrome.bookmarks.update(node.id, changes);
        if (changes.title !== undefined) node.title = updated.title;
        if (changes.url !== undefined) node.url = updated.url;
        // 改名与移动是两次独立写入，下一步失败也要能恢复已生效的字段。
        recordMatch?.(node, parentId, expectedChildren);
      }
      if (parentId && !rootIds.has(action.id) && node.parentId !== parentId) {
        await checkOrder(node.parentId);
        await checkOrder(parentId);
        const oldParentId = node.parentId;
        const moved = await chrome.bookmarks.move(node.id, { parentId });
        rememberPosition(moved, oldParentId);
        // 移动只改变位置，不能用返回值中的并发改名刷新预期内容。
        node = { ...node, parentId: moved.parentId, index: moved.index };
        recordMatch?.(node, parentId, expectedChildren);
      }
      applied = node;
    }
    if (action.action === 'create' || action.changes.parentId !== undefined || action.changes.index !== undefined) {
      orderedParents.add(action.parentId);
      if (action.expected?.parentId) orderedParents.add(action.expected.parentId);
    }
    targets.set(action.id, { id: action.id, name: applied.title, url: applied.url, parentId: action.parentId, index: action.index });
    completed.push(action.id);
  }
  const deletions = plan.pendingDeletions.filter(item => item.direction === 'chrome' && confirmedIds.includes(item.id));
  const snapshotItems = new Map([...start.folders, ...start.bookmarks].map(item => [item.id, item]));
  function depth(id) {
    let count = 0;
    while (snapshotItems.get(id)?.parentId) { id = snapshotItems.get(id).parentId; count++; }
    return count;
  }
  deletions.sort((a, b) => depth(b.chromeId) - depth(a.chromeId));
  const preservedDeletions = [];
  for (const deletion of deletions) {
    if (!(await isCurrent())) throw new Error('连接已更改，同步已停止');
    if (rootIds.has(deletion.chromeId)) throw new Error('同步根文件夹不能删除');
    const node = await checkExpected({ id: deletion.chromeId, expected: deletion.expected });
    await checkOrder(node.parentId);
    if (node.url === undefined && (await checkOrder(node.id)).length) {
      preservedDeletions.push(deletion.chromeId);
      continue;
    }
    await chrome.bookmarks.remove(node.id);
    forgetPosition(node);
    expectedChildren.delete(node.id);
    targets.delete(deletion.chromeId);
    orderedParents.add(node.parentId);
  }
  const completedIds = new Set(completed);
  const ignored = new Set(plan.ignoreIds);
  const siblings = new Map();
  for (const item of targets.values()) {
    if (item.parentId === null) continue;
    const parentId = aliases.get(item.parentId) || item.parentId;
    if (!siblings.has(parentId)) siblings.set(parentId, []);
    siblings.get(parentId).push({ ...item, id: aliases.get(item.id) || item.id, parentId,
      isProtected: ignored.has(item.id) && !completedIds.has(item.id)
        || (item.url === undefined ? !item.name?.trim() || item.name.trim().length > 80 : !isSyncableBookmark(item, '未命名')),
      isChanged: completedIds.has(item.id) });
  }
  // 移动和删除全部完成后再整理完整兄弟列表，包括自身字段未变的书签。
  for (const id of orderedParents) {
    const parentId = aliases.get(id) || id;
    if (!targets.has(id)) continue;
    await assertScope(parentId);
    const children = await checkOrder(parentId);
    const items = siblings.get(parentId) || [];
    const expected = new Map(items.map(item => [item.id, item]));
    if (items.length !== children.length || children.some(child => !expected.has(child.id))) {
      throw new Error('浏览器书签已变化，请重新预览');
    }
    const movable = items.filter(item => !item.isProtected).sort((a, b) => a.index - b.index
      || Number(b.isChanged) - Number(a.isChanged));
    let next = 0;
    const desired = children.map(child => expected.get(child.id).isProtected ? child.id : movable[next++].id);
    async function moveTo(id, index) {
      const item = expected.get(id);
      if (!item || item.isProtected) throw new Error('浏览器书签已变化，请重新预览');
      if (!(await isCurrent())) throw new Error('连接已更改，同步已停止');
      await checkExpected({ id, expected: item });
      const node = await chrome.bookmarks.move(id, { parentId, ...(index === undefined ? {} : { index }) });
      rememberPosition(node, parentId);
      recordMatch?.({ ...node, title: item.name, url: item.url }, parentId, expectedChildren);
    }
    let current = children;
    for (let index = 0; index < desired.length; index++) {
      // 保护项保留所在位置，只移动其他内容；向末尾移动不依赖 Chrome 的前向索引语义。
      while (expected.get(desired[index]).isProtected && current[index].id !== desired[index]) {
        await moveTo(current[index].id);
        current = await checkOrder(parentId);
      }
      if (current[index].id !== desired[index]) {
        await moveTo(desired[index], index);
        current = await checkOrder(parentId);
      }
    }
  }
  for (const id of orderedParents) {
    const parentId = aliases.get(id) || id;
    if (expectedChildren.has(parentId)) await checkOrder(parentId);
  }
  // 用原快照和本轮 API 写入结果还原预期树，计入新增 ID、删除和兄弟项重排。
  const expected = new Map();
  for (const item of targets.values()) {
    const id = aliases.get(item.id) || item.id;
    expected.set(id, { ...item, id, parentId: aliases.get(item.parentId) || item.parentId });
  }
  for (const children of expectedChildren.values()) {
    children.forEach((id, index) => { expected.get(id).index = index; });
  }
  return { links, completed, preservedDeletions, expected };
}
