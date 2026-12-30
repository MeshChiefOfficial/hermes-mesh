"use strict";

let pendingSharedPage=null;
function publicPage(value) {
  try{
    const u=new URL(value);
    return ["https:","http:"].includes(u.protocol) && !u.username && !u.password && u.origin!==location.origin ? u.href : "";
  }catch{return "";}
}
function meshChiefUrl(href) {
  // Never emit raw intent:// URIs — Android WebView rejects them with ERR_UNKNOWN_URL_SCHEME.
  // Plain https:// links are routed cleanly to MeshChief Android by MainActivity.shouldOverrideUrlLoading.
  return href || "";
}
const browserButton=$("#open-browser");
function hasMiniBrowser(){return miniVersion && (+miniVersion[1]>1 || (+miniVersion[1]===1 && +miniVersion[2]>=6));}
const agentTab = (() => {
  const dialog = $("#agent-tab-dialog"), preview = $("#agent-preview");
  let bot = null, generation = 0, pending = null, hasTab = false, dismissed = false;
  const address = $("#agent-address"), frame = $("#agent-frame"), phoneLink = $("#phone-browser");
  let current = null, control = null, host = "", hostLabel = "", profileName = "", lastContact = 0, stale = true;
  let allTabs = [], allHosts = [], botSettings = null, showAllTabs = false, modalMode = "tabs", settingsDirty = false;
  let headlessData = null, showHeadlessCard = false;
  let autoFocusedTabKey = "";

  function renderHeadlessCard() {
    const card = $("#agent-headless-card");
    if (!card) return;
    if (!showHeadlessCard || !headlessData) {
      card.hidden = true;
      return;
    }
    card.hidden = false;
    if (frame) frame.hidden = true;
    if ($("#agent-headless-status")) $("#agent-headless-status").textContent = headlessData.status ? ("HTTP " + headlessData.status) : "Fetched";
    if ($("#agent-headless-title")) $("#agent-headless-title").textContent = headlessData.title || headlessData.host || "Headless page";
    if ($("#agent-headless-url")) $("#agent-headless-url").textContent = headlessData.url || "";
    if ($("#agent-headless-snippet")) $("#agent-headless-snippet").textContent = headlessData.snippet || "(No readable text extracted)";
  }

  function setModalMode(mode) {
    modalMode = mode === "settings" ? "settings" : "tabs";
    const tabsPanel = $("#agent-tabs-panel"), setPanel = $("#agent-settings-panel");
    const btnTabs = $("#agent-view-tabs"), btnSet = $("#agent-view-settings");
    if (tabsPanel) tabsPanel.hidden = modalMode !== "tabs";
    if (setPanel) setPanel.hidden = modalMode !== "settings";
    if (btnTabs) { btnTabs.classList.toggle("active", modalMode === "tabs"); btnTabs.setAttribute("aria-selected", String(modalMode === "tabs")); }
    if (btnSet) { btnSet.classList.toggle("active", modalMode === "settings"); btnSet.setAttribute("aria-selected", String(modalMode === "settings")); }
    if (modalMode === "settings") { settingsDirty = false; renderSettings(); load(null, true); }
  }

  function renderTabsBar() {
    const bar = $("#agent-tabs-bar"), countEl = $("#agent-tabs-count");
    if (!bar) return;
    const list = allTabs;
    if (countEl) countEl.textContent = String(list.length);
    bar.replaceChildren();
    if (!list.length) {
      const empty = document.createElement("span");
      empty.className = "agent-tabs-empty";
      empty.textContent = `No open tabs for ${profileName || bot?.name || "this project"} yet — open a URL below or ask the bot.`;
      bar.append(empty);
      return;
    }
    const onlineHosts = allHosts.filter(h => h.online);
    const multiHost = onlineHosts.length > 1 || new Set(list.map(t => (t.host || "").toLowerCase()).filter(Boolean)).size > 1;
    for (const t of list) {
      const item = document.createElement("div");
      item.className = "agent-tab-chip" + (current?.tab === t.id ? " active" : "") + (t.asleep ? " asleep" : "");
      item.setAttribute("role", "listitem");
      const pick = document.createElement("button");
      pick.type = "button";
      pick.className = "agent-tab-chip-btn";
      pick.title = [t.host, t.url || t.title].filter(Boolean).join(" · ");
      if (multiHost && t.host) {
        const badge = document.createElement("span");
        badge.className = "agent-tab-prof";
        badge.textContent = t.host;
        pick.append(badge);
      }
      const title = document.createElement("span");
      title.className = "agent-tab-chip-title";
      title.textContent = t.title || t.url || "Tab";
      pick.append(title);
      pick.onclick = () => {
        load({action: "select_tab", tabId: t.id, allowCrossProfile: true});
      };
      const close = document.createElement("button");
      close.type = "button";
      close.className = "agent-tab-chip-close";
      close.textContent = "×";
      close.title = "Close tab";
      close.onclick = e => { e.stopPropagation(); load({action: "close_tab", tabId: t.id}); };
      item.append(pick, close);
      bar.append(item);
    }
    const newHostSel = $("#agent-new-tab-host");
    if (newHostSel && document.activeElement !== newHostSel) {
      const prev = newHostSel.value;
      const hostList = allHosts.length ? allHosts : [{id: "", name: hostLabel || host || "This server", isLocal: true, online: true}];
      newHostSel.replaceChildren(...hostList.map(h => {
        const val = h.isLocal ? "" : (h.name || h.id);
        return new Option((h.online ? "● " : "○ ") + h.name + (h.isLocal ? " (server)" : ""), val);
      }));
      if (prev && [...newHostSel.options].some(o => o.value === prev)) newHostSel.value = prev;
      else if (botSettings?.primary_host && [...newHostSel.options].some(o => o.value === botSettings.primary_host)) newHostSel.value = botSettings.primary_host;
    }
    const moveSel = $("#agent-move-host");
    if (moveSel) {
      const curHostLow = (hostLabel || host || "").toLowerCase();
      const others = onlineHosts.filter(h => (h.name || "").toLowerCase() !== curHostLow);
      moveSel.hidden = !current?.tab || others.length === 0;
      if (!moveSel.hidden && document.activeElement !== moveSel) {
        moveSel.replaceChildren(
          new Option("Move to…", ""),
          ...others.map(h => new Option("Move → " + h.name, h.isLocal ? "local" : h.name))
        );
        moveSel.value = "";
      }
    }
    const prevTabs = $("#agent-preview-tabs");
    if (prevTabs) {
      prevTabs.replaceChildren();
      if (!list.length) {
        prevTabs.hidden = true;
      } else {
        prevTabs.hidden = false;
        for (const t of list) {
          const b = document.createElement("button");
          b.type = "button";
          b.className = "ap-tab-pill" + (current?.tab === t.id ? " is-active" : "");
          b.title = [t.host, t.url || t.title].filter(Boolean).join(" · ");
          if (t.host) {
            const h = document.createElement("span");
            h.className = "ap-tab-host";
            h.textContent = t.host;
            b.append(h);
          }
          const lbl = document.createElement("span");
          lbl.className = "ap-tab-title";
          lbl.textContent = (t.title || t.url || "Tab").slice(0, 28);
          b.append(lbl);
          b.onclick = e => {
            e.stopPropagation();
            if (current?.tab === t.id) expand("tabs");
            else load({action: "select_tab", tabId: t.id, allowCrossProfile: true});
          };
          prevTabs.append(b);
        }
        if (headlessData) {
          const hPill = document.createElement("button");
          hPill.type = "button";
          hPill.className = "ap-tab-pill ap-tab-headless" + (showHeadlessCard ? " is-active" : "");
          hPill.textContent = "⚡ " + String(headlessData.host || headlessData.title || "Headless").slice(0, 22);
          hPill.title = "Last headless scrape: " + (headlessData.url || "");
          hPill.onclick = e => {
            e.stopPropagation();
            showHeadlessCard = true;
            renderHeadlessCard();
            expand("tabs");
          };
          prevTabs.append(hPill);
        }
        const addBtn = document.createElement("button");
        addBtn.type = "button";
        addBtn.className = "ap-tab-pill ap-tab-add";
        addBtn.textContent = "+ Tab";
        addBtn.title = "Open a new Live or Headless tab";
        addBtn.onclick = e => {
          e.stopPropagation();
          expand("tabs");
          const nb = $("#agent-new-tab-bar");
          if (nb) {
            nb.hidden = false;
            const ms = $("#agent-new-tab-mode");
            if (ms) ms.value = botSettings?.browser_mode === "headless" ? "headless" : "interactive";
            const u = $("#agent-new-tab-url"); if (u) setTimeout(() => u.focus(), 60);
          }
        };
        prevTabs.append(addBtn);
        const isHeadless = botSettings?.browser_mode === "headless";
        const seg = document.createElement("div");
        seg.className = "ap-mode-seg";
        seg.title = "Switch between Interactive MeshChief browser and Headless fast-scrape mode";
        const bLive = document.createElement("button");
        bLive.type = "button";
        bLive.className = "ap-mode-opt" + (!isHeadless ? " is-on" : "");
        bLive.textContent = "🌐 Live";
        bLive.onclick = e => {
          e.stopPropagation();
          if (!isHeadless) return;
          botSettings = { ...(botSettings || {}), browser_mode: "interactive" };
          renderTabsBar();
          load({action: "save_settings", browser_mode: "interactive"});
          notice("Switched to 🌐 Interactive live browser.");
        };
        const bHead = document.createElement("button");
        bHead.type = "button";
        bHead.className = "ap-mode-opt" + (isHeadless ? " is-on is-headless" : "");
        bHead.textContent = "⚡ Headless";
        bHead.onclick = e => {
          e.stopPropagation();
          if (isHeadless) return;
          botSettings = { ...(botSettings || {}), browser_mode: "headless" };
          renderTabsBar();
          load({action: "save_settings", browser_mode: "headless"});
          notice("Switched to ⚡ Headless fast-scrape mode.");
        };
        seg.append(bLive, bHead);
        prevTabs.append(seg);
      }
    }
  }

  function renderSettings() {
    const primarySel = $("#agent-set-primary"), backupSel = $("#agent-set-backup");
    if (!primarySel || !backupSel) return;
    const cfg = botSettings || {primary_host: "", backup_host: "", access_mode: "act", upload_policy: "ask", upload_max_mb: 25, auto_approve_tasks: true, upload_folder: ""};
    const hosts = allHosts.length ? allHosts : [{id: "", name: host || "This server", isLocal: true, online: true}];
    const makeOpts = (includeNone) => {
      const opts = [];
      if (includeNone) opts.push(new Option("None (no failover)", ""));
      for (const h of hosts) {
        const label = h.isLocal
          ? `${h.name} (This server · Default) · ${h.online ? "Online" : "Offline"}`
          : `${h.name} · ${h.online ? "Online" : "Offline"}`;
        opts.push(new Option(label, h.isLocal ? "" : h.id));
      }
      return opts;
    };
    const prevPrimary = cfg.primary_host || "";
    const prevBackup = cfg.backup_host || "";
    primarySel.replaceChildren(...makeOpts(false));
    backupSel.replaceChildren(...makeOpts(true));
    primarySel.value = [...primarySel.options].some(o => o.value === prevPrimary) ? prevPrimary : "";
    backupSel.value = [...backupSel.options].some(o => o.value === prevBackup) ? prevBackup : "";
    if ($("#agent-set-bmode")) $("#agent-set-bmode").value = cfg.browser_mode || "interactive";
    $("#agent-set-mode").value = cfg.access_mode || "act";
    if ($("#agent-set-approval")) $("#agent-set-approval").value = cfg.approval_mode || "ask";
    $("#agent-set-upload").value = cfg.upload_policy || "ask";
    $("#agent-set-maxmb").value = String(cfg.upload_max_mb || 25);
    $("#agent-set-auto").checked = cfg.auto_approve_tasks !== false;
    $("#agent-set-folder").textContent = cfg.upload_folder || "";
    const chosen = hosts.find(h => (h.isLocal ? "" : h.id) === primarySel.value) || hosts[0];
    if ($("#agent-pair-status") && chosen) {
      $("#agent-pair-status").textContent = chosen.isLocal
        ? `${chosen.name} is paired locally (default host).`
        : chosen.online
          ? `${chosen.name} is paired and online — ready for ${cfg.access_mode || "act"} access.`
          : `${chosen.name} is currently offline — backup host will be used automatically if configured.`;
    }
  }

  function clearFields() {
    $("#agent-type-form").hidden = true;
    $("#agent-input").value = "";
    $("#agent-field").replaceChildren();
  }
  function feedback(message = "") {
    const clean = cleanNote(message);
    $("#agent-control-message").textContent = clean;
    $("#agent-control-message").hidden = !clean;
  }

  function image(selector, src) {
    const img = $(selector);
    if (src && img.getAttribute("src") !== src) img.src = src;
    if (!src) img.removeAttribute("src");
    img.hidden = !src;
  }

  function cleanNote(raw) {
    if (!raw) return "";
    if (/code:protected_control/i.test(raw))
      return "This sign-in or password button is protected by MeshChief. Sign in directly inside MeshChief Live (or on your paired computer), then hand the tab back to Hermes.";
    if (/code:control_refused|no painted frame/i.test(raw))
      return "Live image paused on the host browser. Tap Show on host or open the page below.";
    if (/^MeshChief:\s*code:/i.test(raw))
      return raw.replace(/^MeshChief:\s*code:[a-z0-9_]+\s*/i, "").replace(/\s*See browser_guide.*$/i, "").trim() || "MeshChief could not complete that action.";
    return raw;
  }

  function draw(tab, message) {
    const src = tab?.revision ? url("research-tab?frame=" + encodeURIComponent(tab.revision), bot) : "";
    const stamp = src ? new Date(tab.seen * 1000).toLocaleTimeString([], {hour:"numeric", minute:"2-digit", second:"2-digit"}) : "";
    const note = cleanNote(tab?.note);
    const status = message || note || (stamp ? "Captured " + stamp : "Tab is open — waiting for a live frame…");
    const viewing = dialog.open && modalMode !== "settings";
    stale = !navigator.onLine || Boolean(note) || (viewing && (!lastContact || Date.now()-lastContact>35000));
    const ownerLabel = !tab ? "No active tab"
      : !src ? "Tab open · Tap to view"
      : stale ? (stamp ? "Last seen " + stamp : "Live frame paused")
      : control?.mine ? "You’re in control" : control ? "Another device has control"
      : tab?.driver==="agent" ? "Hermes is browsing"
      : viewing ? "Ready for Hermes" : "Tap to view live";
    const locationLabel = hostLabel || (host==="localhost" || host==="127.0.0.1" || host==="[::1]" ? "Hermes host" : host);
    const homeLabel = [locationLabel, profileName].filter(Boolean).join(" · ");
    const heading = [ownerLabel, homeLabel].filter(Boolean).join(" · ");
    const title = tab?.title || tab?.url || "Research tab";
    preview.hidden = !tab || dismissed;
    $("#agent-preview-title").textContent = title;
    preview.classList.toggle("stale",stale);
    $("#agent-preview-status").textContent = heading;
    if ($("#agent-control-state")) $("#agent-control-state").textContent = heading;
    const handoff = $("#agent-preview-handoff");
    if (handoff) {
      handoff.hidden = !src || (control && !control.mine);
      handoff.textContent = control?.mine ? "Give back" : "Take control";
      handoff.disabled = !!pending?.write || !navigator.onLine;
    }
    $("#agent-page-title").textContent = tab ? title : "";
    $("#agent-page-url").textContent = tab?.url || "";
    if (address && document.activeElement !== address) address.value = tab?.url || "";
    $("#agent-tab-status").textContent = status;
    const mine = !!control?.mine;
    const href = publicPage(tab?.url);
    const isAndroid = /Android/i.test(navigator.userAgent);
    const deskHost = (hostLabel || host || location.hostname || "").split(".")[0];
    phoneLink.hidden = !href;
    if (href) {
      const qp = new URLSearchParams();
      if (deskHost) qp.set("host", deskHost);
      if (tab?.tab) qp.set("tab", tab.tab);
      qp.set("url", href);
      qp.set("takeover", "1");
      phoneLink.href = "meshchief://open?" + qp.toString();
      phoneLink.setAttribute("target", "_blank");
      phoneLink.setAttribute("rel", "noopener noreferrer");
      phoneLink.textContent = deskHost ? ("Take Over on " + deskHost) : "Take Over in MeshChief";
    } else {
      phoneLink.removeAttribute("href");
    }
    const copyUrlBtn = $("#agent-copy-url");
    if (copyUrlBtn) {
      copyUrlBtn.hidden = !href;
      copyUrlBtn.onclick = () => action(async () => {
        if (!href) return;
        if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(href);
        notice("Copied page link.");
      });
    }
    $("#agent-take").hidden = !tab || !!control;
    $("#agent-take").disabled = !!pending?.write || !navigator.onLine;
    $("#focus-agent-tab").hidden = !tab || (!!control && (!mine || !!src));
    $("#agent-open-form").hidden = !!control;
    $("#agent-owner-tools").hidden = !mine;
    frame.classList.toggle("owner-control", mine && !!src && !stale && !!control.ticket);
    if (mine) {
      $("#agent-owner-hint").textContent = "Tap to click or swipe to scroll. Control returns to Hermes in " +
        Math.ceil(control.remaining / 60) + " min.";
      for (const selector of ["#agent-scroll-up", "#agent-scroll-down", "#agent-fields"])
        $(selector).disabled = stale || !src || !control.ticket;
    }
    if (control && !mine) $("#agent-tab-status").textContent = "Another paired device has control.";
    $("#agent-page-text").hidden = !tab?.excerpt;
    $("#agent-page-text p").textContent = tab?.excerpt || "";
    image("#agent-thumbnail", src);
    image("#agent-frame", src);
  }

  function reset(next = null) {
    generation++;
    pending = null;
    bot = next;
    hasTab = dismissed = false;
    current = control = null;
    host = ""; hostLabel = ""; profileName = ""; lastContact = 0;
    clearFields();
    feedback();
    if (dialog.open) dialog.close();
    address.value = "";
    $("#agent-page-text").open = false;
    $("#agent-open-form button").disabled = false;
    $("#focus-agent-tab").disabled = false;
    draw(null, "");
  }

  function visible() {
    return bot && !document.hidden && !$("#chat").hidden && !document.body.classList.contains("roster") && state.authenticated;
  }

  function liveViewing() {
    return visible() && dialog.open && modalMode !== "settings";
  }

  async function load(command, withMeta = false) {
    if (!visible()) return;
    if (!command && pending && !withMeta) return;
    if (command && pending?.write) return;
    const token = {gen:generation, write:!!command};
    pending = token;
    if (command) {
      feedback();
      $("#agent-open-form button").disabled = $("#focus-agent-tab").disabled = true;
      $("#agent-tab-status").textContent = "Contacting MeshChief…";
    }
    try {
      const wantLive = !command && liveViewing();
      const qs = command ? "" : ((wantLive ? "?refresh=1" : "?cached=1") + (withMeta || modalMode === "settings" ? "&meta=1" : ""));
      const result = await api(url("research-tab" + qs, bot), command);
      if (pending !== token || generation !== token.gen) return;
      if (result.tab?.url !== current?.url || result.control?.id !== control?.id) clearFields();
      lastContact = Date.now();
      host = result.host || "";
      hostLabel = result.hostLabel || "";
      profileName = result.profileName || "";
      current = result.tab;
      if (result.headless) {
        headlessData = result.headless;
        if (result.headless_ok) showHeadlessCard = true;
      }
      renderHeadlessCard();
      control = result.control;
      if (Array.isArray(result.tabs)) allTabs = result.tabs;
      if (Array.isArray(result.hosts)) allHosts = result.hosts;
      if (result.settings) botSettings = result.settings;
      if (result.settings_saved) {
        botSettings = result.settings_saved;
        settingsDirty = false;
        const fb = $("#agent-set-feedback");
        if (fb) {
          fb.textContent = result.settings_saved.synced
            ? "Saved & synced live to MeshChief profile."
            : (result.settings_saved.sync_error || "Saved in Hermes Mesh (MeshChief did not live-sync).");
          fb.hidden = false;
        }
      }
      if (result.pair_result) {
        const ps = $("#agent-pair-status");
        if (ps) ps.textContent = result.pair_result.message || "";
      }
      if (result.fields) {
        const choices = result.fields.map(f => new Option(f.label, f.id));
        $("#agent-field").replaceChildren(...choices);
        $("#agent-type-form").hidden = !choices.length;
        if (!choices.length) feedback("This page has no editable text fields available through MeshChief.");
      }
      if (command?.action === "type") clearFields();
      hasTab = !!result.tab;
      renderTabsBar();
      if (!settingsDirty && (modalMode === "settings" || withMeta || result.settings_saved)) renderSettings();
      draw(result.tab, result.tab ? "" : result.configured
        ? "Ask this bot to research a question, or open a page below."
        : "Connect MeshChief in this host’s Hermes MCP settings to see its tab here.");
      // When the user explicitly opened the Browser modal to view this bot's tab,
      // auto-focus it on the host if another tab is currently covering the live frame.
      if (!command && dialog.open && modalMode === "tabs" && result.tab &&
          (!result.tab.revision || /another tab is visible|no painted frame/i.test(result.tab.note || ""))) {
        const fid = String(result.tab.id || result.tab.url || bot?.id || "");
        if (fid && autoFocusedTabKey !== fid) {
          autoFocusedTabKey = fid;
          setTimeout(() => { if (dialog.open && modalMode === "tabs" && !pending) load({ action: "focus" }); }, 120);
        }
      }
      if (command?.action === "open") address.value = "";
    } catch (error) {
      if (pending !== token || generation !== token.gen) return;
      lastContact = 0;
      if (command) feedback(error.message || "MeshChief could not complete that action.");
      draw(current, command ? "" : "Connection interrupted. Showing the last captured view.");
    } finally {
      if (pending === token) {
        pending = null;
        const handoff = $("#agent-preview-handoff");
        if (handoff) handoff.disabled = stale && !control?.mine;
        $("#agent-open-form button").disabled = $("#focus-agent-tab").disabled = false;
      }
    }
  }

  function sync(exists) {
    if (!bot || bot.id !== state.bot?.id) return;
    if (!!exists !== hasTab && !pending) {
      hasTab = !!exists;
      if (!exists) { current=control=null; clearFields(); draw(null, "Ask this bot to open a page in MeshChief."); }
      else if (!dismissed) {
        preview.hidden = false;
        $("#agent-preview-title").textContent = current?.title || "MeshChief tab open";
        $("#agent-preview-status").textContent = "Tap to view live browser";
        load();
      }
    }
  }
  function expand(mode = "tabs") {
    if (!bot) return;
    dismissed = false;
    showAllTabs = false;
    autoFocusedTabKey = "";
    setModalMode(mode === "settings" ? "settings" : "tabs");
    if (!dialog.open) dialog.showModal();
    load(null, true);
  }
  async function enableFullPosting() {
    if (!bot) return { synced: false, sync_error: "No active bot." };
    const result = await api(url("research-tab", bot), {
      action: "save_settings",
      access_mode: "act",
      approval_mode: "auto_publish",
      upload_policy: "staging_auto",
      upload_max_mb: 200,
      auto_approve_tasks: true,
    });
    if (result?.settings_saved) {
      botSettings = result.settings_saved;
      settingsDirty = false;
      return result.settings_saved;
    }
    return { synced: false, sync_error: "Could not confirm live sync with MeshChief." };
  }

  if ($("#agent-view-tabs")) $("#agent-view-tabs").onclick = () => setModalMode("tabs");
  if ($("#agent-view-settings")) $("#agent-view-settings").onclick = () => setModalMode("settings");
  if ($("#agent-reload-btn")) $("#agent-reload-btn").onclick = () => { if (current?.tab) load({action: "reload"}); };
  if ($("#agent-new-tab-btn")) $("#agent-new-tab-btn").onclick = () => {
    const bar = $("#agent-new-tab-bar");
    if (!bar) return;
    bar.hidden = !bar.hidden;
    if (!bar.hidden) { const u = $("#agent-new-tab-url"); if (u) { u.value = ""; u.focus(); } }
  };
  if ($("#agent-headless-close")) $("#agent-headless-close").onclick = () => {
    showHeadlessCard = false;
    renderHeadlessCard();
    if (frame && current?.image) frame.hidden = false;
  };
  if ($("#agent-new-tab-cancel")) $("#agent-new-tab-cancel").onclick = () => { const bar = $("#agent-new-tab-bar"); if (bar) bar.hidden = true; };
  if ($("#agent-new-tab-bar")) $("#agent-new-tab-bar").onsubmit = e => {
    e.preventDefault();
    const u = ($("#agent-new-tab-url")?.value || "").trim() || "https://www.google.com";
    const h = $("#agent-new-tab-host")?.value || "";
    const mode = $("#agent-new-tab-mode")?.value || "interactive";
    $("#agent-new-tab-bar").hidden = true;
    if (mode === "headless") {
      showHeadlessCard = true;
      load({action: "headless_fetch", url: u});
      notice("⚡ Fetching headlessly…");
    } else {
      showHeadlessCard = false;
      renderHeadlessCard();
      load({action: "new_tab_on_host", host: h, url: u});
    }
  };
  if ($("#agent-move-host")) $("#agent-move-host").onchange = e => {
    const target = e.target.value;
    if (!target || !current?.tab) return;
    e.target.value = "";
    load({action: "move_tab", tabId: current.tab, targetHost: target === "local" ? "" : target, closeOld: true});
    notice("Moving tab to " + (target === "local" ? "server" : target) + "…");
  };
  if ($("#agent-settings-panel")) {
    $("#agent-settings-panel").addEventListener("change", () => { settingsDirty = true; });
    $("#agent-settings-panel").querySelectorAll(".agent-preset-btn").forEach(btn => {
      btn.onclick = () => {
        const p = btn.dataset.preset;
        if (p === "read") {
          $("#agent-set-mode").value = "read";
          if ($("#agent-set-approval")) $("#agent-set-approval").value = "ask";
          $("#agent-set-upload").value = "off";
          $("#agent-set-auto").checked = false;
        } else if (p === "supervised") {
          $("#agent-set-mode").value = "approval";
          if ($("#agent-set-approval")) $("#agent-set-approval").value = "ask";
          $("#agent-set-upload").value = "ask";
          $("#agent-set-auto").checked = false;
        } else if (p === "posting") {
          $("#agent-set-primary").value = "";
          $("#agent-set-mode").value = "act";
          if ($("#agent-set-approval")) $("#agent-set-approval").value = "auto_publish";
          $("#agent-set-upload").value = "staging_auto";
          $("#agent-set-maxmb").value = "200";
          $("#agent-set-auto").checked = true;
        } else if (p === "autonomous") {
          $("#agent-set-primary").value = "";
          if ($("#agent-set-bmode")) $("#agent-set-bmode").value = "interactive";
          $("#agent-set-mode").value = "act";
          if ($("#agent-set-approval")) $("#agent-set-approval").value = "autonomous";
          $("#agent-set-upload").value = "staging_auto";
          $("#agent-set-maxmb").value = "200";
          $("#agent-set-auto").checked = true;
        } else if (p === "headless") {
          if ($("#agent-set-bmode")) $("#agent-set-bmode").value = "headless";
          $("#agent-set-mode").value = "read";
          if ($("#agent-set-approval")) $("#agent-set-approval").value = "ask";
          $("#agent-set-upload").value = "off";
          $("#agent-set-auto").checked = true;
        }
        settingsDirty = false;
        $("#agent-settings-panel").requestSubmit();
      };
    });
    $("#agent-settings-panel").onsubmit = event => {
      event.preventDefault();
      const fb = $("#agent-set-feedback");
      if (fb) fb.hidden = true;
      load({
        action: "save_settings",
        primary_host: $("#agent-set-primary").value,
        backup_host: $("#agent-set-backup").value,
        browser_mode: $("#agent-set-bmode") ? $("#agent-set-bmode").value : "interactive",
        access_mode: $("#agent-set-mode").value,
        approval_mode: $("#agent-set-approval") ? $("#agent-set-approval").value : "ask",
        upload_policy: $("#agent-set-upload").value,
        upload_max_mb: Number($("#agent-set-maxmb").value || 25),
        auto_approve_tasks: $("#agent-set-auto").checked,
      });
    };
  }
  if ($("#agent-pair-btn")) $("#agent-pair-btn").onclick = () => {
    load({
      action: "pair_request",
      host: $("#agent-set-primary").value,
      access_mode: $("#agent-set-mode").value,
    });
  };

  browserButton.onclick = $("#expand-agent-tab").onclick = expand;
  $("#hide-agent-tab").onclick = () => { dismissed = true; preview.hidden = true; };
  function owner(action, data = {}) {
    if (!current || (action !== "take" && !control?.mine)) return;
    if (!["release","take"].includes(action) && (stale || !navigator.onLine || Date.now()-lastContact>12000)) {
      feedback("Waiting for a current frame. Your input was not sent.");
      load();
      return;
    }
    return load({action, tab:current.tab, controlId:control?.id, ticket:control?.ticket, ...data});
  }
  if ($("#agent-preview-handoff")) $("#agent-preview-handoff").onclick = async () => {
    if (control?.mine) { await owner("release"); return; }
    if (!dialog.open) dialog.showModal();
    await owner("take");
  };
  $("#agent-take").onclick = () => owner("take");
  $("#agent-release").onclick = () => owner("release");
  if ($("#agent-done-continue")) $("#agent-done-continue").onclick = async () => {
    try { await owner("release"); } catch {}
    if (dialog.open) dialog.close();
    const msg = $("#message");
    if (msg && !msg.value.trim()) {
      msg.value = "I'm done in the browser — please continue.";
      $("#compose")?.requestSubmit?.();
    }
  };
  $("#focus-agent-tab").onclick = () => control?.mine ? owner("take") : load({action:"focus"});
  $("#agent-scroll-up").onclick = () => owner("scroll", {x:0.5,y:0.5,delta:-580});
  $("#agent-scroll-down").onclick = () => owner("scroll", {x:0.5,y:0.5,delta:580});
  $("#agent-fields").onclick = () => owner("fields");
  $("#agent-type-form").onsubmit = event => {
    event.preventDefault();
    owner("type", {field:$("#agent-field").value,text:$("#agent-input").value});
  };
  function framePoint(clientX, clientY) {
    if (stale || !navigator.onLine || Date.now()-lastContact>12000 || !control?.mine || !control.ticket || !frame.complete || !frame.naturalWidth ||
        !frame.currentSrc || new URL(frame.currentSrc).searchParams.get("frame") !== current?.revision) return null;
    // object-fit:contain may letterbox the desktop image in landscape.
    const rect = frame.getBoundingClientRect();
    const scale = Math.min(frame.clientWidth / frame.naturalWidth, frame.clientHeight / frame.naturalHeight);
    const w = frame.naturalWidth * scale, h = frame.naturalHeight * scale;
    const x = (clientX - rect.left - frame.clientLeft - (frame.clientWidth-w)/2) / w;
    const y = (clientY - rect.top - frame.clientTop - (frame.clientHeight-h)/2) / h;
    return x >= 0 && x < 1 && y >= 0 && y < 1 ? {x,y} : null;
  }
  let touch = null;
  frame.addEventListener("touchstart", event => {
    touch = null;
    if (event.touches.length !== 1) return;
    const finger = event.touches[0], point = framePoint(finger.clientX, finger.clientY);
    if (point) touch = {point, x:finger.clientX, y:finger.clientY, ticket:control.ticket};
  }, {passive:true});
  frame.addEventListener("touchcancel", () => { touch = null; });
  frame.addEventListener("touchend", event => {
    const start = touch;
    touch = null;
    if (!start || event.touches.length) return;
    event.preventDefault(); // A touch emits one remote action, including on WebViews that synthesize a click.
    if (start.ticket !== control?.ticket) return;
    const finger = event.changedTouches[0], dy = start.y - finger.clientY;
    const dx = start.x - finger.clientX;
    if (Math.abs(dy) >= 16 && Math.abs(dy) > Math.abs(dx)) {
      const delta = Math.max(-1000, Math.min(1000, Math.round(dy * frame.naturalHeight / frame.clientHeight)));
      owner("scroll", {...start.point, delta});
    } else if (Math.hypot(dx,dy) < 12) {
      owner("click", start.point);
    }
  }, {passive:false});
  frame.onclick = event => {
    const point = framePoint(event.clientX, event.clientY);
    if (point) owner("click", point);
  };
  phoneLink.onclick = () => {
    sessionStorage.setItem("desk.browser.bot." + state.deskId, bot.id);
    dialog.close();
  };
  $("#agent-open-form").onsubmit = event => {
    event.preventDefault();
    load({action:"open", url:address.value.trim()});
  };
  const tick = () => {
    if (!liveViewing()) return;
    if (current && !stale && Date.now()-lastContact>12000) draw(current,"Reconnecting to MeshChief…");
    load();
  };
  window.addEventListener("offline",()=>{lastContact=0; if(current) draw(current,"Reconnecting to MeshChief…");});
  window.addEventListener("online",tick);
  setInterval(tick, 3000);
  document.addEventListener("visibilitychange", tick);
  return {reset, sync, expand, enableFullPosting};
})();
function deskReceivePage(raw,title="",excerpt=""){
  const href=publicPage(raw);
  if(!href)return false;
  pendingSharedPage={href,title:String(title).slice(0,180),excerpt:String(excerpt).slice(0,1600)};
  if(deskBootReady && state.authenticated)showSharedPage();
  return true;
}
function showSharedPage(){
  if(!pendingSharedPage || !state.authenticated || !state.bots.length)return;
  const dialog=$("#share-page-dialog"),pick=$("#share-page-bot");
  pick.replaceChildren(...state.bots.map(b=>new Option(b.name,b.id)));
  const prior=sessionStorage.getItem("desk.browser.bot."+state.deskId);
  pick.value=[prior,state.bot?.id,state.resumeBot?.id,"home"].find(id=>state.bots.some(b=>b.id===id));
  $("#shared-page-url").textContent=[pendingSharedPage.title,pendingSharedPage.href].filter(Boolean).join(" · ");
  const preview=$("#shared-page-excerpt");preview.textContent=pendingSharedPage.excerpt;preview.hidden=!pendingSharedPage.excerpt;
  if(!dialog.open)dialog.showModal();
}
$("#share-page-dialog").addEventListener("close",()=>{pendingSharedPage=null;});
$("#add-shared-page").onclick=()=>action(async()=>{
  const page=pendingSharedPage,bot=state.bots.find(b=>b.id===$("#share-page-bot").value);
  if(!bot||!page)return;
  $("#share-page-dialog").close();
  if(state.bot?.id!==bot.id || $("#chat").hidden)await select(bot);
  if(state.bot?.id!==bot.id)return;
  const field=$("#message");
  const source=[page.title,page.href,page.excerpt && "\nPage excerpt:\n"+page.excerpt.split("\n").map(line=>"> "+line).join("\n")].filter(Boolean).join("\n");
  field.value+=(field.value.trim()?"\n\n":"")+source;
  field.dispatchEvent(new Event("input"));resize();
});
