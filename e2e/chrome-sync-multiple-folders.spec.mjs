import { test, expect, chromium } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

test.use({ trace: 'off' });

test('Chrome 多选去重、双向同步和跨根移动，缺失任一根目录时保护项目内容', async ({ page, baseURL }) => {
  test.skip(!process.env.E2E_ADMIN_USER || !process.env.E2E_ADMIN_PASS, '缺少独立测试后台凭据');
  test.setTimeout(90000);
  const runId = randomUUID();
  const prefix = `多文件夹测试 ${runId}`;
  const urlPrefix = `https://native-multi.example/${runId}/`;
  await page.goto('/admin/login');
  await page.fill('#username', process.env.E2E_ADMIN_USER);
  await page.fill('#password', process.env.E2E_ADMIN_PASS);
  await page.click('button[type="submit"]');
  await expect(page).toHaveURL(/\/admin$/);
  await page.waitForLoadState('domcontentloaded');
  await page.click('#settingsBtn');
  await page.click('[data-tab="sync-settings"]');
  await page.fill('#syncConnectionName', prefix);
  const [created] = await Promise.all([
    page.waitForResponse(response => response.url().endsWith('/api/sync/connections') && response.request().method() === 'POST'),
    page.click('#syncCreateBtn'),
  ]);
  const { data: { id: clientId } } = await created.json();
  await expect(page.locator('#syncPairing')).toBeVisible();
  const token = await page.inputValue('#syncToken');
  const temporary = mkdtempSync(path.join(tmpdir(), 'iori-sync-multiple-e2e-'));
  const extensionPath = path.join(temporary, 'extension');
  cpSync(path.resolve('extension'), extensionPath, { recursive: true });
  const manifestPath = path.join(extensionPath, 'manifest.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const site = new URL(baseURL);
  manifest.host_permissions.push(`${site.protocol}//${site.hostname}/*`);
  writeFileSync(manifestPath, JSON.stringify(manifest));
  let context;
  const sites = () => page.evaluate(async ({ runId, urlPrefix }) => {
    const response = await fetch(`/api/config?keyword=${runId}`);
    if (!response.ok) throw new Error(await response.text());
    return (await response.json()).data.filter(site => site.url.startsWith(urlPrefix));
  }, { runId, urlPrefix });
  try {
    context = await chromium.launchPersistentContext(path.join(temporary, 'profile'), {
      channel: 'chromium', headless: true,
      args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`],
    });
    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
    const extensionId = new URL(worker.url()).hostname;
    const nodes = await worker.evaluate(async ({ prefix, urlPrefix }) => {
      const [tree] = await chrome.bookmarks.getTree();
      const a = await chrome.bookmarks.create({ parentId: tree.children[0].id, title: `${prefix} 工作` });
      const b = await chrome.bookmarks.create({ parentId: tree.children[1].id, title: `${prefix} 生活` });
      const child = await chrome.bookmarks.create({ parentId: a.id, title: '工作子文件夹' });
      const work = await chrome.bookmarks.create({ parentId: a.id, title: '工作书签', url: urlPrefix + 'work' });
      const life = await chrome.bookmarks.create({ parentId: b.id, title: '生活书签', url: urlPrefix + 'life' });
      const outside = await chrome.bookmarks.create({ parentId: tree.children[0].id, title: '范围外', url: urlPrefix + 'outside' });
      return { a, b, child, work, life, outside };
    }, { prefix, urlPrefix });
    const options = await context.newPage();
    await options.goto(`chrome-extension://${extensionId}/options.html`);
    await options.fill('#siteUrl', baseURL);
    await options.fill('#token', token);
    await options.selectOption('#folder', [nodes.a.id, nodes.child.id, nodes.b.id]);
    await options.click('#refreshFolders');
    await expect(options.locator('#folder')).toHaveValues([nodes.a.id, nodes.child.id, nodes.b.id]);
    await options.click('button[type="submit"]');
    await expect(options.locator('#status')).toContainText('连接已保存');
    await expect(options.locator('#folder')).toHaveValues([nodes.a.id, nodes.b.id]);
    expect((await worker.evaluate(async () => (await chrome.storage.local.get('config')).config)).folderIds).toEqual([nodes.a.id, nodes.b.id].sort());
    await options.click('#previewBtn');
    await expect(options.locator('#changes')).toContainText(`${prefix} 工作`);
    await expect(options.locator('#changes')).toContainText(`${prefix} 生活`);
    await options.screenshot({ path: 'test-results/chrome-sync-multiple-folders.png', fullPage: true });
    await options.setViewportSize({ width: 390, height: 844 });
    expect(await options.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await options.setViewportSize({ width: 1280, height: 900 });
    await options.click('#applyBtn');
    await expect(options.locator('#status')).toContainText('同步完成');
    const imported = await sites();
    expect(imported.map(site => site.url).sort()).toEqual([nodes.life.url, nodes.work.url]);
    const lifeCategoryId = imported.find(site => site.url === nodes.life.url).catelog_id;
    const downloadUrl = urlPrefix + 'download';
    await page.evaluate(async ({ categoryId, url }) => {
      const response = await fetch('/api/config', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: '项目新增生活', url, catelogId: categoryId, is_private: 1 }),
      });
      if (!response.ok) throw new Error('无法新增测试书签');
    }, { categoryId: lifeCategoryId, url: downloadUrl });
    await options.click('#previewBtn');
    await expect(options.locator('#changes')).toContainText('项目新增生活');
    await options.click('#applyBtn');
    await expect(options.locator('#status')).toContainText('同步完成');
    const downloaded = await worker.evaluate(async id => chrome.bookmarks.getChildren(id), nodes.b.id);
    expect(downloaded).toContainEqual(expect.objectContaining({ title: '项目新增生活', url: downloadUrl }));
    await worker.evaluate(async ({ id, parentId }) => chrome.bookmarks.move(id, { parentId }), { id: nodes.work.id, parentId: nodes.b.id });
    await expect.poll(async () => (await sites()).find(site => site.url === nodes.work.url)?.catelog_id).toBe(lifeCategoryId);
    await expect.poll(async () => (await options.evaluate(async () => chrome.runtime.sendMessage({ action: 'state' }))).data.running).toBe(false);
    await options.reload();
    await expect(options.locator('#folder')).toHaveValues([nodes.a.id, nodes.b.id]);
    await options.selectOption('#folder', nodes.a.id);
    await options.click('button[type="submit"]');
    await expect(options.locator('#status')).toContainText('创建新的连接');
    expect((await worker.evaluate(async () => (await chrome.storage.local.get('config')).config)).folderIds).toEqual([nodes.a.id, nodes.b.id].sort());
    await worker.evaluate(async id => chrome.bookmarks.removeTree(id), nodes.b.id);
    await expect.poll(async () => (await worker.evaluate(async () => chrome.storage.local.get('status'))).status?.message).toContain('已删除或无法读取');
    expect((await sites()).map(site => site.url).sort()).toEqual([downloadUrl, nodes.life.url, nodes.work.url]);
    expect((await worker.evaluate(async id => chrome.bookmarks.get(id), nodes.outside.id))[0].title).toBe('范围外');
  } finally {
    await context?.close();
    rmSync(temporary, { recursive: true, force: true });
    expect(await page.evaluate(async id => (await fetch(`/api/sync/connections?id=${id}`, { method: 'DELETE' })).ok, clientId)).toBe(true);
  }
});
