import { readFileSync } from 'node:fs';
import { test, expect } from '@playwright/test';
import { renderSiteCards } from '../functions/lib/card-renderer.js';
import { buildCardHydrationState } from '../functions/lib/card-model.js';

const cards = renderSiteCards([
  { id: 1, name: 'Ag测试', url: 'https://example.com', logo: 'https://example.com/icon.svg' },
  { id: 2, name: '没有图标的长书签名称', url: 'https://example.com' },
], { layout_card_style: 'style3', layout_enable_frosted_glass: true });

for (const mode of ['home', 'preview']) {
  for (const width of [375, 1280]) {
    test(`style three fits custom title sizes in ${mode} at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 720 });
      await page.route('https://example.com/icon.svg', route => route.fulfill({
        contentType: 'image/svg+xml',
        body: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><circle cx="16" cy="16" r="12"/></svg>',
      }));
      const files = mode === 'home'
        ? ['style.css', 'tailwind.min.css']
        : ['admin-preview-cards.css', 'admin-card-preview.css', 'tailwind.min.css'];
      const styles = files.map(file => readFileSync(new URL(`../public/css/${file}`, import.meta.url), 'utf8')).join('\n');
      const markup = mode === 'home' ? cards : cards.replaceAll('class="site-card ', 'class="site-card is-desc-hidden is-links-hidden ');
      await page.setContent(`<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><style>${styles}</style>
        <style>
          body { margin: 16px; background: #0f172a; }
          .grid { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 15px; max-width: 360px; }
          .site-card { animation: none !important; opacity: 1 !important; transform: none !important; }
          * { transition: none !important; }
        </style></head><body class="custom-wallpaper font-sans">
        <div class="${mode === 'preview' ? 'home-live-preview has-wallpaper' : ''}"><div class="grid">${markup}</div></div>
        </body></html>`);

      for (const size of [8, 13, 22, 48, 96]) {
        await page.locator('.site-title').evaluateAll((titles, size) => {
          titles.forEach(title => { title.style.fontSize = `${size}px`; });
        }, size);
        const geometry = await page.locator('.site-card').evaluateAll(cards => cards.map(card => {
          const bounds = card.getBoundingClientRect();
          const title = card.querySelector('.site-title');
          const text = title.getBoundingClientRect();
          const icon = card.querySelector('.site-icon').getBoundingClientRect();
          const link = card.querySelector('a').getBoundingClientRect();
          return {
            height: bounds.height,
            fontSize: getComputedStyle(title).fontSize,
            titleTop: text.top - bounds.top,
            titleBottom: text.bottom - bounds.top,
            iconTop: icon.top - bounds.top,
            iconBottom: icon.bottom - bounds.top,
            linkHeight: link.height,
          };
        }));
        for (const item of geometry) {
          expect(item.fontSize).toBe(`${size}px`);
          expect(item.titleTop).toBeGreaterThanOrEqual(0);
          expect(item.titleBottom).toBeLessThanOrEqual(item.height);
          expect(item.iconTop).toBeGreaterThanOrEqual(0);
          expect(item.iconBottom).toBeLessThanOrEqual(item.height);
          expect(item.linkHeight).toBeGreaterThanOrEqual(item.height - 3);
          if (size <= 13) expect(item.height).toBeCloseTo(mode === 'home' && width < 768 ? 92 : 96, 0);
          if (size >= 48) expect(item.height).toBeGreaterThan(96);
        }
      }
    });
  }
}

for (const mode of ['home', 'preview']) {
  test(`mobile four-column style three survives rendering and resizing in ${mode}`, async ({ page }) => {
    const settings = { layout_card_style: 'style3', mobile_layout_card_style: 'style3', layout_grid_cols: '5', mobile_layout_grid_cols: '4' };
    const sites = Array.from({ length: 8 }, (_, i) => ({ id: i + 1, name: i % 2 ? '没有图标的长书签名称' : '谷歌搜索', url: 'https://example.com', logo: i % 3 === 0 ? 'https://example.com/icon.svg' : '' }));
    await page.route('https://example.com/icon.svg', route => route.fulfill({
      contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><circle cx="16" cy="16" r="12" fill="#4285f4"/></svg>',
    }));
    const files = mode === 'home'
      ? ['style.css', 'tailwind.min.css']
      : ['admin-preview-cards.css', 'admin-card-preview.css', 'tailwind.min.css'];
    const styles = files.map(file => readFileSync(new URL(`../public/css/${file}`, import.meta.url), 'utf8')).join('\n');
    const markup = mode === 'home'
      ? `<main class="main-content"><section class="px-4 sm:px-6"><div class="p-4 sm:p-6"><div id="sitesGrid" class="grid grid-cols-3 md:grid-cols-3 lg:grid-cols-5 mobile-card-style3 desktop-card-style3">${renderSiteCards(sites, settings)}</div></div></section></main>`
      : '<div id="homeLivePreview" class="home-live-preview" data-device="mobile"><div class="live-card-grid" data-preview-role="cardGrid"></div></div>';
    await page.setViewportSize({ width: 375, height: 720 });
    await page.setContent(`<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><style>${styles}</style>
      <style>body { margin: 0; } * { transition: none !important; } .site-card { animation: none !important; opacity: 1 !important; transform: none !important; }</style>
      <body class="mobile-page-style3 font-sans">${markup}</body>`);

    if (mode === 'home') {
      await page.evaluate(state => {
        window.IORI_CARD_CONFIGS = state.configs;
        window.IORI_SITES = state.cards;
      }, buildCardHydrationState(sites, settings));
      await page.addScriptTag({ path: 'public/js/home-cards.js' });
      await page.evaluate(() => window.IoriHome.createCardController().init());
    } else {
      await page.evaluate(({ settings, sites }) => {
        window.AdminSettings = {
          currentSettings: settings,
          previewData: {
            isPreviewModalVisible: () => true,
            getPreviewCategoryTree: () => [],
            flattenCategoryNames: () => [],
            getPreviewCardsState: () => ({ isLoaded: true, total: sites.length, cards: sites.map(site => ({ ...site, hasValidUrl: true, displayUrl: site.url })) }),
          },
          previewNav: { renderCategoryNav() {} },
        };
      }, { settings, sites });
      await page.addScriptTag({ path: 'public/js/admin-settings-preview-shared.js' });
      await page.addScriptTag({ path: 'public/js/admin-settings-preview-render.js' });
      await page.evaluate(() => window.AdminSettings.previewRender.renderFullPreview());
    }

    const grid = page.locator(mode === 'home' ? '#sitesGrid' : '[data-preview-role="cardGrid"]');
    for (const width of [320, 360, 375, 390, 430, 1280, 375]) {
      await page.setViewportSize({ width, height: 720 });
      if (mode === 'preview') {
        await page.evaluate(width => {
          document.getElementById('homeLivePreview').dataset.device = width < 768 ? 'mobile' : 'desktop';
          window.AdminSettings.previewRender.renderFullPreview();
        }, width);
      }
      await expect.poll(() => grid.evaluate(el => getComputedStyle(el).gridTemplateColumns.split(' ').length)).toBe(width < 768 ? 4 : 5);
      const geometry = await grid.evaluate(grid => ({
        gap: getComputedStyle(grid).gap,
        pageWidth: document.documentElement.scrollWidth,
        cards: [...grid.querySelectorAll('.site-card')].map(card => {
          const bounds = card.getBoundingClientRect();
          const icon = card.querySelector('.site-icon').getBoundingClientRect();
          const title = card.querySelector('.site-title');
          const label = title.getBoundingClientRect();
          const link = card.querySelector('a').getBoundingClientRect();
          const range = document.createRange();
          range.selectNodeContents(title);
          return {
            left: bounds.left, right: bounds.right,
            iconWidth: icon.width, iconHeight: icon.height, iconLeft: icon.left, iconRight: icon.right,
            titleGap: label.top - icon.bottom,
            linkHeight: link.height, height: bounds.height,
            shortTitleFits: title.textContent !== '谷歌搜索' || range.getBoundingClientRect().width <= title.clientWidth - 4,
          };
        }),
      }));
      expect(geometry.pageWidth).toBeLessThanOrEqual(width);
      expect(geometry.gap).toBe(width < 768 ? '8px' : '16px');
      expect(geometry.cards).toHaveLength(8);
      for (const card of geometry.cards) {
        expect(card.left).toBeGreaterThanOrEqual(0);
        expect(card.right).toBeLessThanOrEqual(width);
        expect(card.iconWidth).toBe(width < 768 ? 56 : 60);
        expect(card.iconHeight).toBe(card.iconWidth);
        expect(card.iconLeft).toBeGreaterThanOrEqual(card.left);
        expect(card.iconRight).toBeLessThanOrEqual(card.right);
        expect(card.titleGap).toBeGreaterThanOrEqual(8);
        expect(card.linkHeight).toBeGreaterThanOrEqual(card.height - 1);
        if (width >= 360) expect(card.shortTitleFits).toBe(true);
      }
    }

    await page.setViewportSize({ width: 1280, height: 720 });
    for (const columns of [4, 5, 6, 7]) {
      if (mode === 'home') {
        await grid.evaluate((grid, columns) => { grid.style.gridTemplateColumns = `repeat(${columns}, minmax(0, 1fr))`; }, columns);
      } else {
        await page.evaluate(columns => {
          document.getElementById('homeLivePreview').dataset.device = 'desktop';
          window.AdminSettings.currentSettings.layout_grid_cols = String(columns);
          window.AdminSettings.previewRender.renderFullPreview();
        }, columns);
      }
      const layout = await grid.evaluate(grid => ({
        widths: [...grid.querySelectorAll('.site-card')].map(card => card.getBoundingClientRect().width),
        columns: getComputedStyle(grid).gridTemplateColumns.split(' ').length,
      }));
      expect(layout.columns).toBe(columns);
      layout.widths.forEach(width => expect(width).toBe(92));
    }
    await grid.evaluate(grid => grid.style.removeProperty('grid-template-columns'));
    await page.setViewportSize({ width: 375, height: 720 });
    if (mode === 'preview') {
      await page.evaluate(() => {
        document.getElementById('homeLivePreview').dataset.device = 'mobile';
        window.AdminSettings.previewRender.renderFullPreview();
      });
    }
    await expect.poll(() => grid.evaluate(el => getComputedStyle(el).gridTemplateColumns.split(' ').length)).toBe(4);

    for (const desktopValue of ['0', '50', '100']) {
      for (const mobileValue of ['0', '65', '100']) {
        await page.evaluate(({ mode, desktopValue, mobileValue }) => {
          if (mode === 'home') {
            window.IORI_CARD_CONFIGS.desktop.backgroundTransparency = desktopValue;
            window.IORI_CARD_CONFIGS.mobile.backgroundTransparency = mobileValue;
          } else {
            window.AdminSettings.currentSettings.layout_background_transparency = desktopValue;
            window.AdminSettings.currentSettings.mobile_layout_background_transparency = mobileValue;
          }
        }, { mode, desktopValue, mobileValue });
        for (const width of [1280, 375]) {
          await page.setViewportSize({ width, height: 720 });
          await page.evaluate(() => new Promise(requestAnimationFrame));
          if (mode === 'preview') await page.evaluate(width => {
            document.getElementById('homeLivePreview').dataset.device = width < 768 ? 'mobile' : 'desktop';
            window.AdminSettings.previewRender.renderFullPreview();
          }, width);
          const value = Number(width < 768 ? mobileValue : desktopValue);
          for (const dark of [false, true]) {
            await page.evaluate(dark => document.documentElement.classList.toggle('dark', dark), dark);
            const icon = grid.locator('.site-icon').first();
            const expectedFilter = value > 0 && value < 100 ? 'blur(15px)' : 'none';
            await expect(icon).toHaveCSS('backdrop-filter', expectedFilter);
            const alpha = await icon.evaluate(el => {
              const color = getComputedStyle(el).backgroundColor;
              return color.startsWith('rgba') ? Number(color.match(/[\d.]+/g)[3]) : 1;
            });
            expect(alpha).toBeCloseTo(1 - value / 100, 2);
            await expect(icon).toHaveCSS('width', width < 768 ? '56px' : '60px');
            await expect(grid.locator('.site-card').first()).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
          }
        }
      }
    }
    await page.keyboard.press('Tab');
    const firstLink = grid.locator('.site-card a').first();
    await expect(firstLink).toBeFocused();
    await expect(firstLink).toHaveCSS('outline-width', '2px');
  });
}

for (const device of ['mobile', 'desktop']) {
  test(`${device} background slider replaces the three appearance controls and saves endpoints`, async ({ page }) => {
    const html = readFileSync(new URL('../public/admin/index.html', import.meta.url), 'utf8')
      .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
      .replace(/<link\b[^>]*>/gi, '');
    await page.route('**/*', route => route.abort());
    await page.setContent(html);
    await page.addStyleTag({ content: ['admin-preview-shell.css', 'admin-preview-cards.css', 'admin-card-preview.css', 'tailwind.min.css'].map(file => readFileSync(new URL(`../public/css/${file}`, import.meta.url), 'utf8')).join('\n') + '\n* { transition: none !important; }' });
    await page.addScriptTag({ path: 'public/js/admin-settings-defaults.js' });
    await page.addScriptTag({ path: 'public/js/admin-settings-form.js' });
    await page.evaluate(() => {
      const ns = window.AdminSettings;
      ns.core = { getRefs: () => ns.form.getRefs(), getCurrentSettings: () => ns.currentSettings };
      ns.previewData = {
        isPreviewModalVisible: () => true, getPreviewCategoryTree: () => [], flattenCategoryNames: () => [],
        getPreviewCardsState: () => ({ isLoaded: true, cards: [{ id: 1, name: 'Google', url: 'https://example.com', displayUrl: 'example.com', hasValidUrl: true }] }),
      };
      ns.previewNav = { renderCategoryNav() {}, closePreviewCategoryMoreMenus() {} };
    });
    await page.addScriptTag({ path: 'public/js/admin-settings-preview-shared.js' });
    await page.addScriptTag({ path: 'public/js/admin-settings-preview-render.js' });
    await page.addScriptTag({ path: 'public/js/admin-settings-preview-controls.js' });
    await page.evaluate(device => {
      document.getElementById('homeLivePreview').dataset.device = device;
      window.AdminSettings.previewControls.bindPreviewEvents();
      window.AdminSettings.form.updateUIFromSettings();
    }, device);
    const id = device === 'mobile' ? 'mobileBackgroundTransparency' : 'backgroundTransparency';
    const key = device === 'mobile' ? 'mobile_layout_background_transparency' : 'layout_background_transparency';
    const slider = page.locator(`#${id}`);
    await expect(slider).toHaveValue('0');
    expect(await page.locator('[id*="IconFrameSwitch"], #frostedGlassSwitch, #mobileFrostedGlassSwitch, #frostedGlassIntensity, #mobileFrostedGlassIntensity').count()).toBe(0);
    for (const style of ['style1', 'style2', 'style3']) {
      await page.evaluate(({ device, style }) => window.AdminSettings.previewControls[device === 'mobile' ? 'selectMobileCardStyle' : 'selectCardStyle'](style), { device, style });
      for (const value of ['100', '50', '0']) {
        await slider.evaluate((input, value) => { input.value = value; input.dispatchEvent(new Event('input', { bubbles: true })); }, value);
        await expect(page.locator(`#${id}Value`)).toHaveText(value);
        const target = page.locator(style === 'style3' ? '#homeLivePreview .site-icon' : '#homeLivePreview .site-card').first();
        const expectedFilter = value === '50' ? 'blur(15px)' : 'none';
        const expectedAlpha = 1 - Number(value) / 100;
        await expect.poll(() => target.evaluate(el => {
          const style = getComputedStyle(el);
          const color = style.backgroundColor;
          const channels = color.match(/[\d.]+/g) || [];
          return {
            filter: style.backdropFilter,
            alpha: color.startsWith('rgba') ? Number(channels[3]) : 1,
          };
        })).toEqual({ filter: expectedFilter, alpha: expectedAlpha });
        expect(await page.evaluate(key => window.AdminSettings.form.collectSettingsFromInputs()[key], key)).toBe(value);
        await page.evaluate(() => window.AdminSettings.form.updateUIFromSettings());
        await expect(slider).toHaveValue(value);
      }
    }
  });
}
