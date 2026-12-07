import { readFileSync } from 'node:fs';
import { test, expect } from '@playwright/test';

const CARD_KEYS = [
  'layout_card_style', 'layout_grid_cols', 'layout_background_transparency',
  'layout_card_border_radius', 'layout_hide_category', 'layout_hide_links', 'layout_hide_desc',
  'card_title_size', 'card_title_color', 'card_desc_size', 'card_desc_color',
];

test.beforeEach(async ({ page }) => {
  const template = readFileSync(new URL('../public/admin/index.html', import.meta.url), 'utf8');
  const css = [...template.matchAll(/href="\/css\/([^"?]+)(?:\?[^" ]*)?"/g)]
    .map(([, file]) => readFileSync(new URL(`../public/css/${file}`, import.meta.url), 'utf8')).join('\n');
  await page.route('**/*', route => route.abort());
  await page.setContent(template.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '').replace(/<link\b[^>]*>/gi, ''));
  await page.addStyleTag({ content: `${css}\n* { transition: none !important; animation: none !important; }` });
  await page.evaluate(() => {
    window.AdminSettings = {
      previewData: {
        isPreviewModalVisible: () => true,
        getPreviewCategoryTree: () => [],
        flattenCategoryNames: () => [],
        getPreviewCardsState: () => ({ isLoaded: true, total: 1, cards: [
          { id: 1, name: 'Example', url: 'https://example.com', displayUrl: 'example.com', hasValidUrl: true, desc: 'Description' },
        ] }),
      },
      previewNav: { renderCategoryNav() {}, closePreviewCategoryMoreMenus() {} },
    };
  });
  await page.addScriptTag({ path: 'public/js/wallpaper-defaults.js' });
  for (const file of ['defaults', 'form', 'core', 'preview-shared', 'preview-render', 'preview-controls', 'preview']) {
    await page.addScriptTag({ path: `public/js/admin-settings-${file}.js` });
  }
  await page.evaluate(() => {
    document.getElementById('settingsModal').style.display = 'block';
    window.AdminSettings.core.init();
    window.AdminSettings.preview.init();
    window.AdminSettings.form.updateUIFromSettings();
  });
  await page.locator('[data-tab="layout-settings"]').click();
});

for (const device of ['desktop', 'mobile']) {
  test(`${device} style buttons load their presets and preserve the other device`, async ({ page }) => {
    await page.evaluate(() => {
      Object.assign(window.AdminSettings.currentSettings, {
        card_title_size: '32', card_title_color: '#ef4444', card_desc_size: '21', card_desc_color: '#2563eb',
        mobile_card_title_size: '28', mobile_card_title_color: '#a855f7', mobile_card_desc_size: '19', mobile_card_desc_color: '#15803d',
      });
      window.AdminSettings.form.updateUIFromSettings();
    });
    await page.locator(`[data-card-device-tab="${device}"]`).click();
    const isMobile = device === 'mobile';
    const prefix = isMobile ? 'mobile_' : '';
    const otherPrefix = isMobile ? '' : 'mobile_';
    const buttonPrefix = isMobile ? 'mobileBtnStyle' : 'btnStyle';
    const radioName = isMobile ? 'mobileGridCols' : 'gridCols';
    const transparencyId = isMobile ? 'mobileBackgroundTransparency' : 'backgroundTransparency';
    const radiusId = isMobile ? 'mobileCardRadius' : 'cardRadius';
    const titleId = isMobile ? 'mobileCardTitle' : 'cardTitle';
    const descId = isMobile ? 'mobileCardDesc' : 'cardDesc';
    const hideIds = isMobile
      ? ['mobileHideCategory', 'mobileHideLinks', 'mobileHideDesc']
      : ['hideCategory', 'hideLinks', 'hideDesc'];
    const otherSettings = await page.evaluate(({ prefix, keys }) => {
      const current = window.AdminSettings.currentSettings;
      return Object.fromEntries(keys.map(key => [`${prefix}${key}`, current[`${prefix}${key}`]]));
    }, { prefix: otherPrefix, keys: CARD_KEYS });

    for (const style of [2, 3, 1, 2]) {
      await page.evaluate(({ titleId, descId }) => {
        for (const [id, value] of [[`${titleId}Size`, '32'], [`${titleId}Color`, '#ef4444'], [`${descId}Size`, '21'], [`${descId}Color`, '#2563eb']]) {
          const input = document.getElementById(id);
          input.value = value;
          input.dispatchEvent(new Event('input', { bubbles: true }));
        }
      }, { titleId, descId });
      await page.locator(`#${buttonPrefix}${style}`).click();
      const cols = String(style + (isMobile ? 1 : 3));
      const transparency = style === 3 ? '100' : '65';
      const hidden = [style !== 1, style === 3 || (isMobile && style === 2), style === 3 || (isMobile && style === 2)];
      await expect(page.locator(`input[name="${radioName}"]:checked`)).toHaveValue(cols);
      await expect(page.locator(`#${transparencyId}`)).toHaveValue(transparency);
      await expect(page.locator(`#${transparencyId}Value`)).toHaveText(transparency);
      await expect(page.locator(`#${radiusId}`)).toHaveValue('15');
      await expect(page.locator(`#${radiusId}Value`)).toHaveText('15');
      await expect(page.locator(`#${titleId}Size`)).toHaveValue(isMobile ? '13' : '14');
      await expect(page.locator(`#${descId}Size`)).toHaveValue(isMobile ? '11' : '14');
      for (const id of [titleId, descId]) {
        await expect(page.locator(`#${id}Color`)).toHaveValue('');
        await expect(page.locator(`#${id}ColorPicker`)).toHaveClass(/color-picker-follow-default/);
      }
      const title = page.locator('#homeLivePreview .site-title');
      await expect(title).toHaveCSS('font-size', isMobile ? '13px' : '14px');
      await expect(title).toHaveCSS('color', style === 3 ? 'rgb(255, 255, 255)' : 'rgb(17, 24, 39)');
      for (const [index, id] of hideIds.entries()) {
        await expect(page.locator(`#${id}Switch`)).toBeChecked({ checked: hidden[index] });
        if (style === 3) await expect(page.locator(`#${id}Option`)).toBeHidden();
        else await expect(page.locator(`#${id}Option`)).toBeVisible();
      }
      await expect.poll(() => page.locator('#homeLivePreview').evaluate(root => ({
        cols: root.style.getPropertyValue('--preview-grid-cols'),
        radius: root.style.getPropertyValue('--card-radius'),
        opacity: root.style.getPropertyValue('--card-background-opacity'),
      }))).toEqual({ cols, radius: '15px', opacity: String(1 - Number(transparency) / 100) });

      const saved = await page.evaluate(() => window.AdminSettings.form.collectSettingsFromInputs());
      expect(saved).toMatchObject({
        [`${prefix}layout_card_style`]: `style${style}`,
        [`${prefix}layout_grid_cols`]: cols,
        [`${prefix}layout_background_transparency`]: transparency,
        [`${prefix}layout_card_border_radius`]: '15',
        [`${prefix}layout_hide_category`]: hidden[0],
        [`${prefix}layout_hide_links`]: hidden[1],
        [`${prefix}layout_hide_desc`]: hidden[2],
        [`${prefix}card_title_size`]: isMobile ? '13' : '14',
        [`${prefix}card_desc_size`]: isMobile ? '11' : '14',
        [`${prefix}card_title_color`]: '',
        [`${prefix}card_desc_color`]: '',
        ...otherSettings,
      });
    }
  });
}

