"use strict";
(() => {
  const sdk = window.HermesMeshExt;
  if (!sdk) return;
  const ID = "remote-desktops";

  const KIND_LABELS = {
    vnc_container: "VNC Container",
    remote_pc: "Remote PC",
    meshchief_live: "MeshChief Live",
  };

  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  }

  sdk.registerHomeCard(ID, async (slot) => {
    const card = el("section", "ext-card rdv-card");
    card.dataset.ext = ID;
    slot.append(card);

    let showForm = false;
    let showGuide = false;

    async function render(force = false) {
      let data;
      try {
        data = await sdk.api(ID, "GET", force ? "/desktops?force=1" : "/desktops");
      } catch {
        card.replaceChildren(el("div", "rdv-head", "Remote Desktops & VNC unavailable"));
        return;
      }
      if (!data.show_home_card) {
        card.hidden = true;
        return;
      }
      card.hidden = false;
      card.replaceChildren();

      const head = el("div", "rdv-head");
      const titleWrap = el("div", "rdv-title-wrap");
      titleWrap.append(
        el("strong", "", "Remote Desktops & VNC"),
        el("small", "rdv-count", `${data.online_count || 0} / ${data.total_count || 0} online`)
      );
      const actions = el("div", "rdv-actions");
      const addBtn = el("button", "rdv-btn rdv-btn-accent", showForm ? "Cancel" : "+ Add");
      addBtn.type = "button";
      addBtn.onclick = () => { showForm = !showForm; render(false); };
      const refBtn = el("button", "rdv-btn", "↻");
      refBtn.type = "button";
      refBtn.title = "Refresh online status";
      refBtn.onclick = () => render(true);
      actions.append(addBtn, refBtn);
      head.append(titleWrap, actions);
      card.append(head);

      if (showForm) {
        const form = el("form", "rdv-form");
        const nameIn = el("input", "rdv-input");
        nameIn.placeholder = "Name (e.g. My PC or Browser Container)";
        nameIn.required = true;
        const kindSel = el("select", "rdv-input");
        for (const [val, lbl] of Object.entries(KIND_LABELS)) {
          kindSel.append(new Option(lbl, val));
        }
        const urlIn = el("input", "rdv-input");
        urlIn.type = "url";
        urlIn.placeholder = "noVNC / Desktop URL (https://host:6080/vnc.html)";
        urlIn.required = true;
        const noteIn = el("input", "rdv-input");
        noteIn.placeholder = "Optional note (e.g. Linux workstation)";
        const err = el("small", "rdv-err", "");
        err.hidden = true;
        const save = el("button", "rdv-btn rdv-btn-accent", "Save connection");
        save.type = "submit";
        form.onsubmit = async (e) => {
          e.preventDefault();
          err.hidden = true;
          const res = await sdk.api(ID, "POST", "/desktops", {
            name: nameIn.value.trim(),
            kind: kindSel.value,
            url: urlIn.value.trim(),
            note: noteIn.value.trim(),
          });
          if (!res || !res.ok) {
            err.textContent = (res && res.error) || "Could not save desktop.";
            err.hidden = false;
            return;
          }
          showForm = false;
          await render(true);
        };
        form.append(nameIn, kindSel, urlIn, noteIn, err, save);
        card.append(form);
      }

      const list = Array.isArray(data.desktops) ? data.desktops : [];
      if (!list.length) {
        const empty = el("div", "rdv-empty");
        empty.append(
          el("p", "", "No PCs or VNC containers connected yet. Add any noVNC / websockify URL or Docker desktop container.")
        );
        card.append(empty);
      } else {
        const ul = el("div", "rdv-list");
        for (const d of list) {
          const row = el("div", "rdv-row");
          const left = el("div", "rdv-row-main");
          const dot = el("span", "rdv-dot " + (d.online ? "is-on" : "is-off"));
          const info = el("div", "rdv-row-info");
          info.append(
            el("strong", "", d.name),
            el("small", "", [KIND_LABELS[d.kind] || d.kind, d.note].filter(Boolean).join(" · "))
          );
          left.append(dot, info);
          const right = el("div", "rdv-row-cta");
          const open = el("a", "rdv-link", "Open");
          open.href = d.url;
          open.target = "_blank";
          open.rel = "noopener noreferrer";
          const pin = el("button", "rdv-ico", d.pinned ? "★" : "☆");
          pin.type = "button";
          pin.title = d.pinned ? "Unpin" : "Pin to top";
          pin.onclick = async () => { await sdk.api(ID, "POST", "/desktops/pin", { id: d.id }); await render(false); };
          const del = el("button", "rdv-ico", "×");
          del.type = "button";
          del.title = "Remove";
          del.onclick = async () => { await sdk.api(ID, "POST", "/desktops/delete", { id: d.id }); await render(false); };
          right.append(open, pin, del);
          row.append(left, right);
          ul.append(row);
        }
        card.append(ul);
      }

      const foot = el("div", "rdv-foot");
      const guideBtn = el("button", "rdv-guide-btn", showGuide ? "Hide VNC setup guide" : "How to connect a VNC container or PC");
      guideBtn.type = "button";
      guideBtn.onclick = () => { showGuide = !showGuide; render(false); };
      foot.append(guideBtn);
      card.append(foot);

      if (showGuide) {
        const g = el("div", "rdv-guide");
        g.append(
          el("small", "", "1. Docker VNC / noVNC container (works anywhere):"),
          el("code", "", "docker run -d -p 6080:80 --shm-size=1g dorowu/ubuntu-desktop-lxde-vnc"),
          el("small", "", "2. Existing PC VNC server via websockify / noVNC:"),
          el("code", "", "websockify --web=/usr/share/novnc 6080 localhost:5900"),
          el("small", "", "3. Click + Add above and paste http://<host>:6080/vnc.html (or your Tailscale HTTPS URL).")
        );
        card.append(g);
      }
    }

    await render(false);
  });

  sdk.registerChatTool(ID, async (slot) => {
    const bar = el("div", "rdv-chat-bar");
    bar.dataset.ext = ID;
    const chip = el("button", "rdv-chip", "Check remote desktops");
    chip.type = "button";
    chip.onclick = () => sdk.insertPrompt("Check the status of my configured Remote Desktops & VNC containers and let me know which ones are online.");
    bar.append(chip);
    slot.append(bar);
  });
})();
