"use strict";

// Parse Markdown, then construct only the elements supported by the conversation.
const replyMarkdown = window.markdownit?.({html:false, linkify:true, breaks:false});
const loadedReplyImages = new Set();
const replyTags = new Set(["p","em","strong","s","blockquote","ol","ul","li","table","thead","tbody","tr","th","td","h1","h2","h3","h4","h5","h6"]);

let mediaLightboxDlg = null;
function openMediaLightbox(src, title, downloadHref) {
  if (!mediaLightboxDlg) {
    mediaLightboxDlg = document.createElement("dialog");
    mediaLightboxDlg.className = "media-lightbox";
    mediaLightboxDlg.addEventListener("click", (e) => {
      if (e.target === mediaLightboxDlg) mediaLightboxDlg.close();
    });
    document.body.append(mediaLightboxDlg);
  }
  mediaLightboxDlg.replaceChildren();
  const bar = el("div", "mlb-bar");
  bar.append(el("span", "mlb-title", title || "Image preview"));
  const acts = el("div", "mlb-acts");

  const img = document.createElement("img");
  img.className = "mlb-img";
  img.src = src;
  img.alt = title || "Image preview";
  img.draggable = false;

  const stage = el("div", "mlb-stage");
  stage.append(img);

  // Smooth pinch-to-zoom, 1-finger/mouse drag-to-pan, double-tap zoom, & wheel zoom
  // Renders at true native image resolution (no blurry low-res GPU bitmap lock)
  let baseW = 0, baseH = 0, scale = 1, tx = 0, ty = 0;
  const MIN_S = 1, MAX_S = 6;
  const computeBase = () => {
    const sw = Math.max(120, stage.clientWidth - 24);
    const sh = Math.max(120, stage.clientHeight - 24);
    const nw = img.naturalWidth || sw;
    const nh = img.naturalHeight || sh;
    const fit = Math.min(sw / nw, sh / nh, 1);
    baseW = Math.round(nw * fit);
    baseH = Math.round(nh * fit);
  };
  const applyTransform = () => {
    if (!baseW) computeBase();
    if (scale <= 1.01) { scale = 1; tx = 0; ty = 0; }
    // Set true pixel width/height at current zoom so browser rasterizes full native detail (crisp text!)
    img.style.width = Math.round(baseW * scale) + "px";
    img.style.height = Math.round(baseH * scale) + "px";
    img.style.transform = `translate3d(${Math.round(tx)}px, ${Math.round(ty)}px, 0)`;
    stage.style.cursor = scale > 1 ? "grab" : "zoom-in";
    zoomLbl.textContent = Math.round(scale * 100) + "%";
  };
  img.onload = () => { computeBase(); applyTransform(); };
  const setZoom = (nextScale, cx, cy) => {
    const prev = scale;
    scale = Math.max(MIN_S, Math.min(MAX_S, nextScale));
    if (scale === 1) { tx = 0; ty = 0; }
    else if (cx !== undefined && cy !== undefined) {
      const rect = stage.getBoundingClientRect();
      const ox = cx - (rect.left + rect.width / 2);
      const oy = cy - (rect.top + rect.height / 2);
      const ratio = scale / prev;
      tx = ox - (ox - tx) * ratio;
      ty = oy - (oy - ty) * ratio;
    }
    applyTransform();
  };

  const outBtn = el("button", "mlb-btn", "−");
  outBtn.type = "button"; outBtn.title = "Zoom out";
  outBtn.onclick = () => setZoom(scale / 1.45);

  const zoomLbl = el("button", "mlb-btn", "100%");
  zoomLbl.type = "button"; zoomLbl.title = "Toggle Fit / 250% zoom";
  zoomLbl.onclick = () => setZoom(scale > 1.1 ? 1 : 2.5);

  const inBtn = el("button", "mlb-btn", "+");
  inBtn.type = "button"; inBtn.title = "Zoom in";
  inBtn.onclick = () => setZoom(scale * 1.45);

  acts.append(outBtn, zoomLbl, inBtn);
  const fullLink = document.createElement("a");
  fullLink.className = "mlb-btn";
  fullLink.href = src;
  fullLink.target = "_blank";
  fullLink.rel = "noopener noreferrer";
  fullLink.textContent = "↗";
  fullLink.title = "Open full-resolution image in new tab";
  acts.append(fullLink);
  if (downloadHref) {
    const dl = document.createElement("a");
    dl.className = "mlb-btn";
    dl.href = downloadHref;
    dl.download = (title || "image").split("/").pop();
    dl.textContent = "⬇";
    dl.title = "Download";
    acts.append(dl);
  }
  const closeBtn = el("button", "mlb-btn mlb-close", "✕");
  closeBtn.type = "button";
  closeBtn.onclick = () => mediaLightboxDlg.close();
  acts.append(closeBtn);
  bar.append(acts);

  // Touch: 2-finger pinch-to-zoom + 1-finger pan + double-tap toggle
  let pinchDist = 0, pinchScale = 1, pinchMid = null;
  let dragStart = null, lastTap = 0;
  const dist = (a, b) => Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);

  stage.addEventListener("touchstart", (e) => {
    if (e.touches.length === 2) {
      e.preventDefault();
      pinchDist = dist(e.touches[0], e.touches[1]);
      pinchScale = scale;
      pinchMid = {
        x: (e.touches[0].clientX + e.touches[1].clientX) / 2,
        y: (e.touches[0].clientY + e.touches[1].clientY) / 2,
      };
      dragStart = null;
    } else if (e.touches.length === 1) {
      const now = Date.now();
      if (now - lastTap < 300) {
        e.preventDefault();
        setZoom(scale > 1.2 ? 1 : 2.6, e.touches[0].clientX, e.touches[0].clientY);
        lastTap = 0;
        dragStart = null;
        return;
      }
      lastTap = now;
      if (scale > 1) {
        e.preventDefault();
        dragStart = { x: e.touches[0].clientX - tx, y: e.touches[0].clientY - ty };
      }
    }
  }, { passive: false });

  stage.addEventListener("touchmove", (e) => {
    if (e.touches.length === 2 && pinchDist > 0) {
      e.preventDefault();
      const d = dist(e.touches[0], e.touches[1]);
      const midX = (e.touches[0].clientX + e.touches[1].clientX) / 2;
      const midY = (e.touches[0].clientY + e.touches[1].clientY) / 2;
      setZoom(pinchScale * (d / pinchDist), midX, midY);
      if (pinchMid) {
        tx += (midX - pinchMid.x) * 0.5;
        ty += (midY - pinchMid.y) * 0.5;
        pinchMid = { x: midX, y: midY };
        applyTransform();
      }
    } else if (e.touches.length === 1 && dragStart && scale > 1) {
      e.preventDefault();
      tx = e.touches[0].clientX - dragStart.x;
      ty = e.touches[0].clientY - dragStart.y;
      applyTransform();
    }
  }, { passive: false });

  stage.addEventListener("touchend", (e) => {
    if (e.touches.length < 2) { pinchDist = 0; pinchMid = null; }
    if (e.touches.length === 0) dragStart = null;
  });

  // Desktop: mouse drag-to-pan + wheel zoom + double-click toggle
  let mouseDrag = null;
  stage.addEventListener("mousedown", (e) => {
    if (scale <= 1) return;
    e.preventDefault();
    mouseDrag = { x: e.clientX - tx, y: e.clientY - ty };
    stage.style.cursor = "grabbing";
  });
  stage.addEventListener("mousemove", (e) => {
    if (!mouseDrag) return;
    tx = e.clientX - mouseDrag.x;
    ty = e.clientY - mouseDrag.y;
    applyTransform();
  });
  const endMouse = () => { mouseDrag = null; stage.style.cursor = scale > 1 ? "grab" : "zoom-in"; };
  stage.addEventListener("mouseup", endMouse);
  stage.addEventListener("mouseleave", endMouse);
  stage.addEventListener("dblclick", (e) => {
    setZoom(scale > 1.2 ? 1 : 2.6, e.clientX, e.clientY);
  });
  stage.addEventListener("wheel", (e) => {
    e.preventDefault();
    setZoom(scale * (e.deltaY < 0 ? 1.2 : 1 / 1.2), e.clientX, e.clientY);
  }, { passive: false });

  mediaLightboxDlg.append(bar, stage);
  applyTransform();
  if (!mediaLightboxDlg.open) mediaLightboxDlg.showModal();
}

