import { readBookmarkSnapshot } from '../../extension/bookmark-tree.js';
import { previewTwoWay, applyTwoWay } from '../../extension/sync-engine.js';
import { fixture, pair, call } from './bookmark-sync-fixture.mjs';

export function limitD1Queries(db) {
  let count = 0;
  let isBatch = false;
  const prepare = db.prepare;
  const batch = db.batch;
  function countQuery() {
    if (++count > 50) throw new Error('D1_ERROR: Too many SQL queries');
  }
  db.prepare = sql => {
    const statement = prepare(sql);
    for (const method of ['first', 'all', 'run']) {
      const original = statement[method];
      statement[method] = async () => {
        if (!isBatch) countQuery();
        return original();
      };
    }
    return statement;
  };
  db.batch = async statements => {
    countQuery();
    isBatch = true;
    try { return await batch(statements); }
    finally { isBatch = false; }
  };
  return { reset() { count = 0; }, get count() { return count; } };
}

// 模拟原生书签 API 的树和位置语义，服务端使用真实 SQLite 与 API 路由。
export async function twoWayFixture() {
  const state = fixture();
  const { token } = await pair(state.env);
  const storage = {};
  const nodes = new Map([['0', { id: '0', title: '', children: ['root'] }],
    ['root', { id: 'root', parentId: '0', title: '我的书签', children: [] }]]);
  let nextId = 1;
  const operations = [];
  function get(id) {
    const node = nodes.get(id);
    if (!node) throw new Error('书签不存在');
    const { children, ...value } = node;
    return { ...value, index: nodes.get(node.parentId)?.children.indexOf(id) || 0 };
  }
  function subtree(id) {
    const node = get(id);
    if (nodes.get(id).children) node.children = nodes.get(id).children.map(subtree);
    return node;
  }
  globalThis.chrome = {
    storage: { local: {
      async get(keys) {
        const result = {};
        for (const key of typeof keys === 'string' ? [keys] : keys) result[key] = structuredClone(storage[key]);
        return result;
      },
      async set(values) { Object.assign(storage, structuredClone(values)); },
      async remove(keys) { for (const key of typeof keys === 'string' ? [keys] : keys) delete storage[key]; },
    } },
    bookmarks: {
      async get(id) { return [get(id)]; },
      async getSubTree(id) { return [subtree(id)]; },
      async getTree() { return [subtree('0')]; },
      async getChildren(id) { return nodes.get(id).children.map(get); },
      async create({ parentId, title, url, index }) {
        const id = String(nextId++);
        const children = nodes.get(parentId).children;
        nodes.set(id, { id, parentId, title, ...(url === undefined ? { children: [] } : { url }) });
        children.splice(index ?? children.length, 0, id);
        operations.push({ action: 'create', id });
        return get(id);
      },
      async update(id, changes) {
        Object.assign(nodes.get(id), changes);
        operations.push({ action: 'update', id, changes });
        return get(id);
      },
      async move(id, { parentId, index }) {
        const node = nodes.get(id);
        for (let ancestor = parentId; ancestor; ancestor = nodes.get(ancestor)?.parentId) {
          if (ancestor === id) throw new Error("Can't move a folder to itself or its descendant.");
        }
        const oldChildren = nodes.get(node.parentId).children;
        oldChildren.splice(oldChildren.indexOf(id), 1);
        nodes.get(parentId).children.splice(index ?? nodes.get(parentId).children.length, 0, id);
        node.parentId = parentId;
        operations.push({ action: 'move', id });
        return get(id);
      },
      async remove(id) {
        const node = nodes.get(id);
        if (node.children?.length) throw new Error('文件夹非空');
        const siblings = nodes.get(node.parentId).children;
        siblings.splice(siblings.indexOf(id), 1);
        nodes.delete(id);
        operations.push({ action: 'remove', id });
      },
    },
  };
  const config = { siteUrl: 'https://nav.example', token, sourceId: 'browser-1', folderId: 'root' };
  const read = async () => readBookmarkSnapshot(config);
  const request = async (_, body) => {
    const result = await call(state.env, token, body);
    if (result.status !== 200) throw new Error(result.body.message);
    return result.body.data;
  };
  return { ...state, config, storage, nodes, operations, read, request,
    preview: async () => (await previewTwoWay(config, read, request)).preview,
    sync: async options => applyTwoWay(config, read, request, async () => true, options),
    bookmark: (title = '初始书签', url = 'https://example.com/', parentId = 'root') =>
      chrome.bookmarks.create({ parentId, title, url }),
    folder: (title, parentId = 'root') => chrome.bookmarks.create({ parentId, title }),
  };
}
