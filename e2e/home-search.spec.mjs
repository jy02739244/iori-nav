import { test, expect } from '@playwright/test';
import { renderHome } from '../test/helpers/render-home.mjs';

// 用真实 SSR 和本站静态资源，避免更改共享的 D1 站点设置或实际访问外部搜索引擎。
async function openHome(page, settings = {}, envOverrides = {}, categoryRows) {
  const html = await renderHome(Object.entries({
    home_hide_hitokoto: 'true',
    ...settings,
  }).map(([key, value]) => ({ key, value })), envOverrides, undefined, categoryRows);
  await page.route('https://**', route => route.abort());
  await page.route('/', route => route.fulfill({ contentType: 'text/html', body: html }));
  if (envOverrides.ENABLE_PUBLIC_SUBMISSION === 'true') {
    await page.route('**/api/categories?*', route => route.fulfill({ json: { code: 200, data: [] } }));
    await page.route('**/api/public-config', route => route.fulfill({ json: {} }));
  }
  await page.addInitScript(() => {
    window.openedUrls = [];
    window.open = url => window.openedUrls.push(url);
  });
  await page.goto('/', { waitUntil: 'domcontentloaded' });
}

test('桌面保留文字选项，Bing 回车搜索后刷新仍为 Bing', async ({ page }) => {
  await openHome(page);
  const input = page.getByRole('searchbox');
  const options = page.locator('.search-engine-option');
  await expect(page.locator('.search-engine-toggle')).toBeHidden();
  await expect(options).toHaveText(['站内', 'Google', 'Baidu', 'Bing', 'Github']);
  const bing = page.getByRole('button', { name: 'Bing', exact: true });
  await bing.click();
  await expect(bing).toHaveCSS('color', 'rgb(57, 157, 255)');
  await expect(input).toBeFocused();
  await input.fill('  中文 & C++  ');
  await input.press('Enter');
  expect(await page.evaluate(() => window.openedUrls)).toEqual([
    `https://www.bing.com/search?q=${encodeURIComponent('中文 & C++')}`,
  ]);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(bing).toHaveAttribute('aria-pressed', 'true');
  await expect(input).toHaveAttribute('placeholder', '必应搜索...');
});

for (const style of ['style1', 'style2']) {
  test(`桌面 ${style} 点击首字符左侧可定位光标，点击放大镜才提交`, async ({ page }) => {
    await openHome(page, { layout_card_style: style });
    await page.getByRole('button', { name: 'Bing', exact: true }).click();
    const input = page.getByRole('searchbox');
    await input.fill('Example');
    const field = await input.boundingBox();
    const padding = await input.evaluate(el => parseFloat(getComputedStyle(el).paddingLeft));
    await page.mouse.click(field.x + padding + 2, field.y + field.height / 2);
    expect(await page.evaluate(() => window.openedUrls)).toEqual([]);
    await expect(input).toBeFocused();
    await expect(input).toHaveJSProperty('selectionStart', 0);

    await page.locator('.home-search-icon').click();
    expect(await page.evaluate(() => window.openedUrls)).toEqual(['https://www.bing.com/search?q=Example']);
  });
}

for (const [width, style] of [[320, 'style1'], [390, 'style3'], [600, 'style2'], [1280, 'style3'], [1024, 'style1']]) {
  test(`下拉菜单 ${width}px ${style} 在搜索框内切换引擎并恢复站内筛选`, async ({ page }) => {
    await page.setViewportSize({ width, height: 680 });
    await openHome(page, { home_search_engine_layout: 'dropdown', layout_card_style: style, mobile_layout_card_style: style });
    const input = page.getByRole('searchbox');
    const toggle = page.locator('.search-engine-toggle');
    const menu = page.locator('.search-engine-wrapper');
    const card = page.locator('#sitesGrid .site-card');
    await expect(menu).toBeHidden();
    await expect(toggle).toBeVisible();
    const field = await input.boundingBox();
    const icon = await toggle.boundingBox();
    expect(icon.x).toBeCloseTo(field.x, 0);
    expect(icon.y).toBeCloseTo(field.y, 0);
    expect(parseFloat(await input.evaluate(el => getComputedStyle(el).paddingLeft))).toBeGreaterThan(icon.width);
    await input.fill('找不到的书签');
    await expect(card).toBeHidden();
    await toggle.click();
    await expect(menu).toBeVisible();
    expect((await menu.boundingBox()).y).toBeGreaterThanOrEqual(field.y + field.height);
    await page.getByRole('button', { name: 'Bing', exact: true }).click();
    await expect(toggle.locator('.search-engine-icon use')).toHaveAttribute('href', '#engine-bing');
    await expect(menu).toBeHidden();
    await expect(card).toBeVisible();
    await expect(input).toBeFocused();
    await page.locator('.home-search-submit').click();
    expect(await page.evaluate(() => window.openedUrls)).toEqual([
      `https://www.bing.com/search?q=${encodeURIComponent('找不到的书签')}`,
    ]);
    await toggle.click();
    await page.getByRole('button', { name: '站内', exact: true }).click();
    await expect(card).toBeHidden();
    await input.fill('Example');
    await expect(card).toBeVisible();
  });
}

