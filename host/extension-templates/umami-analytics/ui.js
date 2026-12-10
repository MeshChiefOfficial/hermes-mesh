"use strict";
(() => {
  const sdk = window.HermesMeshExt;
  if (!sdk) return;
  const ID = "umami-analytics";

  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = String(text);
    return n;
  };
  const fmt = (n) => (n === null || n === undefined ? "—" : Number(n).toLocaleString());

  sdk.registerHomeCard(ID, async (slot) => {
    const root = el("section", "ext-card ua-root");
    root.dataset.ext = ID;
    slot.append(root);

    async function load() {
      root.replaceChildren(el("p", "ua-muted", "Loading Umami analytics…"));
      try {
        const data = await sdk.api(ID, "GET", "/overview");
        root.replaceChildren();
        const head = el("div", "ua-head");
        head.append(el("strong", "", "Site Analytics (Umami)"));
        if (!data.configured) {
          const setupBtn = el("button", "ua-btn", "Setup with Bot");
          setupBtn.type = "button";
          setupBtn.onclick = () => sdk.insertPrompt(
            `Help me configure my self-hosted Umami analytics in ${data.config_path || "state/umami-analytics.json"} with {base_url, token, sites:[{id, name, domain, website_id}]}.`
          );
          head.append(setupBtn);
          root.append(head, el("p", "ua-muted", "Not configured yet. Tap Setup with Bot to connect your self-hosted Umami instance."));
          return;
        }
        head.append(el("span", "ua-pill" + (data.total_active > 0 ? " on" : ""), `${fmt(data.total_active)} live`));
        root.append(head);

        const grid = el("div", "ua-grid");
        for (const s of data.sites || []) {
          const card = el("div", "ua-site");
          const top = el("div", "ua-row");
          top.append(el("strong", "", s.name), el("span", "ua-pill" + (s.active > 0 ? " on" : ""), `${fmt(s.active)} now`));
          const dTxt = s.delta_7d_pct !== null && s.delta_7d_pct !== undefined
            ? ` (${s.delta_7d_pct > 0 ? "+" : ""}${s.delta_7d_pct}%)`
            : "";
          const sub = el("small", "ua-muted", `Today: ${fmt(s.visitors_today)} · 7d: ${fmt(s.visitors_7d)}${dTxt}${s.bounce_rate_7d !== null ? ` · ${s.bounce_rate_7d}% bounce` : ""}`);
          const ask = el("button", "ua-btn", "Ask Bot to Improve");
          ask.type = "button";
          ask.onclick = () => sdk.insertPrompt(
            `Analyze ${s.name} (7d: ${fmt(s.visitors_7d)} visitors${dTxt}, bounce ${s.bounce_rate_7d ?? "n/a"}%) and propose the highest-impact SEO and conversion improvements.`
          );
          card.append(top, sub, ask);
          grid.append(card);
        }
        root.append(grid);
      } catch (err) {
        root.replaceChildren(el("p", "ua-muted", "Analytics unavailable: " + err.message));
      }
    }
    load();
  });
})();
