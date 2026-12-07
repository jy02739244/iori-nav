import { readFileSync } from 'node:fs';
import { test, expect } from '@playwright/test';

test.use({ deviceScaleFactor: 1 });

test('wallpaper blur slider defaults to off and controls both previews without a switch', async ({ page }) => {
  const template = readFileSync(new URL('../public/admin/index.html', import.meta.url), 'utf8');
  expect(template).not.toContain('id="bgBlurSwitch"');
  const markup = await page.evaluate(html => {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    return doc.getElementById('bgBlurIntensity').parentElement.outerHTML
      + doc.getElementById('homeLivePreview').outerHTML;
  }, template);
  const css = readFileSync(new URL('../public/css/admin-preview-shell.css', import.meta.url), 'utf8');
  await page.setContent(`<!doctype html><style>${css}</style><button id="settingsBtn">设置</button><div id="settingsModal">${markup}</div>`);
  await page.evaluate(() => {
    window.AdminSettings = {
      previewData: {
        isPreviewModalVisible: () => true,
        getPreviewCategoryTree: () => [],
        flattenCategoryNames: () => [],
        getPreviewCardsState: () => ({ isLoaded: true, total: 0, cards: [] }),
      },
      previewNav: { renderCategoryNav() {}, closePreviewCategoryMoreMenus() {} },
    };
  });
  for (const file of ['defaults', 'form', 'core', 'preview-shared', 'preview-render', 'preview-controls']) {
    await page.addScriptTag({ path: `public/js/admin-settings-${file}.js` });
  }
  await page.evaluate(() => {
    const admin = window.AdminSettings;
    admin.core.init();
    admin.form.updateUIFromSettings();
    admin.previewControls.bindPreviewEvents();
    admin.previewRender.renderFullPreview();
  });

  const slider = page.getByRole('slider', { name: '背景虚化程度' });
  const wallpaper = page.locator('[data-preview-role="wallpaper"]');
  await expect(slider).toHaveValue('0');
  await expect(wallpaper).toHaveCSS('filter', 'blur(0px)');
  for (const device of ['desktop', 'mobile']) {
    await page.locator('#homeLivePreview').evaluate((root, device) => { root.dataset.device = device; }, device);
    for (const [key, value] of [['ArrowRight', '1'], ['End', '50'], ['Home', '0']]) {
      await slider.press(key);
      await expect(slider).toHaveValue(value);
      await expect(page.locator('#bgBlurIntensityValue')).toHaveText(value);
      await expect(wallpaper).toHaveCSS('filter', `blur(${value}px)`);
      const saved = await page.evaluate(() => window.AdminSettings.form.collectSettingsFromInputs());
      expect(saved.layout_bg_blur_intensity).toBe(value);
      expect(saved).not.toHaveProperty('layout_enable_bg_blur');
    }
  }
});

for (const device of ['desktop', 'mobile']) {
  test(`blurred wallpaper stays within the ${device} preview`, async ({ page }) => {
    await page.setViewportSize({ width: 1000, height: 500 });
    const template = readFileSync(new URL('../public/admin/index.html', import.meta.url), 'utf8');
    const markup = await page.evaluate(html => new DOMParser().parseFromString(html, 'text/html').getElementById('homeLivePreview').outerHTML, template);
    const css = ['admin-preview-shell.css', 'admin-preview-cards.css', 'tailwind.min.css']
      .map(file => readFileSync(new URL(`../public/css/${file}`, import.meta.url), 'utf8')).join('\n');
    await page.setContent(`<!doctype html><style>${css}</style><style>
      body { margin: 0; background: #eef2f7; }
      #homeLivePreview { margin: 40px; height: 360px; flex: none; border: 0; border-radius: 0; box-shadow: none; background: #eef2f7; }
      .home-live-preview-frame { visibility: hidden; }
      .home-live-preview-bg { background: #ef0000; }
      .home-live-preview-vignette { opacity: 0 !important; }
    </style>${markup}`);

    for (const width of [320, 560, 840]) {
      for (const blur of [0, 25, 100]) {
        await page.locator('#homeLivePreview').evaluate((root, { device, width, blur }) => {
          root.dataset.device = device;
          root.style.width = `${width}px`;
          root.style.setProperty('--preview-bg-blur', `${blur}px`);
          root.style.setProperty('--preview-bg-scale', blur ? '1.04' : '1');
        }, { device, width, blur });
        const frame = await page.locator('.home-live-preview-frame').boundingBox();
        const wallpaper = await page.locator('.home-live-preview-wallpaper').boundingBox();
        expect(wallpaper.x).toBeCloseTo(frame.x, 0);
        expect(wallpaper.width).toBeCloseTo(frame.width, 0);

        // 检查实际像素，确保模糊滤镜的绘制区域也没有漏到手机边界外。
        const screenshot = await page.screenshot();
        const pixels = await page.evaluate(async ({ data, frame }) => {
          const image = new Image();
          image.src = data;
          await image.decode();
          const canvas = document.createElement('canvas');
          canvas.width = image.width;
          canvas.height = image.height;
          const context = canvas.getContext('2d');
          context.drawImage(image, 0, 0);
          const pixel = (x, y) => [...context.getImageData(Math.round(x), Math.round(y), 1, 1).data].slice(0, 3);
          return {
            left: pixel(frame.x - 6, frame.y + frame.height / 2),
            right: pixel(frame.x + frame.width + 6, frame.y + frame.height / 2),
            center: pixel(frame.x + frame.width / 2, frame.y + frame.height / 2),
          };
        }, { data: `data:image/png;base64,${screenshot.toString('base64')}`, frame });
        expect(pixels.left).toEqual([238, 242, 247]);
        expect(pixels.right).toEqual([238, 242, 247]);
        expect(pixels.center[0]).toBeGreaterThan(180);
        expect(pixels.center[1]).toBeLessThan(150);
      }
    }
  });
}
