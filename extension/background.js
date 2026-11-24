import { flattenBookmarkFolder, listBookmarkFolders, normalizeSiteUrl } from './bookmark-tree.js';
import { previewTwoWay, applyTwoWay } from './sync-engine.js';

let running = false;
let connectionGeneration = 0;
let debounceTimer;
const PERIODIC_ALARM = 'iori-sync-periodic';
const RETRY_ALARM = 'iori-sync-retry';

async function getConfig() {
  return (await chrome.storage.local.get('config')).config;
}

async function setStatus(status) {
  await chrome.storage.local.set({ status });
  const count = (status.pendingCount || 0) + (status.conflictCount || 0);
  await chrome.action.setBadgeText({ text: status.error ? '!' : count ? String(Math.min(count, 99)) : '' });
  await chrome.action.setBadgeBackgroundColor({ color: status.error ? '#b91c1c' : '#2563eb' });
}

async function readSnapshot(config) {
  let roots;
  try { roots = await chrome.bookmarks.getSubTree(config.folderId); }
  catch { throw new Error('所选文件夹已删除或无法读取，已停止同步；项目书签会保留'); }
  if (!roots[0]) throw new Error('所选文件夹不存在，项目书签会保留');
  if (roots[0].unmodifiable) throw new Error('所选 Chrome 文件夹受浏览器管理，无法进行双向同步');
  return flattenBookmarkFolder(roots[0], config.sourceId);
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

async function synchronize(options = {}) {
  if (running) throw new Error('同步正在进行，请稍后再试');
  running = true;
  const generation = connectionGeneration;
  try {
    const config = await getConfig();
    if (!config || (options.automatic && (!config.active || config.version !== 2))) return;
    const isCurrent = async () => {
      const current = await getConfig();
      return generation === connectionGeneration && current?.token === config.token
        && current.siteUrl === config.siteUrl && current.folderId === config.folderId
        && current.autoDelete === config.autoDelete && current.newBookmarksPrivate === config.newBookmarksPrivate;
    };
    const result = await applyTwoWay(config, readSnapshot, requestSync, isCurrent, options);
    if (!(await isCurrent())) throw new Error('连接已断开，同步已停止');
    await chrome.storage.local.set({ config: { ...config, version: 2, active: true } });
    await setStatus(result.status);
    return result;
  } finally { running = false; }
}

async function runAutomaticSync() {
  if (running) return;
  try { await synchronize({ automatic: true }); }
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

async function initializeAlarms() {
  await chrome.alarms.create(PERIODIC_ALARM, { periodInMinutes: 1 });
  await runAutomaticSync();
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
  if ([PERIODIC_ALARM, RETRY_ALARM].includes(alarm.name)) void runAutomaticSync();
});
for (const event of [chrome.bookmarks.onCreated, chrome.bookmarks.onChanged, chrome.bookmarks.onMoved,
  chrome.bookmarks.onRemoved, chrome.bookmarks.onChildrenReordered, chrome.bookmarks.onImportEnded]) {
  event.addListener(() => { void queueSync(); });
}
chrome.action.onClicked.addListener(() => { void chrome.runtime.openOptionsPage(); });

async function handleMessage(message) {
  if (message.action === 'state') {
    const state = await chrome.storage.local.get(['config', 'status']);
    return { ...state, folders: listBookmarkFolders(await chrome.bookmarks.getTree()), running };
  }
  if (message.action === 'disconnect') {
    connectionGeneration += 1;
    await chrome.storage.local.remove(['config', 'lastDigest', 'status', 'twoWayState']);
    await chrome.action.setBadgeText({ text: '' });
    return {};
  }
  if (message.action === 'save') {
    if (running) throw new Error('同步正在进行，请稍后再保存');
    const { siteUrl, permission } = normalizeSiteUrl(message.siteUrl);
    if (!/^iori_[a-f0-9]{64}$/.test(message.token)) throw new Error('请填写后台生成的完整授权码');
    if (!(await chrome.permissions.contains({ origins: [permission] }))) throw new Error('请允许扩展访问你的站点');
    const old = await getConfig();
    if (old?.active && old.token === message.token && old.folderId !== message.folderId) {
      throw new Error('更换同步文件夹需要在后台创建新的连接');
    }
    const roots = await chrome.bookmarks.getSubTree(message.folderId);
    if (!roots[0] || roots[0].url !== undefined) throw new Error('请选择一个有效的书签文件夹');
    if (roots[0].unmodifiable) throw new Error('受浏览器管理的文件夹不能参与双向同步');
    const sameConnection = old?.token === message.token && old.siteUrl === siteUrl && old.folderId === message.folderId;
    const sourceId = (await chrome.storage.local.get('sourceId')).sourceId || crypto.randomUUID();
    await chrome.storage.local.set({ sourceId,
      config: { siteUrl, token: message.token, sourceId, folderId: message.folderId, version: 2,
        autoDelete: message.autoDelete === true, newBookmarksPrivate: message.newBookmarksPrivate !== false,
        active: Boolean(sameConnection && old.active && old.version === 2) } });
    if (!sameConnection) await chrome.storage.local.remove(['lastDigest', 'status', 'twoWayState']);
    if (sameConnection && (old.autoDelete !== (message.autoDelete === true)
      || old.newBookmarksPrivate !== (message.newBookmarksPrivate !== false))) await queueSync();
    return {};
  }
  if (message.action === 'preview') {
    if (running) throw new Error('同步正在进行，请稍后预览');
    const config = await getConfig();
    if (!config) throw new Error('请先保存连接');
    return (await previewTwoWay(config, readSnapshot, requestSync)).preview;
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
