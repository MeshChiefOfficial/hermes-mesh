/* Hermes Mesh v2.0 Features:
 * 1. Unified MCP Connectors Hub (MeshChief hero, categories, per-tool filter, token cost, paste-anything import)
 * 2. Cron Inbox (recent scheduled runs, filter, output preview, Continue in Chat)
 * 3. Prompt Cache Warm/Cold Indicator pill in Chat header
 * 4. Model Picker Cost/Tier badges
 */
(function () {
  'use strict';

  const esc = (s) =>
    String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');

  const fmtTok = (n) => {
    if (n == null || !Number.isFinite(n)) return '';
    if (n >= 1000) return `~${(n / 1000).toFixed(1)}k tok`;
    return `~${n} tok`;
  };

  const relTime = (iso) => {
    if (!iso) return '';
    const t = Date.parse(iso);
    if (!Number.isFinite(t)) return String(iso).slice(0, 16);
    const diff = Math.max(0, Math.floor((Date.now() - t) / 1000));
    if (diff < 60) return `${diff}s ago`;
    if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
    if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
    return `${Math.floor(diff / 86400)}d ago`;
  };

  async function apiJson(url, opts = {}) {
    const res = await fetch(url, {
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
      ...opts,
    });
    const text = await res.text();
    let data = {};
    try { data = text ? JSON.parse(text) : {}; } catch { data = { error: text }; }
    if (!res.ok) throw new Error(data.error || text || `HTTP ${res.status}`);
    return data;
  }

  function showToast(msg, isErr) {
    let el = document.getElementById('v2-toast');
    if (!el) {
      el = document.createElement('div');
      el.id = 'v2-toast';
      el.className = 'v2-toast';
      document.body.appendChild(el);
    }
    el.textContent = msg;
    el.classList.toggle('is-err', Boolean(isErr));
    el.classList.add('is-open');
    clearTimeout(el._t);
    el._t = setTimeout(() => el.classList.remove('is-open'), 3200);
  }

  function createModal(id, title, bodyHtml) {
    let ov = document.getElementById(id);
    if (ov) ov.remove();
    ov = document.createElement('div');
    ov.id = id;
    ov.className = 'v2-modal-backdrop';
    ov.innerHTML = `
      <div class="v2-modal" role="dialog" aria-modal="true" aria-label="${esc(title)}">
        <div class="v2-modal-head">
          <h3>${esc(title)}</h3>
          <button type="button" class="v2-close-btn" aria-label="Close">✕</button>
        </div>
        <div class="v2-modal-body">${bodyHtml}</div>
      </div>
    `;
    const close = () => ov.remove();
    ov.addEventListener('click', (e) => { if (e.target === ov) close(); });
    ov.querySelector('.v2-close-btn').addEventListener('click', close);
    document.body.appendChild(ov);
    return { ov, body: ov.querySelector('.v2-modal-body'), close };
  }

  // =========================================================================
  // 1. UNIFIED MCP CONNECTORS HUB
  // =========================================================================
  let mcpState = { data: null, category: 'all', expanded: {}, toolSearch: {}, showImport: false };

  async function openMcpHub() {
    const modal = createModal('v2-mcp-modal', '🔌 MCP Connectors Hub', '<div class="v2-loading">Loading connectors…</div>');
    try {
      mcpState.data = await apiJson('/api/mesh18/mcp');
      renderMcpHub(modal.body);
    } catch (e) {
      modal.body.innerHTML = `<div class="v2-err">Failed to load MCP connectors: ${esc(e.message)}</div>`;
    }
  }

  function renderMcpHub(container) {
    const d = mcpState.data;
    if (!d) return;
    const sum = d.summary || {};
    const cats = [
      ['all', 'All'],
      ['browser', 'Browser / MeshChief'],
      ['social', 'Social'],
      ['dev', 'Dev'],
      ['custom', 'Custom'],
    ];
    const filtered = (d.connectors || []).filter((c) => mcpState.category === 'all' || c.category === mcpState.category);

    const fleet = d.meshchief_fleet || {};
    const accBadge = fleet.account_email
      ? `<span class="v2-pill v2-pill-pin">👤 ${esc(fleet.account_email)}${fleet.account_plan ? ` · ${esc(fleet.account_plan)}` : ''}</span>`
      : '';
    const devicesHtml = (d.meshchief_devices || []).length
      ? `<div class="v2-mc-devices">${d.meshchief_devices
          .map((dev) => `<span class="v2-dev-pill ${dev.online === false ? 'is-off' : 'is-on'}">● ${esc(dev.label || dev.name || dev.id || 'Device')}</span>`)
          .join('')}</div>`
      : '';
    const profilesHtml = (fleet.profiles || []).length
      ? `<div class="v2-mc-profiles">${fleet.profiles
          .map((pr) => `
            <div class="v2-mc-prof-row">
              <span class="v2-prof-dot" style="background:${esc(pr.color || '#3b82f6')}"></span>
              <strong>${esc(pr.name)}</strong>
              <span class="v2-pill">${esc(pr.agent_mode || 'ask')}</span>
              <span class="v2-pill">${pr.agent_uploads ? 'Uploads On' : 'Uploads Off'}</span>
              <a class="v2-btn-sm v2-prof-live" href="${esc(pr.live_url)}" target="_blank" rel="noopener">Open Live ↗</a>
            </div>`)
          .join('')}</div>`
      : '';
    const fleetRecoveryHtml = fleet.recovery
      ? `<div class="v2-recovery-bar"><span>⚠️ ${esc(fleet.recovery.summary)}</span><button type="button" class="v2-btn-sm v2-btn-primary v2-mcp-test" data-srv="meshchief">${esc(fleet.recovery.action_label || 'Retry')}</button></div>`
      : '';

    const cardsHtml = filtered.length
      ? filtered.map((c) => {
          const p = c.probe || {};
          const tokBadge = p.est_tokens ? `<span class="v2-pill v2-pill-tok">${esc(fmtTok(p.est_tokens))}/call</span>` : '';
          const statusCls = !c.enabled ? 'is-muted' : p.ok === false ? 'is-err' : p.ok === true ? 'is-ok' : 'is-warn';
          const statusTxt = !c.enabled
            ? 'Disabled'
            : p.ok === true
              ? `Connected · ${p.enabled_tools}/${p.total_tools} tools${p.latency_ms ? ` · ${p.latency_ms}ms` : ''}`
              : p.ok === false
                ? `Error: ${p.error || 'failed'}`
                : 'Not tested yet';
          const isExp = Boolean(mcpState.expanded[c.name]);
          const q = (mcpState.toolSearch[c.name] || '').toLowerCase();
          const toolsList = (c.tools || []).filter((t) => !q || t.name.toLowerCase().includes(q) || (t.description || '').toLowerCase().includes(q));

          const drawerHtml = isExp
            ? `<div class="v2-tools-drawer" data-srv="${esc(c.name)}">
                <div class="v2-tools-bar">
                  <input type="search" class="v2-tool-search" data-srv="${esc(c.name)}" value="${esc(mcpState.toolSearch[c.name] || '')}" placeholder="Filter ${c.tools.length} tools…" />
                  <button type="button" class="v2-btn-sm v2-tools-all" data-srv="${esc(c.name)}">All</button>
                  <button type="button" class="v2-btn-sm v2-tools-none" data-srv="${esc(c.name)}">None</button>
                  <button type="button" class="v2-btn-sm v2-btn-primary v2-tools-save" data-srv="${esc(c.name)}">Save Filter</button>
                </div>
                ${toolsList.length
                  ? `<div class="v2-tools-grid">${toolsList
                      .map((t) => `
                        <label class="v2-tool-row">
                          <input type="checkbox" class="v2-tool-chk" data-srv="${esc(c.name)}" value="${esc(t.name)}" ${t.enabled ? 'checked' : ''} />
                          <span class="v2-tool-meta">
                            <strong>${esc(t.name)}</strong>
                            ${t.est_tokens ? `<span class="v2-tool-tok">${esc(fmtTok(t.est_tokens))}</span>` : ''}
                            ${t.description ? `<small>${esc(t.description)}</small>` : ''}
                          </span>
                        </label>`)
                      .join('')}</div>`
                  : `<div class="v2-empty">No tools discovered yet — tap <strong>Test</strong> to load tools and token costs.</div>`}
              </div>`
            : '';

          return `
            <div class="v2-mcp-card ${c.pinned ? 'is-pinned' : ''} ${c.enabled ? '' : 'is-disabled'}">
              <div class="v2-mcp-top">
                <div class="v2-mcp-info">
                  <div class="v2-mcp-title">
                    <strong>${esc(c.name)}</strong>
                    ${c.pinned ? '<span class="v2-pill v2-pill-pin">MeshChief Fleet</span>' : ''}
                    ${c.pinned ? accBadge : ''}
                    <span class="v2-pill">${esc(c.transport.toUpperCase())}</span>
                    ${tokBadge}
                  </div>
                  <div class="v2-mcp-endpoint">${esc(c.endpoint)}</div>
                  <div class="v2-mcp-status ${statusCls}">${esc(p.recovery ? p.recovery.summary : statusTxt)}</div>
                  ${c.pinned ? devicesHtml + profilesHtml + fleetRecoveryHtml : ''}
                </div>
                <div class="v2-mcp-actions">
                  <button type="button" class="v2-btn-sm v2-mcp-test" data-srv="${esc(c.name)}">Test</button>
                  <button type="button" class="v2-btn-sm v2-mcp-tools-btn" data-srv="${esc(c.name)}">Tools${p.total_tools ? ` (${p.enabled_tools}/${p.total_tools})` : ''}</button>
                  <button type="button" class="v2-btn-sm ${c.enabled ? 'v2-btn-on' : ''}" data-toggle="${esc(c.name)}" data-next="${c.enabled ? '0' : '1'}">${c.enabled ? 'On' : 'Off'}</button>
                  ${!c.pinned ? `<button type="button" class="v2-btn-sm v2-btn-danger" data-del="${esc(c.name)}" title="Remove">🗑</button>` : ''}
                </div>
              </div>
              ${drawerHtml}
            </div>`;
        }).join('')
      : '<div class="v2-empty">No connectors in this category.</div>';

    container.innerHTML = `
      <div class="v2-mcp-summary">
        <div><strong>${sum.enabled || 0}</strong> / ${sum.total || 0} active</div>
        <div><strong>${sum.total_enabled_tools || 0}</strong> enabled tools</div>
        <div><strong>${fmtTok(sum.est_tokens_per_call || 0) || '~0 tok'}</strong> / call</div>
        <button type="button" class="v2-btn-sm" id="v2-open-wizard">🧭 Setup Wizard</button>
        <button type="button" class="v2-btn-sm v2-btn-primary" id="v2-mcp-import-toggle">${mcpState.showImport ? 'Hide Import' : '+ Paste / Import'}</button>
      </div>
      ${mcpState.showImport ? `
        <div class="v2-import-box">
          <textarea id="v2-mcp-import-raw" rows="4" placeholder="Paste anything: mcp.json snippet, claude mcp add ..., npx -y @modelcontextprotocol/..., or https://.../mcp"></textarea>
          <div class="v2-import-actions">
            <span class="v2-hint">Auto-detects JSON, CLI commands, and HTTP URLs</span>
            <button type="button" class="v2-btn-sm v2-btn-primary" id="v2-mcp-import-submit">Import Connector</button>
          </div>
        </div>` : ''}
      <div class="v2-cat-pills">
        ${cats.map(([id, label]) => `<button type="button" class="v2-cat-pill ${mcpState.category === id ? 'is-active' : ''}" data-cat="${id}">${esc(label)}</button>`).join('')}
      </div>
      <div class="v2-mcp-list">${cardsHtml}</div>
    `;

    // Bind events
    container.querySelector('#v2-open-wizard')?.addEventListener('click', () => {
      document.getElementById('v2-mcp-modal')?.remove();
      openOnboardingWizard();
    });
    container.querySelector('#v2-mcp-import-toggle')?.addEventListener('click', () => {
      mcpState.showImport = !mcpState.showImport;
      renderMcpHub(container);
    });
    container.querySelector('#v2-mcp-import-submit')?.addEventListener('click', async () => {
      const raw = container.querySelector('#v2-mcp-import-raw')?.value || '';
      try {
        const res = await apiJson('/api/mesh18/mcp/import', { method: 'POST', body: JSON.stringify({ raw }) });
        showToast(`Imported: ${(res.imported || []).join(', ')}`);
        mcpState.showImport = false;
        mcpState.data = await apiJson('/api/mesh18/mcp');
        renderMcpHub(container);
      } catch (e) { showToast(e.message, true); }
    });
    container.querySelectorAll('.v2-cat-pill').forEach((btn) => {
      btn.addEventListener('click', () => {
        mcpState.category = btn.dataset.cat;
        renderMcpHub(container);
      });
    });
    container.querySelectorAll('[data-toggle]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const name = btn.dataset.toggle;
        const enabled = btn.dataset.next === '1';
        btn.disabled = true;
        try {
          await apiJson('/api/mesh18/mcp/toggle', { method: 'POST', body: JSON.stringify({ name, enabled }) });
          showToast(`${name} ${enabled ? 'enabled' : 'disabled'} — takes effect on next session`);
          mcpState.data = await apiJson('/api/mesh18/mcp');
          renderMcpHub(container);
        } catch (e) { showToast(e.message, true); btn.disabled = false; }
      });
    });
    container.querySelectorAll('.v2-mcp-test').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const name = btn.dataset.srv;
        btn.disabled = true;
        btn.textContent = 'Testing…';
        try {
          const r = await apiJson('/api/mesh18/mcp/test', { method: 'POST', body: JSON.stringify({ name }) });
          showToast(r.ok ? `${name}: ${r.total_tools} tools (${r.latency_ms}ms)` : `${name}: ${r.error}`, !r.ok);
          mcpState.data = await apiJson('/api/mesh18/mcp');
          renderMcpHub(container);
        } catch (e) { showToast(e.message, true); btn.disabled = false; btn.textContent = 'Test'; }
      });
    });
    container.querySelectorAll('.v2-mcp-tools-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const name = btn.dataset.srv;
        mcpState.expanded[name] = !mcpState.expanded[name];
        renderMcpHub(container);
      });
    });
    container.querySelectorAll('[data-del]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const name = btn.dataset.del;
        if (!confirm(`Remove MCP connector "${name}" from config.yaml?`)) return;
        try {
          await apiJson('/api/mesh18/mcp/delete', { method: 'POST', body: JSON.stringify({ name }) });
          showToast(`Removed ${name}`);
          mcpState.data = await apiJson('/api/mesh18/mcp');
          renderMcpHub(container);
        } catch (e) { showToast(e.message, true); }
      });
    });
    container.querySelectorAll('.v2-tool-search').forEach((inp) => {
      inp.addEventListener('input', () => {
        mcpState.toolSearch[inp.dataset.srv] = inp.value;
        renderMcpHub(container);
        const restored = container.querySelector(`.v2-tool-search[data-srv="${inp.dataset.srv}"]`);
        if (restored) { restored.focus(); restored.setSelectionRange(restored.value.length, restored.value.length); }
      });
    });
    container.querySelectorAll('.v2-tools-all').forEach((btn) => {
      btn.addEventListener('click', () => {
        container.querySelectorAll(`.v2-tool-chk[data-srv="${btn.dataset.srv}"]`).forEach((c) => { c.checked = true; });
      });
    });
    container.querySelectorAll('.v2-tools-none').forEach((btn) => {
      btn.addEventListener('click', () => {
        container.querySelectorAll(`.v2-tool-chk[data-srv="${btn.dataset.srv}"]`).forEach((c) => { c.checked = false; });
      });
    });
    container.querySelectorAll('.v2-tools-save').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const name = btn.dataset.srv;
        const srvObj = (mcpState.data.connectors || []).find((x) => x.name === name);
        const allToolNames = (srvObj?.tools || []).map((t) => t.name);
        const visibleChecks = new Map();
        container.querySelectorAll(`.v2-tool-chk[data-srv="${name}"]`).forEach((c) => { visibleChecks.set(c.value, c.checked); });
        const excluded = [];
        for (const tn of allToolNames) {
          const checked = visibleChecks.has(tn) ? visibleChecks.get(tn) : (srvObj.tools.find((t) => t.name === tn)?.enabled !== false);
          if (!checked) excluded.push(tn);
        }
        btn.disabled = true;
        try {
          await apiJson('/api/mesh18/mcp/tools', {
            method: 'POST',
            body: JSON.stringify({ name, include: null, exclude: excluded }),
          });
          showToast(`Saved tool filter for ${name} (${allToolNames.length - excluded.length}/${allToolNames.length} enabled)`);
          mcpState.data = await apiJson('/api/mesh18/mcp');
          renderMcpHub(container);
        } catch (e) { showToast(e.message, true); btn.disabled = false; }
      });
    });
  }

  // =========================================================================
  // 2. CRON INBOX & CONTINUE-IN-PLACE
  // =========================================================================
  let inboxState = { data: null, filter: 'all', expanded: {} };

  async function openCronInbox() {
    const modal = createModal('v2-inbox-modal', '📥 Cron Inbox', '<div class="v2-loading">Loading scheduled runs…</div>');
    try {
      inboxState.data = await apiJson('/api/mesh18/cron-inbox?limit=35');
      renderCronInbox(modal.body, modal.close);
    } catch (e) {
      modal.body.innerHTML = `<div class="v2-err">Failed to load Cron Inbox: ${esc(e.message)}</div>`;
    }
  }

  function renderCronInbox(container, closeModal) {
    const d = inboxState.data;
    if (!d) return;
    const items = (d.items || []).filter((i) => {
      if (inboxState.filter === 'failed') return i.status === 'failed' || i.status === 'missed';
      if (inboxState.filter === 'completed') return i.status === 'completed';
      if (inboxState.filter === 'running') return i.status === 'running' || i.status === 'claimed';
      return true;
    });

    container.innerHTML = `
      <div class="v2-cat-pills">
        ${[['all', `All (${(d.items || []).length})`], ['failed', `Failed (${d.summary?.failed || 0})`], ['completed', 'Completed'], ['running', 'Running']]
          .map(([k, lbl]) => `<button type="button" class="v2-cat-pill ${inboxState.filter === k ? 'is-active' : ''}" data-if="${k}">${esc(lbl)}</button>`)
          .join('')}
      </div>
      <div class="v2-inbox-list">
        ${items.length ? items.map((it) => {
          const isFail = it.status === 'failed' || it.status === 'missed';
          const isRun = it.status === 'running' || it.status === 'claimed';
          const exp = Boolean(inboxState.expanded[it.id]);
          const bodyText = it.error || it.preview || '(No output captured)';
          return `
            <div class="v2-inbox-item ${isFail ? 'is-fail' : isRun ? 'is-run' : 'is-ok'}">
              <div class="v2-inbox-top">
                <div class="v2-inbox-meta">
                  <span class="v2-status-dot"></span>
                  <strong>${esc(it.name)}</strong>
                  <span class="v2-pill">${esc(it.status)}</span>
                  <span class="v2-inbox-time">${esc(relTime(it.finished_at || it.started_at))}</span>
                </div>
                <div class="v2-inbox-btns">
                  <button type="button" class="v2-btn-sm v2-inbox-toggle" data-id="${esc(it.id)}">${exp ? 'Hide' : 'Output'}</button>
                  <button type="button" class="v2-btn-sm v2-btn-primary v2-inbox-cont" data-id="${esc(it.id)}">Continue →</button>
                </div>
              </div>
              ${exp ? `<pre class="v2-inbox-pre">${esc(bodyText)}</pre>` : `<div class="v2-inbox-snip">${esc(bodyText.slice(0, 140))}</div>`}
            </div>`;
        }).join('') : '<div class="v2-empty">No scheduled runs match this filter.</div>'}
      </div>
    `;

    container.querySelectorAll('[data-if]').forEach((b) => {
      b.addEventListener('click', () => { inboxState.filter = b.dataset.if; renderCronInbox(container, closeModal); });
    });
    container.querySelectorAll('.v2-inbox-toggle').forEach((b) => {
      b.addEventListener('click', () => { inboxState.expanded[b.dataset.id] = !inboxState.expanded[b.dataset.id]; renderCronInbox(container, closeModal); });
    });
    container.querySelectorAll('.v2-inbox-cont').forEach((b) => {
      b.addEventListener('click', () => {
        const it = (d.items || []).find((x) => x.id === b.dataset.id);
        if (!it) return;
        closeModal();
        // Open System Bot and pre-fill composer with the cron run context
        const sysCard = document.querySelector('[data-bot="system"], [data-id="system"]');
        if (sysCard) sysCard.click();
        setTimeout(() => {
          const ta = document.querySelector('#composer textarea, #chat-input, textarea[name="prompt"]');
          if (ta) {
            const snippet = (it.error || it.preview || '').slice(0, 400);
            ta.value = `Follow up on scheduled job "${it.name}" (${it.status}, ${it.finished_at || it.started_at || 'recent'}):\n\n${snippet}\n\n`;
            ta.focus();
            ta.dispatchEvent(new Event('input', { bubbles: true }));
          }
        }, 250);
      });
    });
  }

  // =========================================================================
  // 3. HOME TOOLBAR BUTTONS + 4. PROMPT CACHE PILL + 5. MODEL COST CHIPS
  // =========================================================================
  function injectToolbarButtons() {
    const bar = document.getElementById('m18-status-bar');
    if (!bar || document.getElementById('v2-btn-mcp')) return;
    const target = bar.querySelector('.m18-bar-right, .m18-status-actions') || bar;
    const mcpBtn = document.createElement('button');
    mcpBtn.id = 'v2-btn-mcp';
    mcpBtn.type = 'button';
    mcpBtn.className = 'm18-pill-btn v2-nav-pill';
    mcpBtn.textContent = '🔌 Connectors';
    mcpBtn.addEventListener('click', openMcpHub);

    const inboxBtn = document.createElement('button');
    inboxBtn.id = 'v2-btn-inbox';
    inboxBtn.type = 'button';
    inboxBtn.className = 'm18-pill-btn v2-nav-pill';
    inboxBtn.textContent = '📥 Inbox';
    inboxBtn.addEventListener('click', openCronInbox);

    target.prepend(inboxBtn);
    target.prepend(mcpBtn);
  }

  // Prompt cache warm/cold pill (5-min Anthropic/OpenAI prompt cache window)
  const CACHE_TTL_MS = 5 * 60 * 1000;
  let lastTurnAt = 0;

  function updatePromptCachePill() {
    const head = document.querySelector('#chat-head, .chat-head, header.thread-head');
    if (!head) return;
    let pill = document.getElementById('v2-cache-pill');
    if (!pill) {
      pill = document.createElement('span');
      pill.id = 'v2-cache-pill';
      pill.className = 'v2-cache-pill';
      head.appendChild(pill);
    }
    const msgs = document.querySelectorAll('.msg, .turn');
    if (!msgs.length) {
      pill.style.display = 'none';
      return;
    }
    pill.style.display = '';
    const rem = lastTurnAt ? lastTurnAt + CACHE_TTL_MS - Date.now() : -1;
    if (rem > 0) {
      const mins = Math.ceil(rem / 60000);
      pill.className = 'v2-cache-pill is-warm';
      pill.textContent = `🔥 Warm · ${mins}m`;
      pill.title = 'Prompt cache is warm — follow-up messages reuse cached context';
    } else {
      pill.className = 'v2-cache-pill is-cold';
      pill.textContent = '❄️ Cold';
      pill.title = 'Prompt cache expired — next message will re-warm context';
    }
  }

  // Model picker cost-tier labels
  function decorateModelPicker() {
    const sel = document.querySelector('#model-select, select.model-select, #chat-model');
    if (!sel || sel.dataset.v2CostDone === '1') return;
    if (!sel.options || sel.options.length < 2) return;
    for (const opt of sel.options) {
      const v = (opt.value || opt.textContent || '').toLowerCase();
      if (!v || opt.textContent.includes('·')) continue;
      if (v.includes(':free') || v.includes('free')) opt.textContent += ' · Free';
      else if (v.includes('flash') || v.includes('mini') || v.includes('haiku') || v.includes('nano')) opt.textContent += ' · ⚡ 0.3x';
      else if (v.includes('opus') || v.includes('pro') || v.includes('o1') || v.includes('o3')) opt.textContent += ' · 💎 3x';
      else if (v.includes('sonnet') || v.includes('gpt-5') || v.includes('gpt-6')) opt.textContent += ' · 1x';
    }
    sel.dataset.v2CostDone = '1';
  }

  // Track message activity for warm/cold cache indicator
  const origFetch = window.fetch;
  window.fetch = function (input, init) {
    const url = typeof input === 'string' ? input : (input && input.url) || '';
    if (url.includes('/thread') && init && String(init.method || 'GET').toUpperCase() === 'POST') {
      lastTurnAt = Date.now();
      setTimeout(updatePromptCachePill, 400);
    }
    return origFetch.apply(this, arguments);
  };

  // =========================================================================
  // 2B. 3-STEP GUIDED MESHCHIEF ONBOARDING WIZARD
  // =========================================================================
  let wizState = { status: null, signIn: null, pollTimer: null };

  async function openOnboardingWizard() {
    if (wizState.pollTimer) { clearInterval(wizState.pollTimer); wizState.pollTimer = null; }
    const modal = createModal('v2-wiz-modal', '🧭 MeshChief Quick Setup', '<div class="v2-loading">Checking MeshChief status…</div>');
    const origClose = modal.close;
    modal.close = () => {
      if (wizState.pollTimer) { clearInterval(wizState.pollTimer); wizState.pollTimer = null; }
      origClose();
    };
    try {
      wizState.status = await apiJson('/api/mesh18/onboarding/status');
      renderWizard(modal.body, modal.close);
    } catch (e) {
      modal.body.innerHTML = `<div class="v2-err">Could not check MeshChief status: ${esc(e.message)}</div>`;
    }
  }

  function renderWizard(container, closeModal) {
    const s = wizState.status || {};
    const step1Done = Boolean(s.installed && s.mcp_enabled);
    const step2Done = Boolean(s.signed_in);
    const step3Done = Boolean(s.probe_ok || (s.profiles || []).length > 0);
    const si = wizState.signIn;

    container.innerHTML = `
      <div class="v2-wiz-steps">
        <div class="v2-wiz-card ${step1Done ? 'is-done' : ''}">
          <div class="v2-wiz-head">
            <span class="v2-wiz-num">${step1Done ? '✓' : '1'}</span>
            <div>
              <strong>Install &amp; Connect MeshChief</strong>
              <div class="v2-hint">${step1Done ? `Connected (${esc(s.binary_path || 'MCP configured')})` : 'Wire MeshChief Browser into Hermes MCP in 1 tap.'}</div>
            </div>
          </div>
          <div class="v2-wiz-actions">
            ${!s.installed ? `<a class="v2-btn-sm v2-btn-primary" href="https://meshchief.com/download/" target="_blank" rel="noopener">Download MeshChief ↗</a>` : ''}
            ${!s.mcp_enabled ? `<button type="button" class="v2-btn-sm v2-btn-primary" id="v2-wiz-wire">Wire MCP Automatically</button>` : '<span class="v2-pill v2-btn-on">Ready</span>'}
          </div>
        </div>

        <div class="v2-wiz-card ${step2Done ? 'is-done' : ''}">
          <div class="v2-wiz-head">
            <span class="v2-wiz-num">${step2Done ? '✓' : '2'}</span>
            <div>
              <strong>Sign In to MeshChief Account</strong>
              <div class="v2-hint">${step2Done ? `Signed in as ${esc(s.account_email)}${s.account_plan ? ` (${esc(s.account_plan)})` : ''}` : 'Links this host to your phone &amp; your desktop PC PC automatically.'}</div>
            </div>
          </div>
          ${si && !si.linked && si.user_code ? `
            <div class="v2-wiz-code-box">
              <div class="v2-wiz-code">${esc(si.user_code)}</div>
              <a class="v2-btn-sm v2-btn-primary" href="${esc(si.url || 'https://meshchief.com/activate')}" target="_blank" rel="noopener">Activate on meshchief.com ↗</a>
              <div class="v2-hint">Waiting for approval… auto-refreshing every 3s</div>
            </div>` : ''}
          <div class="v2-wiz-actions">
            ${step2Done ? '<span class="v2-pill v2-btn-on">Signed In</span>' : `<button type="button" class="v2-btn-sm v2-btn-primary" id="v2-wiz-signin">Start 1-Tap Sign-In</button>`}
          </div>
        </div>

        <div class="v2-wiz-card ${step3Done ? 'is-done' : ''}">
          <div class="v2-wiz-head">
            <span class="v2-wiz-num">${step3Done ? '✓' : '3'}</span>
            <div>
              <strong>Verify Fleet &amp; Project Profiles</strong>
              <div class="v2-hint">${(s.devices || []).length} device(s) · ${(s.profiles || []).length} profile(s) · ${s.tool_count || 0} MCP tools</div>
            </div>
          </div>
          <div class="v2-wiz-actions">
            <button type="button" class="v2-btn-sm v2-btn-primary" id="v2-wiz-test">Test Browser Now</button>
          </div>
          <div class="v2-wiz-prof-add">
            <select id="v2-wiz-prof-dev" class="v2-tool-search" style="flex:0 1 150px;">
              <option value="">This server (local)</option>
              ${(s.devices || []).filter((d) => d.id && d.id !== 'host').map((d) => `<option value="${esc(d.name || d.id)}">${esc(d.label || d.name || d.id)}</option>`).join('')}
            </select>
            <input type="text" id="v2-wiz-prof-name" class="v2-tool-search" placeholder="New project profile (e.g. My Project Social)…" />
            <button type="button" class="v2-btn-sm v2-btn-primary" id="v2-wiz-prof-btn">+ Create</button>
          </div>
        </div>
      </div>
      <div class="v2-import-actions">
        <span class="v2-hint">${s.ready ? '✅ MeshChief is ready! Your bots can now drive browsers across your fleet.' : 'Complete steps 1–3 above to finish setup.'}</span>
        <button type="button" class="v2-btn-sm v2-btn-primary" id="v2-wiz-done">Done</button>
      </div>
    `;

    container.querySelector('#v2-wiz-done')?.addEventListener('click', closeModal);
    container.querySelector('#v2-wiz-wire')?.addEventListener('click', async (e) => {
      e.target.disabled = true;
      try {
        await apiJson('/api/mesh18/onboarding/wire', { method: 'POST', body: '{}' });
        showToast('MeshChief MCP wired into config.yaml!');
        wizState.status = await apiJson('/api/mesh18/onboarding/status');
        renderWizard(container, closeModal);
      } catch (err) { showToast(err.message, true); e.target.disabled = false; }
    });
    container.querySelector('#v2-wiz-signin')?.addEventListener('click', async (e) => {
      e.target.disabled = true;
      e.target.textContent = 'Starting…';
      try {
        wizState.signIn = await apiJson('/api/mesh18/onboarding/signin', { method: 'POST', body: '{}' });
        if (wizState.signIn.linked) {
          showToast('Already signed in!');
          wizState.status = await apiJson('/api/mesh18/onboarding/status');
        } else {
          if (wizState.pollTimer) clearInterval(wizState.pollTimer);
          wizState.pollTimer = setInterval(async () => {
            try {
              const st = await apiJson('/api/mesh18/onboarding/status');
              if (st.signed_in) {
                clearInterval(wizState.pollTimer);
                wizState.pollTimer = null;
                wizState.status = st;
                wizState.signIn = null;
                showToast(`Signed in as ${st.account_email}!`);
                renderWizard(container, closeModal);
              }
            } catch {}
          }, 3000);
        }
        renderWizard(container, closeModal);
      } catch (err) { showToast(err.message, true); e.target.disabled = false; e.target.textContent = 'Start 1-Tap Sign-In'; }
    });
    container.querySelector('#v2-wiz-test')?.addEventListener('click', async (e) => {
      e.target.disabled = true;
      e.target.textContent = 'Testing…';
      try {
        const r = await apiJson('/api/mesh18/mcp/test', { method: 'POST', body: JSON.stringify({ name: 'meshchief' }) });
        showToast(r.ok ? `MeshChief connected: ${r.total_tools} tools (${r.latency_ms}ms)` : `Test failed: ${r.error}`, !r.ok);
        wizState.status = await apiJson('/api/mesh18/onboarding/status');
        renderWizard(container, closeModal);
      } catch (err) { showToast(err.message, true); e.target.disabled = false; e.target.textContent = 'Test Browser Now'; }
    });
    container.querySelector('#v2-wiz-prof-btn')?.addEventListener('click', async (e) => {
      const inp = container.querySelector('#v2-wiz-prof-name');
      const devSel = container.querySelector('#v2-wiz-prof-dev');
      const name = (inp?.value || '').trim();
      const device = (devSel?.value || '').trim();
      if (!name) return showToast('Enter a profile name first.', true);
      e.target.disabled = true;
      try {
        await apiJson('/api/mesh18/onboarding/profile', { method: 'POST', body: JSON.stringify({ name, device }) });
        showToast(device ? `Created "${name}" on ${device} — approve agent access on ${device} or phone!` : `Created profile "${name}"!`);
        if (inp) inp.value = '';
        wizState.status = await apiJson('/api/mesh18/onboarding/status');
        renderWizard(container, closeModal);
      } catch (err) { showToast(err.message, true); e.target.disabled = false; }
    });
  }

  // =========================================================================
  // 2C. 1-TAP 60-SECOND MATCH-CODE PAIRING (NEW DEVICE + AUTO-POPUP APPROVER)
  // =========================================================================
  let pairReqPoll = null;
  const shownPairPopups = new Set();

  function injectGateOneTapPairing() {
    const gateCard = document.querySelector('#gate .gate-card');
    if (!gateCard || document.getElementById('v2-gate-onetap')) return;
    const box = document.createElement('div');
    box.id = 'v2-gate-onetap';
    box.className = 'v2-gate-onetap';
    box.innerHTML = `
      <div class="v2-gate-onetap-head">
        <strong>✨ Fastest way: 1-Tap Approval</strong>
        <p class="v2-hint">Tap below to pop up a 6-digit approval code on your already-paired phone or computer — no copying codes.</p>
      </div>
      <div id="v2-gate-onetap-body">
        <button type="button" class="v2-btn-sm v2-btn-primary" id="v2-gate-req-btn" style="width:100%;padding:10px 14px;font-size:14px;">Request 1-Tap Approval</button>
      </div>
    `;
    const form = gateCard.querySelector('#pair');
    if (form) gateCard.insertBefore(box, form);
    else gateCard.appendChild(box);

    box.querySelector('#v2-gate-req-btn')?.addEventListener('click', async () => {
      const labelInp = document.getElementById('device');
      const label = (labelInp?.value || '').trim();
      const bodyEl = document.getElementById('v2-gate-onetap-body');
      bodyEl.innerHTML = '<div class="v2-loading">Sending request to your paired devices…</div>';
      try {
        const req = await apiJson('/api/pair/request', { method: 'POST', body: JSON.stringify({ label }) });
        let left = Number(req.expires_in || 60);
        const renderPending = () => {
          bodyEl.innerHTML = `
            <div class="v2-wiz-code-box">
              <div class="v2-hint">Approve this code on your paired phone or computer:</div>
              <div class="v2-wiz-code">${esc(req.code)}</div>
              <div class="v2-hint">Expires in <strong>${left}s</strong> · Waiting for approval…</div>
            </div>
          `;
        };
        renderPending();
        if (pairReqPoll) clearInterval(pairReqPoll);
        pairReqPoll = setInterval(async () => {
          left = Math.max(0, left - 2);
          try {
            const p = await apiJson('/api/pair/poll', {
              method: 'POST',
              body: JSON.stringify({ id: req.id, secret: req.secret }),
            });
            if (p.status === 'approved' && p.paired) {
              clearInterval(pairReqPoll);
              pairReqPoll = null;
              bodyEl.innerHTML = '<div class="v2-wiz-code-box"><strong>✅ Approved! Opening Hermes Mesh…</strong></div>';
              setTimeout(() => location.reload(), 400);
              return;
            }
            if (p.status === 'denied') {
              clearInterval(pairReqPoll);
              pairReqPoll = null;
              bodyEl.innerHTML = '<div class="v2-err">Pairing request was denied.</div><button type="button" class="v2-btn-sm v2-btn-primary" onclick="location.reload()">Try Again</button>';
              return;
            }
            if (p.status === 'expired' || left <= 0) {
              clearInterval(pairReqPoll);
              pairReqPoll = null;
              bodyEl.innerHTML = '<div class="v2-err">Code expired after 60s.</div><button type="button" class="v2-btn-sm v2-btn-primary" onclick="location.reload()">Generate New Code</button>';
              return;
            }
            left = Number(p.expires_in ?? left);
            renderPending();
          } catch {}
        }, 2000);
      } catch (err) {
        bodyEl.innerHTML = `<div class="v2-err">${esc(err.message)}</div>`;
      }
    });
  }

  async function pollIncomingPairApprovals() {
    const home = document.getElementById('home');
    if (!home || home.hidden) return;
    if (document.getElementById('v2-pair-approve-modal')) return;
    try {
      const data = await apiJson('/api/pair/pending');
      const reqs = (data.requests || []).filter((r) => !shownPairPopups.has(r.id) && r.expires_in > 0);
      if (!reqs.length) return;
      const r = reqs[0];
      shownPairPopups.add(r.id);
      let left = Number(r.expires_in || 60);
      const modal = createModal(
        'v2-pair-approve-modal',
        '🔐 Pair New Device?',
        `
          <div class="v2-wiz-code-box">
            <div><strong>${esc(r.label)}</strong> wants to connect to Hermes Mesh.</div>
            <div class="v2-wiz-code">${esc(r.code)}</div>
            <div class="v2-hint" id="v2-pair-exp">Match this code on the new device · Expires in ${left}s</div>
          </div>
          <div class="v2-import-actions" style="justify-content:flex-end;">
            <button type="button" class="v2-btn-sm v2-btn-danger" id="v2-pair-deny">Deny</button>
            <button type="button" class="v2-btn-sm v2-btn-primary" id="v2-pair-allow">Approve &amp; Pair</button>
          </div>
        `
      );
      const timer = setInterval(() => {
        left = Math.max(0, left - 1);
        const expEl = document.getElementById('v2-pair-exp');
        if (!expEl) { clearInterval(timer); return; }
        if (left <= 0) {
          clearInterval(timer);
          modal.close();
          return;
        }
        expEl.textContent = `Match this code on the new device · Expires in ${left}s`;
      }, 1000);
      const decide = async (action) => {
        clearInterval(timer);
        try {
          await apiJson('/api/pair/decide', { method: 'POST', body: JSON.stringify({ id: r.id, action }) });
          showToast(action === 'approve' ? `Paired ${r.label}!` : `Denied ${r.label}.`);
        } catch (err) {
          showToast(err.message, true);
        }
        modal.close();
      };
      modal.body.querySelector('#v2-pair-deny')?.addEventListener('click', () => decide('deny'));
      modal.body.querySelector('#v2-pair-allow')?.addEventListener('click', () => decide('approve'));
    } catch {}
  }

  // Expose globally for other UI hooks
  window.HermesV2 = { openMcpHub, openCronInbox, openOnboardingWizard };

  // Lightweight observer to attach buttons & badges whenever DOM updates
  const tick = () => {
    injectGateOneTapPairing();
    updatePromptCachePill();
    decorateModelPicker();
  };
  setInterval(tick, 2000);
  setInterval(pollIncomingPairApprovals, 3500);
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', tick);
  else tick();
})();
