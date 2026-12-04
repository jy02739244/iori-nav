import { test, expect, chromium } from '@playwright/test';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const USER = process.env.E2E_ADMIN_USER;
const PASS = process.env.E2E_ADMIN_PASS;
test.use({ trace: 'off' });

test('原生 Chrome 多项跨级移动后整理最终顺序，未修改项保持项目位置', async () => {
  const temporary = mkdtempSync(path.join(tmpdir(), 'iori-sync-order-e2e-'));
  const extensionPath = path.resolve('extension');
  let context;
  try {
    context = await chromium.launchPersistentContext(path.join(temporary, 'profile'), {
      channel: 'chromium', headless: true,
      args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`],
    });
    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
    const extensionId = new URL(worker.url()).hostname;
    const options = await context.newPage();
    await options.goto(`chrome-extension://${extensionId}/options.html`);
    const result = await options.evaluate(async () => {
      const { flattenBookmarkFolder, snapshotDigest } = await import('./bookmark-tree.js');
      const { buildSyncMerge, buildSyncBaseline } = await import('./sync-merge.js');
      const { applyChromeChanges } = await import('./sync-chrome.js');
      const [tree] = await chrome.bookmarks.getTree();
      const root = await chrome.bookmarks.create({ parentId: tree.children[0].id, title: '原生排序回归' });
      try {
        const a = await chrome.bookmarks.create({ parentId: root.id, title: 'A' });
        const f = await chrome.bookmarks.create({ parentId: root.id, title: 'F' });
        const z = await chrome.bookmarks.create({ parentId: root.id, title: 'Z', url: 'https://native-order.example/z' });
        const x = await chrome.bookmarks.create({ parentId: a.id, title: 'X', url: 'https://native-order.example/x' });
        const y = await chrome.bookmarks.create({ parentId: a.id, title: 'Y', url: 'https://native-order.example/y' });
        const config = { folderId: root.id, sourceId: 'native-order-test' };
        const start = flattenBookmarkFolder((await chrome.bookmarks.getSubTree(root.id))[0], config.sourceId);
        const links = { folders: {}, bookmarks: {} };
        for (const kind of ['folders', 'bookmarks']) {
          for (const item of start[kind]) links[kind][item.id] = `project-${item.id}`;
        }
        const project = { rootId: links.folders[root.id], bindings: { folders: [], bookmarks: [] } };
        for (const kind of ['folders', 'bookmarks']) {
          project[kind] = start[kind].map(item => ({ ...item, id: links[kind][item.id],
            parentId: item.parentId === null ? null : links.folders[item.parentId] }));
        }
        const previous = buildSyncBaseline(start, project, links);
        const target = structuredClone(project);
        Object.assign(target.folders.find(item => item.id === links.folders[f.id]), { parentId: links.folders[a.id], index: 2 });
        Object.assign(target.bookmarks.find(item => item.id === links.bookmarks[z.id]), { parentId: links.folders[a.id], index: 0 });
        Object.assign(target.bookmarks.find(item => item.id === links.bookmarks[x.id]), { parentId: links.folders[f.id], index: 0 });
        const plan = { ...buildSyncMerge(start, target, previous), chromeDigest: await snapshotDigest(start) };
        await applyChromeChanges(config, plan, [], async () => {}, async () => true);
        const snapshot = flattenBookmarkFolder((await chrome.bookmarks.getSubTree(root.id))[0], config.sourceId);
        const next = buildSyncMerge(snapshot, target, buildSyncBaseline(snapshot, target, links));
        const result = { root: (await chrome.bookmarks.getChildren(root.id)).map(item => item.title),
          a: (await chrome.bookmarks.getChildren(a.id)).map(item => item.title),
          f: (await chrome.bookmarks.getChildren(f.id)).map(item => item.title),
          unchangedIndex: (await chrome.bookmarks.get(y.id))[0].index, actions: next.actions.length };
        const withNew = structuredClone(target);
        withNew.folders.find(item => item.id === links.folders[f.id]).index = 1;
        withNew.bookmarks.find(item => item.id === links.bookmarks[y.id]).index = 3;
        withNew.bookmarks.push({ id: 'project-new', name: 'N', url: 'https://native-new.example', parentId: links.folders[a.id], index: 2 });
        const newPlan = { ...buildSyncMerge(snapshot, withNew, buildSyncBaseline(snapshot, target, links)), chromeDigest: await snapshotDigest(snapshot) };
        await applyChromeChanges(config, newPlan, [], async () => {}, async () => true);
        result.withNew = (await chrome.bookmarks.getChildren(a.id)).map(item => [item.title, item.url]);
        return result;
      } finally { await chrome.bookmarks.removeTree(root.id); }
    });
    expect(result).toEqual({ root: ['A'], a: ['Z', 'Y', 'F'], f: ['X'], unchangedIndex: 1, actions: 0,
      withNew: [['Z', 'https://native-order.example/z'], ['F', undefined], ['N', 'https://native-new.example/'], ['Y', 'https://native-order.example/y']] });
  } finally {
    await context?.close();
    rmSync(temporary, { recursive: true, force: true });
  }
});

test('Chrome 扩展双向同步、隐私选项、冲突、删除模式与撤销授权', async ({ page, baseURL }) => {
  test.skip(!USER || !PASS, '缺少独立测试后台凭据');
  test.setTimeout(180000);
  const rootName = `iori-nav 测试文件夹 ${Date.now()}`;
  await page.goto('/admin/login');
  await page.fill('#username', USER);
  await page.fill('#password', PASS);
  await page.click('button[type="submit"]');
  await expect(page).toHaveURL(/\/admin$/);
  await page.waitForLoadState('domcontentloaded');
  await page.click('#settingsBtn');
  await page.click('[data-tab="sync-settings"]');
  await page.fill('#syncConnectionName', 'Chrome 扩展端到端测试');
  await page.click('#syncCreateBtn');
  await expect(page.locator('#syncPairing')).toBeVisible();
  const token = await page.inputValue('#syncToken');
  const clientId = await page.evaluate(async () => {
    const response = await fetch('/api/sync/connections');
    return (await response.json()).data.find(item => item.name === 'Chrome 扩展端到端测试').id;
  });
  const download = await page.request.get('/downloads/iori-nav-chrome.zip');
  expect(download.status()).toBe(200);
  expect((await download.body()).readUInt32LE(0)).toBe(0x04034b50);

  const existingCategoryId = await page.evaluate(async rootName => {
    const response = await fetch('/api/categories/create', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ catelog: rootName, sort_order: 37, is_private: 0 }),
    });
    if (!response.ok) throw new Error('无法创建测试同名分类');
    const { data } = await (await fetch('/api/categories?pageSize=10000')).json();
    return data.find(item => item.catelog === rootName).id;
  }, rootName);

  const temporary = mkdtempSync(path.join(tmpdir(), 'iori-sync-e2e-'));
  const extensionPath = path.join(temporary, 'extension');
  cpSync(path.resolve('extension'), extensionPath, { recursive: true });
  // 测试配置模拟用户已授予本站权限；不依赖操作系统的原生权限弹窗。
  const manifestPath = path.join(extensionPath, 'manifest.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const site = new URL(baseURL);
  manifest.host_permissions = [`${site.protocol}//${site.hostname}/*`];
  writeFileSync(manifestPath, JSON.stringify(manifest));
  let context;
  async function projectSites() {
    return page.evaluate(async () => {
      const response = await fetch('/api/config?pageSize=10000');
      return (await response.json()).data;
    });
  }
  try {
    context = await chromium.launchPersistentContext(path.join(temporary, 'profile'), {
      channel: 'chromium', headless: true,
      args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`],
    });
    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
    const extensionId = new URL(worker.url()).hostname;
    const folder = await worker.evaluate(async title => {
      const tree = await chrome.bookmarks.getTree();
      return chrome.bookmarks.create({ parentId: tree[0].children[0].id, title });
    }, rootName);
    const bookmark = await worker.evaluate(async parentId =>
      chrome.bookmarks.create({ parentId, title: '第一次导入', url: 'https://sync-native-e2e.example/first' }), folder.id);
    const options = await context.newPage();
    await options.goto(`chrome-extension://${extensionId}/options.html`);
    await expect(options.locator('#deleteMode')).toHaveValue('automatic');
    await expect(options.locator('#newBookmarkVisibility')).toHaveValue('private');
    await expect(options.getByLabel('站点变更检查间隔')).toHaveValue('5');
    await expect(options.locator('#folder')).toContainText('iori-nav 测试文件夹');
    await options.selectOption('#folder', folder.id);
    await expect(options.locator('#createFolder')).toHaveCount(0);
    await options.click('#refreshFolders');
    await options.fill('#siteUrl', baseURL);
    await options.fill('#token', token);
    await options.selectOption('#folder', folder.id);
    await options.click('button[type="submit"]');
    await expect(options.locator('#status')).toContainText('连接已保存');
    expect(await worker.evaluate(async () => (await chrome.storage.local.get('config')).config.autoDelete)).toBe(true);
    await options.selectOption('#deleteMode', 'confirm');
    await options.click('button[type="submit"]');
    await expect(options.locator('button[type="submit"]')).toBeEnabled();
    await expect(options.locator('#status')).toContainText('连接已保存');
    expect(await worker.evaluate(async () => (await chrome.storage.local.get('config')).config.autoDelete)).toBe(false);
    await options.click('#previewBtn');
    await expect(options.locator('#summary')).toContainText('将新增 1 项、更新 1 项');
    await expect(options.locator('#changes')).toContainText(`合并文件夹：${rootName}`);
    expect((await projectSites()).some(site => site.url.includes('sync-native-e2e.example'))).toBe(false);
    await options.screenshot({ path: 'test-results/chrome-sync-options.png', fullPage: true });
    await options.setViewportSize({ width: 390, height: 844 });
    expect(await options.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await options.setViewportSize({ width: 1280, height: 900 });
    await options.click('#applyBtn');
    await expect(options.locator('#status')).toContainText('同步完成');
    let imported = (await projectSites()).find(site => site.url.includes('sync-native-e2e.example'));
    expect(imported.is_private).toBe(1);
    expect(imported.catelog_id).toBe(existingCategoryId);
    const categories = await page.evaluate(async () => (await (await fetch('/api/categories?pageSize=10000')).json()).data);
    const sameName = categories.filter(item => item.catelog === rootName);
    expect(sameName).toHaveLength(1);
    expect(sameName[0].is_private).toBe(0);
    expect(sameName[0].sort_order).toBe(37);

    async function waitIdle() {
      await expect.poll(async () => options.evaluate(async () =>
        (await chrome.runtime.sendMessage({ action: 'state' })).data.running)).toBe(false);
    }
    async function pollProject() {
      await waitIdle();
      await worker.evaluate(async () => chrome.alarms.create('iori-sync-periodic', { when: Date.now() + 100 }));
    }
    await waitIdle();
    expect(await worker.evaluate(async () => (await chrome.alarms.get('iori-sync-periodic')).periodInMinutes)).toBe(5);
    await worker.evaluate(() => {
      globalThis.syncPollModes = [];
      globalThis.syncPollFetch = fetch;
      globalThis.fetch = async (url, options) => {
        const response = await globalThis.syncPollFetch(url, options);
        if (url.endsWith('/api/sync/bookmarks')) globalThis.syncPollModes.push(JSON.parse(options.body).mode);
        return response;
      };
    });
    await pollProject();
    await expect.poll(async () => worker.evaluate(() => globalThis.syncPollModes)).toEqual(['version']);
    await waitIdle();
    expect(await worker.evaluate(() => globalThis.syncPollModes)).toEqual(['version']);
    await worker.evaluate(() => { globalThis.fetch = globalThis.syncPollFetch; });

    const interval = options.getByLabel('站点变更检查间隔');
    await interval.selectOption('30');
    await options.click('#refreshFolders');
    await expect(options.locator('#refreshFolders')).toBeEnabled();
    await expect(interval).toHaveValue('30');
    await options.click('button[type="submit"]');
    await expect(options.locator('#status')).toContainText('连接已保存');
    expect(await worker.evaluate(async () => (await chrome.alarms.get('iori-sync-periodic')).periodInMinutes)).toBe(30);
    await options.reload();
    await expect(interval).toHaveValue('30');

    await worker.evaluate(async id => chrome.bookmarks.update(id, { title: '自动改名', url: 'https://sync-native-e2e.example/changed' }), bookmark.id);
    await expect.poll(async () => (await projectSites()).find(site => site.id === imported.id)?.name).toBe('自动改名');
    expect((await projectSites()).find(site => site.id === imported.id).url).toBe('https://sync-native-e2e.example/changed');

    async function editProjectSite(id, changes) {
      await page.evaluate(async ({ id, changes }) => {
        const { data: current } = await (await fetch(`/api/config/${id}`)).json();
        const response = await fetch(`/api/config/${id}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...current, ...changes }) });
        if (!response.ok) throw new Error(await response.text());
      }, { id, changes });
    }
    await waitIdle();
    const projectChild = await page.evaluate(async parentId => {
      const response = await fetch('/api/categories/create', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ catelog: '项目创建子级', parent_id: parentId, sort_order: 0, is_private: 1 }) });
      if (!response.ok) throw new Error(await response.text());
      return (await (await fetch('/api/categories?pageSize=10000')).json()).data.find(item => item.catelog === '项目创建子级' && item.parent_id === parentId).id;
    }, existingCategoryId);
    await page.evaluate(async catelogId => {
      const response = await fetch('/api/config', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: '项目新增书签', url: 'https://sync-native-e2e.example/project-new', catelogId, sort_order: 1, is_private: 1 }) });
      if (!response.ok) throw new Error(await response.text());
    }, projectChild);
    await editProjectSite(imported.id, { name: '项目改名回写', url: 'https://sync-native-e2e.example/project-edit', catelog_id: projectChild, sort_order: 0 });
    await pollProject();
    await expect.poll(async () => worker.evaluate(async id => (await chrome.bookmarks.get(id))[0].title, bookmark.id)).toBe('项目改名回写');
    await expect.poll(async () => worker.evaluate(async parentId => {
      const [root] = await chrome.bookmarks.getSubTree(parentId);
      return root.children.find(item => item.title === '项目创建子级')?.children.map(item => item.title);
    }, folder.id)).toEqual(['项目改名回写', '项目新增书签']);
    await waitIdle();
    expect((await projectSites()).filter(site => site.url.includes('sync-native-e2e.example'))).toHaveLength(2);

    await worker.evaluate(async () => {
      const { config } = await chrome.storage.local.get('config');
      await chrome.storage.local.set({ config: { ...config, active: false } });
    });
    const recoverySite = await page.evaluate(async catelogId => {
      const response = await fetch('/api/config', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: '中断下载原名', url: 'https://native-recovery.example', catelogId, sort_order: 0, is_private: 1 }) });
      if (!response.ok) throw new Error(await response.text());
      return (await (await fetch('/api/config?pageSize=10000')).json()).data.find(item => item.name === '中断下载原名');
    }, existingCategoryId);
    const interruption = await options.evaluate(async () => {
      const { applyTwoWay } = await import('./sync-engine.js');
      const { flattenBookmarkFolder } = await import('./bookmark-tree.js');
      const { config } = await chrome.storage.local.get('config');
      try {
        await applyTwoWay(config, async config => flattenBookmarkFolder(
          (await chrome.bookmarks.getSubTree(config.folderId))[0], config.sourceId), async (config, body) => {
          if (body.mode === 'apply') throw new Error('模拟下载后断网');
          const response = await fetch(`${config.siteUrl}/api/sync/bookmarks`, { method: 'POST', credentials: 'omit',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${config.token}` }, body: JSON.stringify(body) });
          const result = await response.json();
          if (!response.ok) throw new Error(result.message);
          return result.data;
        }, async () => true);
      } catch (error) { return error.message; }
    });
    expect(interruption).toBe('模拟下载后断网');
    const recovery = await worker.evaluate(async () => {
      const { twoWayState } = await chrome.storage.local.get('twoWayState');
      const created = twoWayState.downloaded.find(item => item.chrome.name === '中断下载原名');
      const [destination] = await chrome.bookmarks.search({ title: '项目创建子级' });
      await chrome.bookmarks.update(created.chrome.id, { title: '断网期间离线改名', url: 'https://native-recovery.example/offline' });
      await chrome.bookmarks.move(created.chrome.id, { parentId: destination.id, index: 0 });
      return { id: created.chrome.id, savedUrl: created.chrome.url };
    });
    expect(recovery.savedUrl).toBe('https://native-recovery.example/');
    await options.reload();
    await options.click('#previewBtn');
    await options.click('#applyBtn');
    await expect(options.locator('#status')).toContainText('同步完成');
    await waitIdle();
    const recovered = (await projectSites()).find(item => item.id === recoverySite.id);
    expect(recovered.name).toBe('断网期间离线改名');
    expect(recovered.url).toBe('https://native-recovery.example/offline');
    expect(recovered.catelog_id).toBe(projectChild);
    expect(await worker.evaluate(async id => (await chrome.bookmarks.get(id))[0].title, recovery.id)).toBe('断网期间离线改名');
    expect(await worker.evaluate(async () => (await chrome.storage.local.get('twoWayState')).twoWayState.downloaded)).toBeUndefined();

    // 原生 Chrome 禁止把文件夹移入自身后代；项目父子对调必须先移动 B。
    const hierarchy = await worker.evaluate(async parentId => {
      const a = await chrome.bookmarks.create({ parentId, title: '对调 A' });
      const b = await chrome.bookmarks.create({ parentId: a.id, title: '对调 B' });
      return { a, b };
    }, folder.id);
    await expect.poll(async () => page.evaluate(async () => {
      const { data } = await (await fetch('/api/categories?pageSize=10000')).json();
      return data.filter(item => ['对调 A', '对调 B'].includes(item.catelog)).length;
    })).toBe(2);
    await waitIdle();
    await page.evaluate(async rootId => {
      const { data } = await (await fetch('/api/categories?pageSize=10000')).json();
      const a = data.find(item => item.catelog === '对调 A');
      const b = data.find(item => item.catelog === '对调 B');
      for (const [item, parentId, index] of [[b, rootId, 1], [a, b.id, 0]]) {
        const response = await fetch(`/api/categories/${item.id}`, { method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...item, parent_id: parentId, sort_order: index }) });
        if (!response.ok) throw new Error(await response.text());
      }
    }, existingCategoryId);
    await pollProject();
    await expect.poll(async () => worker.evaluate(async ({ a, b }) => [
      (await chrome.bookmarks.get(a.id))[0].parentId,
      (await chrome.bookmarks.get(b.id))[0].parentId,
    ], hierarchy)).toEqual([hierarchy.b.id, folder.id]);
    await waitIdle();

    // 暂停自动同步，模拟离线期间双方分别改了同一字段。
    await worker.evaluate(async () => {
      const { config } = await chrome.storage.local.get('config');
      await chrome.storage.local.set({ config: { ...config, active: false } });
    });
    await worker.evaluate(async id => chrome.bookmarks.update(id, { title: 'Chrome 冲突值' }), bookmark.id);
    await editProjectSite(imported.id, { name: '项目冲突值' });
    await options.click('#previewBtn');
    await expect(options.locator('#conflicts select')).toHaveCount(1);
    await expect(options.locator('#conflicts')).toContainText('Chrome 冲突值');
    await expect(options.locator('#conflicts')).toContainText('项目冲突值');
    await options.screenshot({ path: 'test-results/chrome-sync-options.png', fullPage: true });
    await options.setViewportSize({ width: 390, height: 844 });
    expect(await options.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await options.setViewportSize({ width: 1280, height: 900 });
    await options.locator('#conflicts select').selectOption('project');
    await options.click('#applyBtn');
    await expect(options.locator('#status')).toContainText('同步完成');
    expect(await worker.evaluate(async id => (await chrome.bookmarks.get(id))[0].title, bookmark.id)).toBe('项目冲突值');

    const remoteSite = (await projectSites()).find(site => site.name === '项目新增书签');
    await waitIdle();
    await page.evaluate(async id => {
      const response = await fetch(`/api/config/${id}`, { method: 'DELETE' });
      if (!response.ok) throw new Error(await response.text());
    }, remoteSite.id);
    await pollProject();
    await expect.poll(async () => worker.evaluate(async () => (await chrome.storage.local.get('status')).status.pendingCount)).toBe(1);
    await options.click('#previewBtn');
    await expect(options.locator('#deletions')).toContainText('从 浏览器 删除书签：项目新增书签');
    await options.locator('#deletions input').check();
    options.once('dialog', dialog => dialog.accept());
    await options.click('#applyBtn');
    await expect(options.locator('#status')).toContainText('同步完成');
    expect(await worker.evaluate(async () => (await chrome.bookmarks.search({ title: '项目新增书签' })).length)).toBe(0);

    await waitIdle();
    await worker.evaluate(async id => chrome.bookmarks.remove(id), bookmark.id);
    await expect.poll(async () => worker.evaluate(async () => (await chrome.storage.local.get('status')).status.pendingCount)).toBe(1);
    expect((await projectSites()).some(site => site.id === imported.id)).toBe(true);
    await options.click('#previewBtn');
    await expect(options.locator('#deletions input')).toHaveCount(1);
    await expect(options.locator('#deletions')).toContainText('从 项目 删除书签：项目冲突值');
    await options.locator('#deletions input').check();
    options.once('dialog', dialog => dialog.accept());
    await options.click('#applyBtn');
    await expect.poll(async () => (await projectSites()).some(site => site.id === imported.id)).toBe(false);

    await waitIdle();
    const automatic = await worker.evaluate(async parentId => {
      const a = await chrome.bookmarks.create({ parentId, title: '自动删除项目侧', url: 'https://sync-native-e2e.example/auto-project' });
      const b = await chrome.bookmarks.create({ parentId, title: '自动删除 Chrome 侧', url: 'https://sync-native-e2e.example/auto-chrome' });
      return { a, b };
    }, folder.id);
    await expect.poll(async () => (await projectSites()).filter(site => site.url.includes('/auto-')).length).toBe(2);
    await waitIdle();
    await worker.evaluate(async id => chrome.bookmarks.remove(id), automatic.a.id);
    await expect.poll(async () => worker.evaluate(async () => (await chrome.storage.local.get('status')).status.pendingCount)).toBe(1);
    await waitIdle();
    await options.selectOption('#deleteMode', 'automatic');
    await options.click('button[type="submit"]');
    await expect(options.locator('#status')).toContainText('自动同步删除');
    await options.reload();
    await expect(options.locator('#deleteMode')).toHaveValue('automatic');
    expect(await worker.evaluate(async () => (await chrome.storage.local.get('config')).config.autoDelete)).toBe(true);
    await expect.poll(async () => (await projectSites()).some(site => site.url.endsWith('/auto-project'))).toBe(false);
    await waitIdle();
    const automaticSite = (await projectSites()).find(site => site.url.endsWith('/auto-chrome'));
    await page.evaluate(async id => { await fetch(`/api/config/${id}`, { method: 'DELETE' }); }, automaticSite.id);
    await pollProject();
    await expect.poll(async () => worker.evaluate(async () => (await chrome.bookmarks.search({ title: '自动删除 Chrome 侧' })).length)).toBe(0);
    await waitIdle();
    expect(await worker.evaluate(async () => (await chrome.storage.local.get('status')).status.pendingCount)).toBe(0);
    await options.selectOption('#deleteMode', 'confirm');
    await options.click('button[type="submit"]');
    await expect(options.locator('#status')).toContainText('确认后同步删除');
    const confirmAgain = await worker.evaluate(async parentId => chrome.bookmarks.create({ parentId, title: '改回确认模式',
      url: 'https://sync-native-e2e.example/confirm-again' }), folder.id);
    await expect.poll(async () => (await projectSites()).some(site => site.name === '改回确认模式')).toBe(true);
    await waitIdle();
    await worker.evaluate(async id => chrome.bookmarks.remove(id), confirmAgain.id);
    await expect.poll(async () => worker.evaluate(async () => (await chrome.storage.local.get('status')).status.pendingCount)).toBe(1);
    expect((await projectSites()).some(site => site.name === '改回确认模式')).toBe(true);
    await options.click('#previewBtn');
    await expect(options.locator('#deletions input')).not.toBeChecked();
    await expect(options.locator('#deletions input')).toBeEnabled();

    await waitIdle();
    await options.selectOption('#newBookmarkVisibility', 'public');
    await options.click('button[type="submit"]');
    await expect(options.locator('#status')).toContainText('新同步书签：公开');
    await options.reload();
    await expect(options.locator('#newBookmarkVisibility')).toHaveValue('public');
    expect(await worker.evaluate(async () => (await chrome.storage.local.get('config')).config.newBookmarksPrivate)).toBe(false);
    const publicFolder = await worker.evaluate(async parentId => {
      const child = await chrome.bookmarks.create({ parentId, title: '公开同步新子级' });
      await chrome.bookmarks.create({ parentId: child.id, title: '选择公开后新增', url: 'https://sync-native-e2e.example/public-option' });
      return child;
    }, folder.id);
    await expect.poll(async () => (await projectSites()).find(site => site.url.endsWith('/public-option'))?.is_private).toBe(0);
    const publicCategories = await page.evaluate(async () => (await (await fetch('/api/categories?pageSize=10000')).json()).data);
    expect(publicCategories.find(item => item.catelog === '公开同步新子级' && item.parent_id === existingCategoryId).is_private).toBe(0);
    await waitIdle();
    await options.selectOption('#newBookmarkVisibility', 'private');
    await options.click('button[type="submit"]');
    await expect(options.locator('#status')).toContainText('新同步书签：私密');
    await options.reload();
    await expect(options.locator('#newBookmarkVisibility')).toHaveValue('private');
    await worker.evaluate(async parentId => chrome.bookmarks.create({ parentId, title: '改回私密后新增',
      url: 'https://sync-native-e2e.example/private-option' }), publicFolder.id);
    await expect.poll(async () => (await projectSites()).find(site => site.url.endsWith('/private-option'))?.is_private).toBe(1);
    expect((await projectSites()).find(site => site.url.endsWith('/public-option')).is_private).toBe(0);
    const anonymous = await (await context.request.get(`${baseURL}/api/config?pageSize=200`)).json();
    expect(anonymous.data.some(site => site.url.endsWith('/public-option'))).toBe(true);
    expect(anonymous.data.some(site => site.url.endsWith('/private-option'))).toBe(false);
    expect(anonymous.data.some(site => 'sync_data' in site || 'sync_key' in site)).toBe(false);
    const publicSite = anonymous.data.find(site => site.url.endsWith('/public-option'));
    const publicDetail = await (await context.request.get(`${baseURL}/api/config/${publicSite.id}`)).json();
    expect('sync_data' in publicDetail.data || 'sync_key' in publicDetail.data).toBe(false);

    await page.evaluate(async id => { await fetch(`/api/sync/connections?id=${id}`, { method: 'DELETE' }); }, clientId);
    await options.click('#previewBtn');
    await expect(options.locator('#status')).toContainText('授权码无效或连接已撤销');
  } finally {
    await context?.close();
    rmSync(temporary, { recursive: true, force: true });
    // 测试只清理该连接产生的数据。
    await page.evaluate(async ({ id, rootId }) => {
      const { data: categories } = await (await fetch('/api/categories?pageSize=10000')).json();
      const subtree = categories.filter(category => category.id === rootId);
      for (let i = 0; i < subtree.length; i++) subtree.push(...categories.filter(category => category.parent_id === subtree[i].id));
      const ids = new Set(subtree.map(category => category.id));
      const { data: sites } = await (await fetch('/api/config?pageSize=10000')).json();
      for (const site of sites.filter(site => ids.has(site.catelog_id))) {
        await fetch(`/api/config/${site.id}`, { method: 'DELETE' });
      }
      for (const category of subtree.reverse()) {
        const response = await fetch(`/api/categories/${category.id}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ reset: true }) });
        if (!response.ok) throw new Error(await response.text());
      }
      await fetch(`/api/sync/connections?id=${id}`, { method: 'DELETE' });
    }, { id: clientId, rootId: existingCategoryId });
  }
});
