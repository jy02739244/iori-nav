import { getUrlMatchCandidates } from './utils';

// 先检查最终归属；被冲突阻止的更新不能替其他书签释放旧网址。
export function resolveSyncUrlPlan(entries, sites, { matches, duplicateIds }) {
  const oldOwners = new Map();
  function occupy(map, url, row) {
    for (const candidate of getUrlMatchCandidates(url)) {
      if (!map.has(candidate)) map.set(candidate, new Map());
      map.get(candidate).set(row.id, row);
    }
  }
  const ownersFor = (map, candidates) => [...new Map(candidates.flatMap(candidate =>
    [...(map.get(candidate) || [])])).values()];
  for (const row of sites) occupy(oldOwners, row.url, row);
  const moves = new Map();
  const rejected = new Set();
  // 下载文件夹的顺序变化会改变遍历次序。和首次匹配一样，争用同一网址时按 Chrome ID 选择。
  const changes = entries.filter(entry => entry.row && entry.action.urlChanged);
  changes.sort((a, b) => a.action.id < b.action.id ? -1 : a.action.id > b.action.id ? 1 : 0);
  for (const entry of changes) {
    const existing = moves.get(entry.row.id);
    if (existing && existing.action.url !== entry.action.url) rejected.add(entry.action.key);
    else if (!existing) moves.set(entry.row.id, entry);
  }
  const finalOwners = new Map();
  for (const row of sites) if (!moves.has(row.id)) occupy(finalOwners, row.url, row);
  const blocked = new Set();
  for (const [id, entry] of moves) {
    if (ownersFor(finalOwners, entry.action.candidates).some(row => row.id !== id)) blocked.add(id);
    else occupy(finalOwners, entry.action.url, entry.row);
  }
  const dependents = new Map();
  for (const [id, entry] of moves) {
    for (const owner of ownersFor(oldOwners, entry.action.candidates)) {
      if (owner.id === id) continue;
      if (!moves.has(owner.id)) blocked.add(id);
      else {
        if (!dependents.has(owner.id)) dependents.set(owner.id, new Set());
        dependents.get(owner.id).add(id);
      }
    }
  }
  const queue = [...blocked];
  for (let i = 0; i < queue.length; i++) {
    for (const id of dependents.get(queue[i]) || []) {
      if (!blocked.has(id)) { blocked.add(id); queue.push(id); }
    }
  }
  finalOwners.clear();
  for (const row of sites) occupy(finalOwners, moves.has(row.id) && !blocked.has(row.id)
    ? moves.get(row.id).action.url : row.url, row);

  const groups = new Map();
  function group(key) {
    if (!groups.has(key)) groups.set(key, key);
    let root = key;
    while (groups.get(root) !== root) root = groups.get(root);
    while (groups.get(key) !== key) {
      const next = groups.get(key);
      groups.set(key, root);
      key = next;
    }
    return root;
  }
  const join = (a, b) => groups.set(group(a), group(b));
  for (const [ownerId, ids] of dependents) {
    if (blocked.has(ownerId)) continue;
    for (const id of ids) if (!blocked.has(id)) join(moves.get(id).action.key, moves.get(ownerId).action.key);
  }
  const actions = [];
  const skipped = [];
  // 首次关联只在扩展可见的范围内选目标。全站最终归属仍用于阻止重复新增和改址。
  const ordered = [...entries].sort((a, b) => Number(Boolean(b.row)) - Number(Boolean(a.row)));
  for (const { row, action, needsWrite } of ordered) {
    // 已关联的历史重复项只改名称、位置或顺序时，按现有 ID 更新，不争用网址。
    const duplicates = row && !action.urlChanged ? [] : ownersFor(finalOwners, action.candidates);
    const owner = row || matches.get(action.id);
    if (row ? rejected.has(action.key) || blocked.has(row.id) || duplicates.some(item => item.id !== row.id)
      : duplicateIds.has(action.id) || duplicates.length && !owner) {
      skipped.push({ id: action.id, name: action.name, reason: '同一网址已存在，保留已有书签' });
      continue;
    }
    if (!row && owner) {
      actions.push({ key: action.key, localId: owner.id, action: 'link', data: action.data });
    } else if (needsWrite) actions.push(action);
    if (!row && !owner) occupy(finalOwners, action.url, { id: action.key });
    if (owner && moves.has(owner.id) && !blocked.has(owner.id)) join(action.key, moves.get(owner.id).action.key);
    for (const oldOwner of ownersFor(oldOwners, action.candidates)) {
      if (moves.has(oldOwner.id) && !blocked.has(oldOwner.id)) join(action.key, moves.get(oldOwner.id).action.key);
    }
  }
  for (const action of actions) if (groups.has(action.key)) action.urlGroup = group(action.key);
  return { actions, skipped };
}
