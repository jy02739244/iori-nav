import { digestSyncValue } from './bookmark-sync-auth';
import { syncError } from './bookmark-sync-model';
import { validateImportSizes } from './validators';

export function getSyncProjectScope(client, snapshot, data) {
  if (client.source_id && (client.source_id !== snapshot.sourceId || client.folder_id !== snapshot.folderId)) {
    throw syncError('此授权码已绑定其他浏览器或文件夹，请创建新的连接', 409);
  }
  const rootKey = `${client.id}:${snapshot.folderId}`;
  const rootMapping = data.mappings.find(item => item.sync_key === rootKey);
  const root = rootMapping ? data.categories.find(row => row.id === rootMapping.category_id)
    : !client.source_id ? data.categories.find(row => !row.parent_id && row.catelog === snapshot.folders[0].name) : null;
  if (client.source_id && !root) throw syncError('项目中的同步根分类已删除，已停止同步，请创建新的连接', 409);
  const ids = new Set(root ? [root.id] : []);
  const children = new Map();
  for (const row of data.categories) {
    if (!children.has(row.parent_id)) children.set(row.parent_id, []);
    children.get(row.parent_id).push(row.id);
  }
  const queue = [...ids];
  for (let i = 0; i < queue.length; i++) {
    for (const child of children.get(queue[i]) || []) {
      if (!ids.has(child)) { ids.add(child); queue.push(child); }
    }
  }
  return { root, ids };
}

export async function buildSyncProjectState(client, snapshot, data) {
  const { root, ids } = getSyncProjectScope(client, snapshot, data);
  const prefix = `${client.id}:`;
  const folders = data.categories.filter(row => ids.has(row.id)).map(row => ({
    id: String(row.id), name: row.catelog, parentId: row.id === root.id ? null : String(row.parent_id),
    index: row.id === root.id ? 0 : row.sort_order,
  }));
  const bookmarks = data.sites.filter(row => ids.has(row.catelog_id)).map(row => ({
    id: String(row.id), name: row.name, url: row.url, parentId: String(row.catelog_id), index: row.sort_order,
  }));
  const size = validateImportSizes(folders, bookmarks);
  if (!size.ok) throw syncError(size.message);
  const siblings = new Map();
  for (const item of [...folders, ...bookmarks]) {
    if (item.parentId === null) continue;
    if (!siblings.has(item.parentId)) siblings.set(item.parentId, []);
    siblings.get(item.parentId).push(item);
  }
  for (const items of siblings.values()) {
    items.sort((a, b) => a.index - b.index || Number(a.id) - Number(b.id));
    items.forEach((item, index) => { item.index = index; });
  }
  const bindings = {
    folders: data.mappings.filter(row => row.sync_key.startsWith(prefix)).map(row => ({
      chromeId: row.sync_key.slice(prefix.length), projectId: String(row.category_id),
    })).sort((a, b) => a.chromeId.localeCompare(b.chromeId)),
    bookmarks: data.siteMappings.filter(row => row.sync_key.startsWith(prefix)).map(row => ({
      chromeId: row.sync_key.slice(prefix.length), projectId: String(row.site_id),
    })).sort((a, b) => a.chromeId.localeCompare(b.chromeId)),
  };
  const state = { rootId: root ? String(root.id) : null, folders, bookmarks, bindings };
  return { ...state, digest: await digestSyncValue(JSON.stringify(state)) };
}
