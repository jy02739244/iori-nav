(function () {
  const ns = window.AdminSettings = window.AdminSettings || {};
  const shared = ns.previewShared;
  const data = ns.previewData;
  const nav = ns.previewNav;

 let livePreviewFrame = null;

 let livePreviewSelectedCategory = null;

 let livePreviewPendingCardAnimation = false;

 function readPreviewSettings() {
    const refs = shared.getRefs();
    const current = shared.getCurrentSettings();
    const isMobilePreview = document.getElementById('homeLivePreview')?.dataset.device === 'mobile';
    const cardSettings = isMobilePreview ? {
      gridCols: shared.getRadioValue(refs.mobileGridColsRadios, current.mobile_layout_grid_cols || '3'),
      cardStyle: current.mobile_layout_card_style || 'style2',
      backgroundTransparency: shared.getPreviewInputValue(refs.mobileBackgroundTransparencyRange, current.mobile_layout_background_transparency ?? '0'),
      hideCardDesc: !!refs.mobileHideDescSwitch?.checked,
      hideCardLinks: !!refs.mobileHideLinksSwitch?.checked,
      hideCardCategory: !!refs.mobileHideCategorySwitch?.checked,
      cardRadius: shared.getPreviewInputValueOrDefault(refs.mobileCardRadiusInput, current.mobile_layout_card_border_radius, '12'),
      cardTitleFont: shared.getPreviewInputValue(refs.mobileCardTitleFontInput, current.mobile_card_title_font || ''),
      cardTitleSize: shared.getPreviewInputValueOrDefault(refs.mobileCardTitleSizeInput, current.mobile_card_title_size, '13'),
      cardTitleColor: shared.getPreviewInputValue(refs.mobileCardTitleColorInput, current.mobile_card_title_color || ''),
      cardDescFont: shared.getPreviewInputValue(refs.mobileCardDescFontInput, current.mobile_card_desc_font || ''),
      cardDescSize: shared.getPreviewInputValue(refs.mobileCardDescSizeInput, current.mobile_card_desc_size || ''),
      cardDescColor: shared.getPreviewInputValue(refs.mobileCardDescColorInput, current.mobile_card_desc_color || ''),
    } : {
      gridCols: shared.getRadioValue(refs.gridColsRadios, current.layout_grid_cols || '4'),
      cardStyle: current.layout_card_style || 'style1',
      backgroundTransparency: shared.getPreviewInputValue(refs.backgroundTransparencyRange, current.layout_background_transparency ?? '0'),
      hideCardDesc: !!refs.hideDescSwitch?.checked,
      hideCardLinks: !!refs.hideLinksSwitch?.checked,
      hideCardCategory: !!refs.hideCategorySwitch?.checked,
      cardRadius: shared.getPreviewInputValueOrDefault(refs.cardRadiusInput, current.layout_card_border_radius, '12'),
      cardTitleFont: shared.getPreviewInputValue(refs.cardTitleFontInput, current.card_title_font || ''),
      cardTitleSize: shared.getPreviewInputValueOrDefault(refs.cardTitleSizeInput, current.card_title_size, '14'),
      cardTitleColor: shared.getPreviewInputValue(refs.cardTitleColorInput, current.card_title_color || ''),
      cardDescFont: shared.getPreviewInputValue(refs.cardDescFontInput, current.card_desc_font || ''),
      cardDescSize: shared.getPreviewInputValue(refs.cardDescSizeInput, current.card_desc_size || ''),
      cardDescColor: shared.getPreviewInputValue(refs.cardDescColorInput, current.card_desc_color || ''),
    };
    return {
      previewDevice: isMobilePreview ? 'mobile' : 'desktop',
      siteName: shared.getPreviewInputValueOrDefault(refs.homeSiteNameInput, current.home_site_name, '灰色轨迹'),
      logoUrl: shared.normalizePreviewUrl(shared.getPreviewInputValue(refs.homeLogoUrlInput, current.home_logo_url || '')),
      siteDescription: shared.getPreviewInputValueOrDefault(refs.homeSiteDescriptionInput, current.home_site_description, '一个优雅、快速、易于部署的书签收藏与分享平台'),
      hitokotoCustom: shared.getPreviewInputValue(refs.homeHitokotoCustomInput, current.home_hitokoto_custom || ''),
      hideTitle: !!refs.hideTitleSwitch?.checked,
      hideSubtitle: !!refs.hideSubtitleSwitch?.checked,
      hideStats: !!refs.hideStatsSwitch?.checked,
      hideHitokoto: !!refs.hideHitokotoSwitch?.checked,
      showClock: refs.showClockSwitch ? !!refs.showClockSwitch.checked : current.home_show_clock !== false,
      showCategoryCount: refs.homeShowCategoryCountSwitch ? !!refs.homeShowCategoryCountSwitch.checked : current.home_show_category_count !== false,
      clockSize: shared.getPreviewInputValue(refs.homeClockSizeInput, current.home_clock_size || '64'),
      clockOpacity: shared.getPreviewInputValue(refs.homeClockOpacityInput, current.home_clock_opacity || '100'),
      clockColor: shared.getPreviewInputValue(refs.homeClockColorInput, current.home_clock_color || ''),
      clockShadow: refs.homeClockShadowSwitch ? !!refs.homeClockShadowSwitch.checked : current.home_clock_shadow !== false,
      clockBold: refs.homeClockBoldSwitch ? !!refs.homeClockBoldSwitch.checked : current.home_clock_bold !== false,
      hideAdmin: !!refs.hideAdminSwitch?.checked,
      searchEngines: !!refs.searchEngineSwitch?.checked,
      searchEngineColor: shared.getPreviewInputValue(refs.homeSearchEngineColorInput, current.home_search_engine_color || ''),
      categoryPosition: shared.normalizeCategoryPosition(
        shared.getRadioValue(refs.categoryPositionRadios, current.home_category_position || 'below_search'),
        current.layout_menu_layout
      ),
      categoryFlow: shared.getRadioValue(refs.categoryFlowRadios, current.home_category_flow || 'single_line'),
      defaultCategory: shared.getPreviewInputValue(refs.homeDefaultCategorySelect, current.home_default_category || ''),
      ...cardSettings,
      wallpaper: (() => {
        const mobileCustom = shared.normalizePreviewUrl(shared.getPreviewInputValue(refs.customWallpaperMobileInput, current.layout_custom_wallpaper_mobile || ''));
        if (isMobilePreview && mobileCustom) return mobileCustom;
        const custom = shared.normalizePreviewUrl(shared.getPreviewInputValue(refs.customWallpaperInput, current.layout_custom_wallpaper || ''));
        if (custom) return custom;
        // 壁纸按桌面卡片风格取默认值（唯一数据源：wallpaper-defaults）
        const style = document.querySelector('#desktopCardSettingsPanel .card-style-btn.active')?.dataset?.style
          || current.layout_card_style
          || 'style1';
        return ns.wallpaper?.resolveWallpaperUrl?.('', style)
          || window.IoriWallpaperDefaults?.resolveWallpaperUrl?.('', style)
          || '';
      })(),
      bgBlurIntensity: isMobilePreview
        ? shared.getPreviewInputValueOrDefault(refs.bgBlurIntensityMobileRange, current.layout_bg_blur_intensity_mobile === '' || current.layout_bg_blur_intensity_mobile == null ? current.layout_bg_blur_intensity : current.layout_bg_blur_intensity_mobile, '0')
        : shared.getPreviewInputValueOrDefault(refs.bgBlurIntensityRange, current.layout_bg_blur_intensity, '0'),
      titleFont: shared.getPreviewInputValue(refs.homeTitleFontInput, current.home_title_font || ''),
      titleSize: shared.getPreviewInputValue(refs.homeTitleSizeInput, current.home_title_size || ''),
      titleColor: shared.getPreviewInputValue(refs.homeTitleColorInput, current.home_title_color || ''),
      subtitleFont: shared.getPreviewInputValue(refs.homeSubtitleFontInput, current.home_subtitle_font || ''),
      subtitleSize: shared.getPreviewInputValue(refs.homeSubtitleSizeInput, current.home_subtitle_size || ''),
      subtitleColor: shared.getPreviewInputValue(refs.homeSubtitleColorInput, current.home_subtitle_color || ''),
      statsFont: shared.getPreviewInputValue(refs.homeStatsFontInput, current.home_stats_font || ''),
      statsSize: shared.getPreviewInputValue(refs.homeStatsSizeInput, current.home_stats_size || ''),
      statsColor: shared.getPreviewInputValue(refs.homeStatsColorInput, current.home_stats_color || ''),
      hitokotoFont: shared.getPreviewInputValue(refs.homeHitokotoFontInput, current.home_hitokoto_font || ''),
      hitokotoSize: shared.getPreviewInputValue(refs.homeHitokotoSizeInput, current.home_hitokoto_size || ''),
      hitokotoColor: shared.getPreviewInputValue(refs.homeHitokotoColorInput, current.home_hitokoto_color || ''),
    };
  }

 function selectLivePreviewCategory(root, categoryName) {
    livePreviewSelectedCategory = String(categoryName || '').trim();
    livePreviewPendingCardAnimation = true;
    nav.closePreviewCategoryMoreMenus(root);
    if (root?.dataset.device === 'mobile') {
      root.classList.remove('mobile-menu-open');
      root.querySelector('[data-preview-role="mobileMenuToggle"]')?.setAttribute('aria-expanded', 'false');
    }
    scheduleFullPreviewRender();
  }

 function resetLivePreviewCategory() {
    livePreviewSelectedCategory = null;
    scheduleFullPreviewRender();
  }

 function renderPreviewCards(grid, settings, previewState) {
    if (!grid) return;
    const cards = previewState?.cards || [];

    if (previewState?.isLoading && cards.length === 0) {
      grid.innerHTML = '<div class="live-preview-state">正在加载真实书签...</div>';
      return;
    }

    if (previewState?.error) {
      grid.innerHTML = `<div class="live-preview-state is-error">${shared.escapeHTML(previewState.error)}</div>`;
      return;
    }

    if (cards.length === 0) {
      grid.innerHTML = '<div class="live-preview-state">当前分类暂无书签</div>';
      return;
    }

    const isFrosted = Number(settings.backgroundTransparency) > 0 && Number(settings.backgroundTransparency) < 100;
    const hideCopyText = shared.shouldHideCopyTextForPreview(settings.previewDevice, settings.gridCols);

    grid.innerHTML = cards.map(card => {
      const isNavigationTileStyle = settings.cardStyle === 'style3';
      const hideCardCategory = isNavigationTileStyle || settings.hideCardCategory;
      const hideCardDesc = isNavigationTileStyle || settings.hideCardDesc;
      const hideCardLinks = isNavigationTileStyle || settings.hideCardLinks;
      const initial = shared.escapeHTML(card.name.slice(0, 1).toUpperCase() || '站');
      const nameHtml = shared.escapeHTML(card.name);
      const urlHtml = shared.escapeHTML(card.url);
      const displayUrlHtml = shared.escapeHTML(card.displayUrl);
      const logoHtml = card.logo
        ? `<img src="${shared.escapeHTML(card.logo)}" alt="${nameHtml}" width="40" height="40" class="w-10 h-10 rounded-lg object-cover bg-gray-100" loading="lazy" decoding="async">`
        : `<div class="w-10 h-10 rounded-lg bg-primary-600 flex items-center justify-center text-white font-semibold text-lg shadow-inner">${initial}</div>`;
      const cardClass = [
        'site-card',
        'live-card',
        'group',
        'h-full',
        'flex',
        'flex-col',
        'overflow-hidden',
        'transition-all',
        isFrosted ? '' : 'bg-white border border-primary-100/60 shadow-sm',
        settings.cardStyle === 'style2' ? 'style-2' : (isNavigationTileStyle ? 'style-3' : ''),
        isFrosted ? 'frosted frosted-glass-effect' : '',
        hideCardDesc ? 'is-desc-hidden' : '',
        hideCardLinks ? 'is-links-hidden' : '',
      ].filter(Boolean).join(' ');
      const copyButtonClass = card.hasValidUrl
        ? 'bg-accent-100 text-accent-700 hover:bg-accent-200'
        : 'bg-gray-200 text-gray-400 cursor-not-allowed';
      const categoryHtml = hideCardCategory ? '' : `
                <span class="preview-category site-category inline-flex items-center px-2 py-0.5 mt-1 rounded-full text-xs font-medium bg-secondary-100 text-primary-700">
                  ${shared.escapeHTML(card.category)}
                </span>`;
      const descHtml = hideCardDesc ? '' : `<p class="preview-desc mt-2 text-sm text-gray-600 leading-relaxed line-clamp-2" title="${shared.escapeHTML(card.desc)}">${shared.escapeHTML(card.desc)}</p>`;
      const linkHtml = hideCardLinks ? '' : `
          <div class="preview-links mt-3 flex items-center justify-between">
            <span class="text-xs text-primary-600 truncate flex-1 min-w-0 mr-2" title="${displayUrlHtml}">${displayUrlHtml}</span>
            <button type="button" class="copy-btn relative flex items-center px-2 py-1 rounded-full text-xs font-medium transition-colors ${copyButtonClass}" data-url="${urlHtml}" ${card.hasValidUrl ? '' : 'disabled'}>
              <svg class="h-3 w-3 ${hideCopyText ? '' : 'mr-1'}"><use href="#icon-copy"/></svg>
              ${hideCopyText ? '' : '<span class="copy-text">复制</span>'}
              <span class="copy-success hidden absolute -top-8 right-0 bg-accent-500 text-white text-xs px-2 py-1 rounded shadow-md">已复制!</span>
            </button>
          </div>`;

      return `
        <article class="${cardClass}" data-id="${shared.escapeHTML(card.id)}">
          <div class="site-card-content">
            <a href="${urlHtml || '#'}" ${card.hasValidUrl ? 'target="_blank" rel="noopener noreferrer"' : ''} class="block">
              <div class="flex items-start">
                <div class="site-icon flex-shrink-0 mr-4 transition-all duration-300">
                  ${logoHtml}
                </div>
                <div class="flex-1 min-w-0">
                  <h3 class="site-title text-base font-medium text-gray-900 truncate transition-all duration-300 origin-left" title="${nameHtml}">${nameHtml}</h3>
                ${categoryHtml}
                </div>
              </div>
              ${descHtml}
            </a>
            ${linkHtml}
          </div>
        </article>`;
    }).join('');

    grid.querySelectorAll('.site-title').forEach(title => {
      shared.applyTextStyle(title, settings.cardTitleFont, settings.cardTitleSize, settings.cardTitleColor);
    });
    grid.querySelectorAll('.preview-desc').forEach(desc => {
      shared.applyTextStyle(desc, settings.cardDescFont, settings.cardDescSize, settings.cardDescColor);
    });
  }

 function updateHeroOrder(root, settings) {
    const titleBlock = root.querySelector('.live-preview-title-block');
    const clock = root.querySelector('[data-preview-role="clock"]');
    const searchEngines = root.querySelector('[data-preview-role="searchEngines"]');
    const searchBox = root.querySelector('.live-search-box');
    const categoryNav = root.querySelector('[data-preview-role="categoryNav"]');

    const orderMap = {
      top: { category: 1, title: 2, clock: 3, engines: 4, search: 5 },
      above_search: { title: 1, clock: 2, category: 3, engines: 4, search: 5 },
      below_search: { title: 1, clock: 2, engines: 3, search: 4, category: 5 },
    };
    const order = orderMap[settings.categoryPosition] || orderMap.below_search;

    if (titleBlock) titleBlock.style.order = order.title;
    if (clock) clock.style.order = order.clock;
    if (searchEngines) searchEngines.style.order = order.engines;
    if (searchBox) searchBox.style.order = order.search;
    if (categoryNav) categoryNav.style.order = order.category;
  }

 function renderFullPreview() {
    const root = document.getElementById('homeLivePreview');
    if (!root) return;
    if (!data.isPreviewModalVisible()) return;

    const settings = readPreviewSettings();
    const categoryTree = data.getPreviewCategoryTree();
    const categoryNames = data.flattenCategoryNames(categoryTree);
    const defaultCategory = settings.defaultCategory && categoryNames.includes(settings.defaultCategory)
      ? settings.defaultCategory
      : '';
    let activeCategory = defaultCategory;

    if (livePreviewSelectedCategory !== null) {
      if (!livePreviewSelectedCategory || categoryNames.includes(livePreviewSelectedCategory)) {
        activeCategory = livePreviewSelectedCategory;
      } else {
        livePreviewSelectedCategory = null;
      }
    }

    const previewState = data.getPreviewCardsState(activeCategory);
    const isHorizontal = settings.categoryPosition !== 'left';
    const isMobilePreview = root.dataset.device === 'mobile';
    const wallpaper = root.querySelector('[data-preview-role="wallpaper"]');
    const sidebar = root.querySelector('[data-preview-role="sidebar"]');
    const panelTitle = document.getElementById('livePreviewPanelTitle');
    const title = root.querySelector('[data-preview-role="siteTitle"]');
    const description = root.querySelector('[data-preview-role="siteDescription"]');
    const searchEngines = root.querySelector('[data-preview-role="searchEngines"]');
    const categoryNav = root.querySelector('[data-preview-role="categoryNav"]');
    const sidebarCategories = root.querySelector('[data-preview-role="sidebarCategories"]');
    const sidebarTitle = root.querySelector('[data-preview-role="sidebarTitle"]');
    const adminIcon = root.querySelector('[data-preview-role="adminIcon"]');
    const metaRow = root.querySelector('[data-preview-role="metaRow"]');
    const statsText = root.querySelector('[data-preview-role="statsText"]');
    const hitokotoText = root.querySelector('[data-preview-role="hitokotoText"]');
    const cardGrid = root.querySelector('[data-preview-role="cardGrid"]');

    root.classList.toggle('is-horizontal', isHorizontal);
    root.classList.toggle('has-wallpaper', !!settings.wallpaper);
    root.classList.toggle('category-top', settings.categoryPosition === 'top');
    root.classList.toggle('category-above-search', settings.categoryPosition === 'above_search');
    root.classList.toggle('category-below-search', settings.categoryPosition === 'below_search');
    root.classList.toggle('is-mobile-preview', isMobilePreview);
    root.classList.toggle('uses-card-style-3', settings.cardStyle === 'style3');
    if (!isMobilePreview) root.classList.remove('mobile-menu-open');
    const fallbackGridCols = isMobilePreview ? 3 : 4;
    const maxGridCols = isMobilePreview ? 4 : 7;
    const previewGridCols = Math.min(Math.max(Number(settings.gridCols) || fallbackGridCols, 1), maxGridCols);
    root.style.setProperty('--preview-grid-cols', String(previewGridCols));
    root.dataset.gridCols = String(previewGridCols);
    const cardRadius = shared.getPreviewNumberOrDefault(settings.cardRadius, 12);
    root.style.setProperty('--preview-card-radius', `${cardRadius}px`);
    root.style.setProperty('--card-radius', `${cardRadius}px`);
    root.style.setProperty('--card-padding', '1rem');
    const transparency = Number(settings.backgroundTransparency);
    root.style.setProperty('--card-background-opacity', String(1 - transparency / 100));
    root.style.setProperty('--card-background-filter', transparency > 0 && transparency < 100 ? 'blur(15px)' : 'none');
    const bgBlurIntensity = Number(settings.bgBlurIntensity) || 0;
    root.style.setProperty('--preview-bg-blur', `${bgBlurIntensity}px`);
    root.style.setProperty('--preview-bg-scale', bgBlurIntensity > 0 ? '1.04' : '1');

    if (wallpaper) {
      wallpaper.style.backgroundImage = settings.wallpaper ? `url("${settings.wallpaper.replace(/"/g, '%22')}")` : '';
    }

    if (panelTitle) panelTitle.textContent = settings.siteName;
    if (sidebarTitle) sidebarTitle.textContent = '分类导航';
    const logo = root.querySelector('[data-preview-role="siteLogo"]');
    const logoImg = root.querySelector('[data-preview-role="siteLogoImg"]');
    if (logo) logo.style.display = settings.hideTitle ? 'none' : '';
    if (logoImg) {
      logoImg.hidden = !settings.logoUrl;
      if (settings.logoUrl && logoImg.getAttribute('src') !== settings.logoUrl) logoImg.src = settings.logoUrl;
      if (!settings.logoUrl) logoImg.removeAttribute('src');
      logoImg.alt = settings.siteName;
    }
    if (title) {
      title.textContent = settings.siteName;
      title.style.display = settings.logoUrl ? 'none' : '';
      shared.applyTextStyle(title, settings.titleFont, settings.titleSize, settings.titleColor);
    }
    if (description) {
      description.textContent = settings.siteDescription;
      description.style.display = settings.hideSubtitle ? 'none' : '';
      shared.applyTextStyle(description, settings.subtitleFont, settings.subtitleSize, settings.subtitleColor);
    }
    const announcement = root.querySelector('[data-preview-role="announcement"]');
    if (announcement) {
      if (settings.hideSubtitle) announcement.hidden = true;
      const announcementSite = announcement.querySelector('[data-preview-role="announcementSite"]');
      if (announcementSite) announcementSite.textContent = settings.siteName;
      const announcementText = announcement.querySelector('[data-preview-role="announcementText"]');
      if (announcementText) {
        announcementText.textContent = settings.siteDescription;
        shared.applyTextStyle(announcementText, settings.subtitleFont, settings.subtitleSize, settings.subtitleColor);
      }
    }

    const clock = root.querySelector('[data-preview-role="clock"]');
    if (clock) {
      clock.style.display = settings.showClock ? '' : 'none';
      if (settings.showClock) {
        const clockTime = clock.querySelector('[data-preview-role="clockTime"]');
        if (clockTime) {
          const size = Number.parseInt(settings.clockSize, 10);
          clockTime.style.fontSize = Number.isFinite(size) ? `${Math.min(96, Math.max(32, size))}px` : '';
          const opacity = Number.parseInt(settings.clockOpacity, 10);
          clockTime.style.opacity = Number.isFinite(opacity) ? String(Math.min(100, Math.max(10, opacity)) / 100) : '';
          clockTime.style.color = settings.clockColor || '';
          clockTime.style.textShadow = settings.clockShadow ? '' : 'none';
          clockTime.style.fontWeight = settings.clockBold ? '' : '400';
        }
        // 预览只在重绘时刷新一次时间，不做每秒走字，避免后台常驻定时器
        const now = new Date();
        const pad = (n) => String(n).padStart(2, '0');
        const clockDate = clock.querySelector('[data-preview-role="clockDate"]');
        if (clockDate) clockDate.style.color = settings.clockColor || settings.titleColor || '';
        if (clockTime) clockTime.textContent = `${pad(now.getHours())} : ${pad(now.getMinutes())} : ${pad(now.getSeconds())}`;
        if (clockDate) {
          const weekday = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][now.getDay()];
          clockDate.textContent = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${weekday}`;
        }
      }
    }

    if (searchEngines) {
      searchEngines.style.display = settings.searchEngines ? 'flex' : 'none';
      searchEngines.querySelectorAll('.search-engine-option').forEach(option => {
        // 选中态用 CSS 强调色，勿被书签标题色覆盖
        if (option.classList.contains('active')) {
          option.style.removeProperty('color');
        } else if (settings.searchEngineColor || settings.cardTitleColor) {
          option.style.setProperty('color', settings.searchEngineColor || settings.cardTitleColor, 'important');
        } else {
          option.style.removeProperty('color');
        }
      });
    }
    if (adminIcon) adminIcon.style.display = settings.hideAdmin ? 'none' : '';
    if (sidebar) sidebar.style.display = (isHorizontal && !isMobilePreview) ? 'none' : '';

    if (categoryNav) {
      categoryNav.style.display = (isHorizontal && !isMobilePreview) ? 'flex' : 'none';
      categoryNav.classList.toggle('single-line', settings.categoryFlow === 'single_line');
      categoryNav.classList.toggle('multi-line', settings.categoryFlow === 'multi_line');
      nav.renderCategoryNav(categoryNav, categoryTree, activeCategory, true, { flow: settings.categoryFlow, showCount: settings.showCategoryCount !== false });
    }
    nav.renderCategoryNav(sidebarCategories, categoryTree, activeCategory, true, { variant: 'sidebar', showCount: settings.showCategoryCount !== false });
    updateHeroOrder(root, settings);

    if (hitokotoText) {
      hitokotoText.textContent = settings.hitokotoCustom?.trim() || '疏影横斜水清浅，暗香浮动月黄昏。';
      hitokotoText.style.display = settings.hideHitokoto ? 'none' : '';
      shared.applyTextStyle(hitokotoText, settings.hitokotoFont, settings.hitokotoSize, settings.hitokotoColor);
    }

    renderPreviewCards(cardGrid, settings, previewState);
    if (
      livePreviewPendingCardAnimation
      && previewState?.isLoaded
      && !previewState?.error
      && (previewState.cards || []).length > 0
    ) {
      livePreviewPendingCardAnimation = false;
      requestAnimationFrame(() => ns.previewAnimation?.triggerPreviewAnimation?.());
    } else if (
      livePreviewPendingCardAnimation
      && previewState?.isLoaded
      && (previewState?.error || (previewState.cards || []).length === 0)
    ) {
      livePreviewPendingCardAnimation = false;
    }
  }

 function scheduleFullPreviewRender() {
    if (livePreviewFrame) return;
    livePreviewFrame = window.requestAnimationFrame(() => {
      livePreviewFrame = null;
      renderFullPreview();
    });
  }

 function isPreviewDevice(device) {
    return document.getElementById('homeLivePreview')?.dataset.device === device;
  }

 function schedulePreviewRenderForDevice(device) {
    if (isPreviewDevice(device)) scheduleFullPreviewRender();
  }

 function triggerPreviewAnimationForDevice(device) {
    if (isPreviewDevice(device)) requestAnimationFrame(() => ns.previewAnimation?.triggerPreviewAnimation?.());
  }

  ns.previewRender = {
    renderFullPreview,
    scheduleFullPreviewRender,
    schedulePreviewRenderForDevice,
    triggerPreviewAnimationForDevice,
    selectLivePreviewCategory,
    resetLivePreviewCategory,
  };
})();
