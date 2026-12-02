"use strict";

let pendingSharedPage=null;
function publicPage(value) {
  try{
    const u=new URL(value);
    return ["https:","http:"].includes(u.protocol) && !u.username && !u.password && u.origin!==location.origin ? u.href : "";
  }catch{return "";}
}
function meshChiefUrl(href) {
  if (!href || hasMiniBrowser() || !/Android/i.test(navigator.userAgent)) return href;
  try {
    const u = new URL(href);
    const scheme = u.protocol.replace(":", "");
    const rest = u.host + u.pathname + u.search + u.hash;
    return `intent://${rest}#Intent;scheme=${scheme};action=android.intent.action.VIEW;category=android.intent.category.BROWSABLE;package=dev.orbit.companion;S.browser_fallback_url=${encodeURIComponent(href)};end`;
  } catch { return href; }
}
const browserButton=$("#open-browser");
function hasMiniBrowser(){return miniVersion && (+miniVersion[1]>1 || (+miniVersion[1]===1 && +miniVersion[2]>=6));}
const agentTab = (() => {
  const dialog = $("#agent-tab-dialog"), preview = $("#agent-preview");
  let bot = null, generation = 0, pending = null, hasTab = false, dismissed = false;
  const address = $("#agent-address"), frame = $("#agent-frame"), phoneLink = $("#phone-browser");
  let current = null, control = null, host = "", lastContact = 0, stale = true;

  function clearFields() {
    $("#agent-type-form").hidden = true;
    $("#agent-input").value = "";
    $("#agent-field").replaceChildren();
  }
  function feedback(message = "") {
    $("#agent-control-message").textContent = message;
    $("#agent-control-message").hidden = !message;
  }

  function image(selector, src) {
    const img = $(selector);
    if (src && img.getAttribute("src") !== src) img.src = src;
    if (!src) img.removeAttribute("src");
    img.hidden = !src;
  }

  function cleanNote(raw) {
    if (!raw) return "";
    if (/code:control_refused|no painted frame/i.test(raw))
      return "Live image paused on the host browser. Tap Show on host or open the page below.";
    if (/^MeshChief:\s*code:/i.test(raw))
      return raw.replace(/^MeshChief:\s*code:[a-z0-9_]+\s*/i, "").replace(/\s*See browser_guide.*$/i, "").trim() || "MeshChief could not capture a live image yet.";
    return raw;
  }

  function draw(tab, message) {
    const src = tab?.revision ? url("research-tab?frame=" + encodeURIComponent(tab.revision), bot) : "";
    const stamp = src ? new Date(tab.seen * 1000).toLocaleTimeString([], {hour:"numeric", minute:"2-digit", second:"2-digit"}) : "";
    const note = cleanNote(tab?.note);
    const status = message || note || (stamp ? "Captured " + stamp : "Tab is open — waiting for a live frame…");
    stale = !lastContact || Date.now()-lastContact>12000 || !navigator.onLine || Boolean(note);
    const ownerLabel = !tab ? "No active tab"
      : !src ? "Tab open · Tap to view"
      : stale ? (stamp ? "Last seen " + stamp : "Live frame paused")
      : control?.mine ? "You’re in control" : control ? "Another device has control"
      : tab?.driver==="agent" ? "Hermes is browsing" : "Ready for Hermes";
    const locationLabel = host==="localhost" || host==="127.0.0.1" || host==="[::1]" ? "Hermes host" : host;
    const heading = [ownerLabel,locationLabel].filter(Boolean).join(" · ");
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
      handoff.disabled = !!pending?.write || (stale && !control?.mine);
    }
    $("#agent-page-title").textContent = tab ? title : "";
    $("#agent-page-url").textContent = tab?.url || "";
    $("#agent-tab-status").textContent = status;
    const mine = !!control?.mine;
    const href = publicPage(tab?.url);
    phoneLink.hidden = !href;
    if (href) {
      const targetHref = meshChiefUrl(href);
      phoneLink.href = targetHref;
      if (hasMiniBrowser() || targetHref.startsWith("intent://")) phoneLink.removeAttribute("target");
      else phoneLink.setAttribute("target", "_blank");
      phoneLink.textContent = targetHref.startsWith("intent://") ? "Open in MeshChief" : "Open in browser";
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
    $("#agent-take").disabled = stale && !!src;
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
    host = ""; lastContact = 0;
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

  async function load(command) {
    if (!visible() || (!command && pending)) return;
    if (command && pending?.write) return;
    const token = {gen:generation, write:!!command};
    pending = token;
    if (command) {
      feedback();
      $("#agent-open-form button").disabled = $("#focus-agent-tab").disabled = true;
      $("#agent-tab-status").textContent = "Contacting MeshChief…";
    }
    try {
      const result = await api(url("research-tab" + (command ? "" : "?refresh=1"), bot), command);
      if (pending !== token || generation !== token.gen) return;
      if (result.tab?.url !== current?.url || result.control?.id !== control?.id) clearFields();
      lastContact = Date.now();
      host = result.host || "";
      current = result.tab;
      control = result.control;
      if (result.fields) {
        const choices = result.fields.map(f => new Option(f.label, f.id));
        $("#agent-field").replaceChildren(...choices);
        $("#agent-type-form").hidden = !choices.length;
        if (!choices.length) feedback("This page has no editable text fields available through MeshChief.");
      }
      if (command?.action === "type") clearFields();
      hasTab = !!result.tab;
      draw(result.tab, result.tab ? "" : result.configured
        ? "Ask this bot to research a question, or open a page below."
        : "Connect MeshChief in this host’s Hermes MCP settings to see its tab here.");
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
  function expand() {
    if (!bot) return;
    dismissed = false;
    if (!dialog.open) dialog.showModal();
    load();
  }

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
    if (current && !stale && Date.now()-lastContact>12000) draw(current,"Reconnecting to MeshChief…");
    if (dialog.open || (hasTab && !dismissed)) load();
  };
  window.addEventListener("offline",()=>{lastContact=0; if(current) draw(current,"Reconnecting to MeshChief…");});
  window.addEventListener("online",tick);
  setInterval(tick, 3000);
  document.addEventListener("visibilitychange", tick);
  return {reset, sync};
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
