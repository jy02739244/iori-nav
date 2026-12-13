import { test, expect } from '@playwright/test';

// 使用真实后台模板与表单脚本，只在本用例内保存配置，避免影响其他测试。
async function setupSettings(page, saved = {}) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.route('https://**', route => route.abort());
  await page.route('/search-settings-test', route => route.fulfill({ path: 'public/admin/index.html' }));
  await page.route('**/api/**', route => {
    if (new URL(route.request().url()).pathname !== '/api/settings') {
      return route.fulfill({ json: { code: 200, data: [], total: 0 } });
    }
    if (route.request().method() === 'POST') saved = route.request().postDataJSON();
    return route.fulfill({ json: { code: 200, data: saved } });
  });
  const group = page.getByRole('radiogroup', { name: '站外搜索' });
  async function openSettings() {
    const loaded = page.waitForResponse('**/api/settings');
    await page.locator('#settingsBtn').click();
    await loaded;
  }
  await page.goto('/search-settings-test');
  await openSettings();
  return { group, openSettings, getSaved: () => saved };
}

test('站外搜索三档设置同步桌面及移动预览，保存后重新打开仍显示选中项', async ({ page }) => {
  const { group, openSettings, getSaved } = await setupSettings(page);
  const preview = page.locator('#homeLivePreview');
  await expect(group.getByRole('radio', { name: '横向标签' })).toBeChecked();
  for (const [mode, label] of [['dropdown', '下拉菜单'], ['off', '关闭'], ['horizontal', '横向标签']]) {
    await group.getByText(label).click();
    for (const device of ['desktop', 'mobile']) {
      await page.locator(`[data-preview-device="${device}"]`).click();
      await expect(preview.locator('.live-search-engines')).toBeVisible({ visible: mode === 'horizontal' });
      await expect(preview.locator('.live-search-picker')).toBeVisible({ visible: mode === 'dropdown' });
    }
    await page.locator('#saveSettingsBtn').click();
    await expect(group).toBeHidden();
    expect(getSaved().home_search_engine_enabled).toBe(mode !== 'off');
    if (mode !== 'off') expect(getSaved().home_search_engine_layout).toBe(mode);
    await page.reload();
    await openSettings();
    await expect(group.getByRole('radio', { name: label })).toBeChecked();
  }
  await page.setViewportSize({ width: 320, height: 740 });
  const buttons = group.locator('.card-segment-option');
  await expect(buttons).toHaveCount(3);
  expect(await buttons.evaluateAll(items => new Set(items.map(item => item.getBoundingClientRect().top)).size)).toBe(1);
  expect(await group.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
});

test('旧站点保存下拉菜单失败后，取消并重开设置恢复横向标签', async ({ page }) => {
  const { group, openSettings, getSaved } = await setupSettings(page, { home_search_engine_enabled: 'true' });
  await group.getByText('下拉菜单').click();
  await page.route('**/api/settings', route => route.fulfill({
    status: 400, json: { code: 400, message: '保存失败' },
  }), { times: 1 });
  const failedSave = page.waitForResponse('**/api/settings');
  await page.locator('#saveSettingsBtn').click();
  expect((await failedSave).status()).toBe(400);
  await expect(page.locator('#saveSettingsBtn')).toBeEnabled();
  await page.locator('#cancelSettingsBtn').click();

  // 不刷新页面，复用上一次保存失败后留在内存中的设置对象。
  await openSettings();
  await expect(group.getByRole('radio', { name: '横向标签' })).toBeChecked();
  await expect(page.locator('#homeLivePreview .live-search-engines')).toBeVisible();
  await page.locator('#homeSiteName').fill('新站名');
  await page.locator('#saveSettingsBtn').click();
  await expect(group).toBeHidden();
  expect(getSaved().home_search_engine_layout).toBe('horizontal');
});
