import { normalizeSiteUrl } from './bookmark-tree.js';

const $ = id => document.getElementById(id);
let currentPreview = null;
let isActive = false;
let hasUnsavedChanges = false;

async function send(action, values = {}) {
  const result = await chrome.runtime.sendMessage({ action, ...values });
  if (!result?.ok) throw new Error(result?.message || '扩展后台无法连接，请重新打开设置');
  return result.data;
}

function status(message, isError = false) {
  $('status').textContent = message;
  $('status').classList.toggle('error', isError);
}

function invalidatePreview() {
  currentPreview = null;
  $('preview').hidden = true;
}

async function loadState(selectedFolder) {
  const state = await send('state');
  const config = state.config;
  isActive = Boolean(config?.active);
  $('deleteMode').value = config?.autoDelete === true ? 'automatic' : 'confirm';
  $('newBookmarkVisibility').value = config?.newBookmarksPrivate === false ? 'public' : 'private';
  if (config) {
    $('siteUrl').value = config.siteUrl;
    $('token').value = config.token;
  }
  const selection = selectedFolder || config?.folderId || $('folder').value;
  $('folder').replaceChildren();
  for (const folder of state.folders) {
    const option = document.createElement('option');
    option.value = folder.id;
    option.textContent = folder.path;
    option.disabled = Boolean(folder.unmodifiable);
    $('folder').appendChild(option);
  }
  if (selection) $('folder').value = selection;
  if (config?.active && !state.folders.some(folder => folder.id === config.folderId)) {
    const missing = document.createElement('option');
    missing.value = config.folderId;
    missing.textContent = '原同步文件夹已删除，请创建新的连接';
    $('folder').appendChild(missing);
    $('folder').value = config.folderId;
  }
  $('applyBtn').textContent = isActive ? config.autoDelete ? '同步双方修改与删除' : '同步双方修改 / 确认所选删除' : '确认合并并开启双向同步';
  if (state.status) {
    const time = state.status.lastSync ? `；上次同步 ${new Date(state.status.lastSync).toLocaleString()}` : '';
    status(`${state.status.message}${time}；${config?.autoDelete ? '待处理删除' : '待确认删除'} ${state.status.pendingCount || 0}，冲突 ${state.status.conflictCount || 0}，跳过 ${state.status.skippedCount || 0}`, state.status.error);
  }
  return state;
}

function renderPreview(preview) {
  currentPreview = preview;
  $('preview').hidden = false;
  $('summary').textContent = `将新增 ${preview.added} 项、更新 ${preview.updated} 项，跳过 ${preview.skipped.length} 个书签。新同步内容设为${preview.newBookmarksPrivate === false ? '公开（私密分类内仍为私密）' : '私密'}。`;
  $('changes').replaceChildren();
  for (const item of preview.details) {
    const li = document.createElement('li');
    li.textContent = `同步到 ${item.direction === 'chrome' ? 'Chrome' : '项目'} · ${item.action === 'add' ? '新增' : item.action === 'merge' ? '合并' : '更新'}${item.kind === 'folder' ? '文件夹' : '书签'}：${item.name}${item.url ? ` — ${item.url}` : ''}`;
    $('changes').appendChild(li);
  }
  $('skippedWrap').hidden = preview.skipped.length === 0;
  $('skippedSummary').textContent = `查看 ${preview.skipped.length} 个跳过原因`;
  $('skipped').replaceChildren();
  for (const item of preview.skipped) {
    const li = document.createElement('li');
    li.textContent = `${item.name}：${item.reason}`;
    $('skipped').appendChild(li);
  }
  $('conflictsWrap').hidden = preview.conflicts.length === 0;
  $('conflicts').replaceChildren();
  for (const item of preview.conflicts) {
    const label = document.createElement('label');
    label.append(document.createTextNode(`${item.name} · ${item.label}`));
    const select = document.createElement('select');
    select.dataset.conflictId = item.id;
    for (const [value, text] of [['', '暂不处理'], ['chrome', `保留 Chrome：${item.chromeDisplay ?? item.chromeValue}`], ['project', `保留项目：${item.projectDisplay ?? item.projectValue}`]]) {
      const option = document.createElement('option');
      option.value = value;
      option.textContent = text;
      select.appendChild(option);
    }
    label.appendChild(select);
    $('conflicts').appendChild(label);
  }
  $('deletionsWrap').hidden = preview.pendingDeletions.length === 0;
  $('deletionsTitle').textContent = preview.autoDelete ? '自动删除待处理' : '待确认删除';
  $('deletionsHint').textContent = preview.autoDelete
    ? '以下内容会自动同步删除，无需逐项确认；仍有未同步内容的文件夹会保留。'
    : '一边删除或移出范围后，另一边默认保留。勾选后才会删除；仍有内容的文件夹会保留。';
  $('deletions').replaceChildren();
  for (const item of preview.pendingDeletions) {
    const label = document.createElement('label');
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.value = item.id;
    checkbox.checked = Boolean(preview.autoDelete);
    checkbox.disabled = Boolean(preview.autoDelete);
    label.append(checkbox, document.createTextNode(`从 ${item.direction === 'chrome' ? 'Chrome' : '项目'} 删除${item.kind === 'folder' ? '文件夹' : '书签'}：${item.name}`));
    $('deletions').appendChild(label);
  }
}

