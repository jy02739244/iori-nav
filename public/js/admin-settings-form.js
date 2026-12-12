(function () {
  const ns = window.AdminSettings = window.AdminSettings || {};
  const currentSettings = ns.currentSettings || ns.defaults?.createDefaultSettings?.() || {};
  ns.currentSettings = currentSettings;
  const DEFAULT_WORKERS_AI_MODEL = '@cf/google/gemma-4-26b-a4b-it';
  const DEFAULT_GEMINI_MODEL = 'gemini-1.5-flash';
  const DEFAULT_OPENAI_MODEL = 'gpt-3.5-turbo';

  function getRefs() {
    return {
      settingsBtn: document.getElementById('settingsBtn'),
      settingsModal: document.getElementById('settingsModal'),
      closeBtn: document.getElementById('closeSettingsModal'),
      cancelBtn: document.getElementById('cancelSettingsBtn'),
      saveBtn: document.getElementById('saveSettingsBtn'),
      settingsTabBtns: document.querySelectorAll('.settings-tab-btn'),
      settingsTabContents: document.querySelectorAll('.settings-tab-content'),
      providerSelector: document.getElementById('providerSelector'),
      baseUrlGroup: document.getElementById('baseUrlGroup'),
      apiKeyInput: document.getElementById('apiKey'),
      baseUrlInput: document.getElementById('baseUrl'),
      modelNameInput: document.getElementById('modelName'),
      modelNameLabel: document.getElementById('modelNameLabel'),
      modelNameHint: document.getElementById('modelNameHint'),
      hideDescSwitch: document.getElementById('hideDescSwitch'),
      hideLinksSwitch: document.getElementById('hideLinksSwitch'),
      hideCategorySwitch: document.getElementById('hideCategorySwitch'),
      backgroundTransparencyRange: document.getElementById('backgroundTransparency'),
      backgroundTransparencyValue: document.getElementById('backgroundTransparencyValue'),
      hideAdminSwitch: document.getElementById('hideAdminSwitch'),
      gridColsRadios: document.getElementsByName('gridCols'),
      categoryPositionRadios: document.getElementsByName('categoryPosition'),
      categoryFlowRadios: document.getElementsByName('categoryFlow'),
      customWallpaperInput: document.getElementById('customWallpaperInput'),
      customWallpaperMobileInput: document.getElementById('customWallpaperMobileInput'),
      bgBlurIntensityRange: document.getElementById('bgBlurIntensity'),
      bgBlurIntensityValue: document.getElementById('bgBlurIntensityValue'),
      bgBlurIntensityMobileRange: document.getElementById('bgBlurIntensityMobile'),
      bgBlurIntensityMobileValue: document.getElementById('bgBlurIntensityMobileValue'),
      bingCountrySelect: document.getElementById('bingCountry'),
      onlineWallpapersDiv: document.getElementById('onlineWallpapers'),
      category360Select: document.getElementById('category360'),
      hideTitleSwitch: document.getElementById('hideTitleSwitch'),
      homeTitleSizeInput: document.getElementById('homeTitleSize'),
      homeTitleColorInput: document.getElementById('homeTitleColor'),
      homeTitleColorPicker: document.getElementById('homeTitleColorPicker'),
      hideSubtitleSwitch: document.getElementById('hideSubtitleSwitch'),
      homeSubtitleSizeInput: document.getElementById('homeSubtitleSize'),
      homeSubtitleColorInput: document.getElementById('homeSubtitleColor'),
      homeSubtitleColorPicker: document.getElementById('homeSubtitleColorPicker'),
      hideStatsSwitch: document.getElementById('hideStatsSwitch'),
      homeStatsSizeInput: document.getElementById('homeStatsSize'),
      homeStatsColorInput: document.getElementById('homeStatsColor'),
      homeStatsColorPicker: document.getElementById('homeStatsColorPicker'),
      hideHitokotoSwitch: document.getElementById('hideHitokotoSwitch'),
      showClockSwitch: document.getElementById('showClockSwitch'),
      homeShowCategoryCountSwitch: document.getElementById('homeShowCategoryCountSwitch'),
      homeRespectReducedMotionSwitch: document.getElementById('homeRespectReducedMotionSwitch'),
      homeClockSizeInput: document.getElementById('homeClockSize'),
      homeClockSizeValue: document.getElementById('homeClockSizeValue'),
      homeClockOpacityInput: document.getElementById('homeClockOpacity'),
      homeClockOpacityValue: document.getElementById('homeClockOpacityValue'),
      homeClockColorInput: document.getElementById('homeClockColor'),
      homeClockColorPicker: document.getElementById('homeClockColorPicker'),
      homeClockShadowSwitch: document.getElementById('homeClockShadowSwitch'),
      homeClockBoldSwitch: document.getElementById('homeClockBoldSwitch'),
      screensaverHitokotoShadowSwitch: document.getElementById('screensaverHitokotoShadowSwitch'),
      screensaverHitokotoBoldSwitch: document.getElementById('screensaverHitokotoBoldSwitch'),
      homeHitokotoSizeInput: document.getElementById('homeHitokotoSize'),
      homeHitokotoSizeValue: document.getElementById('homeHitokotoSizeValue'),
      homeHitokotoColorInput: document.getElementById('homeHitokotoColor'),
      homeHitokotoColorPicker: document.getElementById('homeHitokotoColorPicker'),
      homeTitleFontInput: document.getElementById('homeTitleFont'),
      homeSubtitleFontInput: document.getElementById('homeSubtitleFont'),
      homeStatsFontInput: document.getElementById('homeStatsFont'),
      homeHitokotoFontInput: document.getElementById('homeHitokotoFont'),
      homeSiteNameInput: document.getElementById('homeSiteName'),
      homeLogoUrlInput: document.getElementById('homeLogoUrl'),
      homeSiteDescriptionInput: document.getElementById('homeSiteDescription'),
      homeHitokotoCustomInput: document.getElementById('homeHitokotoCustom'),
      homeDefaultCategorySelect: document.getElementById('homeDefaultCategory'),
      homeRememberLastCategorySwitch: document.getElementById('homeRememberLastCategorySwitch'),
      searchEngineSwitch: document.getElementById('searchEngineSwitch'),
      homeSearchEngineColorInput: document.getElementById('homeSearchEngineColor'),
      homeSearchEngineColorPicker: document.getElementById('homeSearchEngineColorPicker'),
      cardRadiusInput: document.getElementById('cardRadius'),
      cardRadiusValue: document.getElementById('cardRadiusValue'),
      cardTitleFontInput: document.getElementById('cardTitleFont'),
      cardTitleSizeInput: document.getElementById('cardTitleSize'),
      cardTitleColorInput: document.getElementById('cardTitleColor'),
      cardTitleColorPicker: document.getElementById('cardTitleColorPicker'),
      cardAnimationSelect: document.getElementById('cardAnimationSelect'),
      cardDescFontInput: document.getElementById('cardDescFont'),
      cardDescSizeInput: document.getElementById('cardDescSize'),
      cardDescColorInput: document.getElementById('cardDescColor'),
      cardDescColorPicker: document.getElementById('cardDescColorPicker'),
      mobileHideDescSwitch: document.getElementById('mobileHideDescSwitch'),
      mobileHideLinksSwitch: document.getElementById('mobileHideLinksSwitch'),
      mobileHideCategorySwitch: document.getElementById('mobileHideCategorySwitch'),
      mobileBackgroundTransparencyRange: document.getElementById('mobileBackgroundTransparency'),
      mobileBackgroundTransparencyValue: document.getElementById('mobileBackgroundTransparencyValue'),
      mobileGridColsRadios: document.getElementsByName('mobileGridCols'),
      mobileCardAnimationSelect: document.getElementById('mobileCardAnimationSelect'),
      mobileCardRadiusInput: document.getElementById('mobileCardRadius'),
      mobileCardRadiusValue: document.getElementById('mobileCardRadiusValue'),
      mobileCardTitleFontInput: document.getElementById('mobileCardTitleFont'),
      mobileCardTitleSizeInput: document.getElementById('mobileCardTitleSize'),
      mobileCardTitleColorInput: document.getElementById('mobileCardTitleColor'),
      mobileCardTitleColorPicker: document.getElementById('mobileCardTitleColorPicker'),
      mobileCardDescFontInput: document.getElementById('mobileCardDescFont'),
      mobileCardDescSizeInput: document.getElementById('mobileCardDescSize'),
      mobileCardDescColorInput: document.getElementById('mobileCardDescColor'),
      mobileCardDescColorPicker: document.getElementById('mobileCardDescColorPicker'),
      bulkProgressView: document.getElementById('bulkGenerateProgress'),
    };
  }

  function normalizeCategoryPosition(position, menuLayout) {
    return ns.defaults?.normalizeCategoryPosition?.(position, menuLayout)
      || (menuLayout === 'vertical' ? 'left' : 'below_search');
  }

  function setChecked(element, value) {
    if (element) element.checked = !!value;
  }

  function setValue(element, value) {
    if (element) element.value = value ?? '';
  }

  function setColorInputs(textInput, pickerInput, value) {
    if (!textInput) return;
    textInput.value = value;
    if (!pickerInput) return;

    const isEmpty = String(value ?? '').trim() === '';
    // 留空表示跟随卡片风格默认色，取色器不能为空，回退到文本框 placeholder 的提示色，
    // 并标记为“跟随默认”，避免继续展示上一次保存的颜色被误认为当前生效色。
    // 命名色、rgb()/rgba() 等后端允许的写法也算自定义色，不能当成留空处理。
    if (isEmpty) {
      pickerInput.value = getPlaceholderColor(textInput) || '#000000';
    } else if (/^#[0-9A-F]{6}$/i.test(value)) {
      pickerInput.value = value;
    }
    pickerInput.classList.toggle('color-picker-follow-default', isEmpty);
    pickerInput.title = isEmpty ? '留空时跟随默认颜色' : '';
  }

  function getPlaceholderColor(input) {
    const placeholder = String(input?.placeholder ?? '').trim();
    return /^#[0-9A-F]{6}$/i.test(placeholder) ? placeholder : '';
  }

  function setRangeValue(rangeInput, valueLabel, value) {
    if (rangeInput) rangeInput.value = value;
    if (valueLabel) valueLabel.textContent = value;
  }

  function setRadioValue(radios, value) {
    if (!radios) return;
    for (const radio of radios) {
      if (radio.value === String(value)) {
        radio.checked = true;
      }
    }
  }

  function isWorkersAiModel(model) {
    return String(model || '').trim().startsWith('@cf/');
  }

  function getModelForProvider(provider) {
    const model = String(currentSettings.model || '').trim();
    if (provider === 'workers-ai') {
      return isWorkersAiModel(model) ? model : DEFAULT_WORKERS_AI_MODEL;
    }
    if (provider === 'gemini') {
      return model && !isWorkersAiModel(model) ? model : DEFAULT_GEMINI_MODEL;
    }
    if (provider === 'openai') {
      return model && !isWorkersAiModel(model) ? model : DEFAULT_OPENAI_MODEL;
    }
    return model;
  }

  async function loadCategoryOptions(selectElement) {
    if (!selectElement) return;

    if (!window.categoriesTree || window.categoriesTree.length === 0) {
      try {
        const res = await fetch('/api/categories?pageSize=9999');
        const data = await res.json();
        if (data.code === 200) {
          window.categoriesData = data.data || [];
          if (typeof window.buildCategoryTree === 'function') {
            window.categoriesTree = window.buildCategoryTree(window.categoriesData);
          }
        }
      } catch (e) {
        console.error('Failed to load categories for settings', e);
      }
    }

    selectElement.innerHTML = '<option value="">默认 (全部)</option>';
    const addOptions = (nodes, prefix = '') => {
      nodes.forEach(node => {
        const option = document.createElement('option');
        option.value = node.catelog;
        option.textContent = prefix + node.catelog;
        selectElement.appendChild(option);
        if (node.children && node.children.length > 0) {
          addOptions(node.children, prefix + '-- ');
        }
      });
    };
    addOptions(window.categoriesTree || []);
  }

  function collectSettingsFromInputs() {
    const refs = getRefs();

    const newApiKey = refs.apiKeyInput?.value.trim() || '';
    if (newApiKey) {
      currentSettings.apiKey = newApiKey;
    } else if (currentSettings.has_api_key) {
      delete currentSettings.apiKey;
    } else {
      currentSettings.apiKey = '';
    }

    currentSettings.baseUrl = refs.baseUrlInput?.value.trim() || '';
    currentSettings.model = refs.modelNameInput?.value.trim() || '';

    const backupRefs = window.AdminSettings?.backup?.getBackupRefs?.() || {};
    currentSettings.webdav_url = backupRefs.urlInput?.value.trim() || '';
    currentSettings.webdav_username = backupRefs.usernameInput?.value.trim() || '';
    currentSettings.webdav_dir = backupRefs.dirInput?.value.trim() || '';
    // 密码语义与备份前落库共用同一份判断，避免两处实现漂移
    const resolvedWebdavPassword = (ns.defaults?.resolveWebdavPasswordForPayload?.(
      backupRefs.passwordInput?.value || '',
      currentSettings.has_webdav_password
    ));
    if (resolvedWebdavPassword !== undefined) {
      currentSettings.webdav_password = resolvedWebdavPassword;
      if (resolvedWebdavPassword) {
        currentSettings.has_webdav_password = true;
      } else {
        currentSettings.has_webdav_password = false;
      }
    } else {
      delete currentSettings.webdav_password;
    }

    currentSettings.layout_hide_desc = !!refs.hideDescSwitch?.checked;
    currentSettings.layout_hide_links = !!refs.hideLinksSwitch?.checked;
    currentSettings.layout_hide_category = !!refs.hideCategorySwitch?.checked;
    currentSettings.home_hide_admin = !!refs.hideAdminSwitch?.checked;
    currentSettings.layout_hide_title = !!refs.hideTitleSwitch?.checked;
    currentSettings.home_title_size = refs.homeTitleSizeInput?.value.trim() || '';
    currentSettings.home_title_color = refs.homeTitleColorInput?.value.trim() || '';
    currentSettings.layout_hide_subtitle = !!refs.hideSubtitleSwitch?.checked;
    currentSettings.home_subtitle_size = refs.homeSubtitleSizeInput?.value.trim() || '';
    currentSettings.home_subtitle_color = refs.homeSubtitleColorInput?.value.trim() || '';
    currentSettings.home_hide_stats = !!refs.hideStatsSwitch?.checked;
    currentSettings.home_stats_size = refs.homeStatsSizeInput?.value.trim() || '';
    currentSettings.home_stats_color = refs.homeStatsColorInput?.value.trim() || '';
    currentSettings.home_hide_hitokoto = !!refs.hideHitokotoSwitch?.checked;
    currentSettings.home_show_clock = !!refs.showClockSwitch?.checked;
    currentSettings.home_show_category_count = refs.homeShowCategoryCountSwitch ? !!refs.homeShowCategoryCountSwitch.checked : true;
    currentSettings.home_respect_reduced_motion = refs.homeRespectReducedMotionSwitch ? !!refs.homeRespectReducedMotionSwitch.checked : false;
    currentSettings.home_clock_size = refs.homeClockSizeInput?.value || '';
    currentSettings.home_clock_opacity = refs.homeClockOpacityInput?.value || '';
    currentSettings.home_clock_color = refs.homeClockColorInput?.value.trim() || '';
    currentSettings.home_clock_shadow = !!refs.homeClockShadowSwitch?.checked;
    currentSettings.home_clock_bold = !!refs.homeClockBoldSwitch?.checked;
    currentSettings.home_screensaver_hitokoto_shadow = !!refs.screensaverHitokotoShadowSwitch?.checked;
    currentSettings.home_screensaver_hitokoto_bold = !!refs.screensaverHitokotoBoldSwitch?.checked;
    currentSettings.home_hitokoto_size = refs.homeHitokotoSizeInput?.value || '';
    currentSettings.home_hitokoto_color = refs.homeHitokotoColorInput?.value.trim() || '';
    currentSettings.home_title_font = refs.homeTitleFontInput?.value.trim() || '';
    currentSettings.home_subtitle_font = refs.homeSubtitleFontInput?.value.trim() || '';
    currentSettings.home_stats_font = refs.homeStatsFontInput?.value.trim() || '';
    currentSettings.home_hitokoto_font = refs.homeHitokotoFontInput?.value.trim() || '';
    currentSettings.home_site_name = refs.homeSiteNameInput?.value.trim() || '';
    currentSettings.home_logo_url = refs.homeLogoUrlInput?.value.trim() || '';
    currentSettings.home_site_description = refs.homeSiteDescriptionInput?.value.trim() || '';
    currentSettings.home_hitokoto_custom = refs.homeHitokotoCustomInput?.value.trim() || '';
    currentSettings.home_default_category = refs.homeDefaultCategorySelect?.value || '';
    currentSettings.home_remember_last_category = !!refs.homeRememberLastCategorySwitch?.checked;
    currentSettings.home_search_engine_enabled = !!refs.searchEngineSwitch?.checked;
    currentSettings.home_search_engine_color = refs.homeSearchEngineColorInput?.value.trim() || '';
    currentSettings.layout_custom_wallpaper = refs.customWallpaperInput?.value.trim() || '';
    currentSettings.layout_custom_wallpaper_mobile = refs.customWallpaperMobileInput?.value.trim() || '';
    currentSettings.layout_bg_blur_intensity = refs.bgBlurIntensityRange?.value || '0';
    currentSettings.layout_bg_blur_intensity_mobile = refs.bgBlurIntensityMobileRange?.value ?? '';
    currentSettings.bing_country = refs.bingCountrySelect?.value || '';
    currentSettings.wallpaper_cid_360 = refs.category360Select?.value || '36';

    for (const radio of refs.gridColsRadios || []) {
      if (radio.checked) {
        currentSettings.layout_grid_cols = radio.value;
        break;
      }
    }

    let categoryPosition = normalizeCategoryPosition(
      currentSettings.home_category_position,
      currentSettings.layout_menu_layout
    );
    for (const radio of refs.categoryPositionRadios || []) {
      if (radio.checked) {
        categoryPosition = radio.value;
        break;
      }
    }
    currentSettings.home_category_position = categoryPosition;
    currentSettings.layout_menu_layout = categoryPosition === 'left' ? 'vertical' : 'horizontal';

    for (const radio of refs.categoryFlowRadios || []) {
      if (radio.checked) {
        currentSettings.home_category_flow = radio.value;
        break;
      }
    }

    currentSettings.layout_background_transparency = refs.backgroundTransparencyRange?.value ?? '0';
    currentSettings.layout_card_style = document.querySelector('#desktopCardSettingsPanel .card-style-btn.active')?.dataset.style || 'style1';
    currentSettings.layout_card_animation = refs.cardAnimationSelect?.dataset.dirty ? (refs.cardAnimationSelect.value || 'radial') : (currentSettings.layout_card_animation || refs.cardAnimationSelect?.value || 'radial');
    currentSettings.layout_card_border_radius = refs.cardRadiusInput?.value || '12';
    currentSettings.card_title_font = refs.cardTitleFontInput?.value.trim() || '';
    currentSettings.card_title_size = refs.cardTitleSizeInput?.value.trim() || '';
    currentSettings.card_title_color = refs.cardTitleColorInput?.value.trim() || '';
    currentSettings.card_desc_font = refs.cardDescFontInput?.value.trim() || '';
    currentSettings.card_desc_size = refs.cardDescSizeInput?.value.trim() || '';
    currentSettings.card_desc_color = refs.cardDescColorInput?.value.trim() || '';

    currentSettings.mobile_layout_background_transparency = refs.mobileBackgroundTransparencyRange?.value ?? '0';
    currentSettings.mobile_layout_hide_desc = !!refs.mobileHideDescSwitch?.checked;
    currentSettings.mobile_layout_hide_links = !!refs.mobileHideLinksSwitch?.checked;
    currentSettings.mobile_layout_hide_category = !!refs.mobileHideCategorySwitch?.checked;
    for (const radio of refs.mobileGridColsRadios || []) {
      if (radio.checked) {
        currentSettings.mobile_layout_grid_cols = radio.value;
        break;
      }
    }
    currentSettings.mobile_layout_card_style = document.querySelector('#mobileCardSettingsPanel .card-style-btn.active')?.dataset.style || 'style2';
    currentSettings.mobile_layout_card_animation = refs.mobileCardAnimationSelect?.dataset.dirty ? (refs.mobileCardAnimationSelect.value || 'radial') : (currentSettings.mobile_layout_card_animation || refs.mobileCardAnimationSelect?.value || 'radial');
    currentSettings.mobile_layout_card_border_radius = refs.mobileCardRadiusInput?.value || '12';
    currentSettings.mobile_card_title_font = refs.mobileCardTitleFontInput?.value.trim() || '';
    currentSettings.mobile_card_title_size = refs.mobileCardTitleSizeInput?.value.trim() || '';
    currentSettings.mobile_card_title_color = refs.mobileCardTitleColorInput?.value.trim() || '';
    currentSettings.mobile_card_desc_font = refs.mobileCardDescFontInput?.value.trim() || '';
    currentSettings.mobile_card_desc_size = refs.mobileCardDescSizeInput?.value.trim() || '';
    currentSettings.mobile_card_desc_color = refs.mobileCardDescColorInput?.value.trim() || '';

    return currentSettings;
  }

  function updateProviderUI(refs) {
    if (!refs.providerSelector) return;
    refs.providerSelector.value = currentSettings.provider || 'workers-ai';
    let provider = currentSettings.provider || 'workers-ai';

    if (!['gemini', 'openai', 'workers-ai'].includes(provider)) {
      provider = 'workers-ai';
      currentSettings.provider = provider;
      refs.providerSelector.value = provider;
    }

    if (refs.apiKeyInput) {
      refs.apiKeyInput.value = currentSettings.apiKey || '';
      refs.apiKeyInput.placeholder = currentSettings.has_api_key && !refs.apiKeyInput.value
        ? '已配置 (如需修改请直接输入)'
        : '请输入 API Key';
    }
    setValue(refs.baseUrlInput, currentSettings.baseUrl || '');

    if (provider === 'workers-ai') {
      if (refs.apiKeyInput?.parentElement) refs.apiKeyInput.parentElement.style.display = 'none';
      if (refs.baseUrlGroup) refs.baseUrlGroup.style.display = 'none';
      if (refs.modelNameInput?.parentElement) refs.modelNameInput.parentElement.style.display = 'block';
      setValue(refs.modelNameInput, getModelForProvider(provider));
      refs.modelNameInput?.removeAttribute('list');
      if (refs.modelNameInput) refs.modelNameInput.placeholder = DEFAULT_WORKERS_AI_MODEL;
      if (refs.modelNameLabel) refs.modelNameLabel.innerHTML = '<span>✨</span> Workers AI 模型';
      if (refs.modelNameHint) refs.modelNameHint.textContent = '需要使用 Workers AI 的 @cf/... 模型名。';
      return;
    }

    if (refs.apiKeyInput?.parentElement) refs.apiKeyInput.parentElement.style.display = 'block';
    if (refs.modelNameInput?.parentElement) refs.modelNameInput.parentElement.style.display = 'block';
    refs.modelNameInput?.removeAttribute('list');
    if (refs.modelNameLabel) refs.modelNameLabel.innerHTML = '<span>✨</span> 模型名称';

    if (provider === 'gemini') {
      setValue(refs.modelNameInput, getModelForProvider(provider));
      if (refs.modelNameInput) refs.modelNameInput.placeholder = DEFAULT_GEMINI_MODEL;
      if (refs.modelNameHint) refs.modelNameHint.textContent = `默认使用 ${DEFAULT_GEMINI_MODEL}。`;
      if (refs.baseUrlGroup) refs.baseUrlGroup.style.display = 'none';
    } else if (provider === 'openai') {
      setValue(refs.modelNameInput, getModelForProvider(provider));
      if (refs.modelNameInput) refs.modelNameInput.placeholder = DEFAULT_OPENAI_MODEL;
      if (refs.modelNameHint) refs.modelNameHint.textContent = `默认使用 ${DEFAULT_OPENAI_MODEL}，兼容服务可填写对应模型名。`;
      if (refs.baseUrlGroup) refs.baseUrlGroup.style.display = 'block';
    }
  }

  function updateBackupUI() {
    const backupRefs = window.AdminSettings?.backup?.getBackupRefs?.() || {};
    if (!backupRefs.urlInput) return;

    setValue(backupRefs.urlInput, currentSettings.webdav_url || '');
    setValue(backupRefs.usernameInput, currentSettings.webdav_username || '');
    setValue(backupRefs.dirInput, currentSettings.webdav_dir || '');

    window.AdminSettings?.backup?.syncPasswordField?.();
  }

  function updateUIFromSettings(options = {}) {
    const refs = getRefs();

    updateProviderUI(refs);
    // 「清除已保存的密钥」按钮只看 has_api_key，每次刷新设置都同步一次
    window.AdminSettings?.ai?.syncApiKeyField?.();
    // 备份表单只在服务端设置加载完成后回填。AI provider 等无关设置变化也会调用本函数，
    // 若每次都回填会覆盖用户尚未保存的 WebDAV 地址、目录，并清空刚输入的密码。
    if (options.includeBackup) updateBackupUI();

    setChecked(refs.hideDescSwitch, currentSettings.layout_hide_desc);
    setChecked(refs.hideLinksSwitch, currentSettings.layout_hide_links);
    setRangeValue(refs.backgroundTransparencyRange, refs.backgroundTransparencyValue, currentSettings.layout_background_transparency ?? '0');
    setRangeValue(refs.mobileBackgroundTransparencyRange, refs.mobileBackgroundTransparencyValue, currentSettings.mobile_layout_background_transparency ?? '0');
    setChecked(refs.hideCategorySwitch, currentSettings.layout_hide_category);
    setChecked(refs.hideAdminSwitch, currentSettings.home_hide_admin);
    setChecked(refs.hideTitleSwitch, currentSettings.layout_hide_title);
    setValue(refs.homeTitleSizeInput, currentSettings.home_title_size || '36');
    setColorInputs(refs.homeTitleColorInput, refs.homeTitleColorPicker, currentSettings.home_title_color || '#ffffff');
    setChecked(refs.hideSubtitleSwitch, currentSettings.layout_hide_subtitle);
    setValue(refs.homeSubtitleSizeInput, currentSettings.home_subtitle_size || '16');
    setColorInputs(refs.homeSubtitleColorInput, refs.homeSubtitleColorPicker, currentSettings.home_subtitle_color || '#e1e7f1');
    setChecked(refs.hideStatsSwitch, currentSettings.home_hide_stats);
    setValue(refs.homeStatsSizeInput, currentSettings.home_stats_size || '20');
    setColorInputs(refs.homeStatsColorInput, refs.homeStatsColorPicker, currentSettings.home_stats_color || '#1f2937');
    setChecked(refs.hideHitokotoSwitch, currentSettings.home_hide_hitokoto);
    setChecked(refs.showClockSwitch, currentSettings.home_show_clock);
    setChecked(refs.homeShowCategoryCountSwitch, currentSettings.home_show_category_count !== false);
    setChecked(refs.homeRespectReducedMotionSwitch, currentSettings.home_respect_reduced_motion === true);
    setValue(refs.homeClockSizeInput, currentSettings.home_clock_size || '64');
    if (refs.homeClockSizeValue) refs.homeClockSizeValue.textContent = refs.homeClockSizeInput?.value || '64';
    setValue(refs.homeClockOpacityInput, currentSettings.home_clock_opacity || '100');
    if (refs.homeClockOpacityValue) refs.homeClockOpacityValue.textContent = refs.homeClockOpacityInput?.value || '100';
    setColorInputs(refs.homeClockColorInput, refs.homeClockColorPicker, currentSettings.home_clock_color || '');
    setChecked(refs.homeClockShadowSwitch, currentSettings.home_clock_shadow !== false);
    setChecked(refs.homeClockBoldSwitch, currentSettings.home_clock_bold !== false);
    setChecked(refs.screensaverHitokotoShadowSwitch, currentSettings.home_screensaver_hitokoto_shadow !== false);
    setChecked(refs.screensaverHitokotoBoldSwitch, currentSettings.home_screensaver_hitokoto_bold !== false);
    setValue(refs.homeHitokotoSizeInput, currentSettings.home_hitokoto_size || '14');
    if (refs.homeHitokotoSizeValue) refs.homeHitokotoSizeValue.textContent = refs.homeHitokotoSizeInput?.value || '14';
    setColorInputs(refs.homeHitokotoColorInput, refs.homeHitokotoColorPicker, currentSettings.home_hitokoto_color || '#6b7280');
    setValue(refs.homeTitleFontInput, currentSettings.home_title_font || '');
    setValue(refs.homeSubtitleFontInput, currentSettings.home_subtitle_font || '');
    setValue(refs.homeStatsFontInput, currentSettings.home_stats_font || '');
    setValue(refs.homeHitokotoFontInput, currentSettings.home_hitokoto_font || '');
    setValue(refs.homeSiteNameInput, currentSettings.home_site_name || '');
    setValue(refs.homeLogoUrlInput, currentSettings.home_logo_url || '');
    setValue(refs.homeSiteDescriptionInput, currentSettings.home_site_description || '');
    setValue(refs.homeHitokotoCustomInput, currentSettings.home_hitokoto_custom || '');
    setValue(refs.homeDefaultCategorySelect, currentSettings.home_default_category || '');
    setChecked(refs.homeRememberLastCategorySwitch, currentSettings.home_remember_last_category);
    setChecked(refs.searchEngineSwitch, currentSettings.home_search_engine_enabled);
    setColorInputs(refs.homeSearchEngineColorInput, refs.homeSearchEngineColorPicker, currentSettings.home_search_engine_color || '');
    setValue(refs.customWallpaperInput, currentSettings.layout_custom_wallpaper || '');
    setValue(refs.customWallpaperMobileInput, currentSettings.layout_custom_wallpaper_mobile || '');
    if (refs.customWallpaperInput && !String(currentSettings.layout_custom_wallpaper || '').trim()) {
      const style = currentSettings.layout_card_style || 'style1';
      refs.customWallpaperInput.placeholder = ns.wallpaper?.getStyleDefaultWallpaper?.(style)
        || refs.customWallpaperInput.placeholder
        || 'https://example.com/wallpaper.jpg';
    }
    setRangeValue(refs.bgBlurIntensityRange, refs.bgBlurIntensityValue, currentSettings.layout_bg_blur_intensity || '0');
    setRangeValue(refs.bgBlurIntensityMobileRange, refs.bgBlurIntensityMobileValue, currentSettings.layout_bg_blur_intensity_mobile === '' || currentSettings.layout_bg_blur_intensity_mobile == null ? (currentSettings.layout_bg_blur_intensity || '0') : currentSettings.layout_bg_blur_intensity_mobile);
    setValue(refs.bingCountrySelect, currentSettings.bing_country || '');
    setRadioValue(refs.gridColsRadios, currentSettings.layout_grid_cols);
    const categoryPosition = normalizeCategoryPosition(
      currentSettings.home_category_position,
      currentSettings.layout_menu_layout
    );
    currentSettings.home_category_position = categoryPosition;
    currentSettings.layout_menu_layout = categoryPosition === 'left' ? 'vertical' : 'horizontal';
    setRadioValue(refs.categoryPositionRadios, categoryPosition);
    setRadioValue(refs.categoryFlowRadios, currentSettings.home_category_flow || 'single_line');
    setValue(refs.cardAnimationSelect, currentSettings.layout_card_animation || 'radial');
    ns.preview?.syncAnimationOptions?.();
    setRangeValue(refs.cardRadiusInput, refs.cardRadiusValue, currentSettings.layout_card_border_radius || '12');
    setValue(refs.cardTitleFontInput, currentSettings.card_title_font || '');
    setValue(refs.cardTitleSizeInput, currentSettings.card_title_size || '14');
    // 留空表示跟随卡片风格默认色；不要回填 #111827，否则保存后会在风格三的深色背景上固化成深色文字
    setColorInputs(refs.cardTitleColorInput, refs.cardTitleColorPicker, currentSettings.card_title_color || '');
    setValue(refs.cardDescFontInput, currentSettings.card_desc_font || '');
    setValue(refs.cardDescSizeInput, currentSettings.card_desc_size || '14');
    setColorInputs(refs.cardDescColorInput, refs.cardDescColorPicker, currentSettings.card_desc_color || '');
    setChecked(refs.mobileHideDescSwitch, currentSettings.mobile_layout_hide_desc);
    setChecked(refs.mobileHideLinksSwitch, currentSettings.mobile_layout_hide_links);
    setChecked(refs.mobileHideCategorySwitch, currentSettings.mobile_layout_hide_category);
    setRadioValue(refs.mobileGridColsRadios, currentSettings.mobile_layout_grid_cols || '3');
    setValue(refs.mobileCardAnimationSelect, currentSettings.mobile_layout_card_animation || 'radial');
    setRangeValue(refs.mobileCardRadiusInput, refs.mobileCardRadiusValue, currentSettings.mobile_layout_card_border_radius || '12');
    setValue(refs.mobileCardTitleFontInput, currentSettings.mobile_card_title_font || '');
    setValue(refs.mobileCardTitleSizeInput, currentSettings.mobile_card_title_size || '13');
    setColorInputs(refs.mobileCardTitleColorInput, refs.mobileCardTitleColorPicker, currentSettings.mobile_card_title_color || '');
    setValue(refs.mobileCardDescFontInput, currentSettings.mobile_card_desc_font || '');
    setValue(refs.mobileCardDescSizeInput, currentSettings.mobile_card_desc_size || '11');
    setColorInputs(refs.mobileCardDescColorInput, refs.mobileCardDescColorPicker, currentSettings.mobile_card_desc_color || '');

    [
      currentSettings.home_title_font,
      currentSettings.home_subtitle_font,
      currentSettings.home_stats_font,
      currentSettings.home_hitokoto_font,
      currentSettings.card_title_font,
      currentSettings.card_desc_font,
      currentSettings.mobile_card_title_font,
      currentSettings.mobile_card_desc_font,
    ].forEach(font => ns.preview?.loadFont?.(font));

    // 回填已保存的设置时保留自定义值，只有点击风格按钮才加载预设。
    ns.preview?.selectCardStyle?.(currentSettings.layout_card_style || 'style1', false);
    ns.preview?.selectMobileCardStyle?.(currentSettings.mobile_layout_card_style || 'style2', false);
    ns.preview?.updatePreviewCards?.();
    ns.preview?.updatePreviewWidth?.();
  }

  ns.form = {
    getRefs,
    loadCategoryOptions,
    collectSettingsFromInputs,
    updateProviderUI,
    updateUIFromSettings,
  };
})();
