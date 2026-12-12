(function () {
  const Home = window.IoriHome = window.IoriHome || {};

  function initSidebar() {
    const sidebar = document.getElementById('sidebar');
    const mobileOverlay = document.getElementById('mobileOverlay');
    const sidebarToggle = document.getElementById('sidebarToggle');
    const closeSidebar = document.getElementById('closeSidebar');

    function openSidebar() {
      sidebar?.classList.add('open');
      mobileOverlay?.classList.add('open');
      document.body.style.overflow = 'hidden';
    }

    function closeSidebarMenu() {
      sidebar?.classList.remove('open');
      mobileOverlay?.classList.remove('open');
      document.body.style.overflow = '';
    }

    sidebarToggle?.addEventListener('click', openSidebar);
    closeSidebar?.addEventListener('click', closeSidebarMenu);
    mobileOverlay?.addEventListener('click', closeSidebarMenu);

    return { closeSidebarMenu };
  }

  function showCopySuccess(btn) {
    const successMsg = btn.querySelector('.copy-success');
    if (!successMsg) return;
    successMsg.classList.remove('hidden');
    successMsg.classList.add('copy-success-animation');
    setTimeout(() => {
      successMsg.classList.add('hidden');
      successMsg.classList.remove('copy-success-animation');
    }, 2000);
  }

  function initCopyButtons() {
    const sitesGrid = document.getElementById('sitesGrid');

    sitesGrid?.addEventListener('click', function (e) {
      const btn = e.target.closest('.copy-btn');
      if (!btn) return;

      e.preventDefault();
      e.stopPropagation();
      const url = btn.getAttribute('data-url');
      if (!url) return;

      navigator.clipboard.writeText(url).then(() => {
        showCopySuccess(btn);
      }).catch(() => {
        const textarea = document.createElement('textarea');
        textarea.value = url;
        textarea.style.position = 'fixed';
        document.body.appendChild(textarea);
        textarea.select();
        try {
          document.execCommand('copy');
          showCopySuccess(btn);
        } catch (err) {
          alert('复制失败,请手动复制');
        }
        document.body.removeChild(textarea);
      });
    });
  }

  function initBackToTop() {
    const backToTop = document.getElementById('backToTop');
    const appScroll = document.getElementById('app-scroll');

    let scrollTicking = false;
    const onScroll = () => {
      if (scrollTicking) return;
      scrollTicking = true;
      requestAnimationFrame(() => {
        const top = appScroll ? appScroll.scrollTop : window.pageYOffset;
        if (top > 300) {
          backToTop?.classList.remove('opacity-0', 'invisible');
        } else {
          backToTop?.classList.add('opacity-0', 'invisible');
        }
        scrollTicking = false;
      });
    };

    if (appScroll) {
      appScroll.addEventListener('scroll', onScroll);
    } else {
      window.addEventListener('scroll', onScroll);
    }

    backToTop?.addEventListener('click', function () {
      if (appScroll) {
        appScroll.scrollTo({ top: 0, behavior: 'smooth' });
        return;
      }
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });
  }

  function showToast(message) {
    const toast = document.createElement('div');
    toast.className = 'fixed top-4 right-4 bg-accent-500 text-white px-4 py-2 rounded shadow-lg z-50 transition-opacity duration-300';
    toast.textContent = message;
    document.body.appendChild(toast);

    setTimeout(() => {
      toast.style.opacity = '0';
      setTimeout(() => toast.remove(), 300);
    }, 2500);
  }

  function initHitokoto() {
    const hitokotoContainer = document.querySelector('#hitokoto')?.parentElement;
    if (!hitokotoContainer || hitokotoContainer.classList.contains('hidden')) return;
    // 后台填了自定义一言内容时直接用它，不再请求一言接口
    if (hitokotoContainer.dataset.hitokotoCustom) return;

    // 一言只是装饰内容，请求失败时直接隐藏底部一言条，不打断页面
    const hideHitokoto = () => {
      hitokotoContainer.classList.add('hidden');
    };

    fetch('https://v1.hitokoto.cn', { signal: AbortSignal.timeout(3000) })
      .then(res => {
        if (!res.ok) throw new Error(`Hitokoto request failed: ${res.status}`);
        return res.json();
      })
      .then(data => {
        const hitokoto = document.getElementById('hitokoto_text');
        if (!hitokoto || !data?.hitokoto) {
          hideHitokoto();
          return;
        }
        hitokoto.innerText = data.hitokoto;
        // 出处留给全屏屏保右下角展示：—— 作者《作品》
        const fromWho = typeof data.from_who === 'string' ? data.from_who.trim() : '';
        const from = typeof data.from === 'string' ? data.from.trim() : '';
        hitokoto.dataset.fromText = [fromWho, from ? `《${from}》` : ''].filter(Boolean).join('');
      })
      .catch(hideHitokoto);
  }

  // 农历日转中文说法：初一…初十、十一…二十、廿一…三十
  function lunarDayText(day) {
    const digits = ['一', '二', '三', '四', '五', '六', '七', '八', '九'];
    if (day <= 10) return `初${day === 10 ? '十' : digits[day - 1]}`;
    if (day < 20) return `十${digits[day - 11]}`;
    if (day === 20) return '二十';
    if (day < 30) return `廿${digits[day - 21]}`;
    return '三十';
  }

  function formatClockDate(now) {
    const pad = (n) => String(n).padStart(2, '0');
    const dateText = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
    const weekdayText = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][now.getDay()];
    let lunarText = '';
    try {
      const parts = new Intl.DateTimeFormat('zh-CN-u-ca-chinese', { month: 'long', day: 'numeric' })
        .formatToParts(now);
      const month = parts.find((part) => part.type === 'month')?.value || '';
      const day = Number(parts.find((part) => part.type === 'day')?.value);
      if (month && day >= 1 && day <= 30) lunarText = `${month}${lunarDayText(day)}`;
    } catch {
      // 浏览器不支持农历历法时只显示公历日期与星期
    }
    return [dateText, lunarText, weekdayText].filter(Boolean).join(' ');
  }

  function initClock() {
    // 横向布局时手机/桌面两套头部都在 DOM 里（CSS 隐藏一套），时钟要全部更新
    const timeEls = document.querySelectorAll('[data-home-clock-time]');
    const dateEls = document.querySelectorAll('[data-home-clock-date]');
    if (timeEls.length === 0 || dateEls.length === 0) return;

    const pad = (n) => String(n).padStart(2, '0');
    let lastDateText = '';
    let timer = null;
    const tick = () => {
      const now = new Date();
      const timeText = `${pad(now.getHours())} : ${pad(now.getMinutes())} : ${pad(now.getSeconds())}`;
      timeEls.forEach((el) => { el.textContent = timeText; });
      const dateText = formatClockDate(now);
      if (dateText !== lastDateText) {
        lastDateText = dateText;
        dateEls.forEach((el) => { el.textContent = dateText; });
      }
      // 对齐到下一整秒，避免 setInterval 累积漂移；切回前台时靠 visibilitychange 立即校准
      clearTimeout(timer);
      timer = setTimeout(tick, 1000 - now.getMilliseconds());
    };
    tick();
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) tick();
    });
  }

  // 全屏屏保：点底部一言上方浮现的「打开屏保」，全屏只显示时间和一言，
  // 背景沿用当前壁纸；移动鼠标浮现「关闭屏保」，Esc 退出全屏也会一并关闭。
  function initScreensaver() {
    const openBtn = document.getElementById('screensaverOpenBtn');
    const overlay = document.getElementById('homeScreensaver');
    const closeBtn = document.getElementById('screensaverCloseBtn');
    const timeEl = overlay?.querySelector('[data-screensaver-time]');
    const hitokotoEl = overlay?.querySelector('[data-screensaver-hitokoto]');
    const dayEl = overlay?.querySelector('[data-screensaver-day]');
    const yearMonthEl = overlay?.querySelector('[data-screensaver-yearmonth]');
    const fromEl = overlay?.querySelector('[data-screensaver-from]');
    if (!openBtn || !overlay || !closeBtn || !timeEl || !hitokotoEl) return;

    const pad = (n) => String(n).padStart(2, '0');
    let timer = null;
    let controlsTimer = null;
    let enteredFullscreen = false;

    const tick = () => {
      const now = new Date();
      timeEl.textContent = `${pad(now.getHours())} : ${pad(now.getMinutes())} : ${pad(now.getSeconds())}`;
      clearTimeout(timer);
      timer = setTimeout(tick, 1000 - now.getMilliseconds());
    };

    const showControls = () => {
      overlay.classList.add('show-controls');
      clearTimeout(controlsTimer);
      controlsTimer = setTimeout(() => overlay.classList.remove('show-controls'), 2500);
    };

    const hideOverlay = () => {
      overlay.hidden = true;
      overlay.setAttribute('aria-hidden', 'true');
      overlay.classList.remove('show-controls');
      clearTimeout(timer);
      clearTimeout(controlsTimer);
      enteredFullscreen = false;
    };

    const closeScreensaver = () => {
      hideOverlay();
      if (document.fullscreenElement) {
        document.exitFullscreen().catch(() => {});
      }
    };

    const openScreensaver = () => {
      const hitokotoLink = document.getElementById('hitokoto_text');
      hitokotoEl.textContent = hitokotoLink?.textContent?.trim() || '';
      const fromText = hitokotoLink?.dataset.fromText || '';
      if (fromEl) fromEl.textContent = fromText ? `—— ${fromText}` : '';
      const now = new Date();
      if (dayEl) dayEl.textContent = String(now.getDate());
      if (yearMonthEl) yearMonthEl.textContent = ` / ${now.getFullYear()}.${pad(now.getMonth() + 1)}`;
      const wallpaperImg = document.querySelector('#fixed-background img');
      // 壁纸图加载失败时保留 CSS 渐变底，不要盖成一片黑
      const hasWallpaper = wallpaperImg?.src && wallpaperImg.complete && wallpaperImg.naturalWidth > 0;
      overlay.style.backgroundImage = hasWallpaper
        ? `url("${wallpaperImg.src.replace(/"/g, '%22')}"), linear-gradient(160deg, #334155, #0f172a)`
        : '';
      overlay.hidden = false;
      overlay.setAttribute('aria-hidden', 'false');
      tick();
      showControls();
      // 全屏失败（浏览器不支持/被拒绝）时遮罩本身仍铺满窗口，不影响观看
      try {
        const result = overlay.requestFullscreen?.();
        result?.catch?.(() => {});
      } catch {
        // 忽略：退化为窗口内全屏遮罩
      }
    };

    // 触屏无 hover：点一言弹出/收起「打开屏保」气泡，点页面其他地方收起
    const hitokotoBar = document.getElementById('hitokoto-parent');
    hitokotoBar?.addEventListener('click', (event) => {
      if (event.target === openBtn) return;
      hitokotoBar.classList.toggle('show-screensaver-open');
    });
    document.addEventListener('click', (event) => {
      if (hitokotoBar && !hitokotoBar.contains(event.target)) {
        hitokotoBar.classList.remove('show-screensaver-open');
      }
    });

    openBtn.addEventListener('click', openScreensaver);
    closeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      closeScreensaver();
    });
    overlay.addEventListener('mousemove', showControls);
    overlay.addEventListener('touchstart', showControls, { passive: true });
    document.addEventListener('fullscreenchange', () => {
      if (document.fullscreenElement === overlay) {
        enteredFullscreen = true;
      } else if (enteredFullscreen && !overlay.hidden) {
        // 用户按 Esc 退出全屏时同步收起遮罩
        hideOverlay();
      }
    });
    document.addEventListener('keydown', (e) => {
      // 未能进入真全屏时 Esc 也能关掉遮罩；真全屏时浏览器自己处理 Esc
      if (e.key === 'Escape' && !overlay.hidden && !document.fullscreenElement) {
        closeScreensaver();
      }
    });
  }

  function initThemeToggle() {
    const themeToggleBtn = document.getElementById('themeToggleBtn');
    if (!themeToggleBtn) return;

    themeToggleBtn.addEventListener('click', () => {
      const isDark = document.documentElement.classList.contains('dark');
      const nextState = isDark ? 'light' : 'dark';

      const updateTheme = () => {
        if (nextState === 'dark') {
          document.documentElement.classList.add('dark');
        } else {
          document.documentElement.classList.remove('dark');
        }
        localStorage.setItem('theme', nextState);
      };

      if (!document.startViewTransition) {
        updateTheme();
        return;
      }

      document.documentElement.classList.add('theme-animating');

      const transition = document.startViewTransition(() => {
        updateTheme();
      });

      transition.finished.finally(() => {
        document.documentElement.classList.remove('theme-animating');
      });
    });
  }

  // 站点描述公告：首次打开弹窗显示一次，点「不再显示」后同内容不再弹出（描述改了会重新弹）
  function initAnnouncement() {
    const announcement = document.getElementById('siteAnnouncement');
    if (!announcement) return;
    const text = announcement.querySelector('[data-announcement-text]')?.textContent?.trim() || '';
    if (!text) return;
    const storageKey = 'iori-announcement-dismissed';
    try {
      if (localStorage.getItem(storageKey) === text) return;
    } catch { /* localStorage 不可用时照常显示 */ }
    announcement.hidden = false;
    const close = () => { announcement.hidden = true; };
    document.getElementById('announcementCloseBtn')?.addEventListener('click', close);
    document.getElementById('announcementDismissBtn')?.addEventListener('click', () => {
      try { localStorage.setItem(storageKey, text); } catch { /* 忽略 */ }
      close();
    });
    announcement.addEventListener('click', (event) => {
      if (event.target === announcement) close();
    });
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && !announcement.hidden) close();
    });
  }


  // 书签区整页翻页：容器 transform 平移一屏（GPU 合成，不触发滚动重绘）
  function initCardPaging() {
    const section = document.querySelector('#app-scroll > .main-content > section');
    const grid = document.getElementById('sitesGrid');
    const wrap = section?.firstElementChild;
    if (!section || !grid || !wrap) return;
    section.style.overflow = 'hidden';
    wrap.style.transition = 'transform 0.35s cubic-bezier(0.22, 0.61, 0.36, 1)';
    wrap.style.willChange = 'transform';
    const dots = document.createElement('div');
    dots.className = 'home-page-dots';
    document.body.appendChild(dots);
    let page = 0;
    let lastFlip = 0;
    function metrics() {
      const card = grid.firstElementChild;
      if (!card) return null;
      const gap = parseFloat(getComputedStyle(grid).rowGap) || 0;
      const rowH = card.offsetHeight + gap;
      const rows = Math.max(1, Math.floor(section.clientHeight / rowH));
      const pageH = rows * rowH;
      const totalH = wrap.offsetHeight;
      section.style.maxHeight = `${pageH + 8}px`;
      const pages = Math.max(1, Math.ceil((totalH - 8) / pageH));
      return { pageH, pages, maxShift: Math.max(0, totalH - section.clientHeight + 48) };
    }
    function apply(animate = true) {
      const m = metrics();
      if (!m) return;
      page = Math.min(page, m.pages - 1);
      wrap.style.transition = animate ? '' : 'none';
      wrap.style.transform = `translateY(${-Math.min(page * m.pageH, m.maxShift)}px)`;
      dots.innerHTML = m.pages < 2 ? '' : Array.from({ length: m.pages }, (_, i) =>
        `<button type="button" data-page="${i}" class="${i === page ? 'active' : ''}" aria-label="第 ${i + 1} 页"></button>`).join('');
    }
    function flip(dir) {
      const m = metrics();
      if (!m || m.pages < 2) return;
      page = page + dir < 0 ? m.pages - 1 : page + dir >= m.pages ? 0 : page + dir;
      apply();
    }
    section.addEventListener('wheel', (e) => {
      if (Math.abs(e.deltaY) < 4) return;
      e.preventDefault();
      const now = Date.now();
      if (now - lastFlip < 380) return;
      lastFlip = now;
      flip(e.deltaY > 0 ? 1 : -1);
    }, { passive: false });
    let touchY = null;
    let touchTime = 0;
    section.addEventListener('touchstart', (e) => {
      touchY = e.touches[0].clientY;
      touchTime = Date.now();
    }, { passive: true });
    section.addEventListener('touchend', (e) => {
      if (touchY === null) return;
      const dy = e.changedTouches[0].clientY - touchY;
      if (Date.now() - touchTime < 700 && Math.abs(dy) > 40) flip(dy < 0 ? 1 : -1);
      touchY = null;
    }, { passive: true });
    dots.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-page]');
      if (btn) { page = Number(btn.dataset.page); apply(); }
    });
    new MutationObserver(() => { page = 0; apply(false); }).observe(grid, { childList: true });
    window.addEventListener('resize', () => apply(false));
    apply(false);
  }

  Home.initCommonUi = function () {
    const sidebarController = initSidebar();
    Home.closeSidebarMenu = sidebarController.closeSidebarMenu;
    Home.showToast = showToast;

    initCopyButtons();
    initBackToTop();
    initClock();
    initHitokoto();
    initScreensaver();
    initAnnouncement();
    initCardPaging();
    initThemeToggle();
  };
})();
