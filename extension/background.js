import { getBookmarkFolderIds, independentBookmarkRoots, readBookmarkRoots, readBookmarkSnapshot, listBookmarkFolders, normalizeSiteUrl, snapshotDigest } from './bookmark-tree.js';
import { previewTwoWay, applyTwoWay } from './sync-engine.js';
import { EXTENSION_UPDATE_URL, fetchExtensionUpdate, isNewerVersion } from './update-check.js';
import { createBootstrapFolders, getBootstrapProjectRoots, hasUnrecordedBootstrapFolder } from './sync-bootstrap.js';

let running = false;
let activeSave;
let connectionGeneration = 0;
let debounceTimer;
const PERIODIC_ALARM = 'iori-sync-periodic';
const RETRY_ALARM = 'iori-sync-retry';
const UPDATE_ALARM = 'iori-sync-update';
const DEFAULT_POLL_INTERVAL_MINUTES = 5;
const FULL_CHECK_INTERVAL_MS = 60 * 60 * 1000;

function normalizePollInterval(value) {
  return [5, 10, 30, 60].includes(value) ? value : DEFAULT_POLL_INTERVAL_MINUTES;
}

async function getConfig() {
  return (await chrome.storage.local.get('config')).config;
}

async function setStatus(status) {
  await chrome.storage.local.set({ status });
  await refreshBadge();
}

async function refreshBadge() {
  const { status = {}, updateStatus } = await chrome.storage.local.get(['status', 'updateStatus']);
  const count = (status.pendingCount || 0) + (status.conflictCount || 0);
  await chrome.action.setBadgeText({ text: status.error ? '!' : count ? String(Math.min(count, 99)) : updateStatus?.available ? 'UP' : '' });
  await chrome.action.setBadgeBackgroundColor({ color: status.error ? '#b91c1c' : '#2563eb' });
}

async function checkUpdate() {
  const installed = chrome.runtime.getManifest().version;
  let result;
  try {
    result = await fetchExtensionUpdate(installed);
  } catch (error) {
    const { updateStatus } = await chrome.storage.local.get('updateStatus');
    let cached = updateStatus?.sourceUrl === EXTENSION_UPDATE_URL ? updateStatus : {};
    let available = false;
    if (cached.version != null) {
      try { available = isNewerVersion(cached.version, installed); }
      catch { cached = {}; }
    }
    result = { ...cached, available, error: error.message };
  }
  const updateStatus = { ...result, sourceUrl: EXTENSION_UPDATE_URL, checkedAt: new Date().toISOString() };
  await chrome.storage.local.set({ updateStatus });
  await refreshBadge();
  return updateStatus;
}

