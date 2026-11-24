import { getUrlMatchCandidates } from './utils';

// 先检查最终归属；被冲突阻止的更新不能替其他书签释放旧网址。
export function resolveSyncUrlPlan(entries, sites, scopeIds, reservedSiteIds = new Set()) {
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
  for (const entry of entries) {
    if (!entry.row || !entry.action.urlChanged) continue;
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
  const claimedSiteIds = new Set(reservedSiteIds);
  // 已关联书签优先占用最终网址，新增书签只能关联或使用剩余网址。
  const ordered = [...entries].sort((a, b) => Number(Boolean(b.row)) - Number(Boolean(a.row)));
  for (const { row, action, needsWrite } of ordered) {
    let owner = row;
    const duplicates = ownersFor(finalOwners, row && !action.urlChanged ? getUrlMatchCandidates(row.url) : action.candidates);
    if (row ? rejected.has(action.key) || blocked.has(row.id) || duplicates.some(item => item.id !== row.id)
      : duplicates.length && (!scopeIds.has(duplicates[0].catelog_id) || typeof duplicates[0].id !== 'number')) {
      skipped.push({ id: action.id, name: action.name, reason: '同一网址已存在，保留已有书签' });
      continue;
    }
    if (!row && duplicates.length) {
      owner = duplicates[0];
      if (claimedSiteIds.has(owner.id)) {
        skipped.push({ id: action.id, name: action.name, reason: '同一网址已存在，保留已有书签' });
        continue;
      }
      actions.push({ key: action.key, localId: owner.id, action: 'link', data: action.data });
    } else if (needsWrite) actions.push(action);
    if (owner && typeof owner.id === 'number') claimedSiteIds.add(owner.id);
    if (!row && !owner) occupy(finalOwners, action.url, { id: action.key });
    if (owner && moves.has(owner.id) && !blocked.has(owner.id)) join(action.key, moves.get(owner.id).action.key);
    for (const oldOwner of ownersFor(oldOwners, action.candidates)) {
      if (moves.has(oldOwner.id) && !blocked.has(oldOwner.id)) join(action.key, moves.get(oldOwner.id).action.key);
    }
  }
  for (const action of actions) if (groups.has(action.key)) action.urlGroup = group(action.key);
  return { actions, skipped };
}
