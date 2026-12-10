"use strict";
(() => {
  const sdk = window.HermesMeshExt;
  if (!sdk) return;
  const ID = "remote-desktops";

  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = String(text);
    return n;
  };

  sdk.registerHomeCard(ID, async (slot) => {
    const root = el("section", "ext-card rd-root");
    root.dataset.ext = ID;
    slot.append(root);

    async function load() {
      root.replaceChildren(el("p", "rd-muted", "Loading remote desktops…"));
      try {
        const data = await sdk.api(ID, "GET", "/list");
        const rows = Array.isArray(data.desktops) ? data.desktops : [];
        root.replaceChildren();
        const head = el("div", "rd-head");
        head.append(el("strong", "", "Remote Desktops"));
        const addBtn = el("button", "rd-btn", "+ Connect");
        addBtn.type = "button";
        addBtn.onclick = () => sdk.insertPrompt(
          `Add a new VNC / websockify desktop entry to ${data.config_path || "state/remote-desktops.json"} so I can view it in Hermes Mesh's Remote Desktops card.`
        );
        head.append(addBtn);
        root.append(head);

        if (!rows.length) {
          root.append(el("p", "rd-muted", "No VNC desktops configured yet. Tap + Connect to have your bot wire one up."));
          return;
        }
        const list = el("div", "rd-list");
        for (const d of rows) {
          const item = el("div", "rd-item");
          const meta = el("div", "rd-meta");
          meta.append(el("strong", "", d.name), el("small", "", d.subtitle));
          const qs = new URLSearchParams({ port: String(d.port), name: d.name, path: d.path || "websockify" });
          if (d.host) qs.set("host", d.host);
          if (d.view_only) qs.set("view_only", "1");
          const a = el("a", "rd-btn", "View");
          a.href = `/desktop-viewer/desktop.html?${qs.toString()}`;
          a.target = "_blank";
          a.rel = "noopener noreferrer";
          item.append(meta, a);
          list.append(item);
        }
        root.append(list);
      } catch (err) {
        root.replaceChildren(el("p", "rd-muted", "Could not load desktops: " + err.message));
      }
    }
    load();
  });
})();