async function withButton(button, work) {
  button.disabled = true;
  try { await work(); } catch (error) { status(error.message, true); }
  finally { button.disabled = false; }
}

$('connectionForm').addEventListener('submit', async event => {
  event.preventDefault();
  const button = event.submitter;
  await withButton(button, async () => {
    const { permission } = normalizeSiteUrl($('siteUrl').value);
    const allowed = await chrome.permissions.request({ origins: [permission] });
    if (!allowed) throw new Error('访问站点的权限未授予');
    await send('save', { siteUrl: $('siteUrl').value, token: $('token').value.trim(), folderId: $('folder').value,
      autoDelete: $('deleteMode').value === 'automatic', newBookmarksPrivate: $('newBookmarkVisibility').value !== 'public' });
    hasUnsavedChanges = false;
    invalidatePreview();
    await loadState();
    status(isActive ? `连接已保存，删除同步方式：${$('deleteMode').selectedOptions[0].textContent}；新同步书签：${$('newBookmarkVisibility').selectedOptions[0].textContent}。`
      : '连接已保存，请先预览合并。首次确认后才会开启双向同步。');
  });
});

$('refreshFolders').addEventListener('click', () => withButton($('refreshFolders'), async () => {
  const selected = $('folder').value;
  await loadState(selected);
  invalidatePreview();
}));
$('disconnect').addEventListener('click', () => withButton($('disconnect'), async () => {
  await send('disconnect');
  $('token').value = '';
  $('deleteMode').value = 'confirm';
  $('newBookmarkVisibility').value = 'private';
  isActive = false;
  invalidatePreview();
  status('已断开本机连接，项目书签仍保留。要使授权码失效，请在项目后台撤销连接。');
}));
$('previewBtn').addEventListener('click', () => withButton($('previewBtn'), async () => {
  if (hasUnsavedChanges) throw new Error('连接或文件夹已更改，请先保存连接');
  status('正在读取书签并预览…');
  renderPreview(await send('preview'));
  status(currentPreview.autoDelete ? '请检查合并内容。自动删除已开启，删除也会同步到另一边。' : '请检查合并内容，删除项默认不勾选。');
}));
$('applyBtn').addEventListener('click', () => withButton($('applyBtn'), async () => {
  if (!currentPreview) return;
  const confirmedIds = currentPreview.autoDelete ? [] : [...$('deletions').querySelectorAll('input:checked')].map(input => input.value);
  if (confirmedIds.length && !confirm(`确认按列表标明的方向删除所选的 ${confirmedIds.length} 项？仍有内容的文件夹会保留。`)) return;
  const resolutions = Object.fromEntries([...$('conflicts').querySelectorAll('select')]
    .filter(select => select.value).map(select => [select.dataset.conflictId, select.value]));
  status('正在同步，请保持设置页打开…');
  const result = await send('apply', { digest: currentPreview.chromeDigest, projectDigest: currentPreview.projectDigest, confirmedIds, resolutions });
  renderPreview(result.preview);
  await loadState();
}));
for (const input of [$('siteUrl'), $('token'), $('folder'), $('deleteMode'), $('newBookmarkVisibility')]) input.addEventListener('input', () => {
  hasUnsavedChanges = true;
  invalidatePreview();
});
loadState().catch(error => status(error.message, true));