test('鼠标从悬停的书签卡片移回下拉菜单时可以选中 GitHub', async ({ page }) => {
  await page.setViewportSize({ width: 850, height: 820 });
  await openHome(page, { home_search_engine_layout: 'dropdown', home_category_position: 'above_search' });
  const card = page.locator('#sitesGrid .site-card');
  await expect(card).not.toHaveClass(/card-anim-enter/);
  await page.locator('.search-engine-toggle').click();
  const github = page.locator('[data-engine="github"]');
  const option = await github.boundingBox();
  const x = option.x + option.width / 2;
  const y = option.y + option.height / 2;
  // 从菜单左侧露出的卡片横移到重叠区域，避免定位器重试时改变鼠标路径。
  await card.hover({ position: { x: 16, y: 50 } });
  await page.mouse.move(x, y, { steps: 12 });
  expect(await github.evaluate(el => el.matches(':hover'))).toBe(true);
  await page.mouse.click(x, y);
  await expect(github).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('searchbox')).toBeFocused();
});

test('分类子菜单与搜索菜单重叠时，展开可选 GitHub，收起可选子分类', async ({ page }) => {
  await page.setViewportSize({ width: 850, height: 800 });
  const categories = [
    ...Array.from({ length: 5 }, (_, i) => ({ id: i + 1, catelog: `工具${i + 1}`, sort_order: i, parent_id: 0 })),
    ...Array.from({ length: 5 }, (_, i) => ({ id: i + 11, catelog: `常用工具列表${i + 1}`, sort_order: i, parent_id: 1 })),
  ];
  await openHome(page, { home_search_engine_layout: 'dropdown', home_category_position: 'below_search' }, {}, categories);
  await page.locator('.search-engine-toggle').click();
  const github = page.locator('[data-engine="github"]');
  const option = await github.boundingBox();
  const x = option.x + option.width * 0.75;
  const y = option.y + option.height / 2;
  const category = page.locator('#horizontalCategoryNav a[data-id="1"]');
  const menu = page.locator('#horizontalCategoryNav a[data-id="1"] + .dropdown-menu');
  const parent = await category.boundingBox();

  // 沿分类按钮露出的右侧进入子菜单，再横移到两个菜单重叠的位置。
  async function clickOverlap() {
    const right = parent.x + parent.width - 5;
    await page.mouse.move(right, parent.y + parent.height / 2);
    await expect(menu).toHaveCSS('opacity', '1');
    await page.mouse.move(right, y, { steps: 12 });
    await page.mouse.move(x, y, { steps: 8 });
    await page.mouse.click(x, y);
  }

  await clickOverlap();
  await expect(github).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.search-engine-wrapper')).toBeHidden();
  await clickOverlap();
  await expect(menu.locator('.dropdown-item.active')).toHaveCount(1);
});

test('下拉支持外部点击、Esc 和跨断点收起，切换宽度保留搜索词和引擎', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 720 });
  await openHome(page, { home_category_position: 'left', home_search_engine_layout: 'dropdown' });
  const toggle = page.locator('.search-engine-toggle');
  const input = page.getByRole('searchbox');
  await toggle.click();
  await page.keyboard.press('Escape');
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await toggle.click();
  await input.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await toggle.click();
  await page.locator('[data-engine="github"]').click();
  await input.fill('iori-nav');
  await toggle.click();
  await page.setViewportSize({ width: 1024, height: 720 });
  await expect(toggle).toBeVisible();
  await expect(page.locator('[data-engine="github"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await page.setViewportSize({ width: 375, height: 720 });
  await expect(page.locator('.search-engine-wrapper')).toBeHidden();
  await expect(input).toHaveValue('iori-nav');
});