async function requestSync(config, body) {
  const response = await fetch(`${config.siteUrl}/api/sync/bookmarks`, {
    method: 'POST', credentials: 'omit', redirect: 'error',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${config.token}` },
    body: JSON.stringify(body), signal: AbortSignal.timeout(30000),
  });
  const result = await response.json().catch(() => null);
  if (!response.ok || !result || result.code !== 200) {
    throw new Error(result?.message || `无法连接站点（HTTP ${response.status}），请确认已部署同步功能`);
  }
  return result.data;
}

async function isBootstrapConnection(config, bootstrap) {
  if (!config.projectRoots) return false;
  const projectRoots = await getBootstrapProjectRoots(bootstrap, config, getBookmarkFolderIds(config));
  return Boolean(projectRoots && Object.entries(projectRoots).every(([id, category]) => config.projectRoots[id] === category));
}

async function readSyncSnapshot(config) {
  const snapshot = await readBookmarkSnapshot(config);
  const { bootstrap } = await chrome.storage.local.get('bootstrap');
  if (bootstrap && !(await isBootstrapConnection(config, bootstrap))) {
    const initializingFolders = new Set(Object.values(bootstrap.roots || {}));
    if (snapshot.folders.some(folder => initializingFolders.has(folder.id))
      || hasUnrecordedBootstrapFolder(bootstrap, snapshot.folders)) {
      throw new Error('所选范围内有未完成的分类文件夹，请先完成新连接初始化再同步');
    }
  }
  return snapshot;
}

async function synchronize(options = {}) {
  if (running) throw new Error('同步正在进行，请稍后再试');
  running = true;
  const generation = connectionGeneration;
  const startedAt = Date.now();
  const { scheduledTime, periodInMinutes } = options.alarm || {};
  try {
    const config = await getConfig();
    if (!config || (options.automatic && (!config.active || config.version !== 2))) return;
    const pollInterval = normalizePollInterval(config.pollIntervalMinutes);
    const pollAt = periodInMinutes === pollInterval ? scheduledTime : startedAt;
    const nextPollAt = periodInMinutes ? pollAt + pollInterval * 60_000 : 0;
    const isCurrent = async () => {
      const current = await getConfig();
      return generation === connectionGeneration && current?.token === config.token
        && current.siteUrl === config.siteUrl && getBookmarkFolderIds(current).join(',') === getBookmarkFolderIds(config).join(',')
        && JSON.stringify(current.projectRoots) === JSON.stringify(config.projectRoots)
        && current.autoDelete === config.autoDelete && current.newBookmarksPrivate === config.newBookmarksPrivate;
    };
    if (options.automatic) {
      const { syncCheckpoint, status } = await chrome.storage.local.get(['syncCheckpoint', 'status']);
      const chromeDigest = await snapshotDigest(await readSyncSnapshot(config));
      // 下一次定时轮询如果会超过完整核对期限，就在本轮核对。
      const sinceFullCheck = Date.now() - syncCheckpoint?.fullCheckedAt;
      const nextPollTooLate = nextPollAt > syncCheckpoint?.fullCheckedAt + FULL_CHECK_INTERVAL_MS;
      if (syncCheckpoint?.chromeDigest === chromeDigest && !status?.error
        && Number.isFinite(syncCheckpoint.fullCheckedAt) && sinceFullCheck >= 0 && sinceFullCheck < FULL_CHECK_INTERVAL_MS && !nextPollTooLate) {
        const { projectVersion } = await requestSync(config, { mode: 'version', version: 2 });
        if (typeof projectVersion !== 'string') throw new Error('请更新站点以支持同步版本检查');
        if (!(await isCurrent())) throw new Error('连接已断开，同步已停止');
        if (syncCheckpoint.projectVersion === projectVersion
          && chromeDigest === await snapshotDigest(await readSyncSnapshot(config))) {
          return { unchanged: true };
        }
      }
    }
    const result = await applyTwoWay(config, readSyncSnapshot, requestSync, isCurrent, options);
    if (!(await isCurrent())) throw new Error('连接已断开，同步已停止');
    if (!config.active || config.version !== 2) {
      await chrome.storage.local.set({ config: { ...config, version: 2, active: true } });
    }
    // 对齐定时轮询，避免请求用时累计；睡眠后积压的闹钟改用实际开始时间。
    const fullCheckedAt = nextPollAt > startedAt ? Math.min(pollAt, startedAt) : startedAt;
    if (result.checkpoint) await chrome.storage.local.set({ syncCheckpoint: { ...result.checkpoint, fullCheckedAt } });
    else await chrome.storage.local.remove('syncCheckpoint');
    if (config.projectRoots) {
      const { bootstrap } = await chrome.storage.local.get('bootstrap');
      if (await isBootstrapConnection(config, bootstrap)) await chrome.storage.local.remove('bootstrap');
    }
    await setStatus(result.status);
    return result;
  } finally { running = false; }
}

async function runAutomaticSync(alarm) {
  if (running) {
    if (activeSave && alarm && (!activeSave.alarm || alarm.name === PERIODIC_ALARM)) activeSave.alarm = alarm;
    return;
  }
  try { await synchronize({ automatic: true, alarm }); }
  catch (error) {
    const previous = (await chrome.storage.local.get('status')).status || {};
    await setStatus({ ...previous, message: error.message, error: true });
    await chrome.alarms.create(RETRY_ALARM, { delayInMinutes: 1 });
  }
}

async function queueSync() {
  if (!(await getConfig())?.active) return;
  // 闹钟是持久兜底；service worker 休眠后不能依赖内存中的计时器。
  await chrome.alarms.create(RETRY_ALARM, { delayInMinutes: 1 });
  clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => { void runAutomaticSync(); }, 1000);
}

async function schedulePeriodicAlarm(periodInMinutes, isActive) {
  const alarm = { periodInMinutes };
  if (isActive) {
    const { syncCheckpoint } = await chrome.storage.local.get('syncCheckpoint');
    const now = Date.now();
    const fullCheckedAt = syncCheckpoint?.fullCheckedAt;
    if (Number.isFinite(fullCheckedAt) && fullCheckedAt <= now) {
      const deadline = fullCheckedAt + FULL_CHECK_INTERVAL_MS;
      // 重建闹钟只调整首次触发，不能把原有的完整核对期限往后推。
      if (deadline < now + periodInMinutes * 60_000) alarm.when = Math.max(now, deadline);
    }
  }
  await chrome.alarms.create(PERIODIC_ALARM, alarm);
}

async function initializeAlarms() {
  const config = await getConfig();
  await schedulePeriodicAlarm(normalizePollInterval(config?.pollIntervalMinutes), config?.active);
  await chrome.alarms.create(UPDATE_ALARM, { periodInMinutes: 1440 });
  await Promise.all([runAutomaticSync(), checkUpdate()]);
}

chrome.runtime.onInstalled.addListener(() => {
  void (async () => {
    const config = await getConfig();
    if (config && config.version !== 2) {
      await chrome.storage.local.set({ config: { ...config, version: 2, active: false },
        status: { message: '已升级双向同步，请先预览并确认开启', pendingCount: 0, skippedCount: 0 } });
    }
    await chrome.storage.local.remove('lastDigest');
    await initializeAlarms();
  })();
});
chrome.runtime.onStartup.addListener(() => { void initializeAlarms(); });
chrome.alarms.onAlarm.addListener(alarm => {
  if ([PERIODIC_ALARM, RETRY_ALARM].includes(alarm.name)) void runAutomaticSync(alarm);
  if (alarm.name === UPDATE_ALARM) void checkUpdate();
});
for (const event of [chrome.bookmarks.onCreated, chrome.bookmarks.onChanged, chrome.bookmarks.onMoved,
  chrome.bookmarks.onRemoved, chrome.bookmarks.onChildrenReordered, chrome.bookmarks.onImportEnded]) {
  event.addListener(() => { void queueSync(); });
}
chrome.action.onClicked.addListener(() => { void chrome.runtime.openOptionsPage(); });

async function readConnection(message) {
  const { siteUrl, permission } = normalizeSiteUrl(message.siteUrl);
  if (!/^iori_[a-f0-9]{64}$/.test(message.token)) throw new Error('请填写后台生成的完整授权码');
  if (!(await chrome.permissions.contains({ origins: [permission] }))) throw new Error('请允许扩展访问你的站点');
  return { siteUrl, token: message.token };
}

async function saveConnection(message, connection, old, folderIds, projectRoots, assertCurrent) {
  const sameConnection = old?.token === connection.token && old.siteUrl === connection.siteUrl
    && getBookmarkFolderIds(old).join(',') === folderIds.join(',')
    && JSON.stringify(old.projectRoots) === JSON.stringify(projectRoots);
  const oldPollInterval = normalizePollInterval(old?.pollIntervalMinutes);
  const pollIntervalMinutes = normalizePollInterval(message.pollIntervalMinutes ?? oldPollInterval);
  const isActive = Boolean(sameConnection && old.active && old.version === 2);
  const autoDelete = message.autoDelete === undefined
    ? !sameConnection || old.autoDelete === true : message.autoDelete === true;
  const sourceId = (await chrome.storage.local.get('sourceId')).sourceId || crypto.randomUUID();
  assertCurrent?.();
  await chrome.storage.local.set({ sourceId,
    config: { ...connection, sourceId, folderId: folderIds[0], folderIds, ...(projectRoots ? { projectRoots } : {}), version: 2,
      autoDelete, newBookmarksPrivate: message.newBookmarksPrivate !== false, pollIntervalMinutes,
      active: isActive } });
  assertCurrent?.();
  if (!sameConnection) {
    connectionGeneration += 1;
    await chrome.storage.local.remove(['lastDigest', 'status', 'twoWayState', 'syncCheckpoint']);
  }
  if (sameConnection && ((old.autoDelete === true) !== autoDelete
    || old.newBookmarksPrivate !== (message.newBookmarksPrivate !== false))) {
    await chrome.storage.local.remove('syncCheckpoint');
    await queueSync();
  }
  if (!old || pollIntervalMinutes !== oldPollInterval) {
    await schedulePeriodicAlarm(pollIntervalMinutes, isActive);
  }
  return {};
}

async function handleMessage(message) {
  if (message.action === 'state') {
    const state = await chrome.storage.local.get(['config', 'status', 'updateStatus']);
    return { ...state, folders: listBookmarkFolders(await chrome.bookmarks.getTree()), running };
  }
  if (message.action === 'disconnect') {
    connectionGeneration += 1;
    // 保留不含授权码的初始化记录，防止重试重复创建或把遗留目录传到旧连接。
    await chrome.storage.local.remove(['config', 'lastDigest', 'status', 'twoWayState', 'syncCheckpoint']);
    await refreshBadge();
    return {};
  }
  if (message.action === 'check-update') return checkUpdate();
  if (['categories', 'bootstrap'].includes(message.action)) {
    if (running) throw new Error('同步正在进行，请稍后再试');
    const generation = connectionGeneration;
    const connection = await readConnection(message);
    const readCategories = async categoryIds => {
      const data = await requestSync(connection, { mode: 'categories', version: 2, categoryIds });
      if (data.bootstrapSupported !== true) throw new Error('请先更新站点以支持从站点选择分类');
      return data;
    };
    if (message.action === 'categories') return readCategories();
    const assertCurrent = () => {
      if (generation !== connectionGeneration) throw new Error('连接已断开，初始化已停止');
    };
    assertCurrent();
    if (running) throw new Error('同步正在进行，请稍后再试');
    running = true;
    try {
      const data = await readCategories(message.categoryIds ?? []);
      if (data.bootstrapValidated !== true) throw new Error('请先更新站点以支持同步范围校验');
      assertCurrent();
      const old = await getConfig();
      const { folderIds, projectRoots } = await createBootstrapFolders(connection, message.destinationId, message.categoryIds,
        data.categories, assertCurrent);
      return await saveConnection(message, connection, old, folderIds, projectRoots, assertCurrent);
    } finally { running = false; }
  }
  if (message.action === 'save') {
    if (running) throw new Error('同步正在进行，请稍后再保存');
    running = true;
    activeSave = {};
    try {
      const connection = await readConnection(message);
      const old = await getConfig();
      const roots = await readBookmarkRoots(getBookmarkFolderIds(message));
      const folderIds = independentBookmarkRoots(roots).map(root => root.id);
      const sameFolders = old && getBookmarkFolderIds(old).join(',') === folderIds.join(',');
      if (old?.active && old.token === message.token && !sameFolders) {
        throw new Error('更换同步文件夹需要在后台创建新的连接');
      }
      const { bootstrap } = await chrome.storage.local.get('bootstrap');
      const projectRoots = (sameFolders && old.token === connection.token && old.siteUrl === connection.siteUrl ? old.projectRoots : undefined)
        ?? await getBootstrapProjectRoots(bootstrap, connection, folderIds);
      return await saveConnection(message, connection, old, folderIds, projectRoots);
    } finally {
      const { alarm } = activeSave;
      activeSave = undefined;
      running = false;
      if (alarm) void runAutomaticSync(alarm);
    }
  }
  if (message.action === 'preview') {
    if (running) throw new Error('同步正在进行，请稍后预览');
    const config = await getConfig();
    if (!config) throw new Error('请先保存连接');
    return (await previewTwoWay(config, readSyncSnapshot, requestSync)).preview;
  }
  if (message.action === 'apply') return synchronize({ digest: message.digest, projectDigest: message.projectDigest, confirmedIds: message.confirmedIds, resolutions: message.resolutions });
  throw new Error('操作无效');
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id) return false;
  handleMessage(message).then(data => sendResponse({ ok: true, data }))
    .catch(error => sendResponse({ ok: false, message: error.message }));
  return true;
});