function preprocessMediaLines(text, bot) {
  if (!text) return "";
  const wsMarker = bot && bot.id ? `/workspaces/${bot.id}/` : null;
  return String(text).replace(/(^|\n)[ \t]*MEDIA:([^\s\r\n]+)[ \t]*(?=\n|$)/g, (full, lead, rawPath) => {
    const cleaned = rawPath.trim().replace(/^[`'"<]+|[`'">]+$/g, "");
    if (!cleaned) return full;
    let target = cleaned;
    if (!/^https?:\/\//i.test(cleaned)) {
      if (wsMarker && cleaned.includes(wsMarker)) {
        target = cleaned.split(wsMarker)[1];
      } else if (cleaned.includes("/workspaces/")) {
        const after = cleaned.split("/workspaces/")[1] || "";
        const slash = after.indexOf("/");
        target = slash >= 0 ? after.slice(slash + 1) : cleaned.split("/").pop();
      } else if (cleaned.startsWith("/")) {
        target = cleaned.split("/").pop();
      } else {
        target = cleaned.replace(/^\.\//, "");
      }
    }
    const label = target.split("/").pop() || "Image";
    if (/\.(png|jpe?g|gif|webp|svg)(?:[?#].*)?$/i.test(target)) {
      return `${lead}\n![${label}](${target})\n`;
    }
    return `${lead}\n[${label}](${target})\n`;
  });
}

function replyTarget(raw, bot, fileTurn) {
  if (!raw || /[\u0000-\u001f\\]/.test(raw) || raw.startsWith("//")) return null;
  let u;
  try { u = new URL(raw, location.origin + "/"); } catch { return null; }
  if (!["http:","https:"].includes(u.protocol) || u.username || u.password) return null;
  if (u.origin !== location.origin) return {type:"web", href:u.href};
  const decision = /^#decisions\/([a-f0-9]{32})$/.exec(u.hash);
  if (u.pathname === "/" && !u.search && decision) return {type:"decision", id:decision[1], href:u.href};
  const plan = /^\/api\/plans\/([a-f0-9]{32})$/.exec(u.pathname);
  if (typeof plans!=="undefined" && plan && !u.search && !u.hash) return {type:"plan",id:plan[1],href:u.href};
  if (typeof plans!=="undefined" && /^\/api\/board\/plan\/[a-f0-9]{32}\/evidence\/[a-f0-9]{32}$/.test(u.pathname) && !u.search && !u.hash)
    return {type:"evidence",href:u.href};
  const files = url("files", bot);
  let name;
  if (u.pathname === files && [...u.searchParams.keys()].join() === "name") name = u.searchParams.get("name");
  else if (!/^(?:[a-z][a-z\d+.-]*:|[/#?])/i.test(raw)) {
    try { name = decodeURIComponent(raw.replace(/^\.\//, "")); } catch { return null; }
  }
  if (name && name.length <= 500 && name.split("/").length <= 16 &&
      name.split("/").every(p => p && !p.startsWith(".") && !/[\\\u0000-\u001f]/.test(p))) {
    return {type:"file", name, href:files+"?name="+encodeURIComponent(name)+(fileTurn?"&turn="+encodeURIComponent(fileTurn):"")};
  }
  return null;
}

function replyAnchor(dest) {
  const a=document.createElement("a");
  a.href=dest.href;
  if (dest.type==="decision") {
    a.onclick=e=>{e.preventDefault();action(()=>decisions.openCard(dest.id));};
  } else if (dest.type==="plan") {
    a.onclick=e=>{e.preventDefault();action(()=>plans.open(dest.id));};
  } else if (dest.type==="evidence") {
    a.download="plan-evidence.txt";
  } else if (dest.type==="file") {
    a.download=dest.name.split("/").pop();
  } else {
    a.target=embedded?"_self":"_blank";
    a.rel="noopener noreferrer";
    a.onclick=e=>{
      if(embedded && !hasMiniBrowser()){e.preventDefault();notice("Update the Android app to open links in the in-app browser.");return;}
      if(state.bot)sessionStorage.setItem("desk.browser.bot."+state.deskId,state.bot.id);};
  }
  return a;
}

function maybeHtmlPreviewPill(dest) {
  if (!dest || dest.type !== "file" || typeof openHtmlPreview !== "function") return null;
  if (!/\.(html?|svg)$/i.test(dest.name || "")) return null;
  const btn = el("button", "reply-file-preview-btn", "👁 Preview");
  btn.type = "button";
  btn.title = "Open interactive preview of " + dest.name;
  btn.onclick = async (e) => {
    e.preventDefault();
    e.stopPropagation();
    const orig = btn.textContent;
    btn.disabled = true;
    btn.textContent = "Loading…";
    try {
      const r = await fetch(dest.href, {cache:"no-store"});
      if (!r.ok) throw Error("Could not load file (" + r.status + ")");
      const html = await r.text();
      openHtmlPreview(html);
    } catch (err) {
      notice(err?.message || "Preview unavailable.");
    } finally {
      btn.disabled = false;
      btn.textContent = orig;
    }
  };
  return btn;
}

function replyImage(token,bot,turn,fileTurn) {
  const alt=token.content || "Image";
  const dest=replyTarget(token.attrGet("src"),bot,fileTurn);
  if (!dest || !["web","file"].includes(dest.type))return document.createTextNode(alt);
  const box=el("span","reply-media");
  const fname=dest.type==="file"?dest.name.split("/").pop():alt;
  const link=replyAnchor(dest);
  link.className="reply-media-dl";
  link.textContent=dest.type==="file"?("⬇ "+fname):"Open source";
  const local=dest.type==="file";
  const raster=local && /\.(png|jpe?g|gif|webp)$/i.test(dest.name);
  const isSvg=local && /\.svg$/i.test(dest.name);
  const key=JSON.stringify([bot.id,turn,dest.href]);
  function show(){
    const img=document.createElement("img");
    img.alt=alt;img.loading="lazy";img.decoding="async";img.referrerPolicy="no-referrer";
    img.title="Tap to zoom full-screen";
    img.className="reply-media-img";
    const previewUrl=local?(isSvg?dest.href:dest.href+"&preview=1"):dest.href;
    img.src=previewUrl;
    img.onclick=()=>openMediaLightbox(previewUrl, fname, dest.href);
    img.onerror=()=>{img.replaceWith(el("span","note","Image unavailable · "+alt));};
    const bar=el("span","reply-media-bar");
    const zoomBtn=el("button","reply-media-zoom","🔍 Zoom");
    zoomBtn.type="button";
    zoomBtn.onclick=()=>openMediaLightbox(previewUrl, fname, dest.href);
    bar.append(zoomBtn, link);
    box.replaceChildren(img, bar);
  }
  if(raster || isSvg || (!local && loadedReplyImages.has(key)))show();
  else if(!local && dest.href.startsWith("https://")) {
    const load=button("Show image · "+alt,()=>{
      loadedReplyImages.add(key);show();
    });
    box.append(load,link);
  } else box.append(link);
  return box;
}

function renderReply(parent,text,bot,turn,fileTurn) {
  if (!replyMarkdown) { parent.textContent=text; return; }
  parent.classList.add("reply-markdown");
  const prepared = preprocessMediaLines(text, bot);
  const stack=[parent];
  const pendingAfterLink=[];
  function append(tokens){
    for(const t of tokens){
      const current=stack[stack.length-1];
      if(t.type==="inline"){append(t.children||[]);continue;}
      if(t.type==="image"){current.append(replyImage(t,bot,turn,fileTurn));continue;}
      if(t.type==="fence" || t.type==="code_block"){
        const rawCode=t.content.replace(/\n$/,"");
        const lang=(t.info||"").trim().split(/\s+/)[0].toLowerCase();
        const isSvgCode=lang==="svg"||/^\s*<svg\b[\s\S]*<\/svg>\s*$/i.test(rawCode);
        if(isSvgCode){
          // Safe inline SVG diagram rendering via <img> data URI (scripts disabled inside <img>)
          const wrap=el("div","svg-inline-card");
          const dataUrl="data:image/svg+xml;charset=utf-8,"+encodeURIComponent(rawCode);
          const img=document.createElement("img");
          img.className="reply-media-img svg-inline-img";
          img.src=dataUrl;
          img.alt="SVG Diagram";
          img.title="Tap to zoom full-screen";
          img.onclick=()=>openMediaLightbox(dataUrl,"diagram.svg",dataUrl);
          const bar=el("div","reply-media-bar");
          const zBtn=el("button","reply-media-zoom","🔍 Zoom diagram");
          zBtn.type="button";
          zBtn.onclick=()=>openMediaLightbox(dataUrl,"diagram.svg",dataUrl);
          const dl=document.createElement("a");
          dl.className="reply-media-dl";
          dl.href=dataUrl;
          dl.download="diagram.svg";
          dl.textContent="⬇ SVG";
          bar.append(zBtn,dl);
          wrap.append(img,bar);
          current.append(wrap);
          continue;
        }
        const card=el("div","code-card");
        const bar=el("div","code-card-bar");
        bar.append(el("span","code-card-lang",lang||"code"));
        const acts=el("div","code-card-acts");
        const isHtml=lang==="html"||/^\s*(?:<!doctype\s+html|<html|<div\b|<section\b)/i.test(rawCode);
        if(isHtml && typeof openHtmlPreview==="function"){
          const pv=el("button","code-card-btn","👁 Preview");
          pv.type="button";
          pv.onclick=()=>openHtmlPreview(rawCode);
          acts.append(pv);
        }
        const cp=el("button","code-card-btn","📋 Copy");
        cp.type="button";
        cp.onclick=async()=>{
          try{await navigator.clipboard.writeText(rawCode);cp.textContent="Copied ✓";setTimeout(()=>{cp.textContent="📋 Copy";},1400);}
          catch{cp.textContent="Copy failed";setTimeout(()=>{cp.textContent="📋 Copy";},1400);}
        };
        acts.append(cp);
        bar.append(acts);
        const pre=el("pre");pre.append(el("code","",rawCode));
        card.append(bar,pre);
        current.append(card);continue;
      }
      if(t.type==="code_inline"){
        const codeEl=el("code","copyable-code",t.content);
        codeEl.title="Tap to copy";
        codeEl.onclick=async(e)=>{
          // If user is highlighting text, don't hijack
          try{if((window.getSelection?.()?.toString?.()||"").trim())return;}catch{}
          e.stopPropagation();
          const val=t.content;
          try{
            if(navigator.clipboard?.writeText)await navigator.clipboard.writeText(val);
            else{
              const ta=document.createElement("textarea");ta.value=val;ta.style.position="fixed";ta.style.opacity="0";
              document.body.append(ta);ta.select();document.execCommand("copy");ta.remove();
            }
            codeEl.classList.add("is-copied");
            try{navigator.vibrate?.(10);}catch{}
            if(typeof notice==="function")notice("Copied: "+(val.length>60?val.slice(0,57)+"…":val));
            setTimeout(()=>codeEl.classList.remove("is-copied"),1200);
          }catch{
            if(typeof notice==="function")notice("Could not copy.");
          }
        };
        current.append(codeEl);continue;
      }
      if(t.type==="softbreak" || t.type==="hardbreak"){current.append(el("br"));continue;}
      if(t.type==="hr"){current.append(el("hr"));continue;}
      if(t.nesting===1){
        let node;
        if(t.type==="link_open"){
          const dest=replyTarget(t.attrGet("href"),bot,fileTurn);
          node=dest?replyAnchor(dest):el("span");
          const pvPill=maybeHtmlPreviewPill(dest);
          pendingAfterLink.push(pvPill);
        }
        else if(replyTags.has(t.tag)){node=el(t.tag);}
        else node=el("span");
        if(t.tag==="ol" && t.attrGet("start"))node.start=Number(t.attrGet("start"));
        if(t.tag==="table"){
          const wrap=el("div","reply-table");wrap.tabIndex=0;wrap.setAttribute("role","region");
          wrap.setAttribute("aria-label","Scrollable table");current.append(wrap);wrap.append(node);
        }else current.append(node);
        stack.push(node);
      }else if(t.nesting===-1){
        if(stack.length>1)stack.pop();
        if(t.type==="link_close"){
          const pvPill=pendingAfterLink.pop();
          if(pvPill)stack[stack.length-1].append(" ",pvPill);
        }
      }
      else current.append(document.createTextNode(t.content || ""));
    }
  }
  append(replyMarkdown.parse(prepared,{}));
}