test('关掉站外搜索后不显示切换器，之前保存的 Bing 不影响站内搜索', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 720 });
  await page.addInitScript(() => localStorage.setItem('search_engine', 'bing'));
  await openHome(page, { home_search_engine_enabled: 'false' });
  const input = page.getByRole('searchbox');
  await expect(page.locator('.search-engine-toggle')).toHaveCount(0);
  await expect(input).toHaveAttribute('placeholder', '搜索书签...');
  await input.fill('找不到的书签');
  await input.press('Enter');
  await expect(page.locator('#sitesGrid .site-card')).toBeHidden();
  expect(await page.evaluate(() => window.openedUrls)).toEqual([]);
});

test.describe('手机搜索框触摸区域', () => {
  test.use({ isMobile: true, hasTouch: true });

  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('search_engine', 'bing'));
  });

  test('横屏下方空间不足时向上展开，菜单可滚动，视口变高后恢复下拉', async ({ page }) => {
    await page.setViewportSize({ width: 640, height: 360 });
    await openHome(page, {
      home_search_engine_layout: 'dropdown',
      home_category_position: 'above_search',
      mobile_layout_card_style: 'style3',
      home_site_description: '一个优雅、快速、易于部署的书签（网址）收藏与分享平台，完全基于 Cloudflare 全家桶构建',
    });
    await page.addStyleTag({ content: 'html { font-size: 22px } .search-input-target { transition: none }' });
    const toggle = page.locator('.search-engine-toggle');
    const menu = page.locator('.search-engine-wrapper');
    // 直接点屏幕坐标，避免自动滚动将位于视口底部的按钮移到页面中间。
    const trigger = await toggle.boundingBox();
    expect(trigger.y + trigger.height).toBeLessThanOrEqual(360);
    await page.touchscreen.tap(trigger.x + trigger.width / 2, trigger.y + trigger.height / 2);
    const box = await menu.boundingBox();
    expect(box.y).toBeGreaterThanOrEqual(await page.locator('#themeToggleBtn').evaluate(el => el.getBoundingClientRect().bottom));
    expect(box.y + box.height).toBeLessThanOrEqual((await toggle.boundingBox()).y);
    expect(await menu.evaluate(el => el.scrollHeight > el.clientHeight)).toBe(true);
    await page.locator('[data-engine="local"]').tap();
    await expect(page.getByRole('searchbox')).toHaveAttribute('placeholder', '搜索书签...');
    await toggle.tap();
    await page.locator('[data-engine="github"]').tap();
    await expect(page.getByRole('searchbox')).toHaveAttribute('placeholder', 'Github 搜索...');

    await toggle.tap();
    await page.setViewportSize({ width: 640, height: 800 });
    await expect.poll(async () => (await menu.boundingBox()).y).toBeGreaterThanOrEqual(
      await toggle.evaluate(el => el.getBoundingClientRect().bottom)
    );
    await expect(menu).toBeInViewport({ ratio: 1 });
  });

  test('短横屏双倍字号下至少显示一个完整选项，滚动后可以点选末项', async ({ page }) => {
    await page.setViewportSize({ width: 640, height: 288 });
    await openHome(page, {
      home_search_engine_layout: 'dropdown',
      home_category_position: 'below_search',
      layout_hide_title: 'true',
      layout_hide_subtitle: 'true',
    });
    await page.addStyleTag({ content: 'html { font-size: 32px } .search-input-target { transition: none }' });
    const toggle = page.locator('.search-engine-toggle');
    const menu = page.locator('.search-engine-wrapper');
    const trigger = await toggle.boundingBox();
    await page.touchscreen.tap(trigger.x + trigger.width / 2, trigger.y + trigger.height / 2);
    await expect(menu).toBeInViewport({ ratio: 1 });
    await expect(page.locator('[data-engine="local"]')).toBeInViewport({ ratio: 1 });
    expect((await menu.boundingBox()).y).toBeGreaterThanOrEqual(
      await page.locator('#themeToggleBtn').evaluate(el => el.getBoundingClientRect().bottom)
    );

    await menu.evaluate(el => { el.scrollTop = el.scrollHeight; });
    const github = page.locator('[data-engine="github"]');
    await expect(github).toBeInViewport({ ratio: 1 });
    const last = await github.boundingBox();
    await page.touchscreen.tap(last.x + last.width / 2, last.y + last.height / 2);
    await expect(menu).toBeHidden();
    await expect(page.getByRole('searchbox')).toHaveAttribute('placeholder', 'Github 搜索...');

    await toggle.tap();
    await page.setViewportSize({ width: 640, height: 800 });
    await expect.poll(async () => (await menu.boundingBox()).y).toBeGreaterThanOrEqual(
      await toggle.evaluate(el => el.getBoundingClientRect().bottom)
    );
    await expect(menu).toBeInViewport({ ratio: 1 });
  });

  test('平板隐藏标题和副标题后，放大的 GitHub 标签不会误触主题按钮', async ({ page }) => {
    await page.setViewportSize({ width: 768, height: 900 });
    await openHome(page, {
      home_category_position: 'below_search',
      layout_hide_title: 'true',
      layout_hide_subtitle: 'true',
    });
    await page.addStyleTag({ content: 'html { font-size: 28px }' });
    const github = page.locator('[data-engine="github"]');
    const box = await github.boundingBox();
    await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
    await expect(github).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('html')).not.toHaveClass(/dark/);
  });

  for (const style of ['style1', 'style2', 'style3']) {
    test(`${style} 窄屏双倍字号下保留输入区和完整的下拉菜单`, async ({ page }) => {
      await page.setViewportSize({ width: 320, height: 900 });
      await openHome(page, { home_search_engine_layout: 'dropdown', mobile_layout_card_style: style });
      await page.addStyleTag({ content: 'html { font-size: 32px } .search-input-target { transition: none }' });
      const input = page.getByRole('searchbox');
      await expect.poll(() => input.evaluate(el => {
        const css = getComputedStyle(el);
        return el.clientWidth - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight);
      })).toBeGreaterThanOrEqual(80);
      await input.tap();
      await expect(input).toBeFocused();
      await page.keyboard.insertText('书签');
      await expect(input).toHaveValue('书签');
      await page.locator('.search-engine-toggle').tap();
      const menu = page.locator('.search-engine-wrapper');
      await expect(menu).toBeInViewport({ ratio: 1 });
      expect(await menu.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
      await page.locator('[data-engine="google"]').tap();
      await expect(input).toHaveAttribute('placeholder', 'Google 搜索...');
      await page.locator('.home-search-submit').tap();
      expect(await page.evaluate(() => window.openedUrls)).toEqual([
        `https://www.google.com/search?q=${encodeURIComponent('书签')}`,
      ]);
    });

    test(`${style} 横向标签在窄屏保持一行，放大文字后整项换行且可点击`, async ({ page }) => {
      await openHome(page, { mobile_layout_card_style: style });
      const tabs = page.locator('.search-engine-option');
      const row = page.locator('.search-engine-wrapper');
      await expect(tabs).toHaveCount(5);
      await expect(page.locator('.search-engine-toggle')).toHaveCount(0);
      for (const width of [390, 360, 320]) {
        await page.setViewportSize({ width, height: 740 });
        const bounds = await row.boundingBox();
        for (const tab of await tabs.all()) {
          const rect = await tab.boundingBox();
          expect(rect.y).toBeCloseTo(bounds.y, 0);
          expect(rect.x).toBeGreaterThanOrEqual(bounds.x);
          expect(rect.x + rect.width).toBeLessThanOrEqual(bounds.x + bounds.width + 0.1);
        }
      }
      await page.addStyleTag({ content: 'html { font-size: 22px }' });
      const first = await tabs.first().boundingBox();
      const last = await tabs.last().boundingBox();
      expect(last.y).toBeGreaterThan(first.y);
      expect(await row.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
      for (const tab of await tabs.all()) {
        await tab.tap();
        await expect(tab).toHaveAttribute('aria-pressed', 'true');
      }
      await expect(page.getByRole('searchbox')).toHaveAttribute('placeholder', 'Github 搜索...');
    });
  }

  for (const style of ['style1', 'style3']) {
    test(`${style} 点击原生清除按钮右缘不会提交搜索`, async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 844 });
      await openHome(page, { home_search_engine_layout: 'dropdown', mobile_layout_card_style: style });
      const input = page.getByRole('searchbox', { name: '必应搜索' });
      await input.fill('iori-nav');
      // Chromium 的原生清除按钮位于输入框内容区右端，无法直接用 DOM 定位。
      const field = await input.boundingBox();
      const padding = await input.evaluate(el => parseFloat(getComputedStyle(el).paddingRight));
      await page.touchscreen.tap(field.x + field.width - padding - 5, field.y + field.height / 2);
      expect(await page.evaluate(() => window.openedUrls)).toEqual([]);
      await expect(input).toHaveValue('');
    });
  }

  for (const [layout, style, position, width, height] of [
    ['dropdown', 'style1', 'above_search', 640, 360],
    ['horizontal', 'style3', 'below_search', 568, 320],
  ]) {
    test(`横屏 ${width}×${height} ${layout} 放大镜和公开投稿可分别点按`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await openHome(page, {
        home_search_engine_layout: layout,
        mobile_layout_card_style: style,
        home_category_position: position,
        home_site_description: '一个优雅、快速、易于部署的书签（网址）收藏与分享平台，完全基于 Cloudflare 全家桶构建',
      }, { ENABLE_PUBLIC_SUBMISSION: 'true' });
      await page.getByRole('searchbox').fill('iori-nav');
      // 按屏幕坐标点击，避免定位器自动滚动后绕开遮挡。
      const icon = await page.locator('.home-search-icon').boundingBox();
      await page.touchscreen.tap(icon.x + icon.width / 2, icon.y + icon.height / 2);
      expect(await page.evaluate(() => window.openedUrls)).toEqual(['https://www.bing.com/search?q=iori-nav']);
      await expect(page.locator('#addSiteModal')).toBeHidden();

      const add = await page.locator('#addSiteBtnFloating').boundingBox();
      const field = await page.getByRole('searchbox').boundingBox();
      expect(field.x + field.width).toBeLessThanOrEqual(add.x);
      await page.touchscreen.tap(add.x + add.width / 2, add.y + add.height / 2);
      await expect(page.locator('#addSiteModal')).toBeVisible();
    });
  }

  test('短横屏双倍字号下点按公开投稿不会切换主题，滚动后仍能返回顶部', async ({ page }) => {
    await page.setViewportSize({ width: 568, height: 320 });
    await openHome(page, { home_category_position: 'left' }, { ENABLE_PUBLIC_SUBMISSION: 'true' });
    await page.addStyleTag({ content: 'html { font-size: 32px } * { transition: none !important }' });
    const icon = await page.locator('#addSiteBtnFloating svg').boundingBox();
    await page.touchscreen.tap(icon.x + icon.width / 2 - 8, icon.y + icon.height / 2);
    await expect(page.locator('#addSiteModal')).toBeVisible();
    await expect(page.locator('html')).not.toHaveClass(/dark/);
    await expect(page.locator('#closeModal')).toBeInViewport({ ratio: 1 });
    await page.locator('#cancelAddSite').scrollIntoViewIfNeeded();
    await expect(page.locator('#cancelAddSite')).toBeInViewport({ ratio: 1 });
    await page.locator('#closeModal').tap();

    await page.setViewportSize({ width: 550, height: 240 });
    const scroll = page.locator('#app-scroll');
    await scroll.evaluate(el => { el.scrollTop = el.scrollHeight; });
    const back = page.locator('#backToTop');
    await expect(back).toBeVisible();
    const theme = await page.locator('#themeToggleBtn').boundingBox();
    const add = await page.locator('#addSiteBtnFloating').boundingBox();
    expect(add.y).toBeGreaterThan(theme.y + theme.height);
    expect((await back.boundingBox()).y).toBeGreaterThan(add.y + add.height);
    await back.tap();
    await expect.poll(() => scroll.evaluate(el => el.scrollTop)).toBe(0);
  });

  test('左侧分类栏和双倍字号下，避让公开投稿后仍有输入空间', async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 768 });
    await openHome(page, {
      layout_card_style: 'style3',
      home_category_position: 'left',
    }, { ENABLE_PUBLIC_SUBMISSION: 'true' });
    await page.addStyleTag({ content: 'html { font-size: 32px } * { transition: none !important }' });
    const input = page.getByRole('searchbox');
    const field = await input.boundingBox();
    const add = await page.locator('#addSiteBtnFloating').boundingBox();
    expect(field.x + field.width).toBeLessThanOrEqual(add.x);
    const contentWidth = await input.evaluate(el => {
      const style = getComputedStyle(el);
      return el.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    });
    expect(contentWidth).toBeGreaterThanOrEqual(64);
  });

  test('横屏隐藏标题和副标题时，点击放大镜提交搜索且不切换主题', async ({ page }) => {
    await page.setViewportSize({ width: 640, height: 390 });
    await openHome(page, {
      home_search_engine_layout: 'dropdown',
      mobile_layout_card_style: 'style3',
      home_category_position: 'below_search',
      layout_hide_title: 'true',
      layout_hide_subtitle: 'true',
    });
    await page.getByRole('searchbox').fill('iori-nav');
    const icon = await page.locator('.home-search-icon').boundingBox();
    await page.touchscreen.tap(icon.x + icon.width / 2, icon.y + icon.height / 2);
    expect(await page.evaluate(() => window.openedUrls)).toEqual(['https://www.bing.com/search?q=iori-nav']);
    await expect(page.locator('html')).not.toHaveClass(/dark/);
  });
});
