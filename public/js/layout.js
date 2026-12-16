// layout.js - shared topbar, sidebar state, merchant profile
(function(){
  window.__sharedLayoutBindings = true;
  const SIDEBAR_KEY = 'di_sidebar_collapsed';
  const MOBILE_LAYOUT_QUERY = "(max-width: 900px), (max-width: 1024px) and (max-height: 500px) and (orientation: landscape)";
  const mobileLayoutQueryList = window.matchMedia(MOBILE_LAYOUT_QUERY);
  // 20px line icons drawn in currentColor, so they follow the nav text colour.
  const ICON_PATHS = {
    start: '<path d="M5 21V4"/><path d="M5 4h11l-2 4 2 4H5"/>',
    overview: '<path d="M4 13h6V4H4zM14 20h6v-9h-6zM14 4v4h6V4zM4 20h6v-3H4z"/>',
    products: '<path d="M9 3h6v3l2 3v10a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2V9l2-3z"/><path d="M7 12h10"/>',
    recommendations: '<path d="M4 6h10M4 12h10M4 18h7"/><path d="M16 15l2 2 4-4"/>',
    customers: '<circle cx="9" cy="8" r="3.2"/><path d="M3.5 19c.8-3 3-4.5 5.5-4.5s4.7 1.5 5.5 4.5"/><path d="M16 5.2a3 3 0 0 1 0 5.6M17.5 14.7c1.6.6 2.6 2 3 4.3"/>',
    segments: '<path d="M12 3a9 9 0 1 0 9 9h-9z"/><path d="M15 3.5A9 9 0 0 1 20.5 9H15z"/>',
    imports: '<path d="M12 15V4M8 8l4-4 4 4"/><path d="M4 14v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4"/>',
    news: '<path d="M5 5h11v14H6a1 1 0 0 1-1-1z"/><path d="M16 9h3v9a1 1 0 0 1-1 1h-2"/><path d="M8 9h5M8 12h5M8 15h3"/>',
    checkins: '<path d="M12 3l7 3v5c0 4.5-3 8-7 10-4-2-7-5.5-7-10V6z"/><path d="M9 12l2 2 4-4"/>'
  };
  const navIcon = (key) => `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${ICON_PATHS[key] || ''}</svg>`;
  const SIDEBAR_ITEMS = [
    { key: "start", href: "./onboarding.html", icon: navIcon("start"), label: "Getting started" },
    { key: "overview", href: "./dashboard.html", icon: navIcon("overview"), label: "Overview" },
    { key: "products", href: "./dashboard.html#products", icon: navIcon("products"), label: "Products" },
    { key: "recommendations", href: "./dashboard.html#recommendations", icon: navIcon("recommendations"), label: "Recommendations" },
    { key: "customers", href: "./dashboard.html#customers", icon: navIcon("customers"), label: "Customers" },
    { key: "segments", href: "./segment.html", icon: navIcon("segments"), label: "Segments" },
    { key: "checkins", href: "./checkins.html", icon: navIcon("checkins"), label: "Verified check-ins" },
    { key: "imports", href: "./imports.html", icon: navIcon("imports"), label: "CSV imports" },
    { key: "news", href: "./news.html", icon: navIcon("news"), label: "Industry news" }
  ];

  function bindMobileSidebarLinks(){
    const sidebar = getSidebar();
    if(!sidebar) return;

    sidebar.querySelectorAll('a.nav-link').forEach((link) => {
      if(link.dataset.mobileNavBound === 'true') return;
      link.dataset.mobileNavBound = 'true';
      link.addEventListener('click', () => {
        if(!isMobileViewport()) return;
        closeMobileDrawer({ restoreFocus: false });
      });
    });
  }

  function renderSharedSidebar(){
    const sidebar = document.querySelector("aside.sidebar[data-di-sidebar]");
    if(!sidebar || sidebar.dataset.diSidebarRendered === "1") return;

    const activeKey = document.body?.dataset?.diActiveNav || "";
    const navHtml = SIDEBAR_ITEMS.map((item) => {
      const isActive = item.key === activeKey;
      return `<a href="${item.href}" class="nav-link${isActive ? " active" : ""}" title="${item.label}"${isActive ? ' aria-current="page"' : ""}><span class="nav-icon">${item.icon}</span><span class="label">${item.label}</span></a>`;
    }).join("");

    sidebar.innerHTML = `
      <div class="sidebar-brand">
        <div class="brand-mark" aria-hidden="true">
          <svg viewBox="0 0 24 24" width="22" height="22" fill="none" role="img" focusable="false">
            <path d="M6.5 8.5c0-1.1.9-2 2-2h7c1.1 0 2 .9 2 2v7c0 1.1-.9 2-2 2h-7c-1.1 0-2-.9-2-2v-7Z" stroke="currentColor" stroke-width="1.8"/>
            <path d="M9 10.25h6M9 13.75h4.5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>
          </svg>
        </div>
        <div>
          <h2>Derma Insight</h2>
          <p>Merchant dashboard</p>
        </div>
      </div>
      <nav class="sidebar-nav" aria-label="Dashboard navigation">
        ${navHtml}
      </nav>
      <button class="btn btn-logout" id="logoutBtn" type="button">Log out</button>
    `;

    sidebar.dataset.diSidebarRendered = "1";
    bindMobileSidebarLinks();
  }

  function isSidebarCollapsed(){ return localStorage.getItem(SIDEBAR_KEY) === '1'; }
  function isMobileViewport(){ return mobileLayoutQueryList.matches; }
  function getSidebar(){ return document.querySelector('.sidebar'); }
  function syncDesktopSidebarPreference(sidebar, mobile){
    if(!sidebar) return;
    sidebar.classList.toggle('collapsed', !mobile && isSidebarCollapsed());
  }
  function setBodyScrollLock(locked){
    document.body.classList.toggle('sidebar-drawer-open', locked);
  }
  function closeMobileDrawer(options = {}){
    const { restoreFocus = false } = options;
    const sidebar = getSidebar();
    const overlay = document.getElementById('sidebarMobileOverlay');
    const toggle = document.getElementById('sidebarToggle');
    if(sidebar) sidebar.classList.remove('mobile-open');
    if(overlay) overlay.classList.remove('visible');
    if(toggle) toggle.setAttribute('aria-expanded', 'false');
    setBodyScrollLock(false);
    if(restoreFocus && toggle) toggle.focus();
  }
  function openMobileDrawer(){
    const sidebar = getSidebar();
    const toggle = document.getElementById('sidebarToggle');
    const merchantMenu = document.getElementById('merchantMenu');
    const merchantBtn = document.getElementById('merchantBtn');
    if(!sidebar) return;
    sidebar.classList.add('mobile-open');
    const overlay = createMobileOverlay();
    overlay.classList.add('visible');
    if(merchantMenu) merchantMenu.classList.add('hidden');
    if(merchantBtn) merchantBtn.setAttribute('aria-expanded', 'false');
    if(toggle) toggle.setAttribute('aria-expanded', 'true');
    setBodyScrollLock(true);
  }
  function applySidebarState(){
    const sidebar = getSidebar();
    if(!sidebar) return;
    syncDesktopSidebarPreference(sidebar, isMobileViewport());
    closeMobileDrawer();
  }

  function createMobileOverlay(){
    let overlay = document.getElementById('sidebarMobileOverlay');
    if(!overlay){
      overlay = document.createElement('div');
      overlay.id = 'sidebarMobileOverlay';
      overlay.className = 'sidebar-mobile-overlay';
      document.body.appendChild(overlay);
    }
    return overlay;
  }

  function syncSidebarMode(){
    const sidebar = getSidebar();
    if(!sidebar) return;
    const toggle = document.getElementById('sidebarToggle');
    const mobile = isMobileViewport();

    if(!mobile){
      syncDesktopSidebarPreference(sidebar, mobile);
      closeMobileDrawer();
      if(toggle) toggle.setAttribute('aria-pressed', String(sidebar.classList.contains('collapsed')));
      return;
    }

    syncDesktopSidebarPreference(sidebar, mobile);

    if(sidebar.classList.contains('mobile-open')){
      if(toggle) toggle.setAttribute('aria-expanded', 'true');
      setBodyScrollLock(true);
      return;
    }

    if(toggle) toggle.setAttribute('aria-expanded', 'false');
    setBodyScrollLock(false);
  }

  function setupSidebarToggle(){
    const toggle = document.getElementById('sidebarToggle');
    if(!toggle || toggle.dataset.diSidebarToggleBound === '1') return;
    toggle.dataset.diSidebarToggleBound = '1';
    toggle.addEventListener('click', ()=>{
      const sidebar = getSidebar(); if(!sidebar) return;
      const isMobile = isMobileViewport();
      if(isMobile){
        const open = !sidebar.classList.contains('mobile-open');
        if(open) openMobileDrawer(); else closeMobileDrawer();
        return;
      }

      syncSidebarMode();
      const collapsed = sidebar.classList.toggle('collapsed');
      localStorage.setItem(SIDEBAR_KEY, collapsed ? '1' : '0');
      // announce for screen readers
      toggle.setAttribute('aria-pressed', String(collapsed));
    });

    const overlay = createMobileOverlay();
    if(overlay.dataset.diOverlayBound !== '1'){
      overlay.onclick = ()=>{ closeMobileDrawer({ restoreFocus: true }); };
      overlay.dataset.diOverlayBound = '1';
    }

    bindMobileSidebarLinks();

    const handleViewportChange = ()=>{
      closeMobileDrawer();
      syncSidebarMode();
    };

    // close mobile sidebar with escape key
    document.addEventListener('keydown', (e)=>{
      if(e.key === 'Escape'){
        const sidebar = getSidebar();
        if(sidebar && sidebar.classList.contains('mobile-open')) closeMobileDrawer({ restoreFocus: true });
      }
    });

    if(typeof mobileLayoutQueryList.addEventListener === 'function'){
      mobileLayoutQueryList.addEventListener('change', handleViewportChange);
    }else if(typeof mobileLayoutQueryList.addListener === 'function'){
      mobileLayoutQueryList.addListener(handleViewportChange);
    }

    window.addEventListener('orientationchange', handleViewportChange);
  }
  function renderMerchantProfile(profile){
    try{
      const raw = profile || JSON.parse(localStorage.getItem('merchantData') || 'null');
      const md = raw?.merchant || raw;
      if(!md || typeof md.businessName !== 'string') return;
      const nameEl = document.getElementById('merchantName');
      const avatarEl = document.getElementById('merchantAvatar');
      if(nameEl) nameEl.textContent = md.businessName;
      if(avatarEl){
        const initials = md.businessName.trim().split(/\s+/).filter(w=>/^[\p{L}\p{N}]/u.test(w)).slice(0,2).map(w=>w[0]).join('').toUpperCase();
        avatarEl.textContent = initials || 'DI';
      }
    }catch(e){/* silent */}
  }
  window.addEventListener('di:merchant-profile-updated', (event)=>{ renderMerchantProfile(event.detail); });
  function setupMerchantMenu(){
    const merchantBtn = document.getElementById('merchantBtn');
    const merchantMenu = document.getElementById('merchantMenu');
    if(!merchantBtn || merchantBtn.dataset.diMerchantMenuBound === '1') return;
    merchantBtn.dataset.diMerchantMenuBound = '1';
    merchantBtn.addEventListener('click', ()=>{
      const expanded = merchantBtn.getAttribute('aria-expanded') === 'true';
      merchantBtn.setAttribute('aria-expanded', String(!expanded));
      if(merchantMenu) merchantMenu.classList.toggle('hidden');
    });
    // keyboard support for merchant button
    merchantBtn.addEventListener('keydown', (e)=>{
      if(e.key === 'Enter' || e.key === ' '){
        e.preventDefault();
        merchantBtn.click();
      }
    });
    window.addEventListener('click', (ev)=>{
      if(!merchantBtn.contains(ev.target) && merchantMenu && !merchantMenu.contains(ev.target)){
        merchantMenu.classList.add('hidden');
        merchantBtn.setAttribute('aria-expanded','false');
      }
    });
    document.addEventListener('keydown', (e)=>{
      if(e.key !== 'Escape' || !merchantMenu || merchantMenu.classList.contains('hidden')) return;
      merchantMenu.classList.add('hidden');
      merchantBtn.setAttribute('aria-expanded', 'false');
      merchantBtn.focus();
    });
    // logout small
    const logoutSmall = document.getElementById('logoutBtnSmall');
    if(logoutSmall){ logoutSmall.addEventListener('click', ()=>{ localStorage.removeItem('merchantToken'); localStorage.removeItem('merchantData'); window.location.href = '/index.html'; }); }
  }

  function setupSidebarLogout(){
    const logoutBtn = document.getElementById('logoutBtn');
    if(!logoutBtn || logoutBtn.dataset.diLogoutBound === '1') return;
    if(typeof logoutMerchant !== 'function') return;

    logoutBtn.addEventListener('click', ()=>{ logoutMerchant(); });
    logoutBtn.dataset.diLogoutBound = '1';
  }

  // A banner on every signed-in page while the fictional sample shop is loaded,
  // so nobody mistakes it for real trading data. Built without HTML strings.
  async function renderSampleBanner(){
    const main = document.querySelector('.dashboard-layout .main-content');
    if(!main || typeof apiRequest !== 'function' || !localStorage.getItem('merchantToken')) return;
    let status;
    try { status = await apiRequest('/api/sample-data'); } catch { return; }
    document.getElementById('sampleBanner')?.remove();
    if(!status?.loaded) return;
    const banner = document.createElement('div');
    banner.id = 'sampleBanner';
    banner.className = 'sample-banner';
    banner.setAttribute('role', 'note');
    const text = document.createElement('p');
    text.textContent = "You're looking at sample data for a fictional shop. Remove it when you're ready to add your own.";
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'btn btn-secondary';
    remove.textContent = 'Remove sample data';
    remove.addEventListener('click', async ()=>{
      if(!window.confirm("Remove all sample data? Your own data isn't affected.")) return;
      remove.disabled = true;
      try {
        await apiRequest('/api/sample-data', { method: 'DELETE' });
        window.location.reload();
      } catch (error) {
        text.textContent = error.message || 'Sample data could not be removed. Try again.';
        remove.disabled = false;
      }
    });
    banner.append(text, remove);
    const topbar = main.querySelector(':scope > .topbar');
    if(topbar) topbar.after(banner); else main.prepend(banner);
  }
  window.addEventListener('di:sample-data-changed', renderSampleBanner);

  document.addEventListener('DOMContentLoaded', ()=>{
    renderSampleBanner();
    renderSharedSidebar();
    setupSidebarLogout();
    applySidebarState(); setupSidebarToggle(); renderMerchantProfile(); setupMerchantMenu();
    syncSidebarMode();
  });
})();
