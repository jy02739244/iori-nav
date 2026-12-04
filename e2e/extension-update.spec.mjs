import { test, expect, chromium } from '@playwright/test';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { EXTENSION_UPDATE_URL, EXTENSION_RELEASES_URL } from '../extension/update-check.js';
import { extensionRelease } from '../test/helpers/extension-release-fixture.mjs';

test('扩展提示新版，原目录更新和重新加载保留连接与同步记录', async ({ request }) => {
  test.setTimeout(60000);
  const published = await request.get('/downloads/iori-nav-extension.json');
  expect(published.ok()).toBe(true);
  expect(published.headers()['cache-control']).toContain('no-store');
  const manifest = JSON.parse(readFileSync('extension/manifest.json', 'utf8'));
  expect(await published.json()).toEqual({ version: manifest.version });

  const upgradedVersion = manifest.version.split('.').map((value, index, parts) => index === parts.length - 1 ? Number(value) + 1 : value).join('.');
  let responseVersion = upgradedVersion;
  let responseStatus = 200;
  let isResponseStalled = false;
  const server = createServer((req, res) => {
    if (req.url !== '/github-release') {
      res.writeHead(404).end();
      return;
    }
    expect(req.headers.authorization).toBeUndefined();
    expect(req.headers.cookie).toBeUndefined();
    if (isResponseStalled) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.write('{"version":');
      return;
    }
    res.writeHead(responseStatus, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(extensionRelease(responseVersion)));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const siteUrl = `http://127.0.0.1:${server.address().port}`;
  const temporary = mkdtempSync(path.join(tmpdir(), 'iori-extension-update-e2e-'));
  const extensionPath = path.join(temporary, 'extension');
  cpSync(path.resolve('extension'), extensionPath, { recursive: true });
  // 临时副本用本地服务器模拟 GitHub API，覆盖真实网络超时且不依赖公网。
  const checkPath = path.join(extensionPath, 'update-check.js');
  const checkUrl = `${siteUrl}/github-release`;
  writeFileSync(checkPath, readFileSync(checkPath, 'utf8').replace(EXTENSION_UPDATE_URL, checkUrl));
  manifest.host_permissions = ['http://127.0.0.1/*'];
  const manifestPath = path.join(extensionPath, 'manifest.json');
  writeFileSync(manifestPath, JSON.stringify(manifest));
  let context;
  try {
    context = await chromium.launchPersistentContext(path.join(temporary, 'profile'), {
      channel: 'chromium', headless: true,
      args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`],
    });
    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
    const extensionId = new URL(worker.url()).hostname;
    const unpaired = await context.newPage();
    await unpaired.goto(`chrome-extension://${extensionId}/options.html`);
    const footer = unpaired.locator('main > section').last();
    await expect(footer.locator('h2')).toHaveText('扩展更新');
    await expect(footer.locator('a')).toHaveText('GitHub 发布页');
    await expect(footer.locator('a')).toHaveAttribute('href', EXTENSION_RELEASES_URL);
    await expect(footer.locator('p, ol, button')).toHaveCount(0);
    await expect.poll(() => worker.evaluate(() => chrome.action.getBadgeText({}))).toBe('UP');
    await unpaired.close();
    const original = await worker.evaluate(async siteUrl => {
      const [tree] = await chrome.bookmarks.getTree();
      const folder = await chrome.bookmarks.create({ parentId: tree.children[0].id, title: '更新保留连接' });
      const state = {
        sourceId: 'existing-browser-source',
        config: { siteUrl, token: 'iori_' + 'a'.repeat(64), sourceId: 'existing-browser-source', folderId: folder.id,
          version: 2, active: false, autoDelete: false, newBookmarksPrivate: true },
        twoWayState: { links: { folders: { [folder.id]: '12' }, bookmarks: {} }, chrome: { folders: [{ id: folder.id }] } },
      };
      await chrome.storage.local.set(state);
      return state;
    }, 'http://127.0.0.1:8788');
    let options = await context.newPage();
    const checkUpdate = async () => {
      const response = await options.evaluate(() => chrome.runtime.sendMessage({ action: 'check-update' }));
      expect(response.ok).toBe(true);
      return response.data;
    };
    await options.goto(`chrome-extension://${extensionId}/options.html`);
    expect(await options.evaluate(() => chrome.runtime.getManifest().version)).toBe(manifest.version);
    expect(await checkUpdate()).toMatchObject({ available: true, sourceUrl: checkUrl,
      downloadUrl: `${EXTENSION_RELEASES_URL}/download/extension-v${upgradedVersion}/iori-nav-chrome.zip` });
    expect(await worker.evaluate(() => chrome.action.getBadgeText({}))).toBe('UP');
    await options.screenshot({ path: 'test-results/extension-update.png', fullPage: true });
    await options.setViewportSize({ width: 390, height: 844 });
    expect(await options.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

    responseStatus = 503;
    expect(await checkUpdate()).toMatchObject({ available: true, error: '无法检查扩展更新（HTTP 503）' });
    expect(await worker.evaluate(() => chrome.action.getBadgeText({}))).toBe('UP');
    responseStatus = 200;
    isResponseStalled = true;
    expect((await checkUpdate()).error).toContain('检查更新超时（10 秒）');
    isResponseStalled = false;

    await options.clock.install();
    await options.evaluate(() => {
      window.originalSendMessage = chrome.runtime.sendMessage.bind(chrome.runtime);
      chrome.runtime.sendMessage = message => message.action === 'state' ? new Promise(() => {}) : window.originalSendMessage(message);
    });
    await options.click('#refreshFolders');
    await expect(options.locator('#refreshFolders')).toBeDisabled();
    await options.clock.fastForward(15000);
    await expect(options.locator('#status')).toContainText('扩展后台响应超时（15 秒）');
    await expect(options.locator('#refreshFolders')).toBeEnabled();
    await options.evaluate(() => { chrome.runtime.sendMessage = window.originalSendMessage; });

    responseVersion = '0.9.0';
    expect((await checkUpdate()).available).toBe(false);
    responseStatus = 404;
    expect((await checkUpdate()).version).toBeNull();
    responseStatus = 200;

    const manager = await context.newPage();
    await manager.goto('chrome://extensions');
    const developerMode = manager.locator('#devMode');
    if (!(await developerMode.evaluate(toggle => toggle.checked))) await developerMode.click();
    const item = manager.locator(`extensions-item[id="${extensionId}"]`);
    await item.locator('#enableToggle').click();
    await expect.poll(() => item.locator('#enableToggle').evaluate(toggle => toggle.checked)).toBe(false);
    // 按更新说明暂时关闭扩展，在原路径覆盖文件，再用浏览器管理页重新加载。
    manifest.version = upgradedVersion;
    writeFileSync(manifestPath, JSON.stringify(manifest));
    responseVersion = manifest.version;
    await item.locator('#enableToggle').click();
    await expect.poll(() => item.locator('#enableToggle').evaluate(toggle => toggle.checked)).toBe(true);
    await item.locator('#dev-reload-button').click();
    await expect(item).toContainText(manifest.version);
    options = await context.newPage();
    await options.goto(`chrome-extension://${extensionId}/options.html`);
    expect(await options.evaluate(() => chrome.runtime.id)).toBe(extensionId);
    expect(await options.evaluate(() => chrome.storage.local.get(['config', 'sourceId', 'twoWayState']))).toEqual(original);
    expect(await options.evaluate(() => chrome.runtime.getManifest().version)).toBe(manifest.version);
    expect((await checkUpdate()).available).toBe(false);
    await expect(options.locator('#folder')).toHaveValues([original.config.folderId]);
    await expect(options.locator('#token')).toHaveValue(original.config.token);
    expect(await options.evaluate(() => chrome.action.getBadgeText({}))).toBe('');
  } finally {
    await context?.close();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    rmSync(temporary, { recursive: true, force: true });
  }
});
