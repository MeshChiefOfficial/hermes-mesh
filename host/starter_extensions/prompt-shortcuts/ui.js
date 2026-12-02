"use strict";
(() => {
  const sdk = window.HermesMeshExt;
  if (!sdk) return;
  const ID = "prompt-shortcuts";

  sdk.registerHomeCard(ID, async (slot) => {
    const data = await sdk.api(ID, "GET", "/summary");
    if (!data.show_home_widget) return;
    const card = document.createElement("section");
    card.className = "ext-card ps-card";
    card.dataset.ext = ID;
    const head = document.createElement("div");
    head.className = "ps-head";
    const title = document.createElement("strong");
    title.textContent = "Board Activity & Shortcuts";
    const meta = document.createElement("small");
    meta.textContent = `${data.shortcut_count} shortcuts ready`;
    head.append(title, meta);
    const metrics = document.createElement("div");
    metrics.className = "ps-metrics";
    for (const [label, value] of [["Completed", data.completed], ["Needs attention", data.blocked], ["Events", data.tracked_events]]) {
      const cell = document.createElement("div");
      const num = document.createElement("strong");
      num.textContent = String(value);
      const cap = document.createElement("small");
      cap.textContent = label;
      cell.append(num, cap);
      metrics.append(cell);
    }
    card.append(head, metrics);
    if (data.last_title) {
      const note = document.createElement("small");
      note.className = "ps-last";
      note.textContent = "Latest: " + data.last_title;
      card.append(note);
    }
    slot.append(card);
  });

  sdk.registerChatTool(ID, async (slot) => {
    const data = await sdk.api(ID, "GET", "/summary");
    const items = Array.isArray(data.shortcuts) ? data.shortcuts : [];
    if (!items.length) return;
    const bar = document.createElement("div");
    bar.className = "ps-shortcuts";
    bar.dataset.ext = ID;
    for (const prompt of items.slice(0, 6)) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "ps-chip";
      btn.textContent = prompt.length > 36 ? prompt.slice(0, 35) + "…" : prompt;
      btn.title = prompt;
      btn.onclick = () => sdk.insertPrompt(prompt);
      bar.append(btn);
    }
    slot.append(bar);
  });
})();
