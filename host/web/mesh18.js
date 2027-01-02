/* Hermes Mesh 1.8 Frontend Enhancer — Avatars, Backgrounds, Thread Crons + System Bucket & 20 UX Controls */
(() => {
  'use strict';

  const state = {
    overview: null,
    assets: null,
    bots: [],
    currentBot: '',
    currentPrefs: null,
    currentPins: new Set(),
    threadFilter: 'all',
    threadQuery: '',
    crons: null,
  };

  async function api(url, method = 'GET', body = null) {
    const opts = { method, credentials: 'same-origin', headers: {} };
    if (body !== null) {
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(body);
    }
    const r = await fetch(url, opts);
    if (!r.ok) throw new Error(await r.text() || `HTTP ${r.status}`);
    const ct = r.headers.get('content-type') || '';
    return ct.includes('application/json') ? r.json() : r.text();
  }

  function esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function avatarUrl(file) {
    return file ? `/assets/avatars/${encodeURIComponent(file)}` : '/assets/avatars/builder.jpg';
  }
  window.m18AvatarForBot = (botId) => {
    const file = state.overview?.prefs?.[botId]?.avatar || (botId ? `gen-${botId}.svg` : '');
    return file ? avatarUrl(file) : '';
  };

  function bgUrl(file) {
    return file ? `/assets/backgrounds/${encodeURIComponent(file)}` : '';
  }

  function activeBotId() {
    const m = location.hash.match(/bot=([^&]+)/);
    if (m) return decodeURIComponent(m[1]);
    const title = document.getElementById('title')?.textContent?.trim();
    if (title) {
      const hit = state.bots.find(b => b.name === title || b.id === title);
      if (hit) return hit.id;
    }
    return state.currentBot || '';
  }

  // Native Android app class (prevents double safe-area top padding) + Back-swipe handler
  if (window.HermesNative) document.documentElement.classList.add('m18-native-app');

  window.__hermesHandleBack = () => {
    const openDlgs = Array.from(document.querySelectorAll('dialog[open]'));
    if (openDlgs.length) {
      openDlgs[openDlgs.length - 1].close();
      return 'handled';
    }
    const chat = document.getElementById('chat');
    if (chat && !chat.hidden) {
      const backBtn = document.getElementById('back');
      if (backBtn) backBtn.click();
      return 'handled';
    }
    const activeTab = document.querySelector('#rail-tabs [data-tab].active, #rail-tabs [aria-selected="true"]');
    if (activeTab && activeTab.dataset.tab && activeTab.dataset.tab !== 'bots') {
      document.querySelector('#rail-tabs [data-tab="bots"]')?.click();
      return 'handled';
    }
    return 'home';
  };

  // ---- 1. Clean Single-Row Status Toolbar + Workspace Menu ----
  function renderStatusBar() {
    const ov = state.overview;
    if (!ov) return;
    const host = document.getElementById('tab-bots');
    if (!host) return;
    let bar = document.getElementById('m18-status-bar');
    if (!bar) {
      bar = document.createElement('div');
      bar.id = 'm18-status-bar';
      bar.className = 'm18-status-bar';
      host.prepend(bar);
    }
    const workingCount = (ov.working || []).length;
    const approvals = ov.pending_approvals || 0;
    const failed = ov.cron_failed_count || 0;
    const crons = ov.cron_total || 0;
    const mcLabel = ov.meshchief_installed === false
      ? 'Install MeshChief'
      : ov.meshchief_signed_in === false
        ? 'Sign in'
        : 'MeshChief';
    const mcOk = ov.meshchief_installed !== false && ov.meshchief_signed_in !== false;
    bar.innerHTML = `
      <div class="m18-status-top m18-compact-bar">
        <div class="m18-bar-left">
          <button type="button" class="m18-bar-btn ${workingCount ? 'is-active' : ''}" data-act="working">
            <span class="m18-dot ${workingCount ? 'pulse' : ''}"></span>
            <span>${workingCount ? `${workingCount} working` : 'Idle'}</span>
          </button>
          ${approvals ? `<button type="button" class="m18-bar-btn is-danger" data-act="approvals">${approvals} pending</button>` : ''}
          ${failed ? `<button type="button" class="m18-bar-btn is-danger" data-act="failed">${failed} failed</button>` : ''}
        </div>
        <div class="m18-bar-right">
          <button type="button" class="m18-mini-btn" data-act="timeline" title="Scheduled Crons (${crons})">⏱ ${crons}</button>
          <button type="button" class="m18-mini-btn" data-act="mcp" title="MCP Connectors">MCP</button>
          <button type="button" class="m18-mini-btn ${mcOk ? 'is-ok' : 'is-accent'}" data-act="get-mc" title="MeshChief Fleet">${mcOk ? 'MC ✓' : mcLabel}</button>
          <button type="button" class="m18-mini-btn" data-act="menu" title="Workspace &amp; Tools">⚙</button>
        </div>
      </div>
    `;
    bar.onclick = e => {
      const btn = e.target.closest('[data-act]');
      if (!btn) return;
      const act = btn.dataset.act;
      if (act === 'approvals') document.querySelector('#rail-tabs [data-tab="decisions"]')?.click();
      else if (act === 'mcp') window.HermesV2?.openMcpHub?.();
      else if (act === 'inbox') window.HermesV2?.openCronInbox?.();
      else if (act === 'timeline') openCronModal('');
      else if (act === 'failed') openCronModal('', { failedOnly: true });
      else if (act === 'get-mc') openMeshChiefSetupModal();
      else if (act === 'menu') openWorkspaceMenu();
      else if (act === 'working' && ov.working?.[0]) jumpToBot(ov.working[0].bot_id);
    };

    // Prominent Home banner when MeshChief is not installed or not signed in yet
    const showMcBanner = !ov.meshchief_installed || !ov.meshchief_signed_in;
    let mcBanner = document.getElementById('m18-mc-cta');
    if (showMcBanner) {
      if (!mcBanner) {
        mcBanner = document.createElement('div');
        mcBanner.id = 'm18-mc-cta';
        mcBanner.className = 'm18-apk-cta m18-mc-cta';
        bar.insertAdjacentElement('afterend', mcBanner);
      }
      mcBanner.innerHTML = `
        <div class="m18-apk-cta-copy">
          <strong>${!ov.meshchief_installed ? 'Connect MeshChief Browser' : 'Sign in to MeshChief'}</strong>
          <span>${!ov.meshchief_installed
            ? 'Give your bots a real browser with isolated profiles and human takeover'
            : 'Sign in once with your email to sync browsers, phone control, and bot logins'}</span>
        </div>
        <div class="m18-apk-cta-actions">
          <button type="button" class="small primary" data-mc-act="open">${!ov.meshchief_installed ? 'Set up' : 'Sign in'}</button>
        </div>
      `;
      mcBanner.onclick = e => {
        const b = e.target.closest('[data-mc-act]');
        if (b) openMeshChiefSetupModal();
      };
    } else if (mcBanner) {
      mcBanner.remove();
    }

    // Prominent Home banner for web users on hosts that can compile a Personal Phone App
    const showApkBanner = !window.HermesNative && ov.app_builder_ready && !localStorage.getItem('m18_hide_apk_cta');
    let apkBanner = document.getElementById('m18-apk-cta');
    if (showApkBanner) {
      if (!apkBanner) {
        apkBanner = document.createElement('div');
        apkBanner.id = 'm18-apk-cta';
        apkBanner.className = 'm18-apk-cta';
        (mcBanner || bar).insertAdjacentElement('afterend', apkBanner);
      }
      apkBanner.innerHTML = `
        <div class="m18-apk-cta-copy">
          <strong>Personal Phone App</strong>
          <span>${ov.has_built_apk ? 'Your signed Android APK is ready to install or customize' : 'Compile your own private signed Android APK right on this host (~5s)'}</span>
        </div>
        <div class="m18-apk-cta-actions">
          <button type="button" class="small primary" data-apk-act="open">${ov.has_built_apk ? 'Get APK' : 'Build App'}</button>
          <button type="button" class="small" data-apk-act="hide" aria-label="Dismiss">✕</button>
        </div>
      `;
      apkBanner.onclick = e => {
        const b = e.target.closest('[data-apk-act]');
        if (!b) return;
        if (b.dataset.apkAct === 'open') openAppBuilderModal();
        else if (b.dataset.apkAct === 'hide') {
          localStorage.setItem('m18_hide_apk_cta', '1');
          apkBanner.remove();
        }
      };
    } else if (apkBanner) {
      apkBanner.remove();
    }

    // Separate "DESKTOPS & VNCS" section below SPECIAL BOTS
    const oldConn = document.getElementById('m18-connect-accounts-row');
    if (oldConn) oldConn.remove();
    const studioSec = document.getElementById('home-studio');
    if (studioSec) {
      let deskSec = document.getElementById('m18-desktops-section');
      if (!deskSec) {
        deskSec = document.createElement('section');
        deskSec.id = 'm18-desktops-section';
        deskSec.className = 'm18-desktops-sec';
        studioSec.insertAdjacentElement('afterend', deskSec);
      }
      const mcReady = !!(ov.meshchief_installed && ov.meshchief_signed_in);
      deskSec.innerHTML = `
        <div class="section-bar">
          <h2 class="special-heading">🖥 Desktops &amp; VNCs</h2>
          <button type="button" class="small" id="m18-desk-connect-btn">Connect</button>
        </div>
        <div id="m18-desktops-list" class="m18-desk-list">
          <small class="m18-desk-loading">Loading desktops…</small>
        </div>
        <button type="button" class="small m18-sys-acct-btn" id="m18-sys-acct-btn">
          ${mcReady ? 'Have System Bot connect accounts' : 'Have System Bot connect MeshChief &amp; VNC'}
        </button>
      `;
      deskSec.querySelector('#m18-desk-connect-btn').onclick = () => openConnectAccountsModal();
      deskSec.querySelector('#m18-sys-acct-btn').onclick = () => askSystemBotConnectAccounts();
      loadSidebarDesktops(deskSec.querySelector('#m18-desktops-list'), ov);
    }
  }

  let _deskSidebarLoadedAt = 0;
  let _deskSidebarCache = null;
  let _activeDesktopUrl = '';

  function closeEmbeddedDesktop(restoreView = true) {
    const stage = document.getElementById('m18-desktop-stage');
    const iframe = document.getElementById('m18-desktop-frame');
    if (!stage || stage.hidden) return;
    stage.hidden = true;
    _activeDesktopUrl = '';
    if (iframe) iframe.src = 'about:blank';
    document.querySelectorAll('.m18-desk-item.is-active').forEach(el => el.classList.remove('is-active'));
    if (restoreView) {
      const chat = document.getElementById('chat');
      const welcome = document.getElementById('desktop-welcome');
      if (window.innerWidth <= 820) {
        document.body.classList.add('roster');
      } else if (chat && chat.dataset.wasVisible === '1') {
        chat.hidden = false;
      } else if (welcome) {
        welcome.hidden = false;
      }
    }
  }

  function openEmbeddedDesktop(d) {
    if (!d || !d.url) return;
    const stage = document.getElementById('m18-desktop-stage');
    const iframe = document.getElementById('m18-desktop-frame');
    const chat = document.getElementById('chat');
    const welcome = document.getElementById('desktop-welcome');
    if (!stage || !iframe) { window.open(d.url, '_blank', 'noopener'); return; }
    if (chat) {
      chat.dataset.wasVisible = chat.hidden ? '0' : '1';
      chat.hidden = true;
    }
    if (welcome) welcome.hidden = true;
    if (window.innerWidth <= 820) document.body.classList.remove('roster');
    stage.hidden = false;
    _activeDesktopUrl = d.url;
    document.getElementById('m18-dstage-title').textContent = d.name || 'Remote Desktop';
    document.getElementById('m18-dstage-sub').textContent = d.sub || '';
    const dot = document.getElementById('m18-dstage-dot');
    if (dot) dot.classList.toggle('is-on', !!d.online);
    const pop = document.getElementById('m18-dstage-popout');
    if (pop) pop.href = d.url;
    iframe.src = d.url;
    document.querySelectorAll('.m18-desk-item').forEach(el => {
      el.classList.toggle('is-active', el.dataset.deskUrl === d.url);
    });
    // Wire stage controls once
    if (!stage.dataset.wired) {
      stage.dataset.wired = '1';
      document.getElementById('m18-dstage-close').onclick = () => closeEmbeddedDesktop(true);
      document.getElementById('m18-dstage-back').onclick = () => closeEmbeddedDesktop(true);
      document.getElementById('m18-dstage-reload').onclick = () => {
        if (_activeDesktopUrl) iframe.src = _activeDesktopUrl;
      };
      document.getElementById('m18-dstage-fs').onclick = () => {
        if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
        else stage.requestFullscreen?.().catch(() => {});
      };
      // Automatically hide desktop stage whenever user selects any bot or rail tab
      document.addEventListener('click', ev => {
        if (stage.hidden) return;
        if (ev.target.closest('#projects .bot-row, #home-studio-bots .bot-row, #rail-tabs button')) {
          closeEmbeddedDesktop(false);
        }
      }, true);
    }
  }

  async function loadSidebarDesktops(box, ov) {
    if (!box) return;
    const now = Date.now();
    if (!_deskSidebarCache || now - _deskSidebarLoadedAt > 15000) {
      const items = [];
      try {
        const res = await fetch('/api/ext/remote-desktops/desktops', { credentials: 'same-origin' });
        if (res.ok) {
          const data = await res.json();
          for (const d of (data.desktops || [])) {
            items.push({
              name: d.name || 'Desktop',
              sub: d.subtitle || d.note || d.kind || 'VNC',
              online: !!d.online,
              url: d.primary_url || d.url || d.direct_url || '',
            });
          }
        }
      } catch {}
      _deskSidebarCache = items;
      _deskSidebarLoadedAt = now;
    }
    const list = _deskSidebarCache || [];
    if (!list.length) {
      box.innerHTML = `<div class="m18-desk-empty">No VNCs or remote desktops listed yet — tap <b>Connect</b> above.</div>`;
      return;
    }
    box.replaceChildren();
    for (const d of list.slice(0, 6)) {
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'm18-desk-item' + (_activeDesktopUrl && _activeDesktopUrl === d.url ? ' is-active' : '');
      row.dataset.deskUrl = d.url || '';
      row.innerHTML = `
        <span class="m18-desk-dot ${d.online ? 'is-on' : ''}"></span>
        <span class="m18-desk-info">
          <strong>${esc(d.name)}</strong>
          <small>${esc(d.sub)}</small>
        </span>
        <span class="m18-desk-st">${d.online ? 'View' : 'Offline'}</span>
      `;
      row.onclick = () => openEmbeddedDesktop(d);
      box.append(row);
    }
  }

  function askSystemBotConnectAccounts() {
    jumpToBot('system', 'Help me connect my PCs, VNC containers, and MeshChief browser accounts so my bots have remote access and can sign in smoothly. Please check what is already connected and guide me step-by-step for anything missing.');
  }

  function openConnectAccountsModal() {
    const ov = state.overview || {};
    const mcReady = !!(ov.meshchief_installed && ov.meshchief_signed_in);
    const dlg = getOrMakeDialog('m18-connect-accounts-dialog');
    dlg.innerHTML = `
      <header class="m18-dlg-head">
        <h2>Connect PCs, VNCs &amp; Accounts</h2>
        <button type="button" class="small dismiss">Close</button>
      </header>
      <div class="m18-conn-block">
        <strong>1. Let System Bot set it up</strong>
        <p class="m18-cron-meta">Easiest option — System Bot checks your server, pairs MeshChief PCs, and configures VNC containers for you.</p>
        <button type="button" class="primary small" id="m18-sys-connect-accts">Ask System Bot to connect PCs &amp; VNCs</button>
      </div>
      <div class="m18-conn-block">
        <strong>2. MeshChief Browser (${mcReady ? 'Connected ✓' : 'Not signed in'})</strong>
        <div class="m18-connect-actions">
          <button type="button" class="small" id="m18-open-mc-hub">${mcReady ? 'MeshChief Account' : 'Sign in to MeshChief'}</button>
          <button type="button" class="small" id="m18-open-active-br">Open Browser &amp; Tabs</button>
          <button type="button" class="small" id="m18-open-mcp-hub">MCP Connectors</button>
        </div>
      </div>
      <form class="m18-conn-block" id="m18-quick-vnc-form">
        <strong>3. Quick-add a VNC / Remote Desktop URL</strong>
        <div class="m18-quick-vnc-row">
          <input type="text" id="m18-qvnc-name" placeholder="Name (e.g. My PC)" required maxlength="60">
          <input type="url" id="m18-qvnc-url" placeholder="https://host:6080/vnc.html" required maxlength="1000">
          <button type="submit" class="small primary">Add</button>
        </div>
        <small id="m18-qvnc-msg" class="m18-cron-meta" hidden></small>
      </form>
    `;
    dlg.querySelector('.dismiss').onclick = () => dlg.close();
    dlg.querySelector('#m18-sys-connect-accts').onclick = () => { dlg.close(); askSystemBotConnectAccounts(); };
    dlg.querySelector('#m18-open-mc-hub').onclick = () => { dlg.close(); openMeshChiefSetupModal(); };
    dlg.querySelector('#m18-open-mcp-hub').onclick = () => { dlg.close(); window.HermesV2?.openMcpHub?.(); };
    dlg.querySelector('#m18-open-active-br').onclick = () => {
      dlg.close();
      const ob = document.querySelector('#open-browser');
      if (ob && !ob.hidden) ob.click();
    };
    const qForm = dlg.querySelector('#m18-quick-vnc-form');
    if (qForm) qForm.onsubmit = async (e) => {
      e.preventDefault();
      const msg = dlg.querySelector('#m18-qvnc-msg');
      const name = dlg.querySelector('#m18-qvnc-name').value.trim();
      const url = dlg.querySelector('#m18-qvnc-url').value.trim();
      try {
        const res = await fetch('/api/ext/remote-desktops/desktops', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name, url, kind: 'vnc_container' }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || data.ok === false) {
          msg.textContent = data.error || 'Could not add here — click "Ask System Bot" above to configure custom VNC hosts.';
          msg.hidden = false;
          return;
        }
        _deskSidebarLoadedAt = 0;
        _deskSidebarCache = null;
        const box = document.getElementById('m18-desktops-list');
        if (box) loadSidebarDesktops(box, state.overview || {});
        dlg.close();
      } catch {
        msg.textContent = 'Could not reach Remote Desktops extension — try Ask System Bot above.';
        msg.hidden = false;
      }
    };
    if (!dlg.open) dlg.showModal();
  }

  function openWorkspaceMenu() {
    const ov = state.overview || {};
    const dlg = getOrMakeDialog('m18-menu-dialog');
    dlg.innerHTML = `
      <header class="m18-dlg-head">
        <h2>Workspace &amp; App</h2>
        <button type="button" class="small dismiss">Close</button>
      </header>
      <div class="m18-menu-list">
        ${window.HermesNative
          ? `<button type="button" class="m18-menu-item" data-m="phone-settings"><span>Phone App Settings</span><small>Notifications &amp; biometric lock</small></button>`
          : `<button type="button" class="m18-menu-item" data-m="build-app"><span>Build Phone App</span><small>Compile signed Android APK on host</small></button>`}
        <button type="button" class="m18-menu-item" data-m="build-app-always"><span>Rebuild / Customize Phone APK</span><small>App name, custom icon &amp; pairing</small></button>
        <button type="button" class="m18-menu-item" data-m="get-mc"><span>MeshChief Browser</span><small>${ov.meshchief_signed_in ? 'Installed &amp; signed in' : 'Install or sign in'}</small></button>
        <button type="button" class="m18-menu-item" data-m="timeline"><span>All Schedules &amp; Crons</span><small>${ov.cron_total || 0} total${ov.cron_system_count ? ` · ${ov.cron_system_count} system` : ''}</small></button>
        <button type="button" class="m18-menu-item" data-m="palette"><span>Command Palette</span><small>Jump to bot or action (⌘K)</small></button>
        <button type="button" class="m18-menu-item" data-m="updates"><span>Hermes Mesh Version</span><small>v${esc(ov.version || '1.9.7')}</small></button>
      </div>
    `;
    dlg.querySelector('.dismiss').onclick = () => dlg.close();
    dlg.onclick = e => {
      const item = e.target.closest('[data-m]');
      if (!item) return;
      const m = item.dataset.m;
      dlg.close();
      if (m === 'phone-settings' && window.HermesNative) window.HermesNative.openSettings();
      else if (m === 'build-app' || m === 'build-app-always') openAppBuilderModal();
      else if (m === 'get-mc') openMeshChiefSetupModal();
      else if (m === 'timeline') openCronModal('');
      else if (m === 'palette') openCommandPalette();
      else if (m === 'updates') openUpdatesModal();
    };
    dlg.showModal();
  }

  window.HermesAppBuilder = { open: openAppBuilderModal };
  async function openAppBuilderModal() {
    const dlg = getOrMakeDialog('m18-app-builder-dialog');
    const st = await api('/api/mesh18/app-builder').catch(() => ({ ready: false, missing: ['unavailable'], template_files: [] }));
    const apk = st.apk;
    const rawDl = st.download_url || '/api/mesh18/app-builder/download';
    const absDl = new URL(rawDl, location.origin);
    const inNativeApk = !!window.HermesNative;
    const intentDl = `intent://${absDl.host}${absDl.pathname}${absDl.search}#Intent;scheme=${absDl.protocol.replace(/:$/, '')};action=android.intent.action.VIEW;category=android.intent.category.BROWSABLE;end`;
    dlg.innerHTML = `
      <header class="m18-dlg-head">
        <h2>Compile Your Personal Phone App</h2>
        <button type="button" class="small dismiss">Close</button>
      </header>
      <p class="m18-cron-meta">Compiles a clean, zero-dependency <b>Android APK</b> directly from open-source template code on your own server — signed with your host&#x27;s local key, pre-configured with your server URL, and including <b>always-on/battery-saver notification toggles, Home-Screen Widget, Quick Settings Tile, Share Sheet, Biometric Lock &amp; Offline Queue</b>.</p>
      <form id="m18-build-app-form" class="m18-form">
        <div class="m18-upload-row">
          <img id="m18-app-icon-preview" src="${esc(st.icon_url || '/icon-192.png')}" alt="" style="width:52px;height:52px;border-radius:50%;object-fit:cover;border:1px solid var(--line);flex-shrink:0;">
          <div style="display:flex;flex-wrap:wrap;gap:6px;align-items:center;">
            <label class="small m18-upload-btn">Change App Icon
              <input id="m18-app-icon-file" type="file" accept="image/png,image/jpeg,image/webp" class="m18-hidden">
            </label>
            ${st.has_custom_icon ? `<button type="button" class="small" id="m18-app-icon-reset">Reset Default</button>` : ''}
            <span id="m18-app-icon-status" class="m18-cron-meta">PNG, JPG, or WebP · full-bleed Adaptive Icon</span>
          </div>
        </div>
        <label class="m18-label">App Name
          <input name="app_name" maxlength="28" value="${esc(apk?.app_name || 'Hermes Mesh')}" placeholder="Hermes Mesh">
        </label>
        <label class="m18-check"><input type="checkbox" name="include_pair" checked><span>Bake in a one-time pairing link so the app opens signed in</span></label>
        <div class="m18-cron-actions">
          <button type="submit" class="small primary" id="m18-build-btn" ${st.ready ? '' : 'disabled'}>${apk ? 'Rebuild Signed APK' : 'Build &amp; Sign APK (~5s)'}</button>
          <button type="button" class="small" id="m18-audit-tpl-btn">Audit template with System Bot</button>
          ${apk ? (inNativeApk
            ? `<a id="m18-apk-download" class="m18-upload-btn" href="${esc(intentDl)}">Download APK (${Math.round((apk.size || 0) / 1024)} KB)</a>`
            : `<a id="m18-apk-download" class="m18-upload-btn" href="${esc(rawDl)}" download="HermesMesh-Personal.apk">Download APK (${Math.round((apk.size || 0) / 1024)} KB)</a>`) : ''}
        </div>
      </form>
      <p id="m18-build-status" class="m18-cron-meta">${!st.ready
        ? `Android build tools missing on this host (${esc((st.missing || []).join(', '))}). Ask System Bot to install OpenJDK + Android SDK build-tools, or use the PWA ("Add to Home Screen").`
        : apk
          ? `Last built v${esc(apk.version)} in ${(apk.build_ms / 1000).toFixed(1)}s · SHA-256: <code>${esc((apk.sha256 || '').slice(0, 16))}…</code>`
          : `Toolchain ready · ${(st.template_files || []).length} auditable source files (zero third-party JARs).`}</p>
      <p class="m18-cron-meta"><b>iPhone:</b> Use Safari → Share → <b>Add to Home Screen</b> for instant PWA access (or open <code>mobile-template/ios/HermesMeshApp.swift</code> in Xcode on a Mac).</p>
    `;
    dlg.querySelector('.dismiss').onclick = () => dlg.close();
    const dlBtn = dlg.querySelector('#m18-apk-download');
    if (dlBtn && inNativeApk && typeof window.HermesNative.openExternal === 'function') {
      dlBtn.onclick = e => {
        e.preventDefault();
        window.HermesNative.openExternal(absDl.toString());
      };
    }
    const iconFile = dlg.querySelector('#m18-app-icon-file');
    const iconStatus = dlg.querySelector('#m18-app-icon-status');
    if (iconFile) {
      iconFile.onchange = async () => {
        const f = iconFile.files?.[0];
        if (!f) return;
        if (iconStatus) iconStatus.textContent = 'Uploading icon…';
        try {
          const fd = new FormData();
          fd.append('file', f);
          const res = await fetch('/api/mesh18/app-builder/icon', { method: 'POST', body: fd, credentials: 'same-origin' });
          const j = await res.json();
          if (!res.ok || !j.ok) throw new Error(j.error || `HTTP ${res.status}`);
          openAppBuilderModal();
        } catch (err) {
          if (iconStatus) iconStatus.textContent = `Upload failed: ${err.message}`;
        }
      };
    }
    const iconReset = dlg.querySelector('#m18-app-icon-reset');
    if (iconReset) {
      iconReset.onclick = async () => {
        await fetch('/api/mesh18/app-builder/icon', { method: 'DELETE', credentials: 'same-origin' });
        openAppBuilderModal();
      };
    }
    const auditBtn = dlg.querySelector('#m18-audit-tpl-btn');
    if (auditBtn) {
      auditBtn.onclick = () => {
        dlg.close();
        jumpToBot('system');
        setTimeout(() => sendQuickPrompt(`Please audit every source file in ${st.template_dir || 'mobile-template/android'} for safety: list all Android permissions, network endpoints, third-party dependencies, and tell me if it is safe to compile and install on my phone.`), 450);
      };
    }
    const form = dlg.querySelector('#m18-build-app-form');
    if (form) {
      form.onsubmit = async e => {
        e.preventDefault();
        const btn = dlg.querySelector('#m18-build-btn');
        const out = dlg.querySelector('#m18-build-status');
        const fd = new FormData(form);
        if (btn) { btn.disabled = true; btn.textContent = 'Compiling & signing…'; }
        if (out) out.textContent = 'Compiling Java sources, dexing, aligning & signing with your local keystore…';
        try {
          await api('/api/mesh18/app-builder/build', 'POST', {
            app_name: String(fd.get('app_name') || 'Hermes Mesh').trim(),
            include_pair: !!fd.get('include_pair'),
          });
          openAppBuilderModal();
        } catch (err) {
          if (btn) { btn.disabled = false; btn.textContent = 'Build & Sign APK (~5s)'; }
          if (out) out.textContent = `Build failed: ${err.message}`;
        }
      };
    }
    if (!dlg.open) dlg.showModal();
  }

  function openMeshChiefSetupModal() {
    const dlg = getOrMakeDialog('m18-mc-setup-dialog');
    const ov = state.overview || {};
    const url = ov.meshchief_download_url || 'https://meshchief.com/download/';
    const cmd = ov.meshchief_install_cmd || 'hermes mcp add meshchief --command ~/.local/share/meshchief/bin/meshchief --args --mcp';
    const installed = !!ov.meshchief_installed;
    const signedIn = !!ov.meshchief_signed_in;
    const heading = !installed
      ? 'Install MeshChief on Server'
      : !signedIn
        ? 'Sign in to MeshChief'
        : 'MeshChief Connected ✓';
    dlg.innerHTML = `
      <header class="m18-dlg-head">
        <h2>${esc(heading)}</h2>
        <button type="button" class="small dismiss">Close</button>
      </header>
      ${!installed ? `
        <p class="m18-cron-meta">Choose how you want to install MeshChief Desktop on this host server (no account required to browse locally; each project bot gets its own isolated browser profile <code>Bot: &lt;name&gt;</code>):</p>
        <div class="m18-cron-actions">
          <button type="button" class="small primary" id="m18-sys-install-mc">Ask System Bot to install on server</button>
          <button type="button" class="small" id="m18-copy-mc-cmd">Copy server command</button>
          <a class="m18-pill" href="${esc(url)}" target="_blank" rel="noopener">Download for PC / Phone</a>
        </div>
        <pre class="m18-cron-card"><code>${esc(cmd)}</code></pre>
      ` : !signedIn ? `
        <p class="m18-cron-meta"><b>MeshChief is installed on this host.</b> Local browsing works with no account. To pair your phone or control other signed-in computers:</p>
        <ol class="m18-cron-meta">
          <li>Open MeshChief on this host (or your desktop) → <b>Settings → MeshChief account</b> and sign in with your email (6-digit code).</li>
          <li>Optional: in <b>Settings → Agents &amp; MCP</b>, enable <b>Allow my signed-in devices &amp; servers</b> so your bots can drive tabs across your signed-in computers with per-profile approvals.</li>
          <li>Each Hermes Mesh bot uses its own isolated profile (<code>Bot: &lt;name&gt;</code>) so logins stay separate.</li>
        </ol>
        <div class="m18-cron-actions">
          <button type="button" class="small primary" id="m18-sys-signin-mc">Ask System Bot to check status</button>
          <a class="m18-pill" href="https://meshchief.com/hermes/" target="_blank" rel="noopener">Setup guide</a>
        </div>
      ` : `
        <p class="m18-cron-meta">Manage paired computers, opt-in encrypted cookie failover sync, and default bot browser rights.</p>
        <div id="m18-fleet-box" class="m18-fleet-modal-body">
          <div class="m18-fl-sec-lbl">Paired computers</div>
          <div id="m18-fl-hosts" class="m18-fl-hosts"><small class="note">Loading paired computers…</small></div>
          <label class="m18-fl-toggle-row">
            <div class="m18-fl-toggle-copy">
              <strong>Encrypted cookie failover sync <span class="m18-pro-tag">Pro</span></strong>
              <small>Opt-in: backs up &amp; injects profile session cookies when failing over to a backup PC.</small>
            </div>
            <input type="checkbox" id="m18-fl-cookies" class="m18-switch">
          </label>
          <div class="m18-fl-sec-lbl">Global bot defaults</div>
          <div class="m18-fl-grid-2">
            <label><span>Primary computer</span><select id="m18-fl-primary"></select></label>
            <label><span>Backup computer</span><select id="m18-fl-backup"></select></label>
            <label><span>Browser mode</span><select id="m18-fl-bmode"><option value="interactive">Interactive (Live)</option><option value="headless">Headless (Fast scrape)</option></select></label>
            <label><span>Action approvals</span><select id="m18-fl-approval"><option value="auto_publish">Auto-publish</option><option value="ask">Ask before posting</option><option value="autonomous">Autonomous</option></select></label>
          </div>
          <div class="m18-fl-foot">
            <small id="m18-fl-status" class="note" role="status"></small>
            <div class="m18-fl-links">
              <a href="https://meshchief.com/hermes/" target="_blank" rel="noopener">Setup guide ↗</a>
              <a href="${esc(url)}" target="_blank" rel="noopener">Downloads ↗</a>
            </div>
          </div>
        </div>
      `}
    `;
    dlg.querySelector('.dismiss').onclick = () => dlg.close();
    if (installed && signedIn) {
      fetch('/api/meshchief/fleet', { cache: 'no-store' }).then(r => r.json()).then(data => {
        const fl = data.fleet || {}, hosts = data.hosts || [];
        const hBox = dlg.querySelector('#m18-fl-hosts'), st = dlg.querySelector('#m18-fl-status');
        const pSel = dlg.querySelector('#m18-fl-primary'), bSel = dlg.querySelector('#m18-fl-backup');
        const bmSel = dlg.querySelector('#m18-fl-bmode'), apSel = dlg.querySelector('#m18-fl-approval');
        const ck = dlg.querySelector('#m18-fl-cookies');
        const allowed = fl.allowed_hosts || {};
        const save = async patch => {
          if (st) st.textContent = 'Saving…';
          try {
            const r = await fetch('/api/meshchief/fleet', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch) });
            if (!r.ok) throw new Error(await r.text());
            const res = await r.json();
            if (st) st.textContent = 'Saved ✓' + (res.sync_notes?.length ? ' · ' + res.sync_notes.join(', ') : '');
          } catch (e) { if (st) st.textContent = 'Save failed: ' + (e.message || 'error'); }
        };
        if (hBox) {
          hBox.innerHTML = hosts.length ? '' : '<small class="note">No paired MeshChief computers detected yet.</small>';
          hosts.forEach(h => {
            const key = h.isLocal ? 'local' : (h.name || h.id);
            const row = document.createElement('label');
            row.className = 'm18-fl-host-row';
            const left = document.createElement('div');
            left.className = 'm18-fl-host-left';
            const dot = document.createElement('span'); dot.className = 'm18-desk-dot' + (h.online ? ' is-on' : '');
            const copy = document.createElement('div');
            const nm = document.createElement('strong'); nm.textContent = h.name + (h.isLocal ? ' (this server)' : '');
            const bg = document.createElement('small'); bg.textContent = h.online ? 'Online · Allowed' : 'Offline';
            copy.append(nm, bg);
            left.append(dot, copy);
            const cb = document.createElement('input');
            cb.type = 'checkbox'; cb.className = 'm18-switch'; cb.checked = allowed[key] !== false;
            cb.onchange = () => { allowed[key] = cb.checked; bg.textContent = (h.online ? 'Online' : 'Offline') + (cb.checked ? ' · Allowed' : ' · Blocked'); save({ allowed_hosts: allowed }); };
            row.append(left, cb);
            hBox.append(row);
          });
        }
        const fill = (sel, incNone, val) => {
          if (!sel) return;
          sel.innerHTML = '';
          if (incNone) sel.append(new Option('None (no failover)', ''));
          hosts.forEach(h => sel.append(new Option(h.name + (h.isLocal ? ' (server)' : '') + (h.online ? '' : ' · offline'), h.isLocal ? '' : (h.name || h.id))));
          sel.value = val || '';
        };
        fill(pSel, false, fl.default_primary_host);
        fill(bSel, true, fl.default_backup_host);
        if (bmSel) bmSel.value = fl.default_browser_mode || 'interactive';
        if (apSel) apSel.value = fl.default_approval_mode || 'auto_publish';
        if (ck) { ck.checked = !!fl.allow_cookie_sync; ck.onchange = () => save({ allow_cookie_sync: ck.checked }); }
        const onChg = () => save({
          default_primary_host: pSel?.value || '',
          default_backup_host: bSel?.value || '',
          default_browser_mode: bmSel?.value || 'interactive',
          default_approval_mode: apSel?.value || 'auto_publish',
        });
        if (pSel) pSel.onchange = onChg;
        if (bSel) bSel.onchange = onChg;
        if (bmSel) bmSel.onchange = onChg;
        if (apSel) apSel.onchange = onChg;
      }).catch(() => {});
    }
    const openBr = dlg.querySelector('#m18-open-active-browser');
    if (openBr) openBr.onclick = () => {
      dlg.close();
      const ob = document.querySelector('#open-browser');
      if (ob && !ob.hidden) ob.click();
    };
    const sysInst = dlg.querySelector('#m18-sys-install-mc');
    if (sysInst) {
      sysInst.onclick = () => {
        dlg.close();
        jumpToBot('system');
        setTimeout(() => sendQuickPrompt(`Please install MeshChief Desktop on this host server and wire it into Hermes MCP using this command:\n\n${cmd}\n\nThen verify it is executable and registered. Full agent setup guide: https://meshchief.com/hermes/#agent-setup`), 500);
      };
    }
    const sysSign = dlg.querySelector('#m18-sys-signin-mc');
    if (sysSign) {
      sysSign.onclick = () => {
        dlg.close();
        jumpToBot('system');
        setTimeout(() => sendQuickPrompt('Check local MeshChief Desktop status, verify MCP connection, and tell me how to sign in or link my phone/other computers.'), 500);
      };
    }
    const copyBtn = dlg.querySelector('#m18-copy-mc-cmd');
    if (copyBtn) {
      copyBtn.onclick = async () => {
        try { await navigator.clipboard.writeText(cmd); copyBtn.textContent = 'Copied ✓'; } catch { copyBtn.textContent = 'Select & copy below'; }
      };
    }
    dlg.showModal();
  }

  function jumpToBot(botId, prefillPrompt = '') {
    const sel = '#home-studio-bots .bot-row, #home-studio-bots button, #studio-bots .bot-row, #studio-bots button, #projects .bot-row, #projects button';
    const b = state.bots.find(x => x.id === botId);
    const applyPrompt = () => {
      if (!prefillPrompt) return;
      setTimeout(() => {
        const msg = document.getElementById('message');
        if (msg) {
          msg.value = prefillPrompt;
          msg.dispatchEvent(new Event('input', { bubbles: true }));
          msg.focus();
        }
      }, 220);
    };
    const tryClick = (id, botObj) => {
      for (const el of document.querySelectorAll(sel)) {
        const txt = el.textContent || '';
        if (el.dataset?.bot === id) { el.click(); applyPrompt(); return true; }
        if (id === 'system' && /System Bot/i.test(txt)) { el.click(); applyPrompt(); return true; }
        if (id === 'plugin' && /Plugin Bot/i.test(txt)) { el.click(); applyPrompt(); return true; }
        if (botObj && txt.includes(botObj.name)) { el.click(); applyPrompt(); return true; }
      }
      return false;
    };
    if (tryClick(botId, b)) return true;
    // Bot may be hidden behind the "All bots" filter — expand it and retry, else fall back to System Bot.
    const allBtn = Array.from(document.querySelectorAll('#tab-bots button')).find(btn => /All bots/i.test(btn.textContent || ''));
    if (allBtn) {
      allBtn.click();
      if (tryClick(botId, b)) return true;
    }
    if (botId !== 'system') return tryClick('system', null);
    return false;
  }

  // ---- 2. Decorate Bot Cards & Chat Header with Avatars + Cron Badges ----
  function decorateRoster() {
    const ov = state.overview;
    if (!ov?.prefs) return;
    for (const row of document.querySelectorAll('#projects .bot-row, #projects button')) {
      const nameEl = row.querySelector('strong, .bot-name, h3');
      const label = (nameEl?.textContent || row.textContent || '').trim();
      const bot = state.bots.find(b => b.id === row.dataset?.bot || (label && label.startsWith(b.name)));
      if (!bot) continue;
      const prefs = ov.prefs[bot.id];
      const av = row.querySelector('.avatar');
      const avFile = prefs?.avatar || (bot.id ? `gen-${bot.id}.svg` : '');
      if (av && avFile) {
        av.classList.add('m18-has-img');
        if (!av.querySelector('img.m18-avatar-img') || av.dataset.m18Av !== avFile) {
          av.dataset.m18Av = avFile;
          av.innerHTML = `<img class="m18-avatar-img" src="${avatarUrl(avFile)}" alt="">`;
        }
      }
      const cCount = ov.counts_by_bot?.[bot.id] || 0;
      let badge = row.querySelector('.m18-cron-badge');
      if (cCount > 0 && nameEl) {
        if (!badge) {
          badge = document.createElement('span');
          badge.className = 'm18-cron-badge';
          nameEl.appendChild(badge);
        }
        const want = `⏱ ${cCount}`;
        if (badge.textContent !== want) badge.textContent = want;
      } else if (badge) {
        badge.remove();
      }
    }
  }

  // ---- 3. Thread Header Buttons (Crons + Appearance) + Thread Strip + Quick Chips ----
  function ensureChatChrome() {
    const bar = document.querySelector('#chat .chat-bar');
    if (bar && !document.getElementById('m18-crons-btn')) {
      const cronsBtn = document.createElement('button');
      cronsBtn.id = 'm18-crons-btn';
      cronsBtn.type = 'button';
      cronsBtn.className = 'small';
      cronsBtn.textContent = '⏱ Crons';
      cronsBtn.onclick = () => openCronModal(state.currentBot);

      const lookBtn = document.createElement('button');
      lookBtn.id = 'm18-look-btn';
      lookBtn.type = 'button';
      lookBtn.className = 'glyph';
      lookBtn.title = 'Bot appearance, chips & controls';
      lookBtn.textContent = '🎨';
      lookBtn.onclick = () => openAppearanceModal(state.currentBot);

      const boardBtn = document.getElementById('board');
      if (boardBtn) {
        bar.insertBefore(cronsBtn, boardBtn);
        bar.insertBefore(lookBtn, boardBtn);
      } else {
        bar.append(cronsBtn, lookBtn);
      }
    }

    const thread = document.getElementById('thread');
    if (thread && !document.getElementById('m18-thread-strip')) {
      const failBanner = document.createElement('div');
      failBanner.id = 'm18-fail-banner';
      failBanner.className = 'm18-fail-banner m18-hidden';
      thread.parentNode.insertBefore(failBanner, thread);

      const strip = document.createElement('div');
      strip.id = 'm18-thread-strip';
      strip.className = 'm18-thread-strip is-collapsed';
      strip.innerHTML = `
        <input id="m18-thread-search" type="search" placeholder="Filter thread…">
        <button type="button" class="m18-pill active" data-f="all">All</button>
        <button type="button" class="m18-pill" data-f="errors">Errors</button>
        <button type="button" class="m18-pill" data-f="crons">Crons</button>
        <span id="m18-git-chip" class="m18-git-chip m18-hidden"></span>
        <button type="button" id="m18-export-btn" class="m18-pill" title="Export thread Markdown">Export</button>
      `;
      thread.parentNode.insertBefore(strip, thread);
      const syncFilterToggle = () => {
        const btn = document.getElementById('m18-filter-toggle');
        if (!btn) return;
        const active = !!(state.threadQuery || (state.threadFilter && state.threadFilter !== 'all'));
        btn.classList.toggle('is-active', active);
        btn.classList.toggle('is-open', !strip.classList.contains('is-collapsed'));
      };
      const mountFilterBtn = () => {
        const ts = document.getElementById('thread-strip');
        if (!ts || document.getElementById('m18-filter-toggle')) return;
        const btn = document.createElement('button');
        btn.id = 'm18-filter-toggle';
        btn.type = 'button';
        btn.className = 'm18-filter-toggle';
        btn.innerHTML = '🔍 <span>Filter</span>';
        btn.title = 'Filter or export this thread';
        btn.onclick = () => {
          strip.classList.toggle('is-collapsed');
          syncFilterToggle();
          if (!strip.classList.contains('is-collapsed')) {
            strip.querySelector('#m18-thread-search')?.focus();
          }
        };
        ts.appendChild(btn);
        syncFilterToggle();
      };
      mountFilterBtn();
      const tsEl = document.getElementById('thread-strip');
      if (tsEl) new MutationObserver(() => mountFilterBtn()).observe(tsEl, { childList: true });
      strip.querySelector('#m18-thread-search').oninput = e => {
        state.threadQuery = e.target.value.trim().toLowerCase();
        applyThreadFilter();
        syncFilterToggle();
      };
      strip.onclick = e => {
        const f = e.target.closest('[data-f]');
        if (f) {
          state.threadFilter = f.dataset.f;
          strip.querySelectorAll('[data-f]').forEach(b => b.classList.toggle('active', b === f));
          applyThreadFilter();
          syncFilterToggle();
        }
        if (e.target.id === 'm18-export-btn' && state.currentBot) {
          window.open(`/api/mesh18/bots/${encodeURIComponent(state.currentBot)}/export`, '_blank');
        }
      };
    }

    const toolsHost = document.getElementById('ext-chat-tools');
    if (toolsHost && !document.getElementById('m18-chips')) {
      const chips = document.createElement('div');
      chips.id = 'm18-chips';
      chips.className = 'm18-chips';
      toolsHost.parentNode.insertBefore(chips, toolsHost);
    }

    // Add extra buttons to Chat Tools dialog
    const sheet = document.querySelector('#chat-tools-dialog .tools-sheet');
    if (sheet && !document.getElementById('m18-tool-crons')) {
      const mk = (id, icon, label, fn) => {
        const b = document.createElement('button');
        b.id = id; b.type = 'button';
        b.innerHTML = `<span class="tool-ico" aria-hidden="true">${icon}</span><span class="tool-label">${label}</span>`;
        b.onclick = () => { document.getElementById('chat-tools-dialog')?.close(); fn(); };
        sheet.appendChild(b);
      };
      mk('m18-tool-crons', '⏱', 'Project Crons & Schedule', () => openCronModal(state.currentBot));
      mk('m18-tool-look', '🎨', 'Bot Avatar, Background & Controls', () => openAppearanceModal(state.currentBot));
      mk('m18-tool-export', '⬇', 'Export Thread (Markdown)', () => {
        if (state.currentBot) window.open(`/api/mesh18/bots/${encodeURIComponent(state.currentBot)}/export`, '_blank');
      });
      mk('m18-tool-cmd', '⌘', 'Command Palette (Ctrl+K)', () => openCommandPalette());
    }

    // Add Bot Templates strip into New Project Bot dialog
    const newForm = document.getElementById('new-form');
    if (newForm && !document.getElementById('m18-tpl-row') && state.assets?.templates) {
      const wrap = document.createElement('div');
      wrap.id = 'm18-tpl-row';
      wrap.className = 'm18-tpl-row';
      for (const t of state.assets.templates) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'm18-pill';
        b.textContent = t.label;
        b.onclick = () => {
          const nm = document.getElementById('name');
          const rl = document.getElementById('new-role');
          if (nm && !nm.value) nm.value = t.label;
          if (rl) rl.value = t.role;
          sessionStorage.setItem('m18_pending_tpl', JSON.stringify(t));
        };
        wrap.appendChild(b);
      }
      newForm.querySelector('h2')?.after(wrap);
    }
  }

  function applyThreadFilter() {
    const thread = document.getElementById('thread');
    if (!thread) return;
    const q = state.threadQuery;
    const f = state.threadFilter;
    for (const item of thread.children) {
      const txt = (item.textContent || '').toLowerCase();
      let show = true;
      if (q && !txt.includes(q)) show = false;
      if (show && f === 'errors' && !/(error|fail|blocked|denied|timeout)/.test(txt)) show = false;
      if (show && f === 'crons' && !/(routine|cron|schedule)/.test(txt)) show = false;
      item.classList.toggle('m18-hidden', !show);
    }
  }

  async function syncActiveBot(botId) {
    if (!botId) return;
    state.currentBot = botId;
    ensureChatChrome();
    try {
      const [prefsRes, cronRes, gitRes] = await Promise.all([
        api(`/api/mesh18/bots/${encodeURIComponent(botId)}/prefs`),
        api(`/api/mesh18/crons?bot=${encodeURIComponent(botId)}`),
        api(`/api/mesh18/bots/${encodeURIComponent(botId)}/git`).catch(() => ({ has_git: false })),
      ]);
      state.currentPrefs = prefsRes.prefs;
      state.currentPins = new Set(prefsRes.pins || []);

      // Update chat header avatar
      const chatAv = document.querySelector('#chat .chat-bar .avatar, #chat-avatar');
      if (chatAv && prefsRes.prefs?.avatar) {
        chatAv.classList.add('m18-has-img');
        chatAv.innerHTML = `<img class="m18-avatar-img" src="${avatarUrl(prefsRes.prefs.avatar)}" alt="">`;
      }

      // Apply subtle thread background via CSP-safe CSS classes (no inline style)
      const thread = document.getElementById('thread');
      const bg = prefsRes.prefs?.background || localStorage.getItem('m18_global_bg') || '';
      if (thread) {
        thread.classList.remove('m18-bg-active', 'm18-bg-obsidian-mesh', 'm18-bg-midnight-aurora', 'm18-bg-carbon-topo', 'm18-bg-daylight-silk');
        const bgClass = bg ? 'm18-bg-' + bg.replace(/^bg-/, '').replace(/\.(jpg|png|svg|webp)$/i, '') : '';
        if (bgClass) {
          thread.classList.add('m18-bg-active', bgClass);
        }
      }

      // Update Crons button badge (compact on narrow phones so bot name stays readable)
      const cBtn = document.getElementById('m18-crons-btn');
      if (cBtn) {
        const n = (cronRes.jobs || []).length;
        cBtn.innerHTML = n ? `⏱<span class="m18-crons-label"> Crons</span> <span class="m18-crons-num">${n}</span>` : `⏱<span class="m18-crons-label"> Crons</span>`;
      }

      // Floating dismissible cron failure banner for this bot
      const failBanner = document.getElementById('m18-fail-banner');
      const botFailed = (cronRes.jobs || []).filter(j => ['error', 'failed', 'timeout'].includes((j.last_status || '').toLowerCase()));
      const dismissedKey = 'm18_dismiss_fail_' + botId;
      if (failBanner) {
        if (botFailed.length && !sessionStorage.getItem(dismissedKey)) {
          const first = botFailed[0];
          failBanner.classList.remove('m18-hidden');
          failBanner.innerHTML = `
            <span>⚠ Cron <strong>${esc(first.name)}</strong> failed${botFailed.length > 1 ? ` (+${botFailed.length - 1} more)` : ''}</span>
            <span>
              <button type="button" class="small" data-retry="${esc(first.id)}">Retry</button>
              <button type="button" class="small" data-ask="${esc(first.name)}" data-ask-id="${esc(first.id)}">Ask bot to fix</button>
              <button type="button" class="small" data-clear-err="${esc(first.id)}">Clear error</button>
              <button type="button" class="small" data-close-fail="1" aria-label="Dismiss">×</button>
            </span>
          `;
          failBanner.onclick = async e => {
            const r = e.target.closest('[data-retry]');
            const a = e.target.closest('[data-ask]');
            const cl = e.target.closest('[data-clear-err]');
            const x = e.target.closest('[data-close-fail]');
            if (x) {
              sessionStorage.setItem(dismissedKey, '1');
              failBanner.classList.add('m18-hidden');
            } else if (cl) {
              await api('/api/mesh18/crons', 'POST', { action: 'clear_error', job_id: cl.dataset.clearErr });
              failBanner.classList.add('m18-hidden');
              await refreshOverview();
            } else if (r) {
              await api('/api/mesh18/crons', 'POST', { action: 'run_now', job_id: r.dataset.retry });
              r.textContent = 'Triggered ✓';
            } else if (a) {
              const cid = a.dataset.askId ? ` [ref:cron:${a.dataset.askId}]` : '';
              sendQuickPrompt(`The scheduled cron "${a.dataset.ask}" failed. Please inspect its latest output, diagnose why, and fix it.${cid}`);
            }
          };
        } else {
          failBanner.classList.add('m18-hidden');
        }
      }

      // Git status chip
      const gitChip = document.getElementById('m18-git-chip');
      if (gitChip) {
        if (gitRes?.has_git) {
          gitChip.classList.remove('m18-hidden');
          gitChip.textContent = `⎇ ${gitRes.branch}${gitRes.dirty ? ` · ${gitRes.dirty} dirty` : ' · clean'}`;
          gitChip.title = gitRes.last_commit || '';
        } else {
          gitChip.classList.add('m18-hidden');
        }
      }

      // Quick-action prompt chips
      const chipsHost = document.getElementById('m18-chips');
      if (chipsHost) {
        const list = prefsRes.prefs?.quick_chips || [];
        chipsHost.innerHTML = list.map(c => `<button type="button" class="m18-chip">${esc(c)}</button>`).join('');
        chipsHost.onclick = e => {
          const btn = e.target.closest('.m18-chip');
          if (btn) sendQuickPrompt(btn.textContent);
        };
      }
    } catch (_) {}
  }

  function sendQuickPrompt(text) {
    const input = document.getElementById('message');
    const form = document.getElementById('compose');
    if (!input || !form) return;
    form.classList.remove('chips-open');
    const tBtn = document.getElementById('toggle-chips-btn');
    if (tBtn) { tBtn.classList.remove('is-active'); tBtn.setAttribute('aria-expanded', 'false'); }
    input.value = text;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    form.requestSubmit ? form.requestSubmit() : document.getElementById('send')?.click();
  }

  // ---- 4. Per-Project Cron Drawer + System Bucket Modal ----
  function getOrMakeDialog(id) {
    let d = document.getElementById(id);
    if (!d) {
      d = document.createElement('dialog');
      d.id = id;
      d.className = 'm18-dialog';
      document.body.appendChild(d);
    }
    return d;
  }

  async function openCronModal(botId, opts = {}) {
    const dlg = getOrMakeDialog('m18-cron-dialog');
    const filter = botId || '';
    const failedOnly = !!opts.failedOnly;
    const data = await api(`/api/mesh18/crons${filter ? `?bot=${encodeURIComponent(filter)}` : ''}`);
    const botObj = state.bots.find(b => b.id === filter);
    const allJobs = data.jobs || [];
    const failedJobs = allJobs.filter(j => ['error', 'failed', 'timeout'].includes((j.last_status || '').toLowerCase()));
    const shownJobs = failedOnly ? failedJobs : allJobs;
    const title = failedOnly
      ? `Failed Crons (${failedJobs.length})`
      : filter
        ? `${botObj?.name || (filter === 'system' ? 'System' : filter)} · Schedules & Crons`
        : 'All Schedules & Crons (Projects + System)';
    const botOptions = state.bots.map(b => `<option value="${esc(b.id)}">${esc(b.name)}</option>`).join('');

    const cards = shownJobs.length
      ? shownJobs.map(j => {
        const isFail = ['error', 'failed', 'timeout'].includes((j.last_status || '').toLowerCase());
        return `
        <div class="m18-cron-card" data-jid="${esc(j.id)}" data-jname="${esc(j.name)}" data-jbot="${esc(j.bot_id)}">
          <div class="m18-cron-top">
            <strong>${esc(j.name)}</strong>
            <span class="m18-pill ${isFail ? 'danger' : (j.enabled ? 'active' : '')}">${isFail ? 'Failed' : (j.enabled ? 'Active' : 'Paused')} · ${esc(j.bot_name)}</span>
          </div>
          <div class="m18-cron-meta">
            <code>${esc(j.schedule || 'unscheduled')}</code>
            ${j.last_status ? ` · Last: <b>${esc(j.last_status)}</b>` : ''}
            ${j.preview ? `<br>${esc(j.preview)}` : ''}
          </div>
          <div class="m18-cron-actions">
            <button type="button" class="small primary" data-cact="run">Run now</button>
            ${isFail ? `<button type="button" class="small" data-cact="fix">Ask bot to fix</button>` : ''}
            ${isFail ? `<button type="button" class="small" data-cact="clear_error">Clear error</button>` : ''}
            <button type="button" class="small" data-cact="toggle" data-en="${j.enabled ? '0' : '1'}">${j.enabled ? 'Pause' : 'Resume'}</button>
            <select class="small" data-cact="move" aria-label="Assign to bot">
              ${state.bots.map(b => `<option value="${esc(b.id)}" ${b.id === j.bot_id ? 'selected' : ''}>${esc(b.name)}</option>`).join('')}
            </select>
            <button type="button" class="small danger" data-cact="del">Delete</button>
          </div>
        </div>
      `;
      }).join('')
      : `<p class="note">${failedOnly ? 'No failed crons right now — all schedules look healthy!' : 'No cron jobs assigned here yet. Create one below, or switch to <b>All Crons</b> / <b>System</b> to assign existing jobs.'}</p>`;

    dlg.innerHTML = `
      <header class="m18-dlg-head">
        <h2>${esc(title)}</h2>
        <div class="m18-dlg-head-acts">
          ${(filter || failedOnly) ? `<button type="button" class="small" id="m18-show-all-crons">All (${data.total})</button>` : ''}
          ${!failedOnly && (data.failed_count || failedJobs.length) ? `<button type="button" class="small danger" id="m18-show-failed-crons">Failed (${data.failed_count || failedJobs.length})</button>` : ''}
          <button type="button" class="small" id="m18-show-sys-crons">System (${data.system_count})</button>
          <button type="button" class="small dismiss">Close</button>
        </div>
      </header>
      <div class="m18-scroll-list">${cards}</div>
      <details class="m18-details">
        <summary>+ New Scheduled Cron</summary>
        <form id="m18-new-cron-form" class="m18-form">
          <input name="name" required placeholder="Job name (e.g. Morning health check)">
          <div class="m18-preset-row">
            <button type="button" class="m18-pill" data-pre="*/15 * * * *">Every 15m</button>
            <button type="button" class="m18-pill" data-pre="0 * * * *">Hourly</button>
            <button type="button" class="m18-pill" data-pre="0 9 * * *">Daily 9am</button>
            <button type="button" class="m18-pill" data-pre="0 9 * * 1">Weekly Mon 9am</button>
          </div>
          <input name="schedule" required placeholder="Cron expression (e.g. 0 9 * * *)">
          <textarea name="prompt" rows="3" required placeholder="What should the bot do when this runs?"></textarea>
          <label class="m18-label">Project / Bot
            <select name="bot_id">${botOptions}</select>
          </label>
          <label class="m18-label"><input type="checkbox" name="deliver_chat" checked> Post summary into bot thread</label>
          <button type="submit" class="primary small">Create Schedule</button>
        </form>
      </details>
    `;
    const sel = dlg.querySelector('select[name="bot_id"]');
    if (sel && filter) sel.value = filter;
    dlg.querySelector('.dismiss').onclick = () => dlg.close();
    const allBtn = dlg.querySelector('#m18-show-all-crons');
    if (allBtn) allBtn.onclick = () => openCronModal('');
    const failBtn = dlg.querySelector('#m18-show-failed-crons');
    if (failBtn) failBtn.onclick = () => openCronModal('', { failedOnly: true });
    dlg.querySelector('#m18-show-sys-crons').onclick = () => openCronModal('system');

    dlg.onclick = async e => {
      const pre = e.target.closest('[data-pre]');
      if (pre) { dlg.querySelector('input[name="schedule"]').value = pre.dataset.pre; return; }
      const actBtn = e.target.closest('button[data-cact]');
      if (!actBtn) return;
      const card = actBtn.closest('.m18-cron-card');
      const jid = card.dataset.jid;
      const act = actBtn.dataset.cact;
      if (act === 'run') {
        await api('/api/mesh18/crons', 'POST', { action: 'run_now', job_id: jid });
        actBtn.textContent = 'Running ✓';
      } else if (act === 'fix') {
        const jname = card.dataset.jname || jid;
        const jbot = card.dataset.jbot || 'system';
        dlg.close();
        jumpToBot(jbot);
        setTimeout(() => sendQuickPrompt(`The scheduled cron "${jname}" failed. Please inspect its latest output, diagnose why, and fix it. [ref:cron:${jid}]`), 450);
      } else if (act === 'clear_error') {
        await api('/api/mesh18/crons', 'POST', { action: 'clear_error', job_id: jid });
        await refreshOverview();
        openCronModal(filter, { failedOnly });
      } else if (act === 'toggle') {
        await api('/api/mesh18/crons', 'POST', { action: 'toggle', job_id: jid, enabled: actBtn.dataset.en === '1' });
        await refreshOverview();
        openCronModal(filter);
      } else if (act === 'del') {
        if (!confirm('Delete this scheduled cron job?')) return;
        await api('/api/mesh18/crons', 'POST', { action: 'delete', job_id: jid });
        await refreshOverview();
        openCronModal(filter);
      }
    };
    dlg.onchange = async e => {
      const mv = e.target.closest('select[data-cact="move"]');
      if (!mv) return;
      const jid = mv.closest('.m18-cron-card').dataset.jid;
      await api('/api/mesh18/crons', 'POST', { action: 'link', job_id: jid, bot_id: mv.value, deliver_chat: true });
      await refreshOverview();
      openCronModal(filter);
    };
    dlg.querySelector('#m18-new-cron-form').onsubmit = async e => {
      e.preventDefault();
      const fd = new FormData(e.target);
      await api('/api/mesh18/crons', 'POST', {
        action: 'create',
        name: fd.get('name'),
        schedule: fd.get('schedule'),
        prompt: fd.get('prompt'),
        bot_id: fd.get('bot_id'),
        deliver_chat: !!fd.get('deliver_chat'),
      });
      await refreshOverview();
      openCronModal(filter);
    };
    if (!dlg.open) dlg.showModal();
  }

  // ---- 5. Bot Appearance, Background, Quick Chips, Notify & Safe Mode Modal ----
  async function openAppearanceModal(botId) {
    if (!botId) return;
    if (!state.assets) state.assets = await api('/api/mesh18/assets');
    const prefsRes = await api(`/api/mesh18/bots/${encodeURIComponent(botId)}/prefs`);
    const p = prefsRes.prefs;
    const devices = Array.isArray(prefsRes.browser_devices) && prefsRes.browser_devices.length
      ? prefsRes.browser_devices
      : [{ id: 'host', label: 'This Hermes host' }];
    const renderDevOpts = (cur, allowNone) => {
      const val = String(cur || '');
      const known = new Set(devices.map(d => String(d.id)));
      const opts = [];
      if (allowNone) opts.push(`<option value="" ${!val ? 'selected' : ''}>None (stay on primary device)</option>`);
      for (const d of devices) {
        opts.push(`<option value="${esc(d.id)}" ${val === String(d.id) ? 'selected' : ''}>${esc(d.label || d.name || d.id)}</option>`);
      }
      if (val && !known.has(val)) {
        opts.push(`<option value="${esc(val)}" selected>${esc(val)} (saved)</option>`);
      }
      opts.push(`<option value="__custom__">Custom device name…</option>`);
      return opts.join('');
    };
    const dlg = getOrMakeDialog('m18-look-dialog');
    dlg.innerHTML = `
      <header class="m18-dlg-head">
        <h2>Bot Appearance &amp; Controls</h2>
        <button type="button" class="small dismiss">Close</button>
      </header>
      <div class="m18-label">Bot Avatar</div>
      <div class="m18-avatar-grid">
        ${(state.assets.avatars || []).map(a => `
          <button type="button" class="m18-pick ${p.avatar === a.file ? 'selected' : ''}" data-av="${esc(a.file)}">
            <img src="${esc(a.url)}" alt=""><span>${esc(a.label)}</span>
          </button>
        `).join('')}
      </div>
      <div class="m18-upload-row">
        <img id="m18-av-preview" src="${esc(avatarUrl(p.avatar))}" alt="" style="width:40px;height:40px;border-radius:10px;border:1px solid var(--line);object-fit:cover;flex-shrink:0;">
        <button type="button" class="small" id="m18-av-reroll">🎲 Randomize 16-bit</button>
        <label class="small m18-upload-btn">Upload image
          <input id="m18-av-file" type="file" accept="image/png,image/jpeg,image/webp" class="m18-hidden">
        </label>
        <span id="m18-av-status" class="m18-cron-meta">Unique animated 16-bit or custom PNG/JPG/WebP</span>
      </div>
      <div class="m18-label">Thread Background</div>
      <div class="m18-bg-grid">
        ${(state.assets.backgrounds || []).map(b => {
          const tCls = b.file ? 'm18-bg-thumb-' + b.file.replace(/^bg-/, '').replace(/\.(jpg|png|svg|webp)$/i, '') : '';
          return `
          <button type="button" class="m18-pick ${p.background === b.file ? 'selected' : ''}" data-bg="${esc(b.file)}">
            <div class="m18-bg-thumb ${tCls}"></div>
            <span>${esc(b.label)}</span>
          </button>`;
        }).join('')}
      </div>
      <form id="m18-prefs-form" class="m18-form">
        <label class="m18-label">Quick-action prompt chips (comma-separated)
          <input name="quick_chips" value="${esc((p.quick_chips || []).join(', '))}">
        </label>
        <label class="m18-label">Notifications
          <select name="notify_mode">
            <option value="all" ${p.notify_mode === 'all' ? 'selected' : ''}>All replies &amp; alerts</option>
            <option value="alerts" ${p.notify_mode === 'alerts' ? 'selected' : ''}>Approvals &amp; errors only</option>
            <option value="muted" ${p.notify_mode === 'muted' ? 'selected' : ''}>Muted (quiet)</option>
          </select>
        </label>
        <label class="m18-label">Primary Browser Device
          <select name="browser_primary" id="m18-dev-primary">${renderDevOpts(p.browser_primary || 'host', false)}</select>
          <input name="browser_primary_custom" id="m18-dev-primary-custom" class="m18-hidden" placeholder="Enter device hostname">
        </label>
        <label class="m18-label">Backup / Escalation Device (CAPTCHA, headed mode, or personal logins)
          <select name="browser_backup" id="m18-dev-backup">${renderDevOpts(p.browser_backup || '', true)}</select>
          <input name="browser_backup_custom" id="m18-dev-backup-custom" class="m18-hidden" placeholder="Enter backup device hostname">
        </label>
        <label class="m18-label">Browser Mode
          <select name="browser_mode">
            <option value="auto" ${(p.browser_mode || 'auto') === 'auto' ? 'selected' : ''}>Auto (Headless lookup → escalate to headed/backup if needed)</option>
            <option value="interactive" ${p.browser_mode === 'interactive' ? 'selected' : ''}>Always Interactive / Live View</option>
            <option value="headless" ${p.browser_mode === 'headless' ? 'selected' : ''}>Headless / Server Only</option>
          </select>
        </label>
        <label class="m18-label">Workspace directory (for Git status chip)
          <input name="workspace_path" placeholder="/path/to/repo" value="${esc(p.workspace_path || '')}">
        </label>
        <label class="m18-check"><input type="checkbox" name="safe_mode" ${p.safe_mode ? 'checked' : ''}><span>Safe Mode (plan-only / read-only reminder)</span></label>
        <button type="submit" class="primary small">Save</button>
      </form>
    `;
    let chosenAv = p.avatar, chosenBg = p.background;
    dlg.querySelector('.dismiss').onclick = () => dlg.close();
    const avPreview = dlg.querySelector('#m18-av-preview');
    const avReroll = dlg.querySelector('#m18-av-reroll');
    if (avReroll) {
      avReroll.onclick = () => {
        const rnd = Math.random().toString(16).slice(2, 12);
        chosenAv = `gen-${rnd}.svg`;
        if (avPreview) avPreview.src = avatarUrl(chosenAv);
        dlg.querySelectorAll('[data-av]').forEach(x => x.classList.remove('selected'));
      };
    }
    const avInput = dlg.querySelector('#m18-av-file');
    const avStatus = dlg.querySelector('#m18-av-status');
    if (avInput) {
      avInput.onchange = async () => {
        const file = avInput.files?.[0];
        if (!file) return;
        if (avStatus) avStatus.textContent = 'Uploading…';
        try {
          const fd = new FormData();
          fd.append('file', file);
          const res = await fetch(`/api/mesh18/bots/${encodeURIComponent(botId)}/avatar`, { method: 'POST', body: fd, credentials: 'same-origin' });
          const j = await res.json();
          if (!res.ok || !j.ok) throw new Error(j.error || `HTTP ${res.status}`);
          chosenAv = j.avatar;
          state.assets = await api('/api/mesh18/assets');
          await refreshOverview();
          await syncActiveBot(botId);
          openAppearanceModal(botId);
        } catch (err) {
          if (avStatus) avStatus.textContent = `Upload failed: ${err.message}`;
        }
      };
    }
    dlg.onclick = e => {
      const av = e.target.closest('[data-av]');
      if (av) {
        chosenAv = av.dataset.av;
        if (avPreview) avPreview.src = avatarUrl(chosenAv);
        dlg.querySelectorAll('[data-av]').forEach(x => x.classList.toggle('selected', x === av));
      }
      const bg = e.target.closest('[data-bg]');
      if (bg) {
        chosenBg = bg.dataset.bg;
        dlg.querySelectorAll('[data-bg]').forEach(x => x.classList.toggle('selected', x === bg));
      }
    };
    const wireCustom = (selId, inpId) => {
      const sel = dlg.querySelector(selId), inp = dlg.querySelector(inpId);
      if (!sel || !inp) return;
      sel.onchange = () => {
        const isC = sel.value === '__custom__';
        inp.classList.toggle('m18-hidden', !isC);
        if (isC) inp.focus();
      };
    };
    wireCustom('#m18-dev-primary', '#m18-dev-primary-custom');
    wireCustom('#m18-dev-backup', '#m18-dev-backup-custom');
    dlg.querySelector('#m18-prefs-form').onsubmit = async e => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const chips = String(fd.get('quick_chips') || '').split(',').map(s => s.trim()).filter(Boolean);
      const rawPri = String(fd.get('browser_primary') || 'host');
      const rawBak = String(fd.get('browser_backup') || '');
      const pri = (rawPri === '__custom__' ? String(fd.get('browser_primary_custom') || 'host') : rawPri).trim() || 'host';
      const bak = (rawBak === '__custom__' ? String(fd.get('browser_backup_custom') || '') : rawBak).trim();
      await api(`/api/mesh18/bots/${encodeURIComponent(botId)}/prefs`, 'POST', {
        avatar: chosenAv,
        background: chosenBg,
        quick_chips: chips,
        notify_mode: fd.get('notify_mode'),
        workspace_path: fd.get('workspace_path'),
        browser_primary: pri,
        browser_backup: bak,
        browser_mode: String(fd.get('browser_mode') || 'auto'),
        safe_mode: !!fd.get('safe_mode'),
      });
      dlg.close();
      await refreshOverview();
      await syncActiveBot(botId);
    };
    dlg.showModal();
  }

  // ---- 6. Global Command Palette (Ctrl+K) ----
  function openCommandPalette() {
    const dlg = getOrMakeDialog('m18-cmd-dialog');
    const items = [
      { label: '⏱ Open All Schedules & Crons', sub: 'Projects + System', run: () => openCronModal('') },
      { label: '🖥 Open System Crons Bucket', sub: 'Global & unassigned crons', run: () => openCronModal('system') },
      { label: '✅ Open Approvals / Decisions Inbox', sub: 'Pending approvals', run: () => document.querySelector('#rail-tabs [data-tab="decisions"]')?.click() },
      { label: '➕ Create New Project Bot (with Templates)', sub: 'Wizard', run: () => document.getElementById('new')?.click() },
      { label: '🔄 Check Hermes Mesh Version & Updates', sub: `v${state.overview?.version || '1.8.0'}`, run: () => openUpdatesModal() },
      ...(state.currentBot ? [
        { label: '🎨 Customize Current Bot Avatar & Background', sub: state.currentBot, run: () => openAppearanceModal(state.currentBot) },
        { label: '⬇ Export Current Thread as Markdown', sub: state.currentBot, run: () => window.open(`/api/mesh18/bots/${encodeURIComponent(state.currentBot)}/export`, '_blank') },
      ] : []),
      ...state.bots.map(b => ({ label: `🤖 Jump to ${b.name}`, sub: b.role || b.id, run: () => jumpToBot(b.id) })),
    ];
    dlg.innerHTML = `
      <header class="m18-dlg-head">
        <h2>Command Palette</h2>
        <button type="button" class="small dismiss">Esc</button>
      </header>
      <input id="m18-cmd-input" class="m18-cmd-input" type="search" placeholder="Jump to bot, cron, or action…">
      <div id="m18-cmd-list" class="m18-cmd-list"></div>
    `;
    dlg.querySelector('.dismiss').onclick = () => dlg.close();
    const listEl = dlg.querySelector('#m18-cmd-list');
    const render = q => {
      const low = q.toLowerCase();
      const filtered = items.filter(it => !low || it.label.toLowerCase().includes(low) || it.sub.toLowerCase().includes(low));
      listEl.innerHTML = filtered.map((it, i) => `<button type="button" class="m18-cmd-item" data-i="${i}"><span>${esc(it.label)}</span><small class="m18-sub">${esc(it.sub)}</small></button>`).join('');
      listEl.onclick = e => {
        const b = e.target.closest('[data-i]');
        if (!b) return;
        dlg.close();
        filtered[Number(b.dataset.i)].run();
      };
    };
    render('');
    const inp = dlg.querySelector('#m18-cmd-input');
    inp.oninput = () => render(inp.value);
    dlg.showModal();
    setTimeout(() => inp.focus(), 30);
  }

  async function openUpdatesModal() {
    const dlg = getOrMakeDialog('m18-upd-dialog');
    const ver = state.overview?.version || '2.0.1';
    dlg.innerHTML = `
      <header class="m18-dlg-head">
        <h2>Hermes Mesh Updates</h2>
        <button type="button" class="small dismiss">Close</button>
      </header>
      <p class="m18-upd-copy"><strong>Installed version:</strong> v${esc(ver)}</p>
      <div id="m18-upd-live" class="note">Checking GitHub for updates…</div>
      <div id="m18-upd-actions" style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px">
        <button type="button" class="small" id="m18-upd-recheck">Check Again</button>
        <button type="button" class="primary small" id="m18-upd-apply" hidden>Update Now (1-Click)</button>
      </div>
      <p class="note" style="margin-top:12px">Source: <a href="https://github.com/MeshChiefOfficial/hermes-mesh" target="_blank" rel="noopener">MeshChiefOfficial/hermes-mesh</a> · <a href="https://meshchief.com/changelog/" target="_blank" rel="noopener">Changelog</a></p>
    `;
    dlg.querySelector('.dismiss').onclick = () => dlg.close();
    const liveEl = dlg.querySelector('#m18-upd-live');
    const applyBtn = dlg.querySelector('#m18-upd-apply');
    const recheckBtn = dlg.querySelector('#m18-upd-recheck');

    async function loadCheck(force) {
      liveEl.textContent = 'Checking GitHub for updates…';
      applyBtn.hidden = true;
      try {
        const info = await api(force ? '/api/mesh18/updates/check?force=1' : '/api/mesh18/updates/check');
        if (!info.ok) {
          liveEl.textContent = 'Could not check GitHub: ' + (info.error || 'offline');
          return;
        }
        const cur = info.current_sha ? ` (${info.current_sha})` : '';
        if (info.update_available) {
          liveEl.innerHTML = `<strong>Update available!</strong> Latest commit <code>${esc(info.latest_sha)}</code>: ${esc(info.latest_message || 'New release')}`;
          applyBtn.hidden = false;
        } else {
          liveEl.innerHTML = `✓ You are up to date${esc(cur)}. Latest on GitHub: <code>${esc(info.latest_sha || 'main')}</code> — ${esc(info.latest_message || '')}`;
          applyBtn.hidden = false;
          applyBtn.textContent = 'Re-sync Latest from GitHub';
          applyBtn.className = 'small';
        }
      } catch (e) {
        liveEl.textContent = 'Update check failed: ' + (e?.message || 'error');
      }
    }

    recheckBtn.onclick = () => loadCheck(true);
    applyBtn.onclick = async () => {
      applyBtn.disabled = true;
      applyBtn.textContent = 'Updating from GitHub…';
      liveEl.textContent = 'Downloading latest Hermes Mesh and restarting host…';
      try {
        const res = await api('/api/mesh18/updates/apply', { method: 'POST', body: JSON.stringify({}) });
        if (!res.ok) throw new Error(res.error || 'Update failed');
        liveEl.innerHTML = `✓ Updated to <code>${esc(res.updated_to || 'latest')}</code>! Reloading in 3 seconds…`;
        setTimeout(() => location.reload(), 3200);
      } catch (e) {
        applyBtn.disabled = false;
        applyBtn.textContent = 'Update Now (1-Click)';
        liveEl.textContent = 'Update error: ' + (e?.message || 'failed');
      }
    };

    dlg.showModal();
    loadCheck(false);
  }

  // Non-blocking background GitHub update check -> shows a 1-click Home banner if behind main
  async function checkHomeUpdateBanner() {
    if (localStorage.getItem('m18_hide_upd_sha')) {
      /* checked against latest_sha below */
    }
    try {
      const info = await api('/api/mesh18/updates/check');
      if (!info || !info.ok || !info.update_available) return;
      if (localStorage.getItem('m18_hide_upd_sha') === info.latest_sha) return;
      const bar = document.getElementById('m18-status-bar');
      if (!bar || document.getElementById('m18-upd-banner')) return;
      const bn = document.createElement('div');
      bn.id = 'm18-upd-banner';
      bn.className = 'm18-apk-cta';
      bn.innerHTML = `
        <div class="m18-apk-cta-copy">
          <strong>Update Available (${esc(info.latest_sha)})</strong>
          <span>${esc(info.latest_message || 'New Hermes Mesh update on GitHub')}</span>
        </div>
        <div class="m18-apk-cta-actions">
          <button type="button" class="small primary" data-upd-act="apply">Update Now</button>
          <button type="button" class="small" data-upd-act="hide" aria-label="Dismiss">✕</button>
        </div>
      `;
      bn.onclick = async e => {
        const b = e.target.closest('[data-upd-act]');
        if (!b) return;
        if (b.dataset.updAct === 'hide') {
          localStorage.setItem('m18_hide_upd_sha', info.latest_sha || '1');
          bn.remove();
        } else if (b.dataset.updAct === 'apply') {
          b.disabled = true;
          b.textContent = 'Updating…';
          try {
            const res = await api('/api/mesh18/updates/apply', { method: 'POST', body: JSON.stringify({}) });
            if (!res.ok) throw new Error(res.error || 'failed');
            b.textContent = 'Reloading…';
            setTimeout(() => location.reload(), 3200);
          } catch (err) {
            b.disabled = false;
            b.textContent = 'Retry Update';
          }
        }
      };
      bar.insertAdjacentElement('afterend', bn);
    } catch (_) {}
  }

  // ---- 7. Boot & Reactive Sync ----
  let refreshing = false;
  async function refreshOverview() {
    if (refreshing) return;
    const gate = document.getElementById('gate');
    if (gate && !gate.hidden) return;
    refreshing = true;
    try {
      const [ov, botsRes] = await Promise.all([
        api('/api/mesh18/overview'),
        api('/api/bots').catch(() => ({ bots: [] })),
      ]);
      state.overview = ov;
      state.bots = Array.isArray(botsRes?.bots) ? botsRes.bots : (Array.isArray(botsRes) ? botsRes : []);
      if (!state.assets) state.assets = await api('/api/mesh18/assets').catch(() => null);
      renderStatusBar();
      decorateRoster();
      ensureChatChrome();
    } catch (_) {
    } finally {
      refreshing = false;
    }
  }

  window.addEventListener('keydown', e => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      openCommandPalette();
    }
  });

  // Observe bot title changes, home visibility & roster redraws (debounced to prevent self-trigger loops)
  let obsTimer = null;
  let obsMuted = false;
  const observer = new MutationObserver(() => {
    if (obsMuted || obsTimer) return;
    obsTimer = setTimeout(() => {
      obsTimer = null;
      obsMuted = true;
      try {
        const gate = document.getElementById('gate');
        if (!state.overview && (!gate || gate.hidden)) {
          refreshOverview();
        } else {
          decorateRoster();
        }
        const bid = activeBotId();
        if (bid && bid !== state.currentBot) syncActiveBot(bid);
      } finally {
        obsMuted = false;
      }
    }, 80);
  });

  function boot() {
    refreshOverview();
    setTimeout(() => { if (!state.overview) refreshOverview(); }, 300);
    setTimeout(() => { checkHomeUpdateBanner(); }, 1800);
    setTimeout(() => { if (!state.overview) refreshOverview(); }, 1000);
    setTimeout(() => { if (!state.overview) refreshOverview(); }, 2500);
    const target = document.querySelector('.workspace') || document.body;
    observer.observe(target, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['hidden'] });
    setInterval(refreshOverview, 20000);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();


