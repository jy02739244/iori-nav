(function () {
  const Home = window.IoriHome = window.IoriHome || {};
  const HTML_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" };
  const SEARCH_ENGINES = {
    local: { placeholder: '搜索书签...' },
    google: { placeholder: 'Google 搜索...', url: 'https://www.google.com/search?q=' },
    baidu: { placeholder: '百度搜索...', url: 'https://www.baidu.com/s?wd=' },
    bing: { placeholder: '必应搜索...', url: 'https://www.bing.com/search?q=' },
    github: { placeholder: 'Github 搜索...', url: 'https://github.com/search?q=' },
  };

  function decodeHtmlEntities(value) {
    return String(value ?? '').replace(/&(amp|lt|gt|quot|#39);/g, (_, entity) => HTML_ENTITIES[entity]);
  }

  Home.initSearch = function () {
    const sitesGrid = document.getElementById('sitesGrid');
    const input = document.querySelector('.search-input-target');
    if (!input) return;
    const picker = document.querySelector('.search-engine-picker');
    let searchCardCache = null;
    let searchDebounceTimer = null;
    let currentSearchEngine = 'local';

    function clearSearchCardCache() {
      searchCardCache = null;
    }

    // 预缓存卡片搜索数据：从 IORI_SITES 按 data-id 查表，避免把数据再塞进 card 的 data-* 属性
    function getSearchCardCache() {
      if (searchCardCache) return searchCardCache;
      const cards = sitesGrid?.querySelectorAll('.site-card');
      if (!cards) return [];
      const sitesById = new Map();
      (window.IORI_SITES || []).forEach(s => sitesById.set(String(s.id), s));
      searchCardCache = Array.from(cards).map(card => {
        const id = card.getAttribute('data-id');
        const s = sitesById.get(String(id)) || {};
        // 兼容旧版首页缓存：新数据不再下发 searchText，改为使用已有字段现场拼接
        const descText = s.hasDesc === false ? '' : s.descHtml;
        const text = (s.searchText || [s.nameHtml, s.urlHtml, s.catalogHtml, descText]
          .map(v => decodeHtmlEntities(v).toLowerCase()).join('\0'));
        return { el: card, text };
      });
      return searchCardCache;
    }

    function applyLocalSearchFilter(keyword) {
      const normalizedKeyword = String(keyword || '').toLowerCase().trim();
      const cached = getSearchCardCache();

      cached.forEach(({ el, text }) => {
        if (normalizedKeyword === '' || text.includes(normalizedKeyword)) {
          el.classList.remove('hidden');
        } else {
          el.classList.add('hidden');
        }
      });

      updateHeading(normalizedKeyword);
    }

    function reapplyLocalSearchFilter() {
      applyLocalSearchFilter(currentSearchEngine === 'local' ? input.value : '');
    }

    function initEnginePicker() {
      const toggle = picker.querySelector('.search-engine-toggle');
      const options = Array.from(picker.querySelectorAll('.search-engine-option'));
      const isExpanded = () => toggle.getAttribute('aria-expanded') === 'true';
      const closePicker = () => toggle?.setAttribute('aria-expanded', 'false');

      function selectEngine(option) {
        currentSearchEngine = option.dataset.engine;
        for (const item of options) {
          item.classList.toggle('active', item === option);
          item.setAttribute('aria-pressed', String(item === option));
        }
        if (toggle) {
          toggle.querySelector('.search-engine-icon use').setAttribute('href', `#engine-${currentSearchEngine}`);
          toggle.setAttribute('aria-label', `切换搜索引擎，当前为${option.textContent.trim()}`);
        }
        input.placeholder = SEARCH_ENGINES[currentSearchEngine].placeholder;
        input.setAttribute('aria-label', input.placeholder.replace('...', ''));
      }

      const savedEngine = localStorage.getItem('search_engine');
      selectEngine(options.find(option => option.dataset.engine === savedEngine) || options[0]);

      options.forEach(option => {
        option.addEventListener('click', () => {
          closePicker();
          const wasLocal = currentSearchEngine === 'local';
          selectEngine(option);
          localStorage.setItem('search_engine', currentSearchEngine);
          // 切走时撤销站内筛选及待执行的防抖，切回时复用输入框里的关键词。
          clearTimeout(searchDebounceTimer);
          if (currentSearchEngine === 'local' || (wasLocal && searchCardCache)) {
            reapplyLocalSearchFilter();
          }
          input.focus();
        });
      });

      if (!toggle) return;
      const menu = picker.querySelector('.search-engine-wrapper');
      const topAction = document.getElementById('themeToggleBtn');
      const viewport = window.visualViewport;

      function positionMenu() {
        if (!isExpanded()) return;
        const rect = toggle.getBoundingClientRect();
        const viewportTop = viewport?.offsetTop ?? 0;
        const bottom = viewportTop + (viewport?.height ?? window.innerHeight);
        // 向上展开时避开固定的主题、后台和侧栏按钮。
        const top = Math.max(viewportTop, topAction?.getBoundingClientRect().bottom ?? 0);
        const style = getComputedStyle(menu);
        const gap = parseFloat(style.marginTop);
        const above = rect.top - top - 2 * gap;
        const below = bottom - rect.bottom - 2 * gap;
        const minHeight = options[0].getBoundingClientRect().height
          + parseFloat(style.paddingTop) + parseFloat(style.paddingBottom);
        const isFloating = Math.max(above, below) < minHeight;
        const opensUp = !isFloating && below < menu.scrollHeight && above > below;
        picker.classList.toggle('opens-up', opensUp);
        picker.classList.toggle('is-floating', isFloating);

        // 两侧都放不下一整项时，浮在搜索框上，优先留足一项的高度。
        if (isFloating) {
          const height = Math.min(bottom - viewportTop, Math.max(minHeight, bottom - top - 2 * gap));
          const y = Math.max(viewportTop, Math.min(top + gap, bottom - height));
          menu.style.top = `${y - rect.top - gap}px`;
          menu.style.maxHeight = `${height}px`;
        } else {
          menu.style.top = '';
          menu.style.maxHeight = `${opensUp ? above : below}px`;
        }
      }

      toggle.addEventListener('click', () => {
        toggle.setAttribute('aria-expanded', String(!isExpanded()));
        positionMenu();
      });
      document.getElementById('app-scroll')?.addEventListener('scroll', positionMenu);
      window.addEventListener('resize', positionMenu);
      viewport?.addEventListener('resize', positionMenu);
      viewport?.addEventListener('scroll', positionMenu);

      function closeIfOutside(event) {
        if (isExpanded() && !picker.contains(event.target)) closePicker();
      }
      document.addEventListener('click', closeIfOutside);
      document.addEventListener('focusin', closeIfOutside);
      document.addEventListener('keydown', event => {
        if (event.key === 'Escape' && isExpanded()) {
          closePicker();
          toggle.focus();
        }
      });
      window.matchMedia('(min-width: 768px)').addEventListener('change', closePicker);
    }

    function submitSearch() {
      const query = input.value.trim();
      const { url } = SEARCH_ENGINES[currentSearchEngine];
      if (url && query) {
        window.open(url + encodeURIComponent(query), '_blank', 'noopener');
      } else {
        input.focus();
        if (!url) reapplyLocalSearchFilter();
      }
    }

    function updateHeading(keyword, activeCatalog, count) {
      const heading = document.querySelector('[data-role="list-heading"]');
      if (!heading) return;

      const visibleCount = (count !== undefined) ? count : (sitesGrid?.querySelectorAll('.site-card:not(.hidden)').length || 0);
      const isMobile = window.innerWidth < 440;

      if (activeCatalog !== undefined) {
        if (activeCatalog) {
          heading.dataset.active = activeCatalog;
        } else {
          delete heading.dataset.active;
        }
      }

      if (keyword) {
        heading.textContent = isMobile ? `${visibleCount} 个书签` : `搜索结果 · ${visibleCount} 个书签`;
      } else {
        const currentActive = heading.dataset.active;
        if (isMobile) {
          heading.textContent = `${visibleCount} 个书签`;
        } else if (currentActive) {
          heading.textContent = `${currentActive} · ${visibleCount} 个书签`;
        } else {
          heading.textContent = `全部收藏 · ${visibleCount} 个书签`;
        }
      }
    }

    Home.clearSearchCardCache = clearSearchCardCache;
    Home.reapplyLocalSearchFilter = reapplyLocalSearchFilter;
    Home.updateHeading = updateHeading;

    if (picker) {
      initEnginePicker();
      document.querySelector('.home-search-submit').addEventListener('click', submitSearch);
    } else {
      localStorage.removeItem('search_engine');
    }

    input.addEventListener('input', () => {
      if (currentSearchEngine !== 'local') return;
      clearTimeout(searchDebounceTimer);
      searchDebounceTimer = setTimeout(reapplyLocalSearchFilter, 200);
    });

    input.addEventListener('keydown', event => {
      if (event.key === 'Enter' && !event.isComposing && currentSearchEngine !== 'local') {
        event.preventDefault();
        submitSearch();
      }
    });

    updateHeading();
  };
})();
