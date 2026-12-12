import test from 'node:test';
import assert from 'node:assert/strict';

import { getSettingsKeys, normalizeSettingValueForStorage, parseSettings } from '../functions/lib/settings-parser.js';

test('parseSettings applies documented defaults', () => {
  const settings = parseSettings([]);

  assert.equal(settings.layout_grid_cols, '4');
  assert.equal(settings.layout_menu_layout, 'horizontal');
  assert.equal(settings.home_category_position, 'below_search');
  assert.equal(settings.home_category_flow, 'single_line');
  assert.equal(settings.layout_card_animation, 'radial');
  assert.equal(settings.layout_hide_desc, false);
  assert.equal(settings.layout_bg_blur_intensity, '0');
  assert.equal(settings.layout_custom_wallpaper_mobile, '');
  assert.equal(settings.layout_bg_blur_intensity_mobile, '');
  assert.equal(settings.mobile_layout_grid_cols, '3');
  assert.equal(settings.mobile_layout_card_animation, 'radial');
  assert.equal(settings.mobile_layout_hide_desc, true);
  assert.equal(settings.mobile_layout_hide_links, true);
  assert.equal(settings.mobile_layout_card_style, 'style2');
  assert.equal(settings.mobile_layout_show_icon_frame, true);
  assert.equal(settings.layout_show_icon_frame, true);
  assert.equal(settings.layout_background_transparency, '0');
  assert.equal(settings.mobile_layout_background_transparency, '0');
  assert.equal(settings.card_title_size, '14');
  assert.equal(settings.card_desc_size, '14');
  assert.equal(settings.mobile_card_title_size, '13');
  assert.equal(settings.mobile_card_desc_size, '11');
});

test('parseSettings converts stored boolean strings consistently', () => {
  const settings = parseSettings([
    { key: 'layout_hide_desc', value: 'true' },
    { key: 'layout_hide_links', value: 'false' },
    { key: 'home_hide_admin', value: 'true' },
    { key: 'layout_grid_cols', value: '6' },
    { key: 'layout_card_animation', value: 'flipIn' },
    { key: 'mobile_layout_show_icon_frame', value: 'false' },
    { key: 'layout_show_icon_frame', value: 'false' },
  ]);

  assert.equal(settings.layout_hide_desc, true);
  assert.equal(settings.layout_hide_links, false);
  assert.equal(settings.home_hide_admin, true);
  assert.equal(settings.layout_grid_cols, '6');
  assert.equal(settings.layout_card_animation, 'flipIn');
  assert.equal(settings.mobile_layout_show_icon_frame, false);
  assert.equal(settings.layout_show_icon_frame, false);
});

test('parseSettings lets mobile card settings inherit desktop settings when missing except independent mobile defaults', () => {
  const settings = parseSettings([
    { key: 'layout_hide_desc', value: 'false' },
    { key: 'layout_hide_links', value: 'false' },
    { key: 'layout_enable_frosted_glass', value: 'true' },
    { key: 'layout_frosted_glass_intensity', value: '28' },
    { key: 'layout_card_style', value: 'style1' },
    { key: 'layout_card_animation', value: 'flipIn' },
    { key: 'card_title_size', value: '18' },
  ]);

  assert.equal(settings.mobile_layout_hide_desc, true);
  assert.equal(settings.mobile_layout_hide_links, true);
  assert.equal(settings.mobile_layout_enable_frosted_glass, true);
  assert.equal(settings.mobile_layout_frosted_glass_intensity, '28');
  assert.equal(settings.mobile_layout_card_style, 'style2');
  assert.equal(settings.mobile_layout_card_animation, 'flipIn');
  assert.equal(settings.mobile_card_title_size, '13');
  assert.equal(settings.mobile_card_desc_size, '11');
  assert.equal(settings.mobile_layout_grid_cols, '3');
});

test('parseSettings maps legacy category layout settings to category position', () => {
  const verticalSettings = parseSettings([
    { key: 'layout_menu_layout', value: 'vertical' },
  ]);
  const topSettings = parseSettings([
    { key: 'home_category_position', value: 'above_description' },
  ]);

  assert.equal(verticalSettings.home_category_position, 'left');
  assert.equal(verticalSettings.layout_menu_layout, 'vertical');
  assert.equal(topSettings.home_category_position, 'top');
  assert.equal(topSettings.layout_menu_layout, 'horizontal');
});

test('getSettingsKeys matches parseable setting fields', () => {
  const keys = getSettingsKeys();

  assert.ok(keys.includes('layout_custom_wallpaper'));
  assert.ok(keys.includes('layout_custom_wallpaper_mobile'));
  assert.ok(keys.includes('layout_bg_blur_intensity_mobile'));
  assert.ok(keys.includes('home_default_category'));
  assert.ok(keys.includes('home_footer_text'));
  assert.ok(keys.includes('layout_card_animation'));
  assert.ok(keys.includes('card_desc_color'));
  assert.equal(new Set(keys).size, keys.length);
});