/* ═══════════════════════════════════════════════════════════════════════════
   v2.6.0 — Nous Research Hermes Marketplace Browser (Agents & Plugins)
   100% read-only & generic (zero self-updater, zero config.yaml mutation)
   ═══════════════════════════════════════════════════════════════════════════ */
(() => {
  const CACHE_KEY = "hm.nous.marketplace.v1";
  const CACHE_TTL = 30 * 60 * 1000;
  let mktKind = "agents";
  let mktLoaded = false;
  let mktData = { agents: [], plugins: [] };

  function parseSimpleYaml(raw) {
    const out = {};
    let curKey = null;
    for (const line of String(raw || "").split(/\r?\n/)) {
      if (!line.trim() || line.trim().startsWith("#")) continue;
      const m = /^([a-zA-Z0-9_]+):\s*(.*)$/.exec(line);
      if (m) {
        curKey = m[1];
        let v = m[2].trim();
        if (v === "|" || v === ">" || v === ">-" || v === "|-") { out[curKey] = ""; continue; }
        if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
        out[curKey] = v;
      } else if (curKey && (line.startsWith("  ") || line.startsWith("\t"))) {
        if (curKey === "description") {
          const piece = line.trim();
          if (piece && !piece.startsWith("-") && !piece.startsWith("Disclosure")) {
            out[curKey] = (out[curKey] ? out[curKey] + " " : "") + piece;
          }
        }
      }
    }
    return out;
  }

  async function fetchCatalogKind(kind) {
    const dir = kind === "agents" ? "agent-catalog" : "plugin-catalog";
    const r = await fetch(`https://api.github.com/repos/NousResearch/hermes-agent/contents/${dir}`, {
      headers: { Accept: "application/vnd.github+json" },
    });
    if (!r.ok) throw new Error(`Catalog unavailable (${r.status})`);
    const files = (await r.json()).filter(
      (f) => f && f.type === "file" && f.name.endsWith(".yaml") && f.name !== "removed.yaml"
    );
    const items = await Promise.all(
      files.slice(0, 40).map(async (f) => {
        try {
          const yr = await fetch(f.download_url);
          if (!yr.ok) return null;
          const meta = parseSimpleYaml(await yr.text());
          const name = meta.name || f.name.replace(/\.yaml$/, "");
          return {
            name,
            title: meta.title || name,
            description: String(meta.description || "").replace(/\\n/g, " ").trim().slice(0, 180),
            tier: (meta.tier || "community").toLowerCase(),
            category: meta.category || "",
            version: meta.version || "",
            repo: meta.repo || "",
            docs_url: meta.docs_url || "",
            installCmd: kind === "agents" ? `hermes profile install ${name}` : `hermes plugins install ${name}`,
            webUrl: `https://hermesagent.com/marketplace?kind=${kind}`,
          };
        } catch {
          return null;
        }
      })
    );
    const tierRank = { official: 0, verified: 1, community: 2 };
    return items
      .filter(Boolean)
      .sort((a, b) => (tierRank[a.tier] ?? 9) - (tierRank[b.tier] ?? 9) || a.title.localeCompare(b.title));
  }

  function renderMarketplace() {
    const list = document.getElementById("hm-mkt-list");
    if (!list) return;
    const q = (document.getElementById("hm-mkt-search")?.value || "").trim().toLowerCase();
    const items = (mktData[mktKind] || []).filter(
      (it) => !q || `${it.title} ${it.name} ${it.category} ${it.description}`.toLowerCase().includes(q)
    );
    list.replaceChildren();
    if (!items.length) {
      const p = document.createElement("p");
      p.className = "note";
      p.textContent = q ? `No ${mktKind} match "${q}".` : `No ${mktKind} loaded yet.`;
      list.append(p);
      return;
    }
    for (const it of items) {
      const card = document.createElement("article");
      card.className = "hm-mkt-card";
      const top = document.createElement("div");
      top.className = "hm-mkt-card-top";
      const title = document.createElement("strong");
      title.textContent = it.title;
      const tier = document.createElement("span");
      tier.className = `hm-mkt-tier is-${it.tier}`;
      tier.textContent = it.tier;
      top.append(title, tier);
      if (it.category) {
        const cat = document.createElement("span");
        cat.className = "hm-mkt-cat";
        cat.textContent = it.category;
        top.append(cat);
      }
      const desc = document.createElement("p");
      desc.className = "hm-mkt-desc";
      desc.textContent = it.description || it.name;
      const foot = document.createElement("div");
      foot.className = "hm-mkt-foot";
      const cpBtn = document.createElement("button");
      cpBtn.type = "button";
      cpBtn.className = "small hm-mkt-copy";
      cpBtn.textContent = `📋 ${it.installCmd}`;
      cpBtn.title = "Copy Hermes CLI install command";
      cpBtn.onclick = async () => {
        try {
          await navigator.clipboard.writeText(it.installCmd);
          cpBtn.textContent = "✓ Copied install command";
          setTimeout(() => { cpBtn.textContent = `📋 ${it.installCmd}`; }, 1600);
        } catch {}
      };
      foot.append(cpBtn);
      if (it.repo || it.docs_url) {
        const a = document.createElement("a");
        a.className = "hm-mkt-link";
        a.href = it.docs_url || it.repo;
        a.target = "_blank";
        a.rel = "noopener noreferrer";
        a.textContent = "Docs ↗";
        foot.append(a);
      }
      card.append(top, desc, foot);
      list.append(card);
    }
  }

  async function ensureMarketplaceLoaded(force = false) {
    if (mktLoaded && !force) { renderMarketplace(); return; }
    const list = document.getElementById("hm-mkt-list");
    if (!list) return;
    if (!force) {
      try {
        const cached = JSON.parse(sessionStorage.getItem(CACHE_KEY) || "null");
        if (cached && Date.now() - cached.ts < CACHE_TTL && cached.data) {
          mktData = cached.data;
          mktLoaded = true;
          renderMarketplace();
          return;
        }
      } catch {}
    }
    list.innerHTML = '<p class="note">Loading live Hermes Marketplace catalog…</p>';
    try {
      const [agents, plugins] = await Promise.all([
        fetchCatalogKind("agents").catch(() => []),
        fetchCatalogKind("plugins").catch(() => []),
      ]);
      mktData = { agents, plugins };
      mktLoaded = true;
      try { sessionStorage.setItem(CACHE_KEY, JSON.stringify({ ts: Date.now(), data: mktData })); } catch {}
      renderMarketplace();
    } catch (e) {
      list.innerHTML = `<p class="note">Could not load catalog (${e?.message || "offline"}). <a href="https://hermesagent.com/marketplace" target="_blank" rel="noopener noreferrer">Open hermesagent.com/marketplace ↗</a></p>`;
    }
  }

  function initMarketplace() {
    const sec = document.getElementById("nous-marketplace");
    if (!sec || sec.dataset.wired) return;
    sec.dataset.wired = "1";
    sec.querySelectorAll(".hm-mkt-tab").forEach((btn) => {
      btn.addEventListener("click", () => {
        mktKind = btn.dataset.mktKind || "agents";
        sec.querySelectorAll(".hm-mkt-tab").forEach((b) => {
          const on = b === btn;
          b.classList.toggle("is-active", on);
          b.setAttribute("aria-selected", on ? "true" : "false");
        });
        ensureMarketplaceLoaded();
      });
    });
    const search = document.getElementById("hm-mkt-search");
    if (search) search.addEventListener("input", renderMarketplace);
    document.querySelectorAll('#rail-tabs [data-tab="studio"], #welcome-studio').forEach((el) => {
      el.addEventListener("click", () => setTimeout(() => ensureMarketplaceLoaded(), 60));
    });
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", initMarketplace);
  else initMarketplace();
})();
