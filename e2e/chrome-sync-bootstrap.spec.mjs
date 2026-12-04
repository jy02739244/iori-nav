import { test, expect, chromium } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

test.use({ trace: 'off' });

test('新浏览器从站点多选或全选分类，下载到书签栏并保留原有内容', async ({ page, baseURL }) => {
  test.skip(!process.env.E2E_ADMIN_USER || !process.env.E2E_ADMIN_PASS, '缺少独立测试后台凭据');
  test.setTimeout(90000);
  const runId = randomUUID();
  const prefix = `新浏览器测试 ${runId}`;
  const urlPrefix = `https://bootstrap.example/${runId}/`;
  await page.goto('/admin/login');
  await page.fill('#username', process.env.E2E_ADMIN_USER);
  await page.fill('#password', process.env.E2E_ADMIN_PASS);
  await page.click('button[type="submit"]');
  await expect(page).toHaveURL(/\/admin$/);
  await page.waitForLoadState('domcontentloaded');
  const categories = await page.evaluate(async ({ prefix, urlPrefix }) => {
    const post = async (url, body) => {
      const response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      if (!response.ok) throw new Error(await response.text());
    };
    const ids = [];
    for (const [name, slug] of [['工作', 'work'], ['生活', 'life'], ['不选', 'outside']]) {
      await post('/api/categories/create', { catelog: `${prefix} ${name}`, is_private: 0 });
      const rows = (await (await fetch('/api/categories?pageSize=10000')).json()).data;
      const id = rows.find(row => row.catelog === `${prefix} ${name}`).id;
      ids.push(String(id));
      await post('/api/config', { name: `${prefix} ${name}书签`, url: urlPrefix + slug, catelogId: id, is_private: 0 });
    }
    await post('/api/categories/create', { catelog: '子分类', parent_id: Number(ids[0]), is_private: 0 });
    const child = (await (await fetch('/api/categories?pageSize=10000')).json()).data.find(row => row.catelog === '子分类' && String(row.parent_id) === ids[0]);
    await post('/api/config', { name: '子分类书签', url: urlPrefix + 'child', catelogId: child.id, is_private: 0 });
    return ids;
  }, { prefix, urlPrefix });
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
  const temporary = mkdtempSync(path.join(tmpdir(), 'iori-sync-bootstrap-e2e-'));
  const extensionPath = path.join(temporary, 'extension');
  cpSync(path.resolve('extension'), extensionPath, { recursive: true });
  const manifestPath = path.join(extensionPath, 'manifest.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const site = new URL(baseURL);
  manifest.host_permissions.push(`${site.protocol}//${site.hostname}/*`);
  writeFileSync(manifestPath, JSON.stringify(manifest));
  let context;
  try {
    context = await chromium.launchPersistentContext(path.join(temporary, 'profile'), {
      channel: 'chromium', headless: true,
      args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`],
    });
    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
    const extensionId = new URL(worker.url()).hostname;
    const nodes = await worker.evaluate(async localUrl => {
      const [tree] = await chrome.bookmarks.getTree();
      const bar = tree.children[0];
      const outside = await chrome.bookmarks.create({ parentId: bar.id, title: '原有书签', url: localUrl });
      return { bar: bar.id, outside: outside.id };
    }, urlPrefix + 'local');
    const options = await context.newPage();
    await options.goto(`chrome-extension://${extensionId}/options.html`);
    await options.fill('#siteUrl', baseURL);
    await options.fill('#token', token);
    await options.click('#loadCategories');
    await expect(options.locator('#bootstrap')).toBeVisible();
    await expect(options.locator('#projectCategories')).toContainText(`${prefix} 工作`);
    await options.selectOption('#destination', nodes.bar);
    await options.click('#selectAllCategories');
    expect(await options.locator('#projectCategories').evaluate(select => select.selectedOptions.length)).toBeGreaterThanOrEqual(3);
    await options.selectOption('#projectCategories', categories.slice(0, 2));
    await options.setViewportSize({ width: 390, height: 844 });
    expect(await options.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await options.screenshot({ path: 'test-results/chrome-sync-bootstrap.png', fullPage: true });
    await options.click('#bootstrapBtn');
    await expect(options.locator('#status')).toContainText('分类文件夹已创建');
    const saved = await worker.evaluate(async () => (await chrome.storage.local.get('config')).config);
    expect(saved.active).toBe(false);
    expect(Object.values(saved.projectRoots).sort()).toEqual(categories.slice(0, 2).sort());
    expect(saved.folderIds).toHaveLength(2);
    expect(saved.folderIds).not.toContain(nodes.bar);
    await options.click('#previewBtn');
    await expect(options.locator('#changes')).toContainText('子分类书签');
    await expect(options.locator('#changes')).not.toContainText('不选书签');
    await options.click('#applyBtn');
    await expect(options.locator('#status')).toContainText('同步完成');
    const urls = await worker.evaluate(async () => {
      const collect = node => node.url ? [node.url] : (node.children || []).flatMap(collect);
      return (await chrome.bookmarks.getTree()).flatMap(collect).sort();
    });
    expect(urls).toEqual(['child', 'life', 'local', 'work'].map(slug => urlPrefix + slug));
    await options.reload();
    await expect(options.locator('#folder')).toHaveValues(saved.folderIds);
    await options.click('button[type="submit"]');
    await expect(options.locator('#status')).toContainText('连接已保存');
    expect((await worker.evaluate(async () => (await chrome.storage.local.get('config')).config)).projectRoots).toEqual(saved.projectRoots);
    await options.click('#loadCategories');
    await expect(options.locator('#status')).toContainText('已绑定同步范围');
    await options.click('#disconnect');
    await expect(options.locator('#status')).toContainText('已断开本机连接');
    await options.fill('#token', token);
    await options.selectOption('#folder', saved.folderIds);
    await options.click('button[type="submit"]');
    await expect(options.locator('#status')).toContainText('连接已保存');
    await options.click('#previewBtn');
    await expect(options.locator('#summary')).toContainText('将新增 0 项、更新 0 项');
    await options.click('#applyBtn');
    await expect(options.locator('#status')).toContainText('同步完成');
    expect((await worker.evaluate(async id => chrome.bookmarks.getChildren(id), nodes.bar)).length).toBe(3);
  } finally {
    await context?.close();
    rmSync(temporary, { recursive: true, force: true });
    expect(await page.evaluate(async id => (await fetch(`/api/sync/connections?id=${id}`, { method: 'DELETE' })).ok, clientId)).toBe(true);
  }
});