test('settings readback keeps custom card values until a style button is clicked', async ({ page }) => {
  const custom = {
    layout_card_style: 'style2', layout_grid_cols: '7', layout_background_transparency: '23',
    layout_card_border_radius: '4', layout_hide_category: 'false', layout_hide_links: 'true', layout_hide_desc: 'true',
    mobile_layout_card_style: 'style1', mobile_layout_grid_cols: '1', mobile_layout_background_transparency: '47',
    mobile_layout_card_border_radius: '6', mobile_layout_hide_category: 'true', mobile_layout_hide_links: 'false', mobile_layout_hide_desc: 'true',
    card_title_size: '32', card_title_color: '#ef4444', card_desc_size: '21', card_desc_color: '#2563eb',
    mobile_card_title_size: '28', mobile_card_title_color: '#a855f7', mobile_card_desc_size: '19', mobile_card_desc_color: '#15803d',
  };
  await page.evaluate(custom => {
    window.AdminSettings.defaults.applyServerSettings(custom);
    window.AdminSettings.form.updateUIFromSettings();
  }, custom);
  await expect(page.locator('#backgroundTransparency')).toHaveValue('23');
  await expect(page.locator('#cardRadius')).toHaveValue('4');
  await expect(page.locator('#mobileBackgroundTransparency')).toHaveValue('47');
  await expect(page.locator('#mobileCardRadius')).toHaveValue('6');
  const saved = await page.evaluate(() => window.AdminSettings.form.collectSettingsFromInputs());
  for (const [key, value] of Object.entries(custom)) {
    expect(String(saved[key])).toBe(value);
  }
  await page.locator('#btnStyle2').click();
  await expect(page.locator('#backgroundTransparency')).toHaveValue('65');
  await expect(page.locator('#cardRadius')).toHaveValue('15');
  await expect(page.locator('#mobileBackgroundTransparency')).toHaveValue('47');
  await expect(page.locator('#mobileCardRadius')).toHaveValue('6');
  await expect(page.locator('#cardTitleSize')).toHaveValue('14');
  await expect(page.locator('#cardDescSize')).toHaveValue('14');
  await expect(page.locator('#cardTitleColor')).toHaveValue('');
  await expect(page.locator('#cardDescColor')).toHaveValue('');
  await expect(page.locator('#mobileCardTitleSize')).toHaveValue('28');
  await expect(page.locator('#mobileCardTitleColor')).toHaveValue('#a855f7');
});
