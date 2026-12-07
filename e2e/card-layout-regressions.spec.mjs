import { readFileSync } from 'node:fs';
import { test, expect } from '@playwright/test';
import { renderSiteCards } from '../functions/lib/card-renderer.js';
import { buildCardHydrationState } from '../functions/lib/card-model.js';
import { parseSettings } from '../functions/lib/settings-parser.js';

for (const mode of ['home', 'preview']) {
  for (const style of ['style1', 'style2']) {
    test(`four-column ${style} keeps titles and icons inside cards in ${mode}`, async ({ page }) => {
      const settings = parseSettings([
        { key: 'mobile_layout_card_style', value: style },
        { key: 'mobile_layout_grid_cols', value: '4' },
        { key: 'mobile_layout_hide_desc', value: 'false' },
        { key: 'mobile_layout_hide_links', value: 'false' },
      ]);
      const sites = Array.from({ length: 8 }, (_, i) => ({ id: i + 1, name: 'Google', url: 'https://example.com', desc: 'Search tools', catelog_name: 'Tools' }));
      const files = mode === 'home' ? ['style.css', 'tailwind.min.css']
        : ['admin-preview-shell.css', 'admin-preview-cards.css', 'admin-card-preview.css', 'tailwind.min.css'];
      const css = files.map(file => readFileSync(new URL(`../public/css/${file}`, import.meta.url), 'utf8')).join('\n');
      const markup = mode === 'home'
        ? `<main class="main-content"><section class="px-4 sm:px-6"><div class="p-4 sm:p-6"><div id="sitesGrid" class="grid grid-cols-4 md:grid-cols-3 lg:grid-cols-4 gap-3 sm:gap-6 mobile-card-${style}">${renderSiteCards(sites, settings)}</div></div></section></main>`
        : '<div id="homeLivePreview" class="home-live-preview" data-device="mobile" style="height:680px"><div class="home-live-preview-frame"><main class="live-preview-page"><div class="live-card-grid" data-preview-role="cardGrid"></div></main></div></div>';
      await page.setViewportSize({ width: 375, height: 720 });
      await page.setContent(`<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>
        body { margin: 0; } * { transition: none !important; }
        .site-card { animation: none !important; opacity: 1 !important; transform: none !important; }
      </style><body>${markup}</body>`);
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
              getPreviewCategoryTree: () => [], flattenCategoryNames: () => [],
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
      for (const width of [320, 375, 390, 430, 767]) {
        await page.setViewportSize({ width, height: 720 });
        const geometry = await grid.evaluate(grid => ({
          columns: getComputedStyle(grid).gridTemplateColumns.split(' ').length,
          cards: [...grid.querySelectorAll('.site-card')].map(card => {
            const bounds = card.getBoundingClientRect();
            const icon = card.querySelector('.site-icon').getBoundingClientRect();
            const title = card.querySelector('.site-title').getBoundingClientRect();
            return { left: bounds.left, right: bounds.right, iconLeft: icon.left, iconRight: icon.right, titleWidth: title.width, titleRight: title.right };
          }),
        }));
        expect(geometry.columns).toBe(4);
        for (const card of geometry.cards) {
          expect(card.titleWidth, `${mode} ${style} at ${width}px`).toBeGreaterThanOrEqual(24);
          expect(card.iconLeft).toBeGreaterThanOrEqual(card.left);
          expect(card.iconRight).toBeLessThanOrEqual(card.right);
          expect(card.titleRight).toBeLessThanOrEqual(card.right);
        }
      }
    });
  }
}

test('style three keeps its transparent shell throughout the frosted flip animation', async ({ page }) => {
  const css = ['style.css', 'tailwind.min.css'].map(file => readFileSync(new URL(`../public/css/${file}`, import.meta.url), 'utf8')).join('\n');
  const cards = renderSiteCards([{ id: 1, name: 'Example', url: 'https://example.com' }], {
    layout_card_style: 'style3', layout_background_transparency: '65',
  });
  await page.setContent(`<!doctype html><style>${css}</style><style>* { transition: none !important; }</style>
    <div id="sitesGrid" style="--card-background-opacity:.35;--card-background-filter:blur(15px)">${cards}</div>`);
  const card = page.locator('.site-card');
  await card.evaluate(card => {
    card.classList.add('card-anim-flipIn');
    card.getAnimations().forEach(animation => animation.pause());
  });
  for (const dark of [false, true]) {
    await page.evaluate(dark => document.documentElement.classList.toggle('dark', dark), dark);
    for (const time of [0, 300, 680]) {
      await card.evaluate((card, time) => card.getAnimations().forEach(animation => { animation.currentTime = time; }), time);
      await expect(card).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
      await expect(card).toHaveCSS('border-top-width', '0px');
      await expect(card).toHaveCSS('box-shadow', 'none');
      await expect(card).toHaveCSS('backdrop-filter', 'none');
      await expect(card.locator('.site-icon')).toHaveCSS('backdrop-filter', 'blur(15px)');
    }
  }
});
