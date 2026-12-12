(function () {
  const ns = window.AdminSettings = window.AdminSettings || {};

  const BOOLEAN_FIELDS = [
    'layout_hide_desc',
    'layout_hide_links',
    'layout_hide_category',
    'layout_show_icon_frame',
    'layout_hide_title',
    'layout_hide_subtitle',
    'home_hide_stats',
    'home_hide_hitokoto',
    'home_show_clock',
    'home_show_category_count',
    'home_respect_reduced_motion',
    'home_clock_shadow',
    'home_clock_bold',
    'home_screensaver_hitokoto_shadow',
    'home_screensaver_hitokoto_bold',
    'home_hide_admin',
    'home_search_engine_enabled',
    'home_remember_last_category',
    'layout_enable_frosted_glass',
    'mobile_layout_hide_desc',
    'mobile_layout_hide_links',
    'mobile_layout_hide_category',
    'mobile_layout_show_icon_frame',
    'mobile_layout_enable_frosted_glass',
  ];

  // 空串语义是「回退到默认值」，所以服务端给空值时跳过赋值，保留 createDefaultSettings 的默认
  const TRUTHY_STRING_FIELDS = [
    'provider',
    'baseUrl',
    'model',
    'home_title_size',
    'home_title_color',
    'home_subtitle_size',
    'home_subtitle_color',
    'home_stats_size',
    'home_stats_color',
    'home_hitokoto_size',
    'home_hitokoto_color',
    'home_clock_size',
    'home_clock_color',
    'home_search_engine_color',
    'home_clock_opacity',
    'home_title_font',
    'home_subtitle_font',
    'home_stats_font',
    'home_hitokoto_font',
    'home_site_name',
    'home_logo_url',
    'home_site_description',
    'home_hitokoto_custom',
    'home_default_category',
    'home_category_position',
    'home_category_flow',
    'layout_frosted_glass_intensity',
    'layout_grid_cols',
    'layout_custom_wallpaper',
    'layout_custom_wallpaper_mobile',
    'layout_menu_layout',
    'layout_bg_blur_intensity',
    'layout_bg_blur_intensity_mobile',
    'layout_background_transparency',
    'mobile_layout_background_transparency',
    'wallpaper_source',
    'wallpaper_cid_360',
    'layout_card_style',
    'layout_card_animation',
    'layout_card_border_radius',
    'card_title_font',
    'card_title_size',
    'card_title_color',
    'card_desc_font',
    'card_desc_size',
    'card_desc_color',
    'mobile_layout_frosted_glass_intensity',
    'mobile_layout_grid_cols',
    'mobile_layout_card_style',
    'mobile_layout_card_animation',
    'mobile_layout_card_border_radius',
    'mobile_card_title_font',
    'mobile_card_title_size',
    'mobile_card_title_color',
    'mobile_card_desc_font',
    'mobile_card_desc_size',
    'mobile_card_desc_color',
  ];

  // 空串是有效值而非「回退默认」，服务端给什么就是什么。
  // webdav_dir 留空的语义是「备份放根目录」，用 truthy 判断会让清空操作被内存里的旧值顶掉。
  const DEFINED_STRING_FIELDS = [
    'bing_country',
    'webdav_url',
    'webdav_username',
    'webdav_dir',
  ];

  const MOBILE_FALLBACK_FIELDS = [
    ['mobile_layout_hide_category', 'layout_hide_category'],
    ['mobile_layout_enable_frosted_glass', 'layout_enable_frosted_glass'],
    ['mobile_layout_frosted_glass_intensity', 'layout_frosted_glass_intensity'],
    ['mobile_layout_card_animation', 'layout_card_animation'],
    ['mobile_layout_card_border_radius', 'layout_card_border_radius'],
    ['mobile_card_title_font', 'card_title_font'],
    ['mobile_card_title_color', 'card_title_color'],
    ['mobile_card_desc_font', 'card_desc_font'],
    ['mobile_card_desc_color', 'card_desc_color'],
  ];

  function createDefaultSettings() {
    return {
      provider: 'workers-ai',
      apiKey: '',
      baseUrl: '',
      model: '@cf/google/gemma-4-26b-a4b-it',
      has_api_key: false,
      layout_hide_desc: false,
      layout_hide_links: false,
      layout_hide_category: false,
      layout_hide_title: false,
      home_title_size: '',
      home_title_color: '',
      layout_hide_subtitle: false,
      home_subtitle_size: '',
      home_subtitle_color: '',
      home_hide_stats: false,
      home_stats_size: '',
      home_stats_color: '',
      home_hide_hitokoto: false,
      home_show_clock: true,
      home_show_category_count: true,
      home_respect_reduced_motion: false,
      home_clock_size: '',
      home_clock_color: '',
      home_clock_opacity: '',
      home_clock_shadow: true,
      home_clock_bold: true,
      home_screensaver_hitokoto_shadow: true,
      home_screensaver_hitokoto_bold: true,
      home_hitokoto_size: '',
      home_hitokoto_color: '',
      home_hide_admin: false,
      home_search_engine_enabled: false,
      home_search_engine_color: '',
      home_default_category: '',
      home_remember_last_category: false,
      home_title_font: '',
      home_subtitle_font: '',
      home_stats_font: '',
      home_hitokoto_font: '',
      home_site_name: '',
      home_logo_url: '',
      home_site_description: '',
      home_hitokoto_custom: '',
      home_category_position: 'below_search',
      home_category_flow: 'single_line',
      layout_enable_frosted_glass: false,
      layout_frosted_glass_intensity: '15',
      layout_grid_cols: '4',
      layout_custom_wallpaper: '',
      layout_custom_wallpaper_mobile: '',
      layout_menu_layout: 'horizontal',
      layout_bg_blur_intensity: '0',
      layout_bg_blur_intensity_mobile: '',
      bing_country: '',
      wallpaper_source: 'bing',
      wallpaper_cid_360: '36',
      layout_card_style: 'style1',
      layout_show_icon_frame: true,
      layout_background_transparency: '0',
      layout_card_animation: 'radial',
      layout_card_border_radius: '12',
      card_title_font: '',
      card_title_size: '14',
      card_title_color: '',
      card_desc_font: '',
      card_desc_size: '14',
      card_desc_color: '',
      mobile_layout_hide_desc: true,
      mobile_layout_hide_links: true,
      mobile_layout_hide_category: false,
      mobile_layout_show_icon_frame: true,
      mobile_layout_background_transparency: '0',
      mobile_layout_enable_frosted_glass: false,
      mobile_layout_frosted_glass_intensity: '15',
      mobile_layout_grid_cols: '3',
      mobile_layout_card_style: 'style2',
      mobile_layout_card_animation: 'radial',
      mobile_layout_card_border_radius: '12',
      mobile_card_title_font: '',
      mobile_card_title_size: '13',
      mobile_card_title_color: '',
      mobile_card_desc_font: '',
      mobile_card_desc_size: '11',
      mobile_card_desc_color: '',
      webdav_url: '',
      webdav_username: '',
      webdav_password: '',
      webdav_dir: '',
      has_webdav_password: false,
    };
  }

  const currentSettings = ns.currentSettings || createDefaultSettings();
  ns.currentSettings = currentSettings;

  function parseBool(value) {
    return value === true || value === 'true' || value === '1';
  }

  function normalizeCategoryPosition(position, menuLayout) {
    if (position === 'above_description') return 'top';
    if (['below_search', 'above_search', 'left', 'top'].includes(position)) return position;
    return menuLayout === 'vertical' ? 'left' : 'below_search';
  }

  function applyServerSettings(serverSettings, targetSettings = currentSettings) {
    if (!serverSettings) return targetSettings;

    if (serverSettings.provider) targetSettings.provider = serverSettings.provider;
    targetSettings.has_api_key = !!serverSettings.has_api_key;
    if (serverSettings.apiKey) targetSettings.apiKey = serverSettings.apiKey;
    targetSettings.has_webdav_password = !!serverSettings.has_webdav_password;

    BOOLEAN_FIELDS.forEach(field => {
      if (serverSettings[field] !== undefined) {
        targetSettings[field] = parseBool(serverSettings[field]);
      }
    });

    TRUTHY_STRING_FIELDS.forEach(field => {
      if (serverSettings[field]) {
        targetSettings[field] = serverSettings[field];
      }
    });

    DEFINED_STRING_FIELDS.forEach(field => {
      if (serverSettings[field] !== undefined) {
        targetSettings[field] = serverSettings[field];
      }
    });

    if (serverSettings.home_category_position === undefined && serverSettings.layout_menu_layout === 'vertical') {
      targetSettings.home_category_position = 'left';
      targetSettings.layout_menu_layout = 'vertical';
    } else {
      const categoryPosition = normalizeCategoryPosition(
        targetSettings.home_category_position,
        targetSettings.layout_menu_layout
      );
      targetSettings.home_category_position = categoryPosition;
      targetSettings.layout_menu_layout = categoryPosition === 'left' ? 'vertical' : 'horizontal';
    }

    MOBILE_FALLBACK_FIELDS.forEach(([mobileKey, desktopKey]) => {
      if (serverSettings[mobileKey] === undefined) {
        targetSettings[mobileKey] = targetSettings[desktopKey];
      }
    });

    if (serverSettings.mobile_layout_grid_cols === undefined) {
      targetSettings.mobile_layout_grid_cols = '3';
    }

    for (const prefix of ['', 'mobile_']) {
      const key = `${prefix}layout_background_transparency`;
      if (serverSettings[key] === undefined || String(serverSettings[key]).trim() === '') {
        const isStyle3 = targetSettings[`${prefix}layout_card_style`] === 'style3';
        const hasFrame = !isStyle3 || targetSettings[`${prefix}layout_show_icon_frame`] !== false;
        targetSettings[key] = !hasFrame ? '100' : (targetSettings[`${prefix}layout_enable_frosted_glass`] ? (isStyle3 ? '65' : '60') : '0');
      } else {
        targetSettings[key] = String(serverSettings[key]);
      }
    }

    return targetSettings;
  }

  ns.defaults = {
    createDefaultSettings,
    parseBool,
    normalizeCategoryPosition,
    /**
     * WebDAV 密码三种语义：
     *   null          → 显式清除（由清除按钮发送 null，不走此函数）
     *   非空字符串    → 写入新密码
     *   空字符串      → 不修改，不发送该字段（有已存密码）或设为空（无已存密码）
     * 主设置保存（collectSettingsFromInputs）与备份前落库（saveWebdavConfig）
     * 共用此函数，确保两处实现一致。
     * @param {string} newPassword - 当前表单输入的密码值
     * @param {boolean} hasStoredPassword - 服务端是否已存密码
     * @returns {string|undefined} undefined 表示不发送该字段
     */
    resolveWebdavPasswordForPayload(newPassword, hasStoredPassword) {
      if (newPassword) return newPassword;
      if (hasStoredPassword) return undefined;
      return '';
    },
    applyServerSettings,
  };
})();
