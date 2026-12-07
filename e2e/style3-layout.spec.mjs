import { readFileSync } from 'node:fs';
import { test, expect } from '@playwright/test';
import { renderSiteCards } from '../functions/lib/card-renderer.js';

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
          if (size <= 13) expect(item.height).toBeCloseTo(mode === 'home' && width < 768 ? 82 : 85, 0);
          if (size >= 48) expect(item.height).toBeGreaterThan(85);
        }
      }
    });
  }
}
