// 下拉菜单内联引擎图标，不需要请求第三方 favicon。
const ENGINES = [
  {
    id: 'local', label: '站内',
    icon: '<path fill="#3b82f6" d="M5 4a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v18l-7-4-7 4Z"/>',
  },
  {
    id: 'google', label: 'Google',
    icon: `<path fill="#4285f4" d="M23 12.3c0-.8-.1-1.6-.2-2.3H12v4.4h6.2a5.3 5.3 0 0 1-2.3 3.5v2.9h3.7c2.2-2 3.4-5 3.4-8.5Z"/>
      <path fill="#34a853" d="M12 23.5c3.1 0 5.7-1 7.6-2.7l-3.7-2.9a7 7 0 0 1-10.4-3.7H1.7v3A11.5 11.5 0 0 0 12 23.5Z"/>
      <path fill="#fbbc05" d="M5.5 14.2a7 7 0 0 1 0-4.4v-3H1.7a11.5 11.5 0 0 0 0 10.4Z"/>
      <path fill="#ea4335" d="M12 5a6.3 6.3 0 0 1 4.5 1.8l3.4-3.3A11.5 11.5 0 0 0 1.7 6.8l3.8 3A6.9 6.9 0 0 1 12 5Z"/>`,
  },
  {
    id: 'baidu', label: 'Baidu',
    icon: `<g fill="#2932e1"><ellipse cx="3.4" cy="9.1" rx="2.3" ry="3.5"/><ellipse cx="8.7" cy="5" rx="2.3" ry="3.6"/>
      <ellipse cx="15" cy="4.6" rx="2.3" ry="3.6"/><ellipse cx="20.6" cy="8.8" rx="2.3" ry="3.5"/>
      <path d="M12 9.4c3.6 0 4.6 3.2 7.4 6.2 2.7 2.9 1.3 7-2.1 7C15 22.6 14 22 12 22s-3 .6-5.3.6c-3.4 0-4.8-4.1-2.1-7C7.4 12.6 8.4 9.4 12 9.4Z"/></g>
      <path d="M11 13v7m0-2.4a2.1 2.3 0 1 1-4.2 0 2.1 2.3 0 1 1 4.2 0M13.4 15v3q0 1.9 1.8 1.9t1.8-2V15" fill="none" stroke="white" stroke-width="1.4"/>`,
  },
  {
    id: 'bing', label: 'Bing',
    icon: `<path fill="#0089da" d="M4 2a1 1 0 0 1 1.5-.9L9 3.3a2 2 0 0 1 1 1.8V17l-6 2Z"/>
      <path fill="#00bcce" d="m12 7 6.5 3.2a5.2 5.2 0 0 1 1.1 8.6L16 15l-2.1-1.2Z"/>
      <path fill="#075fb4" d="M4 16.5c0 1.9 2 2.8 3.6 1.9l7-4a3.9 3.9 0 0 1 5 4.4l-7.2 4.1A5.6 5.6 0 0 1 4 18Z"/>`,
  },
  {
    id: 'github', label: 'Github',
    icon: '<path fill="currentColor" d="M12 .8A11.5 11.5 0 0 0 8.4 23.2c.6.1.8-.2.8-.5v-2.1c-3.2.7-3.9-1.4-3.9-1.4-.5-1.4-1.3-1.7-1.3-1.7-1-.7.1-.7.1-.7 1.2.1 1.8 1.2 1.8 1.2 1 1.8 2.7 1.3 3.4 1 .1-.7.4-1.2.7-1.5-2.6-.3-5.3-1.3-5.3-5.7 0-1.3.5-2.3 1.2-3.1-.1-.3-.5-1.5.1-3.1 0 0 1-.3 3.2 1a11 11 0 0 1 5.8 0c2.2-1.3 3.2-1 3.2-1 .6 1.6.2 2.8.1 3.1.7.8 1.2 1.8 1.2 3.1 0 4.4-2.7 5.4-5.3 5.7.4.4.8 1.1.8 2.2v3c0 .3.2.6.8.5A11.5 11.5 0 0 0 12 .8Z"/>',
  },
];

function renderEnginePicker(layout) {
  const isDropdown = layout === 'dropdown';
  const toggle = isDropdown ? `
      <svg style="display:none" aria-hidden="true">
        ${ENGINES.map(({ id, icon }) => `<symbol id="engine-${id}" viewBox="0 0 24 24">${icon}</symbol>`).join('')}
      </svg>
      <button type="button" class="search-engine-toggle" aria-label="切换搜索引擎，当前为站内" aria-expanded="false" aria-controls="searchEngineOptions">
        <svg class="search-engine-icon" aria-hidden="true"><use href="#engine-local"/></svg>
        <svg class="search-engine-arrow" aria-hidden="true"><use href="#icon-chevron-down"/></svg>
      </button>` : '';
  return `
    <div class="search-engine-picker ${isDropdown ? 'search-dropdown' : 'search-tabs'}">
      ${toggle}
      <div id="searchEngineOptions" class="search-engine-wrapper" role="group" aria-label="搜索引擎">
        ${ENGINES.map(({ id, label }) => `
          <button type="button" class="search-engine-option${id === 'local' ? ' active' : ''}" aria-pressed="${id === 'local'}" data-engine="${id}"><span>${label}</span>
            ${isDropdown ? `<svg class="search-engine-icon" aria-hidden="true"><use href="#engine-${id}"/></svg>` : ''}
          </button>`).join('')}
      </div>
    </div>`;
}

export function renderSearchBox(settings, { searchInputClass, searchIconClass }) {
  const isEnabled = settings.home_search_engine_enabled;
  const icon = `<svg class="home-search-icon h-6 w-6 absolute left-4 top-3.5 ${searchIconClass}" aria-hidden="true" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" /></svg>`;
  return `
    <div class="home-search-shell relative max-w-xl mx-auto">
      ${isEnabled ? renderEnginePicker(settings.home_search_engine_layout) : ''}
      <div class="home-search-field relative">
        <input id="headerSearchInput" type="search" placeholder="搜索书签..." class="search-input-target w-full pl-12 pr-4 py-3.5 rounded-2xl transition-all shadow-lg outline-none focus:outline-none focus:ring-2 ${searchInputClass}" autocomplete="new-password" autocapitalize="none" autocorrect="off" spellcheck="false" inputmode="search" enterkeyhint="search" aria-label="搜索书签" data-lpignore="true" data-1p-ignore="true" data-bwignore="true" data-form-type="other">
        ${isEnabled ? `<button type="button" class="home-search-submit" aria-label="搜索">${icon}</button>` : icon}
      </div>
    </div>`;
}
