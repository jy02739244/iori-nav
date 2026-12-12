(function () {
  const Home = window.IoriHome = window.IoriHome || {};
  const HTML_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" };

  function decodeHtmlEntities(value) {
    return String(value ?? '').replace(/&(amp|lt|gt|quot|#39);/g, (_, entity) => HTML_ENTITIES[entity]);
  }

  Home.initSearch = function () {
    const sitesGrid = document.getElementById('sitesGrid');
    const searchInputs = document.querySelectorAll('.search-input-target');
    const engineOptions = document.querySelectorAll('.search-engine-option');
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

    function getCurrentLocalSearchKeyword() {
      if (currentSearchEngine !== 'local') return '';
      for (const input of searchInputs) {
        const keyword = input.value.trim();
        if (keyword) return keyword;
      }
      return '';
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
      applyLocalSearchFilter(getCurrentLocalSearchKeyword());
    }

    function updateSearchEngineUI(engine) {
      const activeOpt = Array.from(engineOptions).find(opt => opt.dataset.engine === engine);
      document.querySelectorAll('[data-engine-current-icon]').forEach(el => {
        const icon = activeOpt?.querySelector('.search-engine-icon');
        if (icon) el.innerHTML = icon.innerHTML;
      });
      document.querySelectorAll('[data-engine-current-name]').forEach(el => {
        el.textContent = activeOpt?.textContent.trim() || '站内';
      });
      engineOptions.forEach(opt => {
        if (opt.dataset.engine === engine) {
          opt.classList.add('active');
        } else {
          opt.classList.remove('active');
        }
      });

      let placeholder = '搜索书签...';
      switch (engine) {
        case 'google': placeholder = 'Google 搜索...'; break;
        case 'baidu': placeholder = '百度搜索...'; break;
        case 'bing': placeholder = '必应搜索...'; break;
        case 'github': placeholder = 'Github 搜索...'; break;
      }

      searchInputs.forEach(input => {
        input.placeholder = placeholder;
        if (engine === 'local' && input.value.trim()) {
          input.dispatchEvent(new Event('input'));
        }
      });
    }

    function updateHeading() {}

    Home.clearSearchCardCache = clearSearchCardCache;
    Home.reapplyLocalSearchFilter = reapplyLocalSearchFilter;
    Home.updateHeading = updateHeading;

    if (engineOptions.length > 0) {
      currentSearchEngine = localStorage.getItem('search_engine') || 'local';
      if (!['local', 'google', 'baidu', 'bing', 'github'].includes(currentSearchEngine)) {
        currentSearchEngine = 'local';
        localStorage.setItem('search_engine', currentSearchEngine);
      }
      updateSearchEngineUI(currentSearchEngine);
    } else {
      localStorage.removeItem('search_engine');
    }

    document.querySelectorAll('.search-engine-toggle').forEach(toggle => {
      toggle.addEventListener('click', (e) => {
        e.stopPropagation();
        const panel = toggle.parentElement?.querySelector('.search-engine-panel');
        if (!panel) return;
        panel.hidden = !panel.hidden;
        toggle.setAttribute('aria-expanded', String(!panel.hidden));
      });
    });
    document.addEventListener('click', (e) => {
      if (!e.target.closest('.search-engine-wrapper')) {
        document.querySelectorAll('.search-engine-panel').forEach(panel => { panel.hidden = true; });
      }
    });
    engineOptions.forEach(option => {
      option.addEventListener('click', () => {
        document.querySelectorAll('.search-engine-panel').forEach(panel => { panel.hidden = true; });
        currentSearchEngine = option.dataset.engine;
        localStorage.setItem('search_engine', currentSearchEngine);
        updateSearchEngineUI(currentSearchEngine);

        searchInputs.forEach(input => input.focus());
      });
    });

    searchInputs.forEach(input => {
      input.addEventListener('input', function () {
        if (currentSearchEngine !== 'local') return;

        const value = this.value;
        searchInputs.forEach(otherInput => {
          if (otherInput !== this) otherInput.value = value;
        });

        clearTimeout(searchDebounceTimer);
        searchDebounceTimer = setTimeout(() => {
          applyLocalSearchFilter(value);
        }, 200);
      });

      input.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' && currentSearchEngine !== 'local') {
          e.preventDefault();
          const query = this.value.trim();
          if (query) {
            let url = '';
            switch (currentSearchEngine) {
              case 'google': url = `https://www.google.com/search?q=${encodeURIComponent(query)}`; break;
              case 'baidu': url = `https://www.baidu.com/s?wd=${encodeURIComponent(query)}`; break;
              case 'bing': url = `https://www.bing.com/search?q=${encodeURIComponent(query)}`; break;
              case 'github': url = `https://github.com/search?q=${encodeURIComponent(query)}`; break;
            }
            if (url) window.open(url, '_blank');
          }
        }
      });
    });

    updateHeading();
  };
})();