test('background transparency validates endpoints and replaces the legacy appearance switches', () => {
  for (const key of ['layout_background_transparency', 'mobile_layout_background_transparency']) {
    for (const value of ['0', '50', '100']) {
      assert.deepEqual(normalizeSettingValueForStorage(key, value), { ok: true, value });
    }
    for (const value of ['-1', '101', '12.5', 'NaN', '50; color:red']) {
      assert.equal(normalizeSettingValueForStorage(key, value).ok, false, value);
    }
  }
  for (const prefix of ['', 'mobile_']) {
    for (const [style, frame, frosted, expected] of [
      ['style3', true, false, '0'], ['style3', true, true, '65'],
      ['style3', false, true, '100'], ['style1', true, true, '60'],
    ]) {
      const legacy = [
        { key: `${prefix}layout_card_style`, value: style },
        { key: `${prefix}layout_show_icon_frame`, value: String(frame) },
        { key: `${prefix}layout_enable_frosted_glass`, value: String(frosted) },
      ];
      const key = `${prefix}layout_background_transparency`;
      assert.equal(parseSettings(legacy)[key], expected);
      assert.equal(parseSettings([...legacy, { key, value: '0' }])[key], '0');
      assert.equal(parseSettings([...legacy, { key, value: '100' }])[key], '100');
    }
  }
});

test('normalizeSettingValueForStorage validates style and enum settings', () => {
  assert.deepEqual(normalizeSettingValueForStorage('home_title_size', '36'), { ok: true, value: '36' });
  assert.deepEqual(normalizeSettingValueForStorage('home_title_color', '#ffffff'), { ok: true, value: '#ffffff' });
  assert.deepEqual(normalizeSettingValueForStorage('card_desc_color', 'undefined'), { ok: true, value: '' });
  assert.deepEqual(normalizeSettingValueForStorage('card_desc_color', 'null'), { ok: true, value: '' });
  assert.equal(normalizeSettingValueForStorage('home_title_color', '#fff;position:fixed').ok, false);
  assert.equal(normalizeSettingValueForStorage('layout_grid_cols', '9').ok, false);
  assert.deepEqual(normalizeSettingValueForStorage('mobile_layout_grid_cols', '3'), { ok: true, value: '3' });
  assert.deepEqual(normalizeSettingValueForStorage('mobile_layout_grid_cols', '4'), { ok: true, value: '4' });
  assert.equal(normalizeSettingValueForStorage('mobile_layout_grid_cols', '5').ok, false);
  assert.deepEqual(normalizeSettingValueForStorage('layout_card_style', 'style3'), { ok: true, value: 'style3' });
  assert.deepEqual(normalizeSettingValueForStorage('mobile_layout_card_style', 'style3'), { ok: true, value: 'style3' });
  assert.equal(normalizeSettingValueForStorage('layout_card_style', 'style4').ok, false);
  assert.deepEqual(normalizeSettingValueForStorage('layout_card_animation', 'radial'), { ok: true, value: 'radial' });
  assert.deepEqual(normalizeSettingValueForStorage('mobile_layout_card_animation', 'random'), { ok: true, value: 'random' });
  assert.deepEqual(normalizeSettingValueForStorage('layout_card_animation', 'random'), { ok: true, value: 'random' });
  assert.equal(normalizeSettingValueForStorage('layout_card_animation', 'bounceIn').ok, false);
  assert.deepEqual(normalizeSettingValueForStorage('layout_card_border_radius', '0'), { ok: true, value: '0' });
  assert.deepEqual(normalizeSettingValueForStorage('mobile_layout_card_border_radius', '0'), { ok: true, value: '0' });
  assert.deepEqual(normalizeSettingValueForStorage('layout_frosted_glass_intensity', '0'), { ok: true, value: '0' });
  assert.deepEqual(normalizeSettingValueForStorage('mobile_layout_frosted_glass_intensity', '0'), { ok: true, value: '0' });
  assert.deepEqual(normalizeSettingValueForStorage('home_category_position', 'above_description'), { ok: true, value: 'top' });
  assert.deepEqual(normalizeSettingValueForStorage('home_category_position', 'above_search'), { ok: true, value: 'above_search' });
  assert.deepEqual(normalizeSettingValueForStorage('home_category_position', 'left'), { ok: true, value: 'left' });
  assert.deepEqual(normalizeSettingValueForStorage('home_category_position', 'top'), { ok: true, value: 'top' });
  assert.equal(normalizeSettingValueForStorage('home_category_position', 'right').ok, false);
  assert.deepEqual(normalizeSettingValueForStorage('home_category_flow', 'multi_line'), { ok: true, value: 'multi_line' });
  assert.deepEqual(normalizeSettingValueForStorage('home_footer_text', '自定义页脚'), { ok: true, value: '自定义页脚' });
  assert.equal(normalizeSettingValueForStorage('home_category_flow', 'wrap').ok, false);
  assert.equal(normalizeSettingValueForStorage('layout_custom_wallpaper', 'javascript:alert(1)').ok, false);
  assert.equal(normalizeSettingValueForStorage('layout_custom_wallpaper_mobile', 'javascript:alert(1)').ok, false);
  assert.deepEqual(normalizeSettingValueForStorage('layout_custom_wallpaper_mobile', 'https://example.com/mobile.jpg'), { ok: true, value: 'https://example.com/mobile.jpg' });
  // 手机虚化留空 = 跟随电脑，不能归一成明确关闭的 0
  assert.deepEqual(normalizeSettingValueForStorage('layout_bg_blur_intensity_mobile', ''), { ok: true, value: '' });
  assert.deepEqual(normalizeSettingValueForStorage('layout_bg_blur_intensity_mobile', '0'), { ok: true, value: '0' });
  assert.deepEqual(normalizeSettingValueForStorage('layout_bg_blur_intensity_mobile', '25'), { ok: true, value: '25' });
  assert.equal(normalizeSettingValueForStorage('layout_bg_blur_intensity_mobile', '51').ok, false);
});
