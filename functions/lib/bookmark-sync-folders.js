import { INPUT_LIMITS } from './validators';

function previousData(row) {
  try { return JSON.parse(row?.sync_data || '{}') || {}; } catch { return {}; }
}

function hasGeneratedSuffix(name, original) {
  const suffix = name?.match(/（同步(?:[2-9]|[1-9]\d+)?）$/)?.[0];
  return Boolean(suffix && typeof original === 'string' && name === original
    .slice(0, INPUT_LIMITS.categoryName - suffix.length).replace(/[\uD800-\uDBFF]$/, '') + suffix);
}

export function hasNestedSyncRoots(rootIds, parentOf) {
  if (rootIds.size < 2) return false;
  const visited = new Set();
  for (const rootId of rootIds) {
    for (let parent = parentOf(rootId); parent; parent = parentOf(parent)) {
      if (parent !== rootId && rootIds.has(parent)) return true;
      if (visited.has(parent)) break;
      visited.add(parent);
    }
  }
  return false;
}

// 独立记录来源，合并分类不会让另一个文件夹失去同步关联。
export function buildSyncFolderPlan(prefix, snapshot, categories, mappings, canEditExisting = false, newItemsPrivate = true,
  { ignoredIds = new Set(), protectedCategoryIds = new Set(), updatingFolderIds = new Set() } = {}) {
  const nodes = new Map(categories.map(row => [row.id, { ...row, ref: row.id, parent: row.parent_id || 0 }]));
  const originalMappings = new Map(mappings.map(row => [row.sync_key, row]));
  const mappingByKey = new Map(mappings.map(row => [row.sync_key, { ...row }]));
  const targets = new Map();
  const actions = [];
  const details = [];
  const deferredIds = [];
  const skipped = [];
  const redirects = new Map();
  const protectedNodes = new Set();
  function protectAncestors(ref) {
    const seen = new Set();
    while (nodes.has(ref) && !seen.has(ref)) {
      seen.add(ref);
      protectedNodes.add(ref);
      ref = nodes.get(ref).parent;
    }
  }
  for (const ref of protectedCategoryIds) protectAncestors(ref);
  for (const id of ignoredIds) {
    const ref = mappingByKey.get(prefix + id)?.category_id
      ?? categories.find(row => row.sync_key === prefix + id)?.id;
    protectAncestors(ref);
  }
  if (canEditExisting) {
    // 子级先应用名称/位置变化，再按最终结构合并父级，避免用旧名称误合并。
    for (const folder of snapshot.folders) {
      if (ignoredIds.has(folder.id)) continue;
      const mapping = mappingByKey.get(prefix + folder.id);
      const row = nodes.get(mapping?.category_id);
      const old = previousData(mapping);
      if (row && (old.name !== folder.name && row.catelog !== folder.name || old.parentId !== folder.parentId)) {
        protectAncestors(row.parent);
        protectAncestors(mappingByKey.get(prefix + folder.parentId)?.category_id);
      }
    }
  }
  const resolve = ref => {
    while (redirects.has(ref)) ref = redirects.get(ref);
    return ref;
  };
  function desiredFolder(folder, row, mapping, parentTarget) {
    const key = prefix + folder.id;
    const old = previousData(mapping);
    const oldParent = old.parentCategoryId ?? (folder.parentId && originalMappings.get(prefix + folder.parentId)?.category_id);
    const parentChanged = old.parentId !== folder.parentId || Boolean(oldParent && resolve(oldParent) !== parentTarget);
    const parent = row && !parentChanged ? row.parent : parentTarget;
    const name = row && old.name === folder.name && !hasGeneratedSuffix(row.catelog, old.name) ? row.catelog : folder.name;
    const isOwned = row && (row.sync_key === key || row.sync_key?.startsWith(key + ':') || canEditExisting && mapping);
    const shared = row && (!isOwned || [...mappingByKey.values()]
      .some(item => item.sync_key !== key && item.category_id === row.ref));
    return { old, parent, name, isOwned, shared, changesCategory: row && (row.catelog !== name || row.parent !== parent) };
  }
  // 用整轮最终名称和父级查重，尚未写入或跨批次的互换不会误合并。
  const intendedNodes = new Map();
  const intendedTargets = new Map();
  const sourceCounts = new Map();
  for (const folder of snapshot.folders) {
    const ref = mappingByKey.get(prefix + folder.id)?.category_id;
    sourceCounts.set(ref, (sourceCounts.get(ref) || 0) + 1);
  }
  for (const folder of snapshot.folders) {
    const key = prefix + folder.id;
    const mapping = mappingByKey.get(key);
    const row = nodes.get(mapping?.category_id) || [...nodes.values()].find(node => node.sync_key === key);
    if (ignoredIds.has(folder.id)) {
      if (row) intendedTargets.set(folder.id, row.ref);
      else if (updatingFolderIds.has(folder.id)) intendedTargets.set(folder.id, key);
      continue;
    }
    const parentTarget = folder.parentId ? intendedTargets.get(folder.parentId) : 0;
    const desired = desiredFolder(folder, row, mapping, parentTarget);
    const ref = row && (!desired.changesCategory || !desired.shared) ? row.ref : row ? `${key}:from:${row.ref}` : key;
    intendedTargets.set(folder.id, ref);
    if (row && !desired.shared && (sourceCounts.get(row.ref) || 1) === 1) intendedNodes.set(row.ref, desired);
  }
  const findSibling = (name, parent, except) => [...nodes.values()]
    .find(row => {
      const intended = intendedNodes.get(row.ref);
      return row.ref !== except && (intended?.name ?? row.catelog) === name
        && resolve(intended?.parent ?? row.parent) === resolve(parent);
    });

  function merge(source, target, mergeGroup) {
    // 父级搬迁后无法在下批重算出所有重名子级，递归操作必须一起提交。
    actions.push({ kind: 'merge', fromId: source.ref, target: target.ref, mergeGroup });
    redirects.set(source.ref, target.ref);
    nodes.delete(source.ref);
    for (const mapping of mappingByKey.values()) {
      if (mapping.category_id === source.ref) mapping.category_id = target.ref;
    }
    const children = [...nodes.values()].filter(row => row.parent === source.ref);
    for (const child of children) {
      child.parent = target.ref;
      const intended = intendedNodes.get(child.ref);
      if (intended?.parent === source.ref) intended.parent = target.ref;
    }
    for (const child of children) {
      if (!nodes.has(child.ref)) continue;
      const sibling = findSibling(child.catelog, target.ref, child.ref);
      if (sibling) merge(child, sibling, mergeGroup);
    }
  }

  function setTarget(id, target) {
    targets.set(id, target.ref);
    const intendedRef = intendedTargets.get(id);
    if (intendedRef !== target.ref) redirects.set(intendedRef, target.ref);
  }

  for (const folder of snapshot.folders) {
    const key = prefix + folder.id;
    const mapping = mappingByKey.get(key);
    // 创建和关联可能分批提交；重试也能找到已经创建的分类。
    const row = nodes.get(resolve(mapping?.category_id)) || [...nodes.values()].find(node => node.sync_key === key);
    const parentTarget = folder.parentId ? resolve(targets.get(folder.parentId)) : 0;
    if (ignoredIds.has(folder.id)) {
      // 首次重排还没有绑定，预览只为子级解析同名父分类，避免回传浏览器的旧顺序。
      const target = row || (updatingFolderIds.has(folder.id) && findSibling(folder.name, parentTarget));
      if (target) setTarget(folder.id, target);
      continue;
    }
    const { old, parent, name, isOwned, shared, changesCategory } = desiredFolder(folder, row, mapping, parentTarget);
    // 按 ID 选择的根分类各自保留，重名不能改变初始化的关联。
    let target = snapshot.projectRoots?.[folder.id] && row ? null : findSibling(name, parent, row?.ref);
    const mutationsBefore = actions.length;
    let mergeGroup;
    if (target && row && !shared) {
      // 父级合并会递归移动、合并子级，来源和目标的待处理内容都必须保留。
      if (protectedNodes.has(row.ref) || protectedNodes.has(target.ref)) {
        targets.set(folder.id, row.ref);
        deferredIds.push(folder.id);
        skipped.push({ id: folder.id, name: folder.name, reason: '分类内有待处理内容，合并已延后' });
        continue;
      }
      mergeGroup = row.ref;
      merge(row, target, mergeGroup);
    } else if (!target) {
      if (row && (!changesCategory || !shared)) {
        target = row;
        if (changesCategory || (old.index !== folder.index && isOwned && !shared)) {
          actions.push({ kind: 'update', localId: row.ref, name, parent, index: folder.index,
            indexChanged: old.index !== folder.index, isPrivate: Boolean(nodes.get(parent)?.is_private) });
          row.catelog = name;
          row.parent = parent;
          if (protectedNodes.has(row.ref)) protectAncestors(parent);
          row.is_private = Math.max(row.is_private, Number(Boolean(nodes.get(parent)?.is_private)));
        }
      } else {
        const categoryKey = row ? `${key}:from:${row.ref}` : key;
        const isPrivate = newItemsPrivate || Boolean(nodes.get(parent)?.is_private);
        target = { ref: categoryKey, catelog: name, parent, sync_key: categoryKey, is_private: Number(isPrivate) };
        nodes.set(categoryKey, target);
        actions.push({ kind: 'create', key: categoryKey, name, parent, index: folder.index, isPrivate });
      }
    }
    const data = JSON.stringify(folder);
    const storedFolder = { id: old.id, name: old.name, parentId: old.parentId, index: old.index };
    if (!mapping || mapping.category_id !== target.ref || JSON.stringify(storedFolder) !== data
      || old.parentCategoryId !== parentTarget || actions.length > mutationsBefore) {
      actions.push({ kind: 'map', key, target: target.ref, parentSource: parentTarget, data, mergeGroup });
      const action = target !== row && (row || typeof target.ref === 'number' || target.ref !== key) ? 'merge' : row ? 'update' : 'add';
      details.push({ id: folder.id, kind: 'folder', name: target.catelog, action });
    }
    mappingByKey.set(key, { sync_key: key, category_id: target.ref, sync_data: data });
    setTarget(folder.id, target);
    if (row) intendedNodes.delete(row.ref);
  }
  return { actions, details, deferredIds, skipped, mappings: originalMappings, targets, resolve,
    parentOf: ref => nodes.get(ref)?.parent };
}
