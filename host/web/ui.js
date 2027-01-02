"use strict";
const $=selector=>document.querySelector(selector);
const miniVersion=/ (?:HermesMesh|FermisMesh)\/(\d+)\.(\d+)/.exec(navigator.userAgent);
const embedded=!!miniVersion;
const state={bot:null,bots:[],studioBots:[],extensions:{safe_mode:false,installed:[],staged:[]},appSettings:{},decisions:{open_decisions:[],resolved_decisions:[],permissions:[],attention:[],recent:[],count:0},digest:{briefing:null,since_brief:[]},transport:"local",meshchief:false,voiceLocal:false,ttsLocal:false,ready:false,authenticated:false,deskId:location.host};
const deskBootReady=true;
let generation=0, refreshSeq=0, lastView="", rosterView="", decisionsSig="", digestSig="", extSig="", activeTab="bots", kanbanTab="", showAllBots=false, botRosterMode=(localStorage.getItem("hermes-mesh.roster-mode")||"latest"), activeThreadId="", botThreads=[], threadAutoLanded=false, pendingAttachments=[], voiceRec=null, mediaRec=null, callActive=false, callWaitingTurn="", callSpokeTurn="", callStage="idle", noticeTimer=null, speakingId="", turns=[], cards=[], botDecisions=[], pending=false, timer, liveSource=null, liveDirty=false, planMode=false;
const extRegistry={homeCards:new Map(),chatTools:new Map(),scripts:new Set(),styles:new Set()};
window.HermesMeshExt={
  registerHomeCard(id,fn){extRegistry.homeCards.set(id,fn);if(!$("#home").hidden)mountHomeExtensions();},
  registerChatTool(id,fn){extRegistry.chatTools.set(id,fn);if(!$("#chat").hidden)mountChatExtensions();},
  api(id,method,subPath,body){
    const path="/api/ext/"+encodeURIComponent(id)+"/"+String(subPath||"").replace(/^\/+/,"");
    const opts={method:method||"GET",cache:"no-store"};
    if(body!==undefined){opts.headers={"Content-Type":"application/json"};opts.body=JSON.stringify(body);}
    return fetch(path,opts).then(async r=>{if(!r.ok)throw Error((await r.text()).slice(0,300));return r.json();});
  },
  insertPrompt(text){const field=$("#message");if(!field)return;field.value=text;field.dispatchEvent(new Event("input"));resize();field.focus();},
};
let device="", memory="", initialNote="", active=null, connection="checking", hostReachable=false;
const probing=new Map();
const inDelivery=new Set();
function closeLive(){if(liveSource){liveSource.close();liveSource=null;}liveDirty=false;}
function openLive(){
  if(liveSource||!window.EventSource||!state.authenticated||document.hidden||!navigator.onLine)return;
  const source=new EventSource("/api/live");
  liveSource=source;
  source.onmessage=()=>{
    if(source!==liveSource)return;
    liveDirty=true;
    if(!pending)sync();
  };
  source.onerror=()=>{if(source===liveSource&&source.readyState===EventSource.CLOSED)liveSource=null;};
}
function localKey(kind,botId=""){return "hermes-mesh."+device+"."+kind+"."+botId;}
function outbox(bot){return JSON.parse(localStorage.getItem(localKey("send",bot.id))||"null");}
function locked(key,fn){return navigator.locks?navigator.locks.request(key,fn):Promise.resolve().then(fn);}
function forgetDevice(){
  const last=device||localStorage.getItem("hermes-mesh.device");
  if(last)for(const key of Object.keys(localStorage))if(key.startsWith("hermes-mesh."+last+"."))localStorage.removeItem(key);
  localStorage.removeItem("hermes-mesh.device");
}
function drawWaiting(){
  const item=state.bot&&device&&outbox(state.bot);
  const q=Array.isArray(state.queue)?state.queue:[];
  const busy=!!active||connection==="working";
  const box=$("#waiting");
  const hasAny=!!item||q.length>0;
  box.hidden=!hasAny;
  $("#send").disabled=!state.bot||!!item;
  const cancelBtn=$("#cancel-send");
  const steerBtn=$("#steer-send");
  let listEl=box.querySelector(".queue-list");
  if(item){
    if(listEl)listEl.remove();
    cancelBtn.hidden=item.attempted;
    cancelBtn.textContent="Edit";
    if(steerBtn)steerBtn.hidden=item.attempted||!busy;
    const label=item.attempted?"Sending…":busy?"Queued next":"Waiting to send";
    $("#waiting span").textContent=label+" · "+item.payload.message.replace(/\s+/g," ").trim().slice(0,72);
    return;
  }
  if(q.length>0){
    const first=q[0];
    const preview=String(first.message||"").replace(/\s+/g," ").trim().slice(0,68);
    const thPrefix=first.thread_title&&first.thread_title!=="General"?`[${first.thread_title}] `:"";
    $("#waiting span").textContent=(q.length>1?`Queued (${q.length}) · `:"Queued next · ")+thPrefix+preview;
    if(steerBtn)steerBtn.hidden=!busy;
    cancelBtn.hidden=false;
    cancelBtn.textContent=q.length>1?"Remove 1st":"Cancel";
    if(q.length>1){
      if(!listEl){listEl=el("div","queue-list");box.append(listEl);}
      listEl.replaceChildren(...q.map((qi,idx)=>{
        const row=el("div","queue-row");
        const tag=el("span","queue-tag",`${idx+1}. ${qi.thread_title||"General"}`);
        const txt=el("span","queue-txt",String(qi.message||"").replace(/\s+/g," ").trim().slice(0,72));
        const rm=el("button","queue-rm","×");
        rm.type="button";rm.title="Remove from queue";
        rm.onclick=ev=>{ev.stopPropagation();action(async()=>{await api(url("queue/"+encodeURIComponent(qi.id),state.bot),undefined,"DELETE");await sync();});};
        row.append(tag,txt,rm);
        return row;
      }));
    }else if(listEl){
      listEl.remove();
    }
  }else if(listEl){
    listEl.remove();
  }
}
function showConnection(value){
  connection=value;
  const title=state.bot?.name||"Hermes";
  $("#project-ready").textContent=value==="ready"?"Ready":value==="working"?"Working":
    value==="unavailable"?"Hermes unavailable":value==="offline"?"Can’t reach server · Check Tailscale":"Connecting to "+title+"…";
  drawWaiting();
}
function offline(){
  closeLive();
  hostReachable=false;const c=$("#connection");c.textContent="Can’t reach server · Check Tailscale";c.className="conn-pill warn";
  $("#retry").hidden=false;
  if(state.bot)showConnection("offline");
}
function el(tag,cls="",text=""){const n=document.createElement(tag);n.className=cls;n.textContent=text;return n;}
function button(label,fn,cls=""){const b=el("button",cls,label);b.type="button";b.onclick=()=>action(fn);return b;}
function url(path,bot=state.bot){return "/api/bots/"+encodeURIComponent(bot.id)+"/"+path;}
function notice(msg=""){
  const elN=$("#notice");if(!elN)return;
  elN.textContent=msg;
  clearTimeout(noticeTimer);
  if(msg)noticeTimer=setTimeout(()=>{if(elN.textContent===msg)elN.textContent="";},3500);
}
async function action(fn){try{notice();await fn();}catch(e){notice(e.message);}}
async function api(path,body){
  const r=await fetch(path,{method:body===undefined?"GET":"POST",headers:body===undefined?{}:{"Content-Type":"application/json"},body:body===undefined?undefined:JSON.stringify(body),cache:"no-store"});
  if(!r.ok){
    if(r.status===401 && path!=="/api/pair"){gate();const err=Error("Pair this device to continue.");err.status=401;throw err;}
    const err=Error((await r.text()).slice(0,400));err.status=r.status;throw err;
  }
  return r.json();
}
function gate(){
  closeLive();
  forgetDevice();device="";
  {
    for(const key of Object.keys(sessionStorage))
      if(key==="bot"||key.startsWith("draft.")||key.startsWith("pending."))sessionStorage.removeItem(key);
  }
  for(const dialog of document.querySelectorAll("dialog[open]"))dialog.close();
  rosterView="";active=null;memory="";probing.clear();turns=[];cards=[];state.bots=[];agentTab.reset();$("#projects").replaceChildren();$("#lanes").replaceChildren();$("#message").value="";
  generation++;state.authenticated=false;state.bot=null;activeThreadId="";botThreads=[];lastView="";$("#thread").replaceChildren();$("#approvals").replaceChildren();
  hostReachable=true;const c=$("#connection");c.textContent="Ready to pair";c.className="conn-pill";$("#retry").hidden=true;
  if($("#desktop-welcome"))$("#desktop-welcome").hidden=true;
  if($("#new"))$("#new").hidden=true;
  $("#settings").hidden=$("#home").hidden=$("#chat").hidden=true;$("#gate").hidden=false;
}
function resize(){
  const field=$("#message");
  if(!field)return;
  field.style.height="auto";
  const h=Math.min(180,Math.max(44,field.scrollHeight));
  field.style.height=h+"px";
}
const decisions={openCard:()=>notice("This decision belongs to another workspace.")};
let anchor=null, anchorDismissed=false;
function setAnchor(value){
  anchor=value;
  if(value)anchorDismissed=false;
  const box=$("#reply-source");
  box.hidden=!value;
  const span=box.querySelector("span");
  if(span){
    if(value){
      const who=value.author?("Replying to "+value.author+": "):"Replying to ";
      span.textContent=who+(value.quote||value.label||"");
    }else span.textContent="";
  }
  if(state.bot){
    const key="draft.ref."+state.bot.id;
    if(value)sessionStorage.setItem(key,JSON.stringify(value));else sessionStorage.removeItem(key);
  }
}
function reference(t){return {id:t.id,revision:t.revision,label:(t.prompt||t.reply||"message").replace(/\s+/g," ").trim().slice(0,90)};}
function quoteReplyTo(t,fallbackText,kind="reply"){
  let sel="";
  try{sel=(window.getSelection?.()?.toString?.()||"").replace(/\s+/g," ").trim();}catch{}
  const base=(sel&&sel.length>=4?sel:String(fallbackText||"").replace(/[#*_`>[\]()]/g," ").replace(/\s+/g," ").trim());
  const snippet=base.slice(0,220)+(base.length>220?"…":"");
  const author=kind==="prompt"?"You":(state.bot?.name||"Bot");
  setAnchor({id:t.id,revision:t.revision,label:snippet.slice(0,90),quote:snippet,author});
  const msg=$("#message");
  if(msg){msg.focus();resize();}
}

/* Native-style long-press (mobile) & right-click / ⋯ (desktop) message action sheet */
let msgSheetDlg=null;
function openMessageSheet(t, text, kind){
  if(!t||!state.bot)return;
  const cleanText=String(text||"").trim();
  if(!msgSheetDlg){
    msgSheetDlg=el("dialog","msg-sheet");
    msgSheetDlg.id="msg-action-sheet";
    msgSheetDlg.addEventListener("click",(e)=>{if(e.target===msgSheetDlg)msgSheetDlg.close();});
    document.body.append(msgSheetDlg);
  }
  msgSheetDlg.replaceChildren();
  const card=el("div","msg-sheet-card");
  const head=el("div","msg-sheet-head");
  const prev=cleanText.replace(/\s+/g," ").slice(0,110);
  head.append(
    el("span","msg-sheet-kind",kind==="prompt"?"Your message":"Bot reply"),
    el("button","msg-sheet-close","✕")
  );
  head.querySelector(".msg-sheet-close").type="button";
  head.querySelector(".msg-sheet-close").onclick=()=>msgSheetDlg.close();
  card.append(head);
  if(prev)card.append(el("p","msg-sheet-preview",prev+(cleanText.length>110?"…":"")));

  const list=el("div","msg-sheet-list");
  const addAct=(icon,label,fn,cls="")=>{
    const b=el("button","msg-sheet-btn"+(cls?" "+cls:""));
    b.type="button";
    b.append(el("span","msg-sheet-ico",icon),el("span","",label));
    b.onclick=fn;
    list.append(b);
    return b;
  };

  addAct("↩","Reply to this message",()=>{
    setAnchor(reference(t));
    msgSheetDlg.close();
    const msg=$("#message");
    if(msg){msg.focus();resize();}
  });

  if(cleanText){
    addAct("📋","Copy text",async()=>{
      try{
        if(navigator.clipboard?.writeText)await navigator.clipboard.writeText(cleanText);
        notice("Copied message.");
      }catch{notice("Could not copy.");}
      msgSheetDlg.close();
    });
  }

  if((t.prompt||"").trim()){
    addAct("↻","Retry / re-send prompt",()=>{
      msgSheetDlg.close();
      const msg=$("#message");
      if(msg){msg.value=t.prompt.trim();resize();$("#compose")?.requestSubmit?.();}
    });
  }

  if(cleanText){
    addAct("✦","Quote into composer",()=>{
      msgSheetDlg.close();
      const msg=$("#message");
      if(msg){
        const quote="> "+cleanText.replace(/\s+/g," ").slice(0,220)+"\n\n";
        msg.value=quote+(msg.value||"");
        resize();
        msg.focus();
      }
    });
  }

  if(state.bot?.kind==="project"){
    addAct("🌿","Branch into new thread",()=>{
      msgSheetDlg.close();
      openThreadDialog({mode:"branch",branchTurn:t,branchText:cleanText});
    });
    addAct("🤝","Assign to another bot",()=>{
      msgSheetDlg.close();
      openHandoffDialog(cleanText||t.prompt||"");
    });
  }

  if(window.speechSynthesis&&cleanText.length>15){
    addAct("🔊",speakingId===t.id?"Stop reading aloud":"Read aloud",()=>{
      if(speakingId===t.id){speechSynthesis.cancel();speakingId="";}
      else{
        speechSynthesis.cancel();
        const u=new SpeechSynthesisUtterance(cleanText.replace(/[#*_`>[\]()]/g," ").slice(0,3000));
        speakingId=t.id;
        u.onend=u.onerror=()=>{speakingId="";};
        speechSynthesis.speak(u);
      }
      msgSheetDlg.close();
    });
  }

  if(t.state!=="queued"&&t.state!=="working"&&t.state!=="running"){
    let armed=false;
    const delBtn=addAct("🗑","Delete message",async()=>{
      if(!armed){
        armed=true;
        delBtn.querySelector("span:last-child").textContent="Tap again to confirm delete";
        delBtn.classList.add("is-armed");
        return;
      }
      delBtn.disabled=true;
      try{
        await api(`/api/bots/${encodeURIComponent(state.bot.id)}/turns/${encodeURIComponent(t.id)}/delete`,{});
        if(anchor&&anchor.id===t.id)setAnchor(null);
        msgSheetDlg.close();
        notice("Message deleted.");
        await refresh();
      }catch(err){
        delBtn.disabled=false;
        notice("Delete failed: "+(err?.message||"error"));
      }
    },"danger");
  }

  card.append(list);
  msgSheetDlg.append(card);
  if(!msgSheetDlg.open)msgSheetDlg.showModal();
}

function attachMessageActions(node, t, text, kind){
  if(!node||!t)return;
  node.classList.add("has-msg-actions");
  // On bot replies, let mobile users natively long-press to highlight & copy partial text
  // (bot replies already have the visible ↩ Reply · Copy · Read aloud · ⋯ bar right underneath).
  if(kind!=="reply"){
    let lpTimer=null, sx=0, sy=0;
    const cancel=()=>{if(lpTimer){clearTimeout(lpTimer);lpTimer=null;}};
    node.addEventListener("touchstart",(e)=>{
      if(e.touches.length!==1)return;
      if(e.target.closest("a,button,input,textarea,select,summary,code"))return;
      sx=e.touches[0].clientX; sy=e.touches[0].clientY;
      cancel();
      lpTimer=setTimeout(()=>{
        lpTimer=null;
        try{if((window.getSelection?.()?.toString?.()||"").trim())return;}catch{}
        try{navigator.vibrate?.(12);}catch{}
        openMessageSheet(t, text, kind);
      }, 650);
    },{passive:true});
    node.addEventListener("touchmove",(e)=>{
      if(!lpTimer||!e.touches.length)return;
      if(Math.hypot(e.touches[0].clientX-sx, e.touches[0].clientY-sy)>10)cancel();
    },{passive:true});
    node.addEventListener("touchend",cancel,{passive:true});
    node.addEventListener("touchcancel",cancel,{passive:true});
  }
  node.addEventListener("contextmenu",(e)=>{
    if(e.target.closest("a,button,input,textarea"))return;
    const sel=(window.getSelection?.()?.toString()||"").trim();
    if(sel)return;
    e.preventDefault();
    openMessageSheet(t, text, kind);
  });
}
function visibleReference(){
  const bottom=Math.min(innerHeight,$("#compose").getBoundingClientRect().top);
  for(const node of Array.from($("#thread").children).reverse()){
    const bounds=node.getBoundingClientRect();
    if(bounds.bottom>0&&bounds.top<bottom){
      const t=turns.find(row=>row.id===node.dataset.turn);
      if(t)return reference(t);
    }
  }
  return null;
}
$("#clear-source").onclick=()=>{anchorDismissed=true;setAnchor(null);};
const deskMQ=window.matchMedia("(min-width: 900px)");
function placeDigest(){
  const brief=$("#brief-card"), since=$("#since-brief"), slot=$("#desk-digest"), anchor=$("#ext-home-cards");
  if(!brief||!since||!slot||!anchor)return;
  if(deskMQ.matches){if(brief.parentNode!==slot){slot.append(brief,since);}}
  else if(brief.parentNode!==anchor.parentNode){anchor.before(brief,since);}
}
deskMQ.addEventListener?.("change",()=>{placeDigest();placeDecisions();renderDesktopWelcome();});
function renderDesktopWelcome(){
  const stage=$("#desktop-welcome");if(!stage)return;
  const show=state.authenticated&&!state.bot;
  stage.hidden=!show;
  if(!show)return;
  const decView=deskMQ.matches&&activeTab==="decisions";
  if($("#desk-decisions"))$("#desk-decisions").hidden=!decView;
  stage.querySelector(".welcome-card").hidden=decView;
  if($("#desk-digest"))$("#desk-digest").hidden=decView;
  const stats=$("#welcome-stats");
  if(stats){
    const activeExt=(state.extensions?.installed||[]).filter(e=>e.active).length;
    stats.replaceChildren(
      el("span","",state.bots.length+" "+(state.bots.length===1?"bot":"bots")),
      el("span","",(state.decisions?.count||0)+" decisions"),
      el("span","",activeExt+" "+(activeExt===1?"extension":"extensions"))
    );
  }
  const last=state.bots.find(b=>b.id===localStorage.getItem(localKey("last")))||state.bots[0];
  const btn=$("#welcome-resume");
  if(btn){
    btn.hidden=!last;
    if(last){btn.textContent="Open "+last.name;btn.onclick=()=>action(()=>select(last));}
  }
}
let initialBotRestored=false;
function goHome(){
  initialBotRestored=true;
  if(callActive)endVoiceCall();
  stopDictation(true);
  generation++;state.bot=null;active=null;activeThreadId="";botThreads=[];sessionStorage.removeItem("bot");agentTab.reset();lastView="";
  if($("#thread-strip"))$("#thread-strip").hidden=true;
  if($("#thread-role-bar"))$("#thread-role-bar").hidden=true;
  $("#chat").hidden=true;$("#home").hidden=false;
  renderHome();
  renderDesktopWelcome();
}
function allBots(){return [...state.bots,...state.studioBots];}
let homeExtGen=0,chatExtGen=0;
async function mountHomeExtensions(){
  const gen=++homeExtGen;
  const box=$("#ext-home-cards");if(!box)return;
  box.replaceChildren();
  box.classList.remove("is-carousel");
  let dots=$("#ext-home-dots");
  if(dots)dots.remove();
  if(state.extensions.safe_mode)return;
  const activeIds=new Set((state.extensions.installed||[]).filter(e=>e.active).map(e=>e.id));
  const tasks=[];
  const slides=[];
  for(const [id,fn] of extRegistry.homeCards){
    if(!activeIds.has(id)||id==="remote-desktops")continue;
    box.querySelectorAll(`[data-ext-slot="${CSS.escape(id)}"]`).forEach(n=>n.remove());
    const slot=document.createElement("div");
    slot.className="ext-slide";
    slot.dataset.extSlot=id;
    box.append(slot);
    slides.push(slot);
    tasks.push((async()=>{
      try{await fn(slot);}catch(err){console.warn("Extension home_card error:",id,err);}
      if(gen!==homeExtGen)slot.remove();
    })());
  }
  await Promise.all(tasks);
  if(gen!==homeExtGen)return;
  const visible=[];
  for(const s of slides){
    const hasContent=s.childElementCount>0&&Array.from(s.children).some(c=>!c.hidden&&c.textContent.trim().length>0);
    if(hasContent)visible.push(s);
    else s.remove();
  }
  if(visible.length>1){
    box.classList.add("is-carousel");
    dots=document.createElement("div");
    dots.id="ext-home-dots";
    dots.className="m18-carousel-dots m18-widget-tabs";
    const metaMap=new Map((state.extensions.installed||[]).map(e=>[e.id,e.name||e.id]));
    visible.forEach((sl,idx)=>{
      const b=document.createElement("button");
      b.type="button";
      b.className="m18-dot-btn m18-wtab-btn"+(idx===0?" active":"");
      const label=sl.querySelector("strong,h2,h3")?.textContent?.trim()||metaMap.get(sl.dataset.extSlot)||`Widget ${idx+1}`;
      b.textContent=label.slice(0,24);
      b.onclick=()=>{
        box.scrollTo({left:sl.offsetLeft,behavior:"smooth"});
        dots.querySelectorAll(".m18-dot-btn").forEach((d,i)=>d.classList.toggle("active",i===idx));
      };
      dots.append(b);
    });
    box.insertAdjacentElement("beforebegin",dots);
    let st=null;
    box.onscroll=()=>{
      clearTimeout(st);
      st=setTimeout(()=>{
        let best=0,bestDist=Infinity;
        visible.forEach((sl,i)=>{const dist=Math.abs(box.scrollLeft-sl.offsetLeft);if(dist<bestDist){bestDist=dist;best=i;}});
        dots.querySelectorAll(".m18-dot-btn").forEach((d,i)=>d.classList.toggle("active",i===best));
      },60);
    };
  }
}
async function mountChatExtensions(){
  const gen=++chatExtGen;
  const box=$("#ext-chat-tools");if(!box)return;
  box.replaceChildren();
  if(state.bot?.id==="system"||state.bot?.id==="plugins"){
    const bar=el("div","studio-quick");
    const quick=state.bot.id==="system"
      ?[["Onboard guide","/onboard"],["Health","/health"],["Safe Mode","/safemode on"],["Save snapshot","/snapshot"],["List extensions","/ext list"]]
      :[["List extensions","/list"],["Scaffold starter","/scaffold demo-widget Demo Widget"],["Doctor starter","/doctor prompt-shortcuts"]];
    for(const [label,cmd] of quick)bar.append(button(label,()=>{window.HermesMeshExt.insertPrompt(cmd);}));
    box.append(bar);
    return;
  }
  if(state.extensions.safe_mode)return;
  const activeIds=new Set((state.extensions.installed||[]).filter(e=>e.active).map(e=>e.id));
  const tasks=[];
  for(const [id,fn] of extRegistry.chatTools){
    if(!activeIds.has(id))continue;
    box.querySelectorAll(`[data-ext-slot="${CSS.escape(id)}"]`).forEach(n=>n.remove());
    const slot=document.createElement("div");
    slot.style.display="contents";
    slot.dataset.extSlot=id;
    box.append(slot);
    tasks.push((async()=>{
      try{await fn(slot);}catch(err){console.warn("Extension chat_tool error:",id,err);}
      if(gen!==chatExtGen)slot.remove();
    })());
  }
  await Promise.all(tasks);
}
function syncExtensions(extData){
  if(!extData)return;
  state.extensions=extData;
  const sig=JSON.stringify([extData.safe_mode,(extData.installed||[]).map(e=>[e.id,e.version,e.active,e.settings]),(extData.staged||[]).map(e=>[e.id,e.version,e.doctor_ok])]);
  if(sig===extSig)return;
  extSig=sig;
  const active=extData.safe_mode?[]:(extData.installed||[]).filter(e=>e.active);
  for(const e of active){
    if(e.has_css && !extRegistry.styles.has(e.id+"@"+e.version)){
      extRegistry.styles.add(e.id+"@"+e.version);
      const link=document.createElement("link");
      link.rel="stylesheet";link.href="/api/ext/"+encodeURIComponent(e.id)+"/style.css?v="+encodeURIComponent(e.version);
      document.head.append(link);
    }
    if(e.has_ui && !extRegistry.scripts.has(e.id+"@"+e.version)){
      extRegistry.scripts.add(e.id+"@"+e.version);
      const script=document.createElement("script");
      script.src="/api/ext/"+encodeURIComponent(e.id)+"/ui.js?v="+encodeURIComponent(e.version);
      document.head.append(script);
    }
  }
  if(!$("#home").hidden)mountHomeExtensions();
  if(!$("#chat").hidden)mountChatExtensions();
  if($("#ext-dialog")?.open)renderExtensionsDialog();
}
function renderExtensionsDialog(){
  const ext=state.extensions||{safe_mode:false,installed:[],staged:[]};
  const safeBtn=$("#ext-safe-mode");
  if(safeBtn)safeBtn.textContent=ext.safe_mode?"Safe Mode · ON":"Safe Mode · Off";
  const stagedBox=$("#ext-staged");stagedBox.replaceChildren();
  if(ext.staged?.length){
    stagedBox.append(el("h3","","Awaiting your approval"));
    for(const e of ext.staged){
      const card=el("article","staged-card");
      const h=el("header");h.append(el("strong","",e.name+" · v"+e.version),el("small","",e.doctor_ok?"Doctor PASS":"Doctor FAIL"));
      card.append(h,el("p","note",e.description||e.id));
      card.append(el("small","","Slots: "+(e.slots.join(", ")||"none")+" · Permissions: "+(e.permissions.join(", ")||"none")));
      if(e.doctor_errors?.length)card.append(el("p","note",e.doctor_errors.join("; ")));
      const acts=el("div","ext-actions");
      if(e.doctor_ok){
        const btn=button("Approve & Enable",async()=>{
          btn.disabled=true;btn.textContent="Approving & enabling…";
          $("#ext-status").textContent="Running doctor checks & enabling "+e.name+"…";
          try{
            const r=await api("/api/extensions",{action:"approve",id:e.id});
            $("#ext-status").textContent="✓ Approved & enabled "+e.name+".";
            syncExtensions(r.extensions);lastView="";renderExtensionsDialog();
          }catch(err){
            btn.disabled=false;btn.textContent="Approve & Enable";
            $("#ext-status").textContent="Approve failed: "+(err?.message||err);
            throw err;
          }
        },"primary");
        acts.append(btn);
      }
      card.append(acts);stagedBox.append(card);
    }
  }
  const instBox=$("#ext-installed");instBox.replaceChildren();
  instBox.append(el("h3","","Installed extensions"));
  if(!ext.installed?.length)instBox.append(el("p","note","No extensions installed yet. Ask Plugin Bot to build one."));
  for(const e of ext.installed||[]){
    const card=el("article","ext-entry");
    const h=el("header");
    h.append(el("strong","",e.name+" · v"+e.version),el("small","",e.active?"Active":e.error?"Error":"Disabled"));
    card.append(h,el("p","note",e.description||e.id));
    card.append(el("small","","Slots: "+(e.slots.join(", ")||"none")+" · Permissions: "+(e.permissions.join(", ")||"none")));
    if(e.error)card.append(el("p","note","Error: "+e.error));
    const acts=el("div","ext-actions");
    acts.append(button(e.enabled?"Disable":"Enable",async()=>{
      const r=await api("/api/extensions",{action:e.enabled?"disable":"approve",id:e.id});
      $("#ext-status").textContent=(e.enabled?"Disabled ":"Enabled ")+e.name+".";
      syncExtensions(r.extensions);renderExtensionsDialog();
    }));
    if(e.versions?.length)acts.append(button("Rollback",async()=>{
      const r=await api("/api/extensions",{action:"rollback",id:e.id});
      $("#ext-status").textContent="Rolled back "+e.name+".";
      syncExtensions(r.extensions);renderExtensionsDialog();
    }));
    acts.append(button("Export Store Plugin",async()=>{
      const r=await api("/api/extensions",{action:"export_store",id:e.id});
      $("#ext-status").textContent="Exported "+r.name+" to "+r.path;
    }));
    const dl=el("a","","Download .tar.gz");dl.href="/api/extensions/"+encodeURIComponent(e.id)+"/export";dl.download=e.id+".tar.gz";
    acts.append(dl);
    card.append(acts);
    const schema=e.settings_schema||{};
    const keys=Object.keys(schema);
    if(keys.length){
      const form=el("form","ext-settings");
      const inputs={};
      for(const k of keys){
        const spec=schema[k],lbl=el("label","",spec.label||k);
        let inp;
        if(spec.type==="bool"||spec.type==="boolean"){inp=document.createElement("input");inp.type="checkbox";inp.checked=Boolean(e.settings?.[k]);}
        else if(spec.type==="list"||spec.type==="array"){inp=document.createElement("textarea");inp.rows=3;inp.value=(Array.isArray(e.settings?.[k])?e.settings[k]:[]).join("\n");}
        else{inp=document.createElement("input");inp.value=e.settings?.[k]??"";}
        inputs[k]={inp,type:spec.type};lbl.append(inp);form.append(lbl);
      }
      const saveBtn=el("button","","Save settings");saveBtn.type="submit";form.append(saveBtn);
      form.onsubmit=ev=>{ev.preventDefault();action(async()=>{
        const values={};
        for(const [k,meta] of Object.entries(inputs))values[k]=meta.type==="bool"||meta.type==="boolean"?meta.inp.checked:meta.inp.value;
        const r=await api("/api/extensions",{action:"settings",id:e.id,values});
        $("#ext-status").textContent="Saved settings for "+e.name+".";
        syncExtensions(r.extensions);renderExtensionsDialog();
      });};
      card.append(form);
    }
    instBox.append(card);
  }
}
let botFilter="";
const AVATAR_COLORS=["iris","lake","fern","coral","gold","slate"];
function botColor(bot){
  if(bot?.color&&AVATAR_COLORS.includes(bot.color))return bot.color;
  if(bot?.id==="system")return "slate";
  if(bot?.id==="plugins")return "iris";
  const seed=String(bot?.name||bot?.id||"");
  let h=0;for(let i=0;i<seed.length;i++)h=(h*31+seed.charCodeAt(i))>>>0;
  return AVATAR_COLORS[h%5];
}
function botInitials(name){
  const parts=String(name||"H").trim().split(/[\s.·+-]+/).filter(Boolean);
  if(!parts.length)return "H";
  if(parts.length===1)return parts[0].slice(0,2).toUpperCase();
  return (parts[0][0]+parts[1][0]).toUpperCase();
}
const SVG_PATHS={
  star:'<polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/>',
  shield:'<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>',
  edit:'<path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 1 1 3 3L7 19l-4 1 1-4Z"/>',
  bolt:'<path d="M13 2 3 14h8l-1 8 10-12h-8l1-8z"/>',
  system:'<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="m9 12 2 2 4-4"/>',
  plugins:'<path d="m12 3 1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3z"/><path d="M5 19l1-3"/><path d="M19 19l-1-3"/>',
};
function svgIcon(name,cls=""){
  const wrap=document.createElement("span");
  wrap.innerHTML='<svg class="ico '+cls+'" viewBox="0 0 24 24" aria-hidden="true">'+(SVG_PATHS[name]||"")+"</svg>";
  return wrap.firstElementChild;
}
function makeAvatar(bot){
  const av=el("span","avatar "+botColor(bot));
  av.setAttribute("aria-hidden","true");
  if(bot?.id==="system")av.append(svgIcon("system"));
  else if(bot?.id==="plugins")av.append(svgIcon("plugins"));
  else av.textContent=botInitials(bot?.name);
  return av;
}
function makeBotRow(b,subtitle,extraCls="",showStar=false,badgeText=""){
  const isWorking=b.state==="working"||b.state==="running";
  const needsAttn=!!(b.unread||b.open_decisions||b.permissions);
  const row=button("",()=>select(b),("bot-row "+extraCls+(needsAttn?" has-unread":"")+(isWorking?" is-working":"")).trim());
  if(state.bot?.id===b.id)row.setAttribute("aria-current","true");
  const av=makeAvatar(b);
  const copy=el("span","row-copy");
  const nameLine=el("strong","",b.name);
  copy.append(nameLine);
  const metaParts=[];
  if(isWorking)metaParts.push("Working…");
  if(b.permissions)metaParts.push("Needs approval");
  if(b.open_decisions)metaParts.push(b.open_decisions+" "+(b.open_decisions===1?"decision":"decisions"));
  if(b.unread)metaParts.push(b.unread+" new");
  const subText=metaParts.length?metaParts.join(" · "):subtitle;
  if(subText)copy.append(el("small","",subText));
  row.append(av,copy);
  if(isWorking){
    const wPill=el("span","working-pill");
    wPill.append(el("span","wp-dot"),el("span","","Live"));
    row.append(wPill);
  }
  if(badgeText)row.append(el("span","special-badge",badgeText));
  const totalCount=(b.unread||0)+(b.open_decisions||0)+(b.permissions||0);
  if(totalCount)row.append(el("span","count-badge"+((b.open_decisions||b.permissions)&&!b.unread?" dec":""),String(totalCount)));
  if(!showStar)return row;
  const wrap=el("div","bot-row-wrap"+(isWorking?" is-working":"")+(b.automations_paused?" is-paused-bot":""));
  const pBtn=el("button","pause-row-btn"+(b.automations_paused?" is-paused":""));
  pBtn.type="button";
  pBtn.innerHTML=b.automations_paused
    ?'<svg viewBox="0 0 24 24" width="13" height="13" fill="currentColor" aria-hidden="true"><polygon points="6,4 20,12 6,20"/></svg>'
    :'<svg viewBox="0 0 24 24" width="13" height="13" fill="currentColor" aria-hidden="true"><rect x="6" y="4" width="4" height="16" rx="1"/><rect x="14" y="4" width="4" height="16" rx="1"/></svg>';
  pBtn.title=b.automations_paused?"Paused — tap to resume automations":"Active — tap to pause automations";
  pBtn.setAttribute("aria-label",pBtn.title);
  pBtn.onclick=e=>{
    e.stopPropagation();
    const nextPaused=!b.automations_paused;
    action(async()=>{
      await api("/api/bots/"+encodeURIComponent(b.id)+"/automations",{paused:nextPaused});
      rosterView="";
      await refresh();
      notice(nextPaused?`Paused ${b.name}`:`Resumed ${b.name}`);
    });
  };
  const star=el("button","star-btn"+(b.starred?" starred":""));
  star.type="button";
  star.append(svgIcon("star"));
  star.title=b.starred?"Remove from Priority":"Pin to Priority";
  star.setAttribute("aria-label",star.title);
  star.onclick=e=>{
    e.stopPropagation();
    action(async()=>{
      await api("/api/bots/"+encodeURIComponent(b.id)+"/star",{starred:!b.starred});
      rosterView="";await refresh();
    });
  };
  wrap.append(row,pBtn,star);
  return wrap;
}
function formatTurnTime(epochSec){
  if(!epochSec)return "";
  try{
    const d=new Date(epochSec*1000);
    return d.toLocaleString(undefined,{month:"short",day:"numeric",hour:"numeric",minute:"2-digit"});
  }catch{return "";}
}
function modelParts(name){
  const raw=String(name||"");
  const idx=raw.lastIndexOf(" · ");
  const provider=idx>0?raw.slice(0,idx).replace(/\s+Subscription DirectSDK/i,"").trim():"Other";
  return {provider,short:idx>0?raw.slice(idx+3):raw};
}
function syncModelButton(){
  const picker=$("#model"), label=$("#model-name");if(!picker||!label)return;
  const m=(state.models||[]).find(x=>x.modelId===picker.value);
  if(m){label.textContent=modelParts(m.name).short;return;}
  const dmId=state.app_settings?.default_model||"";
  const dm=dmId?(state.models||[]).find(x=>x.modelId===dmId):null;
  label.textContent=dm?("Default · "+modelParts(dm.name).short):"Hermes default";
}
function renderModelList(){
  const box=$("#model-list");if(!box)return;
  const q=($("#model-search")?.value||"").trim().toLowerCase();
  const cur=$("#model")?.value||"";
  box.replaceChildren();
  const opt=(id,label)=>{
    const b=el("button","model-option");b.type="button";b.setAttribute("role","radio");
    b.setAttribute("aria-checked",String(cur===id));
    b.append(el("span","",label));
    if(cur===id)b.append(el("span","tick","✓"));
    b.onclick=()=>{const p=$("#model");p.value=id;syncModelButton();$("#model-dialog").close();p.dispatchEvent(new Event("change"));};
    return b;
  };
  if(!q||"hermes default".includes(q))box.append(opt("","Hermes default"));
  const groups=new Map();
  for(const m of state.models||[]){
    const {provider,short}=modelParts(m.name);
    if(q&&!(m.name+" "+m.modelId).toLowerCase().includes(q))continue;
    if(!groups.has(provider))groups.set(provider,[]);
    groups.get(provider).push([m.modelId,short]);
  }
  for(const [prov,items] of groups){
    box.append(el("div","model-group",prov));
    for(const [id,short] of items)box.append(opt(id,short));
  }
  if(!box.children.length)box.append(el("p","empty-card","No models match."));
}
if($("#model-btn"))$("#model-btn").onclick=()=>{if($("#model-search"))$("#model-search").value="";renderModelList();$("#model-dialog").showModal();};
if($("#model-search"))$("#model-search").oninput=renderModelList;
function updateEditModeButton(mode){
  const btn=$("#edit-mode-btn");if(!btn)return;
  const labels={default:"Approval mode: Ask before edits",accept_edits:"Approval mode: Accept file edits",dont_ask:"Approval mode: Auto-approve tools"};
  btn.title=labels[mode]||labels.default;
  btn.classList.toggle("active",mode==="accept_edits"||mode==="dont_ask");
  const ico=mode==="dont_ask"?"bolt":mode==="accept_edits"?"edit":"shield";
  btn.replaceChildren(svgIcon(ico));
}
let decFilter = "auto";
function relTime(ts){
  if(!ts)return "";
  const sec=Math.max(0,Math.floor(Date.now()/1000-Number(ts)));
  if(sec<60)return "Just now";
  if(sec<3600)return Math.floor(sec/60)+"m ago";
  if(sec<86400)return Math.floor(sec/3600)+"h ago";
  if(sec<604800)return Math.floor(sec/86400)+"d ago";
  return new Date(Number(ts)*1000).toLocaleDateString(undefined,{month:"short",day:"numeric"});
}
function makeBotAvatar(botId,botName,colorVal){
  const av=el("span","avatar "+botColor({id:botId,name:botName,color:colorVal}),botInitials(botName));
  av.setAttribute("aria-hidden","true");
  const src=window.m18AvatarForBot?.(botId);
  if(src){
    av.classList.add("m18-has-img");
    const img=document.createElement("img");
    img.className="m18-avatar-img";
    img.src=src;
    img.alt="";
    img.onerror=()=>{av.classList.remove("m18-has-img");av.textContent=botInitials(botName);};
    av.replaceChildren(img);
  }
  return av;
}
function renderDecisionCard(d,{compact=false,onChange}={}){
  const kindCls=d.status==="open"?(d.priority==="urgent"?" dec-urgent":" dec-open"):" dec-resolved";
  const card=el("article",(compact?"inline-dec-card"+(d.status==="open"?" open":""):"decision-card"+kindCls));
  const head=el("div",compact?"inline-dec-head":"decision-head");
  if(compact){
    head.append(el("span","","Decision"+(d.priority==="urgent"?" · Urgent":"")),el("span","state-pill "+(d.status==="open"?"perm":"ok"),d.status==="open"?"Open":d.status==="acknowledged"?"Acknowledged":"Answered"));
  }else{
    const av=makeBotAvatar(d.bot_id,d.bot_name,d.bot_color);
    const meta=el("div","dec-head-copy");
    meta.append(el("strong","",d.bot_name));
    const ts=relTime(d.updated||d.created);
    if(ts)meta.append(el("span","dec-meta-time",ts));
    head.append(av,meta,el("span","state-pill "+(d.priority==="urgent"?"warn":d.status==="open"?"perm":"ok"),d.priority==="urgent"?"Urgent":d.status==="open"?"Needs you":d.status));
  }
  card.append(head,el("div","decision-title",d.title));
  if(d.detail){
    if(d.detail.length<=240){
      card.append(el("p","decision-summary",d.detail));
    }else{
      const det=el("details","run-details");
      det.append(el("summary","","Details"),el("p","decision-summary",d.detail));
      card.append(det);
    }
  }
  if(d.answer&&d.status!=="open")card.append(el("div","dec-recorded","✓ "+d.answer));
  let sendCheck=null;
  const finish=async(act,answer="")=>{
    await api("/api/decisions",{action:act,id:d.id,answer});
    if(act==="answer"&&answer&&(!sendCheck||sendCheck.checked)){
      try{
        await api("/api/bots/"+encodeURIComponent(d.bot_id)+"/messages",{
          message:'Decision answered: "'+d.title+'"\n\nChoice: '+answer,
          idempotency_key:"dec-"+d.id+"-"+Date.now()
        });
        notice("Answered & sent to "+(d.bot_name||"bot")+".");
      }catch(e){
        notice("Decision recorded (bot busy — open chat to follow up).");
      }
    }
    decisionsSig="";
    if(onChange)await onChange();
  };
  if(d.status==="open"){
    const acts=el("div","decision-actions");
    const opts=Array.isArray(d.options)?d.options:[];
    for(const [idx,opt] of opts.entries()){
      acts.append(button(opt,()=>finish("answer",opt),idx===0?"primary small":"small"));
    }
    if(!opts.some(o=>/^acknowledge$/i.test(String(o||"").trim()))){
      acts.append(button("Acknowledge",()=>finish("acknowledge","Acknowledged"),opts.length?"small":"primary small"));
    }
    acts.append(button("Dismiss",()=>finish("dismiss","Dismissed"),"ghost-btn small"));
    if(!compact){
      const findBot=id=>allBots().find(b=>b.id===id)||{id,name:d.bot_name||id,kind:"project"};
      acts.append(button("Discuss",()=>discussInBot(findBot(d.bot_id),'Let\'s discuss and resolve this decision: "'+d.title+'" [ref:decision:'+d.id+']'),"ghost-btn small"));
    }
    card.append(acts);
    const form=el("form","inline-dec-reply");
    const inp=el("input");inp.placeholder="Type a custom answer…";inp.maxLength=1000;
    const go=el("button","small primary","Send");go.type="submit";
    form.onsubmit=e=>{e.preventDefault();const val=inp.value.trim();if(!val)return;action(()=>finish("answer",val));};
    form.append(inp,go);card.append(form);
    const toggle=el("label","dec-send-toggle");
    sendCheck=document.createElement("input");sendCheck.type="checkbox";sendCheck.checked=true;
    toggle.append(sendCheck,document.createTextNode("Send answer directly to "+(d.bot_name||"bot")));
    card.append(toggle);
  }
  return card;
}
let inboxData={total:0,projects:[],type_counts:{},items:[]}, inboxProjectFilter="all", inboxTypeFilter="all", inboxMultiCount=0;
let inboxSubTab="results", resultsData={hours:24,summary:{},projects:[],items:[]}, resultsProjectFilter="all";
const NOOP_OPTION_RE=/\b(all good|leave as[- ]?is|done for today|no changes?( needed| now)?|keep monitoring|keep as[- ]?is|do nothing|skip for now|dismiss|hold off|wait until|none of the above|stay paused|no action)\b/i;
function isNoOpOption(label){return NOOP_OPTION_RE.test(String(label||""));}
function actionableOptions(opts){const list=(opts||[]).filter(o=>!isNoOpOption(o.label));return list.length?list:(opts||[]);}
function parseInboxOptions(replyText){
  const text=String(replyText||"");
  const idx=text.toLowerCase().lastIndexOf("choose an option:");
  const block=idx>=0?text.slice(idx):text;
  const opts=[];
  for(const line of block.split(/\r?\n/)){
    const m=line.trim().match(/^(\d+)[\.)]\s+(.+)$/);
    if(m&&opts.length<8)opts.push({num:m[1],label:m[2].replace(/\*\*/g,"").trim()});
  }
  return opts;
}
function inboxSummary(replyText){
  const text=String(replyText||"");
  const cleaned=text.replace(/^\s*ACTION_NEEDED\s*:.*$/gim,"").trim();
  const idx=cleaned.toLowerCase().lastIndexOf("choose an option:");
  const pre=(idx>0?cleaned.slice(0,idx):cleaned).trim();
  const paras=pre.split(/\n\s*\n/).map(p=>p.replace(/\s+/g," ").trim()).filter(Boolean);
  const last=paras[paras.length-1]||pre.replace(/\s+/g," ").trim();
  return last.slice(0,220)+(last.length>220?"…":"");
}
async function sendInboxReply(item, message){
  await api("/api/bots/"+encodeURIComponent(item.bot_id)+"/thread",{
    id:crypto.randomUUID(),
    message,
    thread_id:item.thread_id||""
  });
}
async function loadInbox(silent=false){
  if(!state.authenticated)return;
  try{
    inboxData=await api("/api/inbox");
    const badge=$("#inbox-badge");
    if(badge){badge.textContent=String(inboxData.total||0);badge.hidden=!(inboxData.total>0);}
    if(activeTab==="inbox"&&(!silent||inboxMultiCount===0))renderInbox();
  }catch(e){if(!silent)throw e;}
}
async function toggleBotAutomations(botId, nextPaused){
  await api("/api/bots/"+encodeURIComponent(botId)+"/automations",{paused:!!nextPaused});
  if(state.bot?.id===botId)state.automationsPaused=!!nextPaused;
  notice(nextPaused?"Paused thread automations for this project.":"Resumed thread automations for this project.");
  if(activeTab==="inbox")await loadInbox();
  else if(state.bot?.id===botId)await sync();
}
function syncPauseAutoButtons(){
  const paused=!!state.automationsPaused;
  const chatBtn=$("#chat-pause-auto");
  if(chatBtn){
    const lbl=chatBtn.querySelector(".tool-label");
    const ico=chatBtn.querySelector(".tool-ico");
    if(lbl)lbl.textContent=paused?"Resume thread automations":"Pause thread automations";
    if(ico)ico.textContent=paused?"▶":"⏸";
    chatBtn.onclick=()=>{
      $("#chat-tools-dialog")?.close?.();
      if(state.bot)action(()=>toggleBotAutomations(state.bot.id,!state.automationsPaused));
    };
  }
  const tdrBtn=$("#tdr-pause-auto");
  if(tdrBtn){
    tdrBtn.textContent=paused?"▶ Resume automations":"⏸ Pause automations";
    tdrBtn.classList.toggle("is-paused",paused);
    tdrBtn.onclick=()=>{
      if(state.bot)action(async()=>{
        await toggleBotAutomations(state.bot.id,!state.automationsPaused);
        syncPauseAutoButtons();
      });
    };
  }
}
function renderInbox(){
  inboxMultiCount=0;
  const typePills=$("#inbox-type-pills"), pills=$("#inbox-proj-pills"), bulk=$("#inbox-bulk-bar"), list=$("#inbox-list");
  if(!pills||!list)return;
  const projects=inboxData.projects||[];
  const allItems=inboxData.items||[];
  const tc=inboxData.type_counts||{};
  const typeMeta=[
    ["sign_in","🔑 Sign-in"],
    ["verify","🧩 Verify / 2FA"],
    ["input","✋ Needs input"],
    ["config","⚙️ Setup / key"],
    ["error","⚠️ Errors"],
    ["decision","✅ Decisions"]
  ];
  const presentTypes=typeMeta.filter(([k])=>(tc[k]||0)>0);
  if(inboxTypeFilter!=="all"&&!(tc[inboxTypeFilter]>0))inboxTypeFilter="all";
  if(typePills){
    typePills.replaceChildren();
    if(presentTypes.length>1||(presentTypes.length===1&&presentTypes[0][0]!=="decision")){
      typePills.hidden=false;
      const mkType=(id,lbl,cnt)=>{
        const b=el("button","inbox-type-pill"+(inboxTypeFilter===id?" is-active":""),`${lbl} (${cnt})`);
        b.type="button";
        b.onclick=()=>{inboxTypeFilter=id;renderInbox();};
        return b;
      };
      typePills.append(mkType("all","All types",allItems.length));
      for(const [k,lbl] of presentTypes)typePills.append(mkType(k,lbl,tc[k]||0));
    }else typePills.hidden=true;
  }
  const silenced=inboxData.silenced||[];
  if(inboxProjectFilter!=="all"&&inboxProjectFilter!=="__silenced__"&&!projects.some(p=>p.bot_id===inboxProjectFilter))inboxProjectFilter="all";
  if(inboxProjectFilter==="__silenced__"&&!silenced.length)inboxProjectFilter="all";
  pills.replaceChildren();
  const makePill=(id,label,count,extraCls="")=>{
    const b=el("button","inbox-pill"+(inboxProjectFilter===id?" is-active":"")+(extraCls?" "+extraCls:""),`${label} (${count})`);
    b.type="button";
    b.onclick=()=>{inboxProjectFilter=id;renderInbox();};
    return b;
  };
  pills.append(makePill("all","All",allItems.length));
  for(const p of projects)pills.append(makePill(p.bot_id,(p.automations_paused?"⏸ ":"")+p.bot_name,p.count));
  if(silenced.length)pills.append(makePill("__silenced__","🔇 Silenced",silenced.length,"is-silenced-pill"));
  const fmtUntil=(ts,indef)=>{
    if(indef||!ts)return "Until you return";
    const left=Math.max(0,ts-Date.now()/1000);
    if(left<3600)return `${Math.max(1,Math.round(left/60))}m left`;
    if(left<86400)return `${Math.round(left/3600)}h left`;
    return `${Math.round(left/86400)}d left`;
  };
  const makeSilenceSelect=(placeholder,onPick,includeProjectPause=false)=>{
    const sel=document.createElement("select");
    sel.className="small inbox-silence-sel";
    const opts=[
      ["",placeholder],
      ["4","4 hours"],
      ["12","12 hours"],
      ["24","24 hours (1 day)"],
      ["72","3 days"],
      ["168","7 days"],
      ["indefinite","Until I return"],
    ];
    if(includeProjectPause)opts.push(["pause_project","⏸ Silence project & pause automations"]);
    for(const [v,lbl] of opts){
      const o=document.createElement("option");o.value=v;o.textContent=lbl;sel.append(o);
    }
    sel.onchange=()=>{
      const val=sel.value;sel.value="";
      if(val)onPick(val);
    };
    return sel;
  };
  if(inboxProjectFilter==="__silenced__"){
    if(bulk)bulk.hidden=true;
    if(typePills)typePills.hidden=true;
    list.replaceChildren();
    if(!silenced.length){
      list.append(el("p","empty-card","No silenced projects or threads."));
      return;
    }
    for(const s of silenced){
      const card=el("article","inbox-card is-silenced-card");
      const head=el("div","inbox-card-head");
      const who=el("div","inbox-card-who");
      who.append(el("span","inbox-bot-dot "+String(s.bot_color||"iris")),el("strong","",s.bot_name),el("span","inbox-th-badge",s.thread_title));
      const meta=el("div","inbox-card-meta");
      const lbl=s.scope==="paused_only"?"⏸ Automations paused":("🔇 "+fmtUntil(s.until,s.indefinite));
      meta.append(el("span","inbox-st-tag",lbl));
      head.append(who,meta);
      card.append(head);
      const foot=el("div","inbox-card-foot");
      if(s.scope==="paused_only"){
        const resBtn=el("button","primary small","▶ Resume automations");
        resBtn.type="button";
        resBtn.onclick=()=>action(()=>toggleBotAutomations(s.bot_id,false));
        foot.append(resBtn);
      }else{
        const unBtn=el("button","primary small",s.automations_paused&&s.scope==="project"?"🔊 Unsilence & Resume":"🔊 Unsilence");
        unBtn.type="button";
        unBtn.onclick=()=>action(async()=>{
          await api("/api/inbox/snooze",{
            bot_id:s.bot_id,
            scope:s.scope,
            thread_id:s.thread_id||"",
            unsnooze:true,
            resume_automations:s.scope==="project"&&s.automations_paused
          });
          notice(`Restored ${s.bot_name}${s.scope==="thread"?" · "+s.thread_title:""}.`);
          await loadInbox();
        });
        foot.append(unBtn);
        if(s.scope==="project"&&s.automations_paused){
          const onlyUn=el("button","small","Unsilence only (keep paused)");
          onlyUn.type="button";
          onlyUn.onclick=()=>action(async()=>{
            await api("/api/inbox/snooze",{bot_id:s.bot_id,scope:"project",unsnooze:true,resume_automations:false});
            notice(`Unsilenced ${s.bot_name} (automations still paused).`);
            await loadInbox();
          });
          foot.append(onlyUn);
        }
      }
      card.append(foot);
      list.append(card);
    }
    return;
  }
  const shown=allItems.filter(i=>{
    if(inboxProjectFilter!=="all"&&i.bot_id!==inboxProjectFilter)return false;
    if(inboxTypeFilter!=="all"&&((i.action&&i.action.type)||"decision")!==inboxTypeFilter)return false;
    return true;
  });
  if(bulk){
    bulk.replaceChildren();
    if(inboxProjectFilter!=="all"&&shown.length>=1){
      const proj=projects.find(p=>p.bot_id===inboxProjectFilter);
      const actionable=shown.filter(it=>parseInboxOptions(it.reply).length>0);
      bulk.hidden=false;
      const isPaused=!!proj?.automations_paused;
      const info=el("span","inbox-bulk-note",`${proj?.bot_name||"Project"} · ${shown.length} item${shown.length===1?"":"s"}${isPaused?" · ⏸ Automations paused":""}`);
      const btnsWrap=el("div","inbox-bulk-actions");
      const silProj=makeSilenceSelect("🔇 Silence project…",(val)=>action(async()=>{
        const pauseToo=val==="pause_project";
        const indef=val==="indefinite"||pauseToo;
        await api("/api/inbox/snooze",{
          bot_id:inboxProjectFilter,
          scope:"project",
          hours:indef?0:Number(val),
          indefinite:indef,
          pause_automations:pauseToo
        });
        notice(pauseToo?`Silenced ${proj?.bot_name||"project"} & paused automations until you return.`:`Silenced ${proj?.bot_name||"project"} (${indef?"until you return":val+"h"}).`);
        inboxProjectFilter="all";
        await loadInbox();
      }),true);
      btnsWrap.append(silProj);
      const pauseBtn=el("button","small"+(isPaused?" is-paused":""),isPaused?"▶ Resume automations":"⏸ Pause automations");
      pauseBtn.type="button";
      pauseBtn.onclick=()=>action(()=>toggleBotAutomations(inboxProjectFilter,!isPaused));
      btnsWrap.append(pauseBtn);
      if(actionable.length>1){
        const runAll=el("button","primary small",`⚡ Queue all #1 (${actionable.length})`);
        runAll.type="button";
        runAll.onclick=()=>action(async()=>{
          runAll.disabled=true;
          let sent=0;
          for(const it of actionable){
            const opts=parseInboxOptions(it.reply);
            if(!opts.length)continue;
            const first=opts[0];
            await sendInboxReply(it,`Go with option ${first.num}: ${first.label}`);
            sent++;
          }
          notice(`Queued ${sent} tasks for ${proj?.bot_name||"project"}.`);
          await loadInbox();
        });
        btnsWrap.append(runAll);
      }
      bulk.append(info,btnsWrap);
    }else bulk.hidden=true;
  }
  list.replaceChildren();
  if(!shown.length){
    list.append(el("p","empty-card","All caught up — no threads waiting on you right now."));
    return;
  }
  for(const it of shown){
    const act=it.action||{type:"decision",icon:"✅",label:"Decision ready",instruction:"",cta:"Open thread →",urgent:false};
    const card=el("article","inbox-card"+(act.urgent||it.state==="blocked"||it.state==="failed"?" is-blocked":"")+(" is-type-"+act.type));
    const head=el("div","inbox-card-head");
    const who=el("div","inbox-card-who");
    who.append(el("span","inbox-bot-dot "+String(it.bot_color||"iris")),el("strong","",it.bot_name),el("span","inbox-th-badge",(it.role_icon?it.role_icon+" ":"")+(it.thread_title||"General")));
    const meta=el("div","inbox-card-meta");
    const stLbl=`${act.icon||""} ${act.label||(it.state==="blocked"?"Blocked":it.state==="failed"?"Failed":"Waiting")}`.trim();
    meta.append(el("span","inbox-st-tag is-"+act.type,stLbl));
    if(it.ended)meta.append(el("small","",relTime(it.ended)));
    head.append(who,meta);
    card.append(head);
    if(it.schedule_hold){
      const holdTxt=it.schedule_hold==="error"
        ? "⏸ Automation paused — resumes once error is addressed"
        : "⏸ Automation paused — resumes after you approve or reply";
      card.append(el("div","inbox-cron-hold is-"+it.schedule_hold,holdTxt));
    }
    if(act.urgent&&act.instruction){
      const banner=el("div","inbox-action-banner is-"+act.type);
      const bTxt=el("div","inbox-action-copy");
      bTxt.append(el("strong","",`${act.icon||""} ${act.label}`),el("span","",act.instruction));
      banner.append(bTxt);
      card.append(banner);
    }
    const sum=inboxSummary(it.reply);
    if(sum)card.append(el("p","inbox-summary",sum));
    const opts=parseInboxOptions(it.reply);
    if(opts.length){
      const actionable=actionableOptions(opts);
      const optsWrap=el("div","inbox-opts");
      let multi=false;
      const picked=new Set();
      const topRow=el("div","inbox-opts-head");
      const hintLbl=el("small","","Tap to choose");
      topRow.append(hintLbl);
      const multiBtn=el("button","small inbox-multi-btn","☑ Multi-select");
      multiBtn.type="button";
      const sendSelBtn=el("button","primary small inbox-send-sel","Queue selected (0)");
      sendSelBtn.type="button";sendSelBtn.hidden=true;
      const optBtns=[];
      const refreshMulti=()=>{
        multiBtn.classList.toggle("is-on",multi);
        multiBtn.textContent=multi?"✕ Cancel multi":"☑ Multi-select";
        hintLbl.textContent=multi?"Tap options to check them, then tap Queue selected":"Tap to choose";
        sendSelBtn.hidden=!multi||picked.size===0;
        sendSelBtn.textContent=`⚡ Queue selected (${picked.size})`;
        optBtns.forEach(({btn,o,idx})=>{
          const isPicked=multi&&picked.has(o.num);
          btn.classList.toggle("is-primary",!multi&&idx===0);
          btn.classList.toggle("is-picked",isPicked);
          btn.textContent=(multi?(isPicked?"☑ ":"☐ "):"")+`${o.num}. ${o.label}`;
        });
      };
      multiBtn.onclick=()=>{
        multi=!multi;
        inboxMultiCount=Math.max(0,inboxMultiCount+(multi?1:-1));
        if(!multi)picked.clear();
        refreshMulti();
      };
      sendSelBtn.onclick=()=>action(async()=>{
        const chosen=opts.filter(o=>picked.has(o.num));
        if(!chosen.length)return;
        sendSelBtn.disabled=true;
        inboxMultiCount=0;
        const msg=chosen.length===1?`Go with option ${chosen[0].num}: ${chosen[0].label}`:"Do the following in order:\n"+chosen.map(o=>`- Option ${o.num}: ${o.label}`).join("\n");
        await sendInboxReply(it,msg);
        notice(`Queued ${chosen.length} option${chosen.length===1?"":"s"} for ${it.bot_name} · ${it.thread_title}`);
        await loadInbox();
      });
      topRow.append(multiBtn);
      optsWrap.append(topRow);
      for(const [idx,o] of opts.entries()){
        const b=el("button","inbox-opt-btn"+(idx===0?" is-primary":""),`${o.num}. ${o.label}`);
        b.type="button";
        b.onclick=()=>{
          if(multi){if(picked.has(o.num))picked.delete(o.num);else picked.add(o.num);refreshMulti();return;}
          action(async()=>{
            b.disabled=true;
            await sendInboxReply(it,`Go with option ${o.num}: ${o.label}`);
            notice(`Queued for ${it.bot_name} · ${it.thread_title}`);
            await loadInbox();
          });
        };
        optBtns.push({btn:b,o,idx});
        optsWrap.append(b);
      }
      const actionsRow=el("div","inbox-opt-actions");
      actionsRow.append(sendSelBtn);
      if(actionable.length>=2){
        const doAll=el("button","inbox-doall-btn",`⚡ Do all (${actionable.length})`);
        doAll.type="button";
        if(actionable.length<opts.length)doAll.title="Skips 'leave as-is / all good' options automatically";
        doAll.onclick=()=>action(async()=>{
          doAll.disabled=true;
          inboxMultiCount=0;
          const msg="Do all of the above in order:\n"+actionable.map(o=>`- Option ${o.num}: ${o.label}`).join("\n");
          await sendInboxReply(it,msg);
          notice(`Queued ${actionable.length} actionable options for ${it.bot_name} · ${it.thread_title}`);
          await loadInbox();
        });
        actionsRow.append(doAll);
      }
      optsWrap.append(actionsRow);
      card.append(optsWrap);
    }
    const foot=el("div","inbox-card-foot");
    if((it.state==="failed"||it.state==="blocked")&&!opts.length){
      const retryBtn=el("button","primary small","↻ Retry");
      retryBtn.type="button";
      retryBtn.onclick=()=>action(async()=>{
        retryBtn.disabled=true;
        await sendInboxReply(it,"Retry the previous task cleanly (check what was already completed first so nothing is duplicated).");
        notice(`Queued retry for ${it.bot_name} · ${it.thread_title}`);
        await loadInbox();
      });
      foot.append(retryBtn);
    }
    const openBtn=el("button",act.urgent?"primary small":"small",act.cta||"Open thread →");
    openBtn.type="button";
    openBtn.onclick=()=>action(async()=>{
      const targetBot=(state.bots||[]).find(b=>b.id===it.bot_id);
      if(!targetBot)return;
      if(it.thread_id)sessionStorage.setItem("thread."+targetBot.id,it.thread_id);
      else sessionStorage.removeItem("thread."+targetBot.id);
      setRailTab("bots");
      await select(targetBot);
    });
    const silenceSel=makeSilenceSelect("🔇 Silence…",(val)=>action(async()=>{
      const pauseToo=val==="pause_project";
      const indef=val==="indefinite"||pauseToo;
      await api("/api/inbox/snooze",{
        bot_id:it.bot_id,
        scope:pauseToo?"project":"thread",
        thread_id:pauseToo?"*":(it.thread_id||""),
        hours:indef?0:Number(val),
        indefinite:indef,
        pause_automations:pauseToo
      });
      notice(pauseToo
        ? `Silenced ${it.bot_name} & paused automations until you return.`
        : `Silenced ${it.bot_name} · ${it.thread_title} (${indef?"until you return":val+"h"}).`);
      await loadInbox();
    }),true);
    foot.append(openBtn,silenceSel);
    if(it.bot_working||it.bot_queue_count>0){
      foot.append(el("small","inbox-bot-state",(it.bot_working?"Working":"Idle")+(it.bot_queue_count>0?` · ${it.bot_queue_count} queued`:"")));
    }
    card.append(foot);
    list.append(card);
  }
}
function setInboxSubTab(mode){
  inboxSubTab=mode==="results"?"results":"needs";
  const nb=$("#inbox-mode-needs"), rb=$("#inbox-mode-results");
  const nv=$("#inbox-needs-view"), rv=$("#inbox-results-view");
  if(nb){nb.classList.toggle("is-active",inboxSubTab==="needs");nb.setAttribute("aria-selected",String(inboxSubTab==="needs"));}
  if(rb){rb.classList.toggle("is-active",inboxSubTab==="results");rb.setAttribute("aria-selected",String(inboxSubTab==="results"));}
  if(nv)nv.hidden=inboxSubTab!=="needs";
  if(rv)rv.hidden=inboxSubTab!=="results";
  if(inboxSubTab==="results")action(()=>loadResults());
  else action(()=>loadInbox());
}
async function loadResults(){
  if(!state.authenticated)return;
  const hrs=Number($("#results-hours")?.value||24);
  resultsData=await api("/api/results?hours="+encodeURIComponent(hrs));
  renderResults();
}
function renderResults(){
  const kpi=$("#results-kpi-bar"), pills=$("#results-proj-pills"), list=$("#results-list");
  if(!kpi||!pills||!list)return;
  const s=resultsData.summary||{};
  const capTxt=s.max_concurrent>0?` · cap ${s.max_concurrent}`:"";
  kpi.replaceChildren(
    el("div","kpi-chip is-good",`✅ ${s.done||0} worked`),
    el("div","kpi-chip",`🤖 ${s.projects||0} projects`),
    el("div","kpi-chip"+((s.working_now||0)>0?" is-live":""),`⚡ ${s.working_now||0} live / ${s.queued_now||0} queued${capTxt}`),
    ...(s.failed>0?[el("div","kpi-chip is-warn",`⚠️ ${s.failed} failed`)]:[])
  );
  const projects=resultsData.projects||[];
  const allItems=resultsData.items||[];
  if(resultsProjectFilter!=="all"&&!projects.some(p=>p.bot_id===resultsProjectFilter))resultsProjectFilter="all";
  pills.replaceChildren();
  const makePill=(id,label,count)=>{
    const b=el("button","inbox-pill"+(resultsProjectFilter===id?" is-active":""),`${label} (${count})`);
    b.type="button";
    b.onclick=()=>{resultsProjectFilter=id;renderResults();};
    return b;
  };
  pills.append(makePill("all","All",allItems.length));
  for(const p of projects)pills.append(makePill(p.bot_id,p.bot_name,p.count));
  const shown=resultsProjectFilter==="all"?allItems:allItems.filter(i=>i.bot_id===resultsProjectFilter);
  list.replaceChildren();
  if(!shown.length){
    list.append(el("p","empty-card","No completed results in this window yet."));
    return;
  }
  for(const it of shown){
    const det=el("details","inbox-card result-card res-expand-card");
    const sum=el("summary","res-expand-summary");
    const head=el("div","inbox-card-head");
    const who=el("div","inbox-card-who");
    who.append(el("span","inbox-bot-dot "+String(it.bot_color||"iris")),el("strong","",it.bot_name),el("span","inbox-th-badge",(it.role_icon?it.role_icon+" ":"")+(it.thread_title||"General")));
    const meta=el("div","inbox-card-meta");
    meta.append(el("span","result-ok-tag","✓"));
    if(it.ended)meta.append(el("small","",relTime(it.ended)));
    meta.append(el("span","res-chev","▾"));
    head.append(who,meta);
    const hlTxt=it.headline||cleanBotSummary(it.summary,"Completed cleanly.");
    const hl=el("div","res-headline",hlTxt);
    sum.append(head,hl);
    det.append(sum);

    const bodyWrap=el("div","res-expand-body");
    const mdBox=el("div","res-md-body reply-markdown");
    let rendered=false;
    det.addEventListener("toggle",()=>{
      if(det.open&&!rendered){
        rendered=true;
        const fullMd=it.reply_md||it.summary||"Completed cleanly.";
        if(typeof renderReply==="function"){
          renderReply(mdBox,fullMd,it.bot_id,it.turn_id);
        }else{
          mdBox.textContent=fullMd;
        }
      }
    });
    const foot=el("div","inbox-card-foot");
    const openBtn=el("button","small","Open thread →");
    openBtn.type="button";
    openBtn.onclick=()=>action(async()=>{
      const targetBot=(state.bots||[]).find(b=>b.id===it.bot_id);
      if(!targetBot)return;
      if(it.thread_id)sessionStorage.setItem("thread."+targetBot.id,it.thread_id);
      else sessionStorage.removeItem("thread."+targetBot.id);
      setRailTab("bots");
      await select(targetBot);
    });
    foot.append(openBtn);
    if(it.needs_call)foot.append(el("small","inbox-bot-state","📌 Has follow-up options"));
    bodyWrap.append(mdBox,foot);
    det.append(bodyWrap);
    list.append(det);
  }
}
if($("#inbox-mode-needs"))$("#inbox-mode-needs").onclick=()=>setInboxSubTab("needs");
if($("#inbox-mode-results"))$("#inbox-mode-results").onclick=()=>setInboxSubTab("results");
if($("#results-hours"))$("#results-hours").onchange=()=>action(()=>loadResults());
if($("#inbox-refresh-btn"))$("#inbox-refresh-btn").onclick=()=>action(()=>inboxSubTab==="results"?loadResults():loadInbox());
function setRailTab(tab){
  activeTab=["bots","inbox","decisions","studio"].includes(tab)?tab:"bots";
  for(const btn of document.querySelectorAll("#rail-tabs [role='tab']")){
    btn.setAttribute("aria-selected",String(btn.dataset.tab===activeTab));
  }
  const panels={bots:$("#tab-bots"),inbox:$("#tab-inbox"),decisions:$("#tab-decisions"),studio:$("#tab-studio")};
  if(activeTab!=="bots")ensureBackGuard();
  for(const [k,node] of Object.entries(panels))if(node)node.hidden=k!==activeTab;
  placeDecisions();
  if(deskMQ.matches&&(activeTab==="decisions"||activeTab==="inbox")&&state.bot)goHome();
  else renderDesktopWelcome();
  if(activeTab==="decisions")action(loadDecisions);
  if(activeTab==="inbox")setInboxSubTab(inboxSubTab||"results");
}
function placeDecisions(){
  const list=$("#decisions-list"), slot=$("#desk-decisions"), home=$("#tab-decisions");
  if(!list||!slot||!home)return;
  if(deskMQ.matches){if(list.parentNode!==slot)slot.append(list);}
  else if(list.parentNode!==home)home.append(list);
  const hint=$("#rail-dec-hint");
  if(hint)hint.hidden=!deskMQ.matches;
}
function renderDecisions(){
  const data=state.decisions||{open_decisions:[],resolved_decisions:[],permissions:[],attention:[],recent:[],count:0};
  const openCount=(data.open_decisions?.length||0)+(data.permissions?.length||0);
  const attnCount=data.attention?.length||0;
  const histCount=(data.resolved_decisions?.length||0)+(data.recent?.length||0);
  const badge=$("#decisions-badge");
  if(badge){badge.textContent=String(data.count||0);badge.hidden=!(data.count>0);}
  const homePill=$("#home-decisions-pill");
  if(homePill){
    const totalCount=data.count||0;
    homePill.textContent="Decisions · "+totalCount+" open";
    homePill.hidden=true;
  }
  const box=$("#decisions-list");if(!box)return;
  const activeFilter=decFilter==="auto"?(openCount?"needs":attnCount?"blocked":"all"):decFilter;
  const sig=JSON.stringify([data,activeFilter]);
  if(sig===decisionsSig)return;
  decisionsSig=sig;
  box.replaceChildren();
  const findBot=id=>allBots().find(b=>b.id===id)||{id,name:id,kind:"project"};
  const hasAny=openCount||attnCount||histCount;
  if(!hasAny){
    box.append(el("p","empty-card","All clear — open decisions, live approvals, blocked runs, and completed outcomes across your bots will show up here."));
    return;
  }
  // Clean command toolbar with filter pills + Clear all blocked
  const bar=el("div","dec-toolbar");
  const pills=el("div","dec-filter-pills");
  const tabs=[
    {id:"needs",label:"Needs you",count:openCount},
    {id:"blocked",label:"Blocked",count:attnCount},
    {id:"history",label:"History",count:histCount},
    {id:"all",label:"All",count:openCount+attnCount+histCount},
  ];
  for(const t of tabs){
    const b=button(t.label+(t.count?" · "+t.count:""),()=>{decFilter=t.id;decisionsSig="";renderDecisions();},"dec-filter-btn"+(activeFilter===t.id?" active":""));
    pills.append(b);
  }
  bar.append(pills);
  if(attnCount>0){
    const clr=button("Clear "+attnCount+" blocked",async()=>{
      await api("/api/decisions",{action:"clear_attention"});
      decisionsSig="";
      notice("Cleared "+attnCount+" blocked item"+(attnCount===1?"":"s")+".");
      await loadDecisions();await refresh();
    },"small dec-clear-all");
    bar.append(clr);
  }
  box.append(bar);

  const showNeeds=activeFilter==="needs"||activeFilter==="all";
  const showBlocked=activeFilter==="blocked"||activeFilter==="all";
  const showHistory=activeFilter==="history"||activeFilter==="all";
  let shown=0;

  if(showNeeds&&data.open_decisions?.length){
    box.append(el("div","dec-section-title","Open decisions · "+data.open_decisions.length));
    for(const d of data.open_decisions){
      shown++;
      box.append(renderDecisionCard(d,{compact:false,onChange:async()=>{await loadDecisions();await refresh();}}));
    }
  }
  if(showNeeds&&data.permissions?.length){
    box.append(el("div","dec-section-title","Live approvals · "+data.permissions.length));
    for(const p of data.permissions){
      shown++;
      const card=el("article","decision-card dec-perm");
      const head=el("div","decision-head");
      const av=makeBotAvatar(p.bot_id,p.bot_name,p.bot_color);
      const meta=el("div","dec-head-copy");meta.append(el("strong","",p.bot_name));
      head.append(av,meta,el("span","state-pill perm","Approval"));
      card.append(head,el("div","decision-title",p.title));
      const acts=el("div","decision-actions");
      for(const [idx,opt] of (p.options||[]).entries()){
        acts.append(button(opt.name,async()=>{
          await api("/api/bots/"+encodeURIComponent(p.bot_id)+"/permission",{id:p.prompt_id,option:opt.optionId});
          decisionsSig="";await loadDecisions();await refresh();
        },idx===0?"primary small":"small"));
      }
      acts.append(button("Open chat",()=>select(findBot(p.bot_id)),"ghost-btn small"));
      card.append(acts);box.append(card);
    }
  }
  if(showBlocked&&data.attention?.length){
    box.append(el("div","dec-section-title","Blocked & interrupted · "+data.attention.length));
    for(const item of data.attention){
      shown++;
      const card=el("article","decision-card dec-blocked");
      const head=el("div","decision-head");
      const av=makeBotAvatar(item.bot_id,item.bot_name,item.bot_color);
      const meta=el("div","dec-head-copy");
      meta.append(el("strong","",item.bot_name));
      const ts=relTime(item.ended||item.started);
      if(ts)meta.append(el("span","dec-meta-time",ts));
      head.append(av,meta,el("span","state-pill warn",item.phase||item.state));
      card.append(head,el("div","decision-title",item.title||"Paused task"));
      if(item.summary)card.append(el("div","decision-summary",item.summary));
      const failHint=(()=>{
        const raw=((item.phase||"")+" "+(item.summary||"")+" "+(item.state||"")).toLowerCase();
        if(item.state==="interrupted"||raw.includes("interrupt")||raw.includes("restart"))return "Interrupted by a service restart — safe to retry.";
        if(raw.includes("429")||raw.includes("rate limit")||raw.includes("quota"))return "Hit a temporary rate limit — safe to retry.";
        if(raw.includes("timeout")||raw.includes("timed out"))return "Timed out waiting on a remote server — safe to retry.";
        if(raw.includes("403")||raw.includes("permission")||raw.includes("unauthorized"))return "Remote server returned an access/auth error.";
        return "";
      })();
      if(failHint)card.append(el("small","dec-fail-hint","💡 "+failHint));
      if(item.next_step)card.append(el("small","dec-next","Next · "+item.next_step));
      const acts=el("div","decision-actions");
      if(item.turn_id){
        acts.append(button("↻ Retry",async()=>{
          await api("/api/decisions",{action:"retry_turn",turn_id:item.turn_id});
          decisionsSig="";
          notice("Queued retry on "+item.bot_name+".");
          await loadDecisions();await refresh();
        },"primary small"));
      }
      acts.append(button("Discuss & Resume",()=>discussInBot(findBot(item.bot_id),'Let\'s resume and resolve: "'+(item.title||"this paused task")+'" [ref:turn:'+item.turn_id+']'),"small"));
      acts.append(button("Dismiss",async()=>{
        await api("/api/decisions",{action:"dismiss_attention",turn_id:item.turn_id,bot_id:item.bot_id});
        decisionsSig="";
        await loadDecisions();await refresh();
      },"ghost-btn small"));
      card.append(acts);box.append(card);
    }
  }
  if(showHistory&&data.resolved_decisions?.length){
    box.append(el("div","dec-section-title","Recently answered · "+data.resolved_decisions.length));
    for(const d of data.resolved_decisions){
      shown++;
      box.append(renderDecisionCard(d,{compact:false,onChange:async()=>{await loadDecisions();await refresh();}}));
    }
  }
  if(showHistory&&data.recent?.length){
    box.append(el("div","dec-section-title","Recent outcomes · "+data.recent.length));
    for(const item of data.recent){
      shown++;
      const card=el("article","decision-card dec-resolved");
      const head=el("div","decision-head");
      const av=makeBotAvatar(item.bot_id,item.bot_name,item.bot_color);
      const meta=el("div","dec-head-copy");
      meta.append(el("strong","",item.bot_name));
      const ts=relTime(item.ended||item.started);
      if(ts)meta.append(el("span","dec-meta-time",ts));
      head.append(av,meta,el("span","state-pill ok",item.phase||"Done"));
      card.append(head,el("div","decision-title",item.title||"Completed task"));
      if(item.summary)card.append(el("div","decision-summary",item.summary));
      if(item.next_step)card.append(el("small","dec-next","Next · "+item.next_step));
      const acts=el("div","decision-actions");
      acts.append(button("Open chat",()=>select(findBot(item.bot_id)),"small"));
      card.append(acts);box.append(card);
    }
  }
  if(!shown){
    const msg=activeFilter==="needs"?"No open decisions or live approvals right now."
      :activeFilter==="blocked"?"No blocked or interrupted runs."
      :"Nothing in history yet.";
    box.append(el("p","empty-card",msg));
  }
}
let backupWidgetLoaded=false;
async function loadBackupWidget(silent=false){
  if(!state.authenticated)return;
  const card=$("#home-backup-card"), btn=$("#bk-refresh-btn");
  if(!card)return;
  if(btn&&!silent){btn.disabled=true;btn.textContent="…";}
  try{
    const d=await api("/api/backup-status");
    backupWidgetLoaded=true;
    if(!d||!d.available){card.hidden=true;return;}
    card.hidden=false;
    renderBackupWidget(d);
    if(!silent)notice("Backup status refreshed.");
  }catch(e){
    if(!silent)notice(e.message||"Could not load backup status.");
  }finally{
    if(btn){btn.disabled=false;btn.textContent="↻";}
  }
}
function renderBackupWidget(d){
  const titleEl=$("#bk-title"), subEl=$("#bk-sub"), pill=$("#bk-pill");
  const fill=$("#bk-bar-fill"), meta=$("#bk-meta"), liveBox=$("#bk-live"), sitesBox=$("#bk-sites");
  if(titleEl)titleEl.textContent="💾 "+(d.title||"Site Backups");
  const svc=d.service_state||"unknown";
  const allDone=d.runner_state==="done"||(d.total_sites>0&&d.done_count>=d.total_sites);
  const isRunning=svc==="active"||svc==="activating";
  if(pill){
    pill.className="backup-pill "+(allDone?"is-done":isRunning?"is-run":"is-warn");
    pill.textContent=allDone?"✓ Done":isRunning?"● Running":("⚠ "+svc);
  }
  const lv=d.live||{};
  if(subEl){
    const parts=[];
    if(d.current_site&&!allDone)parts.push(d.current_site);
    if(lv.transferred)parts.push(lv.transferred);
    if(lv.speed)parts.push(lv.speed);
    parts.push(`${d.done_count||0}/${d.total_sites||0} sites`);
    subEl.textContent=parts.join(" · ");
  }
  if(fill)fill.style.width=Math.max(0,Math.min(100,Number(d.pct||0)))+"%";
  if(meta){
    meta.replaceChildren();
    const checked=d.checked_at?new Date(d.checked_at).toLocaleTimeString([],{hour:"2-digit",minute:"2-digit",second:"2-digit"}):"";
    const row1=el("div","backup-meta-row");
    row1.append(el("span","",`Progress: ${d.est_done_gb||0} GB / ${d.total_target_gb||0} GB (${d.pct||0}%)`));
    if(checked)row1.append(el("span","backup-muted",`Checked ${checked}`));
    meta.append(row1);
    const boxParts=[d.box_name||"Hetzner Storage Box"];
    if(d.box_used_gb!==null&&d.box_used_gb!==undefined){
      boxParts.push(`${d.box_used_gb} GB / ${(Number(d.box_total_gb||5120)/1024).toFixed(1)} TB used`);
    }
    meta.append(el("div","backup-muted",boxParts.join(" · ")));
  }
  if(liveBox){
    liveBox.replaceChildren();
    if(d.current_site&&(lv.transferred||lv.last_file||d.current_phase)){
      liveBox.hidden=false;
      const phaseLbl=d.current_phase==="db_and_config"?"DB & DirectAdmin config":"public_html (files & media)";
      const head=el("div","backup-live-head");
      head.append(el("strong","",`Active: ${d.current_site} — ${phaseLbl}`));
      if(typeof lv.errors==="number")head.append(el("span",lv.errors>0?"backup-err":"backup-ok",lv.errors>0?`${lv.errors} errors`:"0 errors"));
      liveBox.append(head);
      const stats=[];
      if(lv.transferred)stats.push(`Copied: ${lv.transferred}`);
      if(lv.speed)stats.push(`Speed: ${lv.speed}`);
      if(lv.xfr)stats.push(`Files: ${lv.xfr}`);
      if(lv.eta)stats.push(`ETA: ${lv.eta}`);
      if(stats.length)liveBox.append(el("div","backup-live-stats",stats.join(" · ")));
      if(lv.last_file)liveBox.append(el("div","backup-live-file",`Latest file: ${lv.last_file}`));
    }else{
      liveBox.hidden=true;
    }
  }
  if(sitesBox){
    sitesBox.replaceChildren();
    for(const s of (d.sites||[])){
      const row=el("div","backup-site-row is-"+(s.state||"pending"));
      const left=el("div","backup-site-left");
      left.append(el("span","backup-site-name",s.site));
      const info=[];
      if(s.target_gb>0)info.push(`${s.target_gb} GB`);
      if(s.db_rc===0)info.push("DB ✓");
      if(s.state==="running"&&s.transferred)info.push(s.transferred+(s.speed?` · ${s.speed}`:""));
      if(info.length)left.append(el("small","backup-muted",info.join(" · ")));
      const stLbl=s.state==="done"?"✓ Done":s.state==="running"?"● Running":s.state==="partial_error"?"⚠ Partial":s.state==="stopped"?"⏸ Stopped":"Queued";
      row.append(left,el("span","backup-site-badge is-"+(s.state||"pending"),stLbl));
      sitesBox.append(row);
    }
  }
}
if($("#bk-refresh-btn"))$("#bk-refresh-btn").onclick=(e)=>{e.preventDefault();e.stopPropagation();loadBackupWidget(false);};
async function loadDecisions(){
  if(!state.authenticated)return;
  loadInbox(true);
  if(!backupWidgetLoaded)loadBackupWidget(true);
  try{
    state.decisions=await api("/api/decisions");
    renderDecisions();
    renderDesktopWelcome();
  }catch(e){if(e.status===401)throw e;}
}
function renderDigest(){
  const d=state.digest||{briefing:null,since_brief:[]};
  const sig=JSON.stringify(d);
  if(sig===digestSig)return;
  digestSig=sig;
  const brief=d.briefing, card=$("#brief-card");
  if(card){
    card.hidden=!brief;
    if(brief){
      $("#brief-date-text").textContent=brief.date_label||"Latest";
      $("#brief-heading").textContent=brief.name||"Daily briefing";
      $("#brief-preview").textContent=brief.preview||"";
    }
  }
  const sinceSec=$("#since-brief"), sinceList=$("#since-list"), sinceCount=$("#since-count");
  if(sinceSec&&sinceList){
    const items=(d.since_brief||[]).slice(0,6);
    sinceSec.hidden=!items.length;
    if(sinceCount)sinceCount.textContent=String(items.length);
    if(deskMQ.matches&&items.length)sinceSec.open=true;
    sinceList.replaceChildren();
    const findBot=id=>allBots().find(b=>b.id===id)||{id,name:id,kind:"project"};
    for(const item of items){
      const row=button("",()=>select(findBot(item.bot_id)),"since-row");
      const av=el("span","avatar "+botColor({id:item.bot_id,name:item.bot_name}),botInitials(item.bot_name));
      av.style.width="28px";av.style.height="28px";av.style.borderRadius="9px";av.style.fontSize="0.72rem";
      av.setAttribute("aria-hidden","true");
      const copy=el("span","since-row-copy");
      const meta=item.bot_name+(item.timestamp?" · "+formatTurnTime(item.timestamp):"");
      copy.append(el("strong","",meta),el("small","",plainForSpeech(item.excerpt||item.title||"")));
      row.append(av,copy);
      sinceList.append(row);
    }
  }
}
let homeModelsLoadedAt=0;
function fillModelSelect(sel,models,defaultLabel,selected){
  if(!sel)return;
  sel.replaceChildren();
  sel.append(new Option(defaultLabel,""));
  for(const m of (models||[])){
    const p=modelParts(m.name||m.modelId);
    sel.append(new Option(p.short+(p.provider&&p.provider!=="Other"?` (${p.provider})`:""),m.modelId));
  }
  if(selected&&![...sel.options].some(o=>o.value===selected))sel.append(new Option(selected,selected));
  sel.value=selected||"";
}
function renderHomeModels(data){
  const card=$("#home-models-card");if(!card||!data)return;
  const models=data.models||state.models||[];
  if(!models.length&&!(data.bots||[]).length){card.hidden=true;return;}
  card.hidden=false;
  const defs=data.defaults||{bot:"",cron:"",heal:""};
  const bSel=$("#hm-def-bot"),cSel=$("#hm-def-cron"),hSel=$("#hm-def-heal");
  fillModelSelect(bSel,models,"Hermes CLI default",defs.bot);
  fillModelSelect(cSel,models,"Hermes CLI default",defs.cron);
  fillModelSelect(hSel,models,"Same as Bots default",defs.heal);
  const saveDefs=()=>action(async()=>{
    const next=await api("/api/mesh18/models",{action:"set_defaults",bot:bSel.value,cron:cSel.value,heal:hSel.value});
    if(state.app_settings){
      state.app_settings.default_model=next.defaults?.bot||"";
      state.app_settings.default_cron_model=next.defaults?.cron||"";
      state.app_settings.default_heal_model=next.defaults?.heal||"";
    }
    renderHomeModels(next);syncModelButton();
    notice("Saved model defaults.");
  });
  if(bSel)bSel.onchange=saveDefs;
  if(cSel)cSel.onchange=saveDefs;
  if(hSel)hSel.onchange=saveDefs;
  const bots=data.bots||[], crons=data.crons||[];
  const bOv=bots.filter(b=>b.overridden).length, cOv=crons.filter(c=>c.overridden).length;
  const totalOv=bOv+cOv;
  const shortModel=id=>{if(!id)return "Default";const m=models.find(x=>x.modelId===id);return m?modelParts(m.name||id).short:id.split("/").pop();};
  if($("#home-models-summary-text"))$("#home-models-summary-text").textContent=`Bots: ${shortModel(defs.bot)} · Crons: ${shortModel(defs.cron)}`;
  if($("#home-models-badge"))$("#home-models-badge").textContent=totalOv?(totalOv+" override"+(totalOv===1?"":"s")):"All default";
  if($("#hm-overrides-summary"))$("#hm-overrides-summary").textContent=`${bots.length} bots · ${crons.length} AI crons`;
  const list=$("#hm-overrides-list");if(!list)return;
  list.replaceChildren();
  const addGroup=(title,items,defLbl,onSave)=>{
    if(!items.length)return;
    list.append(el("div","hm-ov-group-title",title));
    for(const item of items){
      const row=el("div","hm-ov-row"+(item.overridden?" is-overridden":""));
      const lbl=el("div","hm-ov-name");
      lbl.append(el("strong","",item.name));
      if(item.overridden)lbl.append(el("span","hm-ov-pill","Override"));
      const s=el("select","hm-ov-select");
      fillModelSelect(s,models,defLbl,item.model||"");
      s.onchange=()=>onSave(item,s.value);
      row.append(lbl,s);
      list.append(row);
    }
  };
  addGroup("Bots",bots,"Use Bots default",(item,val)=>action(async()=>{
    const next=await api("/api/mesh18/models",{action:"set_bot_model",bot_id:item.id,model:val});
    renderHomeModels(next);
    notice(val?`Set ${item.name} override.`:`Reset ${item.name} to Bots default.`);
  }));
  addGroup("AI Crons",crons,"Use Crons default",(item,val)=>action(async()=>{
    const next=await api("/api/mesh18/models",{action:"set_cron_model",job_id:item.id,model:val});
    renderHomeModels(next);
    notice(val?`Set ${item.name} override.`:`Reset ${item.name} to Crons default.`);
  }));
  if(data.script_crons){
    list.append(el("small","note",`${data.script_crons} script-only crons run locally without an LLM.`));
  }
}
async function loadFleetSettings(){
  const card=$("#prefs-fleet-card");
  if(!card||!state.authenticated)return;
  const cnt=$("#prefs-fleet-count"), list=$("#prefs-fleet-hosts"), st=$("#prefs-fleet-status");
  const pSel=$("#fl-def-primary"), bSel=$("#fl-def-backup"), aSel=$("#fl-def-access"), apSel=$("#fl-def-approval");
  try{
    const data=await api("/api/meshchief/fleet");
    const fleet=data.fleet||{}, hosts=data.hosts||[];
    const online=hosts.filter(h=>h.online).length;
    if(cnt)cnt.textContent=`${online}/${hosts.length} online`;
    const allowed=fleet.allowed_hosts||{};
    const saveFleet=async(patch)=>{
      if(st)st.textContent="Saving…";
      const next=await api("/api/meshchief/fleet",patch);
      if(st)st.textContent="Saved fleet defaults.";
      setTimeout(()=>{if(st&&st.textContent==="Saved fleet defaults.")st.textContent="";},2500);
      return next;
    };
    if(list){
      list.replaceChildren();
      for(const h of hosts){
        const key=h.isLocal?"local":(h.name||h.id);
        const row=el("label","fleet-host-row");
        const cb=document.createElement("input");
        cb.type="checkbox";
        cb.checked=allowed[key]!==false;
        cb.onchange=()=>action(async()=>{
          const nextMap={...allowed,[key]:cb.checked};
          await saveFleet({allowed_hosts:nextMap});
          allowed[key]=cb.checked;
        });
        const dot=el("span","m18-desk-dot"+(h.online?" is-on":""));
        const name=el("span","fleet-host-name",h.name+(h.isLocal?" (this server)":""));
        const badge=el("small","note",h.online?"Online":"Offline");
        row.append(cb,dot,name,badge);
        list.append(row);
      }
      if(!hosts.length)list.append(el("small","note","No paired MeshChief computers detected yet."));
    }
    const fillHostSel=(sel,incNone,val)=>{
      if(!sel)return;
      sel.replaceChildren();
      if(incNone)sel.append(new Option("None (no failover)",""));
      for(const h of hosts){
        const v=h.isLocal?"":(h.name||h.id);
        sel.append(new Option(h.name+(h.isLocal?" (this server)":"")+(h.online?"":" · offline"),v));
      }
      sel.value=val||"";
    };
    fillHostSel(pSel,false,fleet.default_primary_host);
    fillHostSel(bSel,true,fleet.default_backup_host);
    if(aSel)aSel.value=fleet.default_access_mode||"act";
    if(apSel)apSel.value=fleet.default_approval_mode||"auto_publish";
    const onDefChange=()=>action(()=>saveFleet({
      default_primary_host:pSel?.value||"",
      default_backup_host:bSel?.value||"",
      default_access_mode:aSel?.value||"act",
      default_approval_mode:apSel?.value||"auto_publish",
    }));
    if(pSel)pSel.onchange=onDefChange;
    if(bSel)bSel.onchange=onDefChange;
    if(aSel)aSel.onchange=onDefChange;
    if(apSel)apSel.onchange=onDefChange;
  }catch(e){
    if(cnt)cnt.textContent="Unavailable";
    if(st)st.textContent=e?.message||"Could not load MeshChief fleet.";
  }
}
if($("#prefs-fleet-card"))$("#prefs-fleet-card").addEventListener("toggle",e=>{if(e.target.open)loadFleetSettings();});
async function loadHomeModels(force=false){
  if(!state.authenticated)return;
  if(!force&&Date.now()-homeModelsLoadedAt<15000)return;
  homeModelsLoadedAt=Date.now();
  try{
    const data=await api("/api/mesh18/models");
    renderHomeModels(data);
  }catch{}
}
async function loadDigest(){
  if(!state.authenticated)return;
  try{
    state.digest=await api("/api/briefing");
    renderDigest();
    placeDigest();
  }catch(e){if(e.status===401)throw e;}
}
async function openRoutinesDialog(){
  $("#routines-status").textContent="Loading Hermes crons…";
  $("#routines-list").replaceChildren();
  $("#routines-dialog").showModal();
  const inv=await api("/api/routines");
  renderRoutinesDialog(inv);
}
function renderRoutinesDialog(inv){
  const list=$("#routines-list");list.replaceChildren();
  const jobs=inv.jobs||[], bots=inv.bots||[];
  $("#routines-status").textContent=jobs.length+" scheduled "+(jobs.length===1?"job":"jobs")+" in HERMES_HOME/cron";
  if(!jobs.length){
    list.append(el("p","empty-card","No Hermes cron jobs found yet. Create scheduled jobs with `hermes cron` and they will appear here."));
    return;
  }
  for(const j of jobs){
    const row=el("article","routine-row");
    const h=el("header");
    h.append(el("strong","",j.name),el("small","",j.schedule||(j.enabled?"scheduled":"paused")));
    row.append(h);
    const meta=[j.enabled?"Active":"Paused",j.last_status?"Last: "+j.last_status:"",j.recoveries_24h?("Auto-heals (24h): "+j.recoveries_24h):"",j.is_briefing?"Daily briefing source":""].filter(Boolean).join(" · ");
    row.append(el("small","",meta));
    const ctrls=el("div","routine-controls");
    const sel=el("select");
    sel.append(new Option("Not linked to a bot",""));
    for(const b of bots)sel.append(new Option(b.name,b.id));
    sel.value=j.bot_id||"";
    sel.onchange=()=>action(async()=>{
      const next=await api("/api/routines",{action:"link",job_id:j.id,bot_id:sel.value,auto_heal:j.auto_heal!==false,thread_id:""});
      renderRoutinesDialog(next);digestSig="";loadDigest();
      notice(sel.value?"Linked "+j.name+" to bot chat.":"Unlinked "+j.name+".");
    });
    ctrls.append(sel);
    if(j.bot_id){
      const tSel=el("select","routine-thread-select");
      tSel.title="Target thread inside this bot";
      tSel.append(new Option("Thread: General",""));
      const bThreads=(inv.bot_threads&&inv.bot_threads[j.bot_id])||[];
      for(const t of bThreads)tSel.append(new Option("Thread: "+t.title,t.id));
      if(!bThreads.some(t=>(t.title||"").toLowerCase()==="routines")){
        tSel.append(new Option("+ Create 'Routines' thread","__new_routines__"));
      }
      tSel.value=j.thread_id||"";
      tSel.onchange=()=>action(async()=>{
        const next=await api("/api/routines",{action:"link",job_id:j.id,bot_id:j.bot_id,auto_heal:j.auto_heal!==false,thread_id:tSel.value});
        renderRoutinesDialog(next);digestSig="";loadDigest();
        notice(tSel.value?"Routed "+j.name+" to sub-thread.":"Routed "+j.name+" to General.");
      });
      ctrls.append(tSel);
      const ahOn=j.auto_heal!==false;
      ctrls.append(button(ahOn?"Auto-heal: On":"Auto-heal: Off",async()=>{
        const next=await api("/api/routines",{action:"link",job_id:j.id,bot_id:j.bot_id,auto_heal:!ahOn,thread_id:j.thread_id||""});
        renderRoutinesDialog(next);
        notice((!ahOn?"Enabled":"Paused")+" autonomous recovery for "+j.name+".");
      },(ahOn?"primary ":"")+"small"));
    }
    if(!j.bot_id&&j.suggested_bot_id){
      const sb=bots.find(b=>b.id===j.suggested_bot_id);
      if(sb)ctrls.append(button("Link → "+sb.name,async()=>{
        const next=await api("/api/routines",{action:"link",job_id:j.id,bot_id:sb.id});
        renderRoutinesDialog(next);digestSig="";loadDigest();
      },"small"));
    }
    ctrls.append(button(j.is_briefing?"Briefing ★":"Set as briefing",async()=>{
      const next=await api("/api/routines",{action:"set_briefing",job_id:j.is_briefing?"":j.id});
      renderRoutinesDialog(next);digestSig="";loadDigest();
    },"small"));
    row.append(ctrls);
    list.append(row);
  }
}
function renderTransportCard(){
  const mode=$("#tr-mode"), relay=$("#tr-relay"), hint=$("#tr-hint");
  if(mode){
    const isTs=state.transport==="tailscale";
    mode.textContent=isTs?"Tailscale Private Network":"Localhost / SSH only";
    mode.className="status-dot "+(isTs?"ok":"warn");
  }
  if(relay){
    relay.replaceChildren();
    if(state.meshchief){
      relay.append(el("span","state-pill ok","Connected"));
    }else{
      const link=el("a","","Optional upgrade · meshchief.com");
      link.href="https://meshchief.com";link.target="_blank";link.rel="noopener noreferrer";
      relay.append(link);
    }
  }
  if(hint){
    hint.textContent=state.transport==="tailscale"
      ?"Phone & desktop devices connect privately over Tailscale. Zero-VPN MeshChief Relay coming soon."
      :"Only reachable on this computer or via SSH tunnel. Install free Tailscale on this server & your phone (or upgrade to MeshChief Relay when available).";
  }
}
function updatePwaStrip(){
  const strip=$("#pwa-strip");if(!strip)return;
  const standalone=window.matchMedia?.("(display-mode: standalone)")?.matches||navigator.standalone===true;
  if(embedded||standalone||localStorage.getItem("hermes-mesh.pwa-dismissed")){strip.hidden=true;return;}
  const ua=navigator.userAgent||"";
  const tip=$("#pwa-tip"), btn=$("#pwa-install-btn");
  if(deferredInstallPrompt){
    tip.textContent="Fast launch & standalone app window — auto-updates live.";
    btn.hidden=false;strip.hidden=false;
  }else if(/iPhone|iPad|iPod/i.test(ua)){
    tip.textContent="Tap Share ⎋ → Add to Home Screen for an app icon.";
    btn.hidden=true;strip.hidden=false;
  }else{
    tip.textContent="Use your browser menu → Install app / Add to Home Screen.";
    btn.hidden=true;strip.hidden=false;
  }
}
let prevUnreadByBot=null;
const lastNotifAt=new Map();
function notifConfig(){
  const n=(state.appSettings&&state.appSettings.notifications)||{};
  return {
    enabled: n.enabled!==false,
    failed_crons: n.failed_crons!==false,
    failed_cron_interval_min: Number.isFinite(Number(n.failed_cron_interval_min))?Number(n.failed_cron_interval_min):15,
    approvals: n.approvals!==false,
    bot_replies: n.bot_replies!==false,
    reply_cooldown_min: Number.isFinite(Number(n.reply_cooldown_min))?Number(n.reply_cooldown_min):0,
    social_cron_jitter_min: Number.isFinite(Number(n.social_cron_jitter_min))?Number(n.social_cron_jitter_min):15,
    quiet_start: String(n.quiet_start||""),
    quiet_end: String(n.quiet_end||""),
  };
}
function isQuietHoursNow(cfg){
  if(!cfg.quiet_start||!cfg.quiet_end)return false;
  const now=new Date();
  const cur=now.getHours()*60+now.getMinutes();
  const [sh,sm]=cfg.quiet_start.split(":").map(Number);
  const [eh,em]=cfg.quiet_end.split(":").map(Number);
  if([sh,sm,eh,em].some(Number.isNaN))return false;
  const s=sh*60+sm, e=eh*60+em;
  if(s===e)return false;
  return s<e?(cur>=s&&cur<e):(cur>=s||cur<e);
}
function checkIncomingBotAlerts(bots){
  const cur=new Map();
  let totalUnread=0;
  const cfg=notifConfig();
  const quiet=isQuietHoursNow(cfg);
  const nowMs=Date.now();
  for(const b of bots){
    const cnt=(b.unread||0)+(b.open_decisions||0)+(b.permissions||0);
    cur.set(b.id,cnt);
    totalUnread+=cnt;
    if(prevUnreadByBot&&cnt>(prevUnreadByBot.get(b.id)||0)&&state.bot?.id!==b.id){
      const isApproval=!!(b.permissions||b.open_decisions);
      const why=b.permissions?"needs approval":b.open_decisions?"has a decision waiting":"sent a new message";
      const allowed=cfg.enabled&&!quiet&&(isApproval?cfg.approvals:cfg.bot_replies);
      const cdMin=isApproval?0:(cfg.reply_cooldown_min||0);
      const prevTs=lastNotifAt.get(b.id)||0;
      const cooled=(cdMin<=0)||(nowMs-prevTs>=cdMin*60*1000);
      if(allowed&&cooled){
        lastNotifAt.set(b.id,nowMs);
        notice(`${b.name} ${why}`);
        try{
          if(document.hidden&&window.Notification&&Notification.permission==="granted"){
            new Notification(b.name,{body:`${b.name} ${why}`,tag:"hm-"+b.id});
          }
        }catch{}
      }
    }
  }
  prevUnreadByBot=cur;
  const botsTab=document.querySelector('#rail-tabs [data-tab="bots"]');
  if(botsTab){
    let badge=botsTab.querySelector(".tab-badge");
    if(!badge){badge=el("span","tab-badge");botsTab.append(" ",badge);}
    badge.textContent=String(totalUnread);
    badge.hidden=totalUnread===0;
  }
}
async function openChiefBoard(headBot){
  const dlg=$("#chief-board-dialog");
  if(!dlg){if(headBot)return select(headBot);return;}
  const pulse=$("#chief-board-pulse");
  const decBox=$("#chief-board-decisions");
  const swBox=$("#chief-board-sweeps");
  const runBtn=$("#chief-run-sweep");
  const chatBtn=$("#chief-open-chat");
  const tabTl=$("#cb-tab-timeline"), tabRules=$("#cb-tab-rules");
  const panTl=$("#cb-panel-timeline"), panRules=$("#cb-panel-rules");
  const rulesBox=$("#chief-board-rules"), ruleForm=$("#cb-rule-form"), ruleInput=$("#cb-rule-input");
  const callout=$("#cb-dec-callout");
  function setCbTab(which){
    const map={timeline:[tabTl,panTl],rules:[tabRules,panRules]};
    for(const [k,[tb,pn]] of Object.entries(map)){
      const on=k===which;
      if(tb){tb.classList.toggle("is-active",on);tb.setAttribute("aria-selected",String(on));}
      if(pn)pn.hidden=!on;
    }
  }
  if(tabTl)tabTl.onclick=()=>setCbTab("timeline");
  if(tabRules)tabRules.onclick=()=>setCbTab("rules");
  if(ruleForm)ruleForm.onsubmit=async e=>{
    e.preventDefault();
    const txt=(ruleInput?.value||"").trim();
    if(!txt)return;
    ruleInput.disabled=true;
    try{
      await api("/api/chief-board",{action:"add_rule",rule:txt});
      ruleInput.value="";
      notice("Orchestrator rule saved.");
      await loadChiefBoard();
    }catch(err){notice("Could not save rule: "+(err?.message||err));}
    finally{ruleInput.disabled=false;}
  };
  setCbTab("timeline");
  if(chatBtn)chatBtn.onclick=()=>{dlg.close();if(headBot)select(headBot);};
  if(runBtn)runBtn.onclick=async()=>{
    runBtn.disabled=true;runBtn.textContent="Queuing…";
    try{
      await api("/api/chief-board",{action:"run_sweep"});
      notice("Chief of Staff sweep queued.");
      await loadChiefBoard();
    }catch(e){notice("Could not queue sweep: "+(e?.message||e));}
    finally{runBtn.disabled=false;runBtn.textContent="⚡ Run Sweep";}
  };
  async function loadChiefBoard(){
    pulse.textContent="Loading fleet status…";
    if(decBox)decBox.replaceChildren();
    swBox.replaceChildren();
    const res=await api("/api/chief-board");
    const wk=res.working||[];
    const qn=res.queued_count||0;
    const decs=res.decisions||[];
    const sweeps=res.sweeps||[];
    const rules=res.rules||[];
    const totalDecs=Math.max(decs.length, Number(state.decisions?.count||0));
    if($("#cb-cnt-sweeps"))$("#cb-cnt-sweeps").textContent=String(sweeps.length);
    if($("#cb-cnt-rules"))$("#cb-cnt-rules").textContent=String(rules.length);
    if(rulesBox){
      rulesBox.replaceChildren();
      if(!rules.length){
        rulesBox.append(el("div","cb-empty","No learned rules yet — add one above or answer decisions to teach your Orchestrator."));
      }else{
        rules.forEach((rTxt,idx)=>{
          const rc=el("div","cb-rule-chip");
          rc.append(el("span","cb-rule-text",rTxt));
          const del=el("button","small ghost-btn cb-rule-del","×");
          del.type="button";del.title="Remove rule";
          del.onclick=async()=>{
            del.disabled=true;
            try{await api("/api/chief-board",{action:"delete_rule",index:idx});rc.remove();notice("Rule removed.");await loadChiefBoard();}
            catch{del.disabled=false;}
          };
          rc.append(del);
          rulesBox.append(rc);
        });
      }
    }
    pulse.replaceChildren(
      el("span","cb-pill "+(wk.length?"is-working":"is-ok"),wk.length?`● Working (${wk.map(w=>w.bot_name||w.bot).join(", ")})`:"● Fleet Idle"),
      el("span","cb-pill",`Queued: ${qn}`)
    );
    if(callout){
      if(totalDecs){
        callout.hidden=false;
        callout.replaceChildren(
          el("span","",`✋ ${totalDecs} decision${totalDecs===1?"":"s"} waiting for you`),
          button("Open Decisions →",()=>{dlg.close();const dt=$('#rail-tabs [data-tab="decisions"]');if(dt)dt.click();},"small primary")
        );
      }else{
        callout.hidden=true;
      }
    }
    if(decBox){
    if(!decs.length){
      decBox.append(el("div","cb-empty","✓ All clear — no CEO decisions waiting on you."));
    }else{
      for(const d of decs){
        const c=el("article","cb-card cb-decision");
        const hd=el("div","cb-card-head");
        hd.append(el("strong","",d.title||"Decision"),el("span","cb-badge is-warn",d.bot_name||"Chief"));
        c.append(hd);
        if(d.detail)c.append(el("p","cb-detail",d.detail));
        const acts=el("div","cb-actions");
        for(const opt of (d.options||["Approve & Proceed"]).filter(o=>String(o).trim().toLowerCase()!=="dismiss")){
          const b=el("button","small cb-opt-btn",opt);
          b.type="button";
          b.onclick=async()=>{
            const orig=b.textContent;
            b.disabled=true;b.textContent="Saving…";
            try{
              if(d.kind==="decision"){
                await api("/api/decisions",{action:"answer",id:d.id,answer:opt});
              }else{
                await api("/api/chief-board",{action:"resolve_turn",turn_id:d.id,choice:opt});
              }
              c.remove();
              notice("Decision recorded: "+opt);
              await loadChiefBoard();
              refresh();
            }catch(e){
              b.disabled=false;b.textContent=orig;
              notice("Error saving decision: "+(e?.message||e));
            }
          };
          acts.append(b);
        }
        const dis=el("button","small ghost-btn","Dismiss");
        dis.type="button";
        dis.onclick=async()=>{
          dis.disabled=true;dis.textContent="Dismissing…";
          try{
            if(d.kind==="decision")await api("/api/decisions",{action:"dismiss",id:d.id});
            else await api("/api/chief-board",{action:"resolve_turn",turn_id:d.id,choice:"dismiss"});
            c.remove();
            notice("Dismissed.");
            await loadChiefBoard();
            refresh();
          }catch(e){
            dis.disabled=false;dis.textContent="Dismiss";
            notice("Error dismissing: "+(e?.message||e));
          }
        };
        acts.append(dis);
        c.append(acts);
        decBox.append(c);
      }
    }
    }
    if(!sweeps.length){
      swBox.append(el("div","cb-empty","No sweeps recorded yet."));
    }else{
      for(const s of sweeps){
        const row=el("div","cb-tl-item");
        const stCls=s.state==="done"?"is-ok":s.state==="blocked"?"is-warn":"is-working";
        row.append(el("span","cb-tl-dot "+stCls,""));
        const c=el("article","cb-card cb-tl-card");
        const hd=el("div","cb-card-head");
        const stTxt=s.state==="done"?"✓ Done":s.state==="blocked"?"✋ Needs You":"● Running";
        const clock=s.ts?new Date(s.ts*1000).toLocaleTimeString([],{hour:"numeric",minute:"2-digit"}):"";
        const rel=typeof relTime==="function"?relTime(s.ts):"";
        hd.append(el("strong","",clock&&rel?`${clock} · ${rel}`:(clock||rel||"Sweep")),el("span","cb-badge "+stCls,stTxt));
        c.append(hd);
        const ul=el("ul","cb-bullets");
        for(const b of (s.bullets||[]))ul.append(el("li","",b));
        c.append(ul);
        if(s.raw&&s.raw.length>240){
          const det=el("details","cb-raw");
          det.append(el("summary","","Show full log"),el("pre","",s.raw));
          c.append(det);
        }
        row.append(c);
        swBox.append(row);
      }
    }
  }
  if(!dlg.open)dlg.showModal();
  await loadChiefBoard();
}

function cleanBotSummary(raw,fallback="Hermes project"){
  let s=String(raw||"").trim();
  if(!s)return fallback;
  s=s.replace(/^🤝\s*Assigned from [^:]+:\s*/i,"")
     .replace(/^⚡\s*Scheduled autopilot pass\s*\([^)]*\)\s*[-–:]?\s*/i,"")
     .replace(/^Chief of Staff 2h Fleet Sweep\s*(?:\([^)]*\))?\s*:\s*/i,"")
     .replace(/^(?:Owner|Andrew)\s+(?:Decision|decided)\s*(?:\([^)]*\))?\s*:\s*/i,"")
     .replace(/^Guardrails acknowledged:[^\n]*\s*/i,"")
     .replace(/^⏳\s*[^\n]*blocked\s*\([^)]*\)\s*/i,"Needs your review")
     .replace(/\s+/g," ").trim();
  return s.slice(0,92)||fallback;
}

function renderHome(){
  const bots=state.bots, studio=state.studioBots||[];
  checkIncomingBotAlerts(bots);
  const q=botFilter.trim().toLowerCase();
  const starred=bots.filter(b=>b.starred);
  const needsBots=bots.filter(b=>(b.unread||0)>0||(b.open_decisions||0)>0||(b.permissions||0)>0||b.state==="blocked");
  const validModes=new Set(["latest","starred","needs","all"]);
  const curMode=validModes.has(botRosterMode)?botRosterMode:"latest";
  const effMode=q?"search":(curMode==="starred"&&starred.length===0?"latest":curMode);
  const rawVisible=q
    ?bots.filter(b=>(b.name+" "+(b.role||"")+" "+(b.last_task||"")).toLowerCase().includes(q))
    :effMode==="needs"?needsBots
    :effMode==="starred"?starred
    :bots;
  const sortedVisible=[...rawVisible].sort((a,b)=>{
    const aWork=a.state==="working"?1:0, bWork=b.state==="working"?1:0;
    if(aWork!==bWork)return bWork-aWork;
    if(effMode==="latest"){
      const aTs=Number(a.last_activity||0), bTs=Number(b.last_activity||0);
      if(aTs!==bTs)return bTs-aTs;
    }
    const aNeed=(a.permissions||0)+(a.open_decisions||0)>0||a.state==="blocked"?1:0;
    const bNeed=(b.permissions||0)+(b.open_decisions||0)>0||b.state==="blocked"?1:0;
    if(aNeed!==bNeed)return bNeed-aNeed;
    const aUn=(a.unread||0)>0?1:0;
    const bUn=(b.unread||0)>0?1:0;
    if(aUn!==bUn)return bUn-aUn;
    const aTs=Number(a.last_activity||0), bTs=Number(b.last_activity||0);
    if(aTs!==bTs)return bTs-aTs;
    return (b.starred?1:0)-(a.starred?1:0);
  });
  const visibleBots=effMode==="latest"?sortedVisible.slice(0,10):sortedVisible;
  const last=!q&&effMode==="all"?bots.find(b=>b.id===localStorage.getItem(localKey("last"))):null;
  const sig=JSON.stringify([bots,studio,last?.id,state.bot?.id,q,effMode,needsBots.length,state.decisions?.count||0,state.ready,state.meshchief,state.extensions?.staged?.length]);
  if(sig===rosterView)return;
  rosterView=sig;
  const strip=$("#host-strip");
  if(strip)strip.textContent=(state.ready?"Hermes ready":"Hermes online")+(state.meshchief?" · MeshChief":"");
  const label=$("#roster-label"), toggle=$("#toggle-all-bots"), rfBox=$("#roster-filter-pills");
  if(label)label.textContent=q?"Matches":effMode==="latest"?"Latest":effMode==="needs"?"Needs you":effMode==="starred"?"Starred":"All bots";
  if(toggle)toggle.hidden=true;
  if(rfBox){
    rfBox.hidden=!!q||bots.length===0;
    rfBox.querySelectorAll(".rf-pill").forEach(btn=>{
      const m=btn.dataset.rf;
      btn.classList.toggle("active",m===effMode);
      if(m==="all")btn.textContent=`All (${bots.length})`;
      btn.onclick=()=>{
        botRosterMode=m;
        try{localStorage.setItem("hermes-mesh.roster-mode",m);}catch{}
        showAllBots=m==="all";
        rosterView="";
        renderHome();
      };
    });
    const nb=$("#rf-needs-count");
    if(nb){nb.textContent=String(needsBots.length);nb.hidden=needsBots.length===0;}
  }
  const markReadBtn=$("#mark-all-read-btn");
  if(markReadBtn){
    const totalUnread=(state.bots||[]).reduce((sum,b)=>sum+(Number(b.unread)||0),0);
    markReadBtn.hidden=totalUnread===0;
    markReadBtn.onclick=()=>action(async()=>{
      await api("/api/mark-all-read",{});
      rosterView="";
      await refresh();
      notice("Marked all bots as read.");
    });
  }
  const resume=$("#resume-project");
  if(resume)resume.hidden=true;
  const attention=$("#attention"),waiting=allBots().filter(b=>b.permissions);
  attention.hidden=!waiting.length;
  attention.replaceChildren();
  if(waiting.length)attention.append(el("h2","","Needs your answer"),...waiting.map(b=>
    button(b.name+" · "+b.permissions+" permission "+(b.permissions===1?"request":"requests"),()=>select(b))));
  const headBot=(state.bots||[]).find(b=>b.id==="chief-of-staff"||b.role_preset==="orchestrator");
  const sb=$("#fleet-scoreboard");
  if(sb){
    const workingBots=(state.bots||[]).filter(b=>b.state==="working"||b.working);
    const nonHead=(state.bots||[]).filter(b=>!headBot||b.id!==headBot.id);
    const activeCount=nonHead.filter(b=>!b.automations_paused).length;
    const priCount=nonHead.filter(b=>b.starred&&!b.automations_paused).length;
    const openDecCnt=Number(state.decisions?.count ?? (Array.isArray(state.decisions?.open_decisions)?state.decisions.open_decisions.length:0));
    sb.hidden=(state.bots||[]).length===0;
    sb.replaceChildren();
    const mkStat=(lbl,val,cls,onClick)=>{
      const b=el(onClick?"button":"div","fs-item "+(cls||""));
      if(onClick){b.type="button";b.onclick=onClick;}
      b.append(el("strong","",String(val)),el("span","",lbl));
      return b;
    };
    sb.append(
      mkStat("Working",workingBots.length,workingBots.length?"is-working":""),
      mkStat("Decisions",openDecCnt,openDecCnt?"is-warn":"is-ok",()=>{const dt=$('#rail-tabs [data-tab="decisions"]');if(dt)dt.click();}),
      mkStat("Priority",priCount,""),
      mkStat("Active",activeCount,"")
    );
  }
  const headSlot=$("#head-bot-slot");
  if(headSlot){
    headSlot.replaceChildren();
    if(headBot){
      headSlot.hidden=false;
      const workingOthers=(state.bots||[]).filter(b=>b.id!==headBot.id&&(b.state==="working"||b.working));
      const anyWork=headBot.working||workingOthers.length>0;
      const card=el("div","head-bot-card"+(state.bot?.id===headBot.id?" is-selected":"")+(anyWork?" is-working":""));
      card.setAttribute("role","button");
      card.tabIndex=0;
      const top=el("div","head-bot-top");
      const badgeWrap=el("div","head-bot-title-wrap");
      badgeWrap.append(el("span","head-bot-crown","👑"));
      const copy=el("div","head-bot-copy");
      const nameRow=el("div","head-bot-name-row");
      nameRow.append(el("strong","head-bot-name",headBot.name||"Chief of Staff"),el("span","head-bot-tag","ORCHESTRATOR"));
      const subTxt=workingOthers.length
        ?`Running now: ${workingOthers.map(b=>b.name).join(", ")}`
        :cleanBotSummary(headBot.last_task,"Chat across all projects · Delegate on the go");
      copy.append(nameRow,el("small","head-bot-sub",subTxt));
      badgeWrap.append(copy);
      const pillCls=anyWork?"is-working":headBot.unread?"is-unread":"is-idle";
      const pillTxt=headBot.working?"● Sweeping":workingOthers.length?`● ${workingOthers.length} running`:"Board ↗";
      const boardBtn=el("button","head-bot-pill "+pillCls,pillTxt);
      boardBtn.type="button";
      boardBtn.title="Open Fleet Board, Timeline & Rules";
      boardBtn.onclick=(e)=>{e.stopPropagation();action(()=>openChiefBoard(headBot));};
      top.append(badgeWrap,boardBtn);
      card.append(top);
      card.onclick=()=>action(()=>select(headBot));
      card.onkeydown=(e)=>{if(e.key==="Enter"||e.key===" "){e.preventDefault();action(()=>select(headBot));}};
      headSlot.append(card);
    }else{
      headSlot.hidden=true;
    }
  }
  const projects=$("#projects");
  const listBots=visibleBots.filter(b=>!headBot||b.id!==headBot.id);
  if(!q&&(effMode==="all"||effMode==="latest")){
    const priBots=listBots.filter(b=>!b.automations_paused&&b.starred);
    const otherActive=listBots.filter(b=>!b.automations_paused&&!b.starred);
    const pausedBots=listBots.filter(b=>b.automations_paused);
    const nodes=[];
    if(priBots.length){
      nodes.push(el("div","roster-group-head",`⭐ Priority (${priBots.length})`));
      for(const b of priBots)nodes.push(makeBotRow(b,cleanBotSummary(b.last_task,b.role||"Priority project"),"",true));
    }
    if(otherActive.length){
      nodes.push(el("div","roster-group-head",`⚡ Active Projects (${otherActive.length})`));
      for(const b of otherActive)nodes.push(makeBotRow(b,cleanBotSummary(b.last_task,b.role||"Active project"),"",true));
    }
    if(pausedBots.length){
      const det=el("details","paused-bots-drawer");
      const sum=el("summary","paused-bots-summary",`⏸️ Paused / Manual (${pausedBots.length})`);
      const box=el("div","paused-bots-list");
      for(const b of pausedBots)box.append(makeBotRow(b,cleanBotSummary(b.last_task,b.role||"Paused project"),"",true));
      det.append(sum,box);
      nodes.push(det);
    }
    projects.replaceChildren(...nodes);
  }else{
    projects.replaceChildren(...listBots.map(b=>makeBotRow(b,cleanBotSummary(b.last_task,b.role||"Hermes project"),"",true)));
  }
  const desc={system:"Host health, Safe Mode, snapshots & onboarding",plugins:"Build, doctor-check & upgrade app extensions"};
  const badges={system:"System",plugins:"Builder"};
  const homeStudio=$("#home-studio"), homeStudioBox=$("#home-studio-bots");
  if(homeStudio && homeStudioBox){
    const showSpecial=!q && studio.length>0;
    homeStudio.hidden=!showSpecial;
    if(showSpecial){
      homeStudioBox.replaceChildren(...studio.map(b=>makeBotRow(b,desc[b.id]||b.last_task||"App management","special-row",false,badges[b.id]||"Special")));
      const hExtBtn=$("#home-open-extensions");
      if(hExtBtn)hExtBtn.textContent=state.extensions?.staged?.length?"Extensions ("+state.extensions.staged.length+")":"Extensions";
    }
  }
  const studioSection=$("#app-studio"), studioBox=$("#studio-bots");
  if(studioSection && studioBox){
    studioSection.hidden=!studio.length;
    studioBox.replaceChildren(...studio.map(b=>makeBotRow(b,desc[b.id]||b.last_task||"App management","special-row",false,badges[b.id]||"Special")));
    const extBtn=$("#open-extensions");
    if(extBtn)extBtn.textContent=state.extensions?.staged?.length?"Extensions ("+state.extensions.staged.length+" staged)":"Extensions";
  }
  $("#empty").hidden=!!bots.length;
  mountHomeExtensions();
}
let alertProject = "", citedTurn = null;
function readCitation(){
  const params=new URLSearchParams(location.hash.slice(1)), project=params.get("project"), turn=params.get("turn");
  if(!/^[a-f0-9]{32}$/.test(project||"")||!/^[a-f0-9-]{32,36}$/.test(turn||""))return;
  alertProject=project;citedTurn={project,turn};
  history.replaceState(null,"",location.pathname+location.search);
  if(state.authenticated)action(refresh);
}
async function openCitation(bot){
  if(!citedTurn||citedTurn.project!==bot.id)return;
  const {turn}=citedTurn;
  citedTurn=null;
  const row=document.getElementById("turn-"+turn);
  if(row){
    const details=row.querySelector("details.finish");
    if(details)details.open=true;
    row.scrollIntoView({block:"center"});
    return;
  }
  let saved;
  try{saved=await api(url("turns/"+turn,bot));}
  catch(err){if(err.status===404){notice("This saved result is unavailable.");return;}throw err;}
  if(state.bot?.id!==bot.id)return;
  const dialog=$("#cited-result");
  dialog.querySelector("strong").textContent=saved.message;
  dialog.querySelector("p").textContent=saved.phase;
  dialog.querySelector("div").textContent=[saved.reply,...(saved.result?.outcomes||[]).map(o=>o.check+" · "+o.state+" · "+o.finding)].filter(Boolean).join("\n\n");
  if(!dialog.open)dialog.showModal();
}
window.addEventListener("hashchange",readCitation);
function meshOpenAlert(id){
  if(!/^[a-f0-9]{32}$/.test(id))return false;
  alertProject=id;
  if(state.authenticated)action(refresh);
  return true;
}
let visibleTurnLimit=50,lastThreadData=null,loadingOlder=false;
function isNearBottom(){
  const th=$("#thread");
  if(th&&(deskMQ.matches||th.scrollHeight>th.clientHeight+20))return th.scrollHeight-th.scrollTop-th.clientHeight<140;
  return document.documentElement.scrollHeight-window.scrollY-window.innerHeight<140;
}
function updateScrollBottomBtn(){
  const btn=$("#scroll-bottom-btn");
  if(!btn)return;
  if($("#chat").hidden){btn.hidden=true;return;}
  const th=$("#thread");
  const thDist=th?Math.max(0,th.scrollHeight-th.scrollTop-th.clientHeight):0;
  const winDist=Math.max(0,document.documentElement.scrollHeight-window.scrollY-window.innerHeight);
  btn.hidden=Math.max(thDist,winDist)<220;
}
function scrollToBottom(smooth=false){
  const go=()=>{
    const th=$("#thread");
    if(th&&th.scrollHeight>th.clientHeight+20){
      if(smooth&&th.scrollTo)th.scrollTo({top:th.scrollHeight,behavior:"smooth"});
      else th.scrollTop=th.scrollHeight;
    }
    if(smooth&&window.scrollTo)window.scrollTo({top:document.documentElement.scrollHeight,behavior:"smooth"});
    else window.scrollTo(0,document.documentElement.scrollHeight);
    updateScrollBottomBtn();
  };
  go();
  if(!smooth)requestAnimationFrame(go);
}
function loadMoreOlderTurns(){
  if(loadingOlder||!lastThreadData||visibleTurnLimit>=lastThreadData.turns.length)return;
  loadingOlder=true;
  const th=$("#thread");
  const isDesk=deskMQ.matches&&th;
  const prevHeight=isDesk?th.scrollHeight:document.documentElement.scrollHeight;
  const prevTop=isDesk?th.scrollTop:window.scrollY;
  visibleTurnLimit+=50;
  draw(lastThreadData);
  requestAnimationFrame(()=>{
    const newHeight=isDesk?th.scrollHeight:document.documentElement.scrollHeight;
    const delta=newHeight-prevHeight;
    if(isDesk)th.scrollTop=prevTop+delta;
    else window.scrollTo(0,prevTop+delta);
    loadingOlder=false;
  });
}
function formatDuration(started,ended){
  if(!started||!ended||ended<=started)return "";
  const s=Math.round(ended-started);
  if(s<1)return "<1s";
  if(s<60)return s+"s";
  const m=Math.floor(s/60),rem=s%60;
  if(m<60)return rem?`${m}m ${rem}s`:`${m}m`;
  return `${Math.floor(m/60)}h ${m%60}m`;
}
function decorateFileChips(container){
  const exts={py:"PY",js:"JS",ts:"TS",tsx:"TSX",jsx:"JSX",css:"CSS",html:"HTML",json:"JSON",yaml:"YAML",yml:"YML",md:"MD",sh:"SH",sql:"SQL",php:"PHP",go:"GO",rs:"RS"};
  for(const code of container.querySelectorAll("code")){
    if(code.closest("pre"))continue;
    const txt=(code.textContent||"").trim();
    const m=txt.match(/^(?:[\w./-]+\/)?([\w.-]+\.(py|js|ts|tsx|jsx|css|html|json|yaml|yml|md|sh|sql|php|go|rs))$/i);
    if(!m)continue;
    const ext=m[2].toLowerCase();
    const tag=exts[ext];
    if(!tag)continue;
    code.classList.add("ag-file-chip");
    code.dataset.ext=ext;
    code.title=txt;
    code.replaceChildren(el("span","ag-file-badge ext-"+ext,tag),document.createTextNode(m[1]));
  }
}
async function discussInBot(botObj,starterText){
  await select(botObj);
  const msg=$("#message");
  if(msg){
    if(starterText&&!msg.value.trim()){
      msg.value=starterText.trim();
      sessionStorage.setItem("draft."+botObj.id,msg.value);
    }
    resize();
    msg.scrollTop=0;
    msg.focus();
    msg.setSelectionRange(msg.value.length,msg.value.length);
    requestAnimationFrame(()=>{resize();msg.scrollTop=msg.scrollHeight;});
  }
  scrollToBottom();
}
async function select(bot){
  generation++;lastView="";turns=[];cards=[];active=null;memory="";
  activeThreadId=(bot.kind==="project"?(sessionStorage.getItem("thread."+bot.id)||""):"");
  botThreads=[];threadAutoLanded=false;
  state.bot=bot;sessionStorage.setItem("bot",bot.id);
  if($("#thread-strip"))$("#thread-strip").hidden=true;
  if($("#thread-role-bar"))$("#thread-role-bar").hidden=true;
  visibleTurnLimit=50;lastThreadData=null;
  if(device && bot.kind==="project")localStorage.setItem(localKey("last"),bot.id);
  probing.delete(bot.id);agentTab.reset(bot);
  $("#home").hidden=true;$("#chat").hidden=false;$("#title").textContent=bot.name;$("#thread").replaceChildren();
  ensureBackGuard();
  if($("#desktop-welcome"))$("#desktop-welcome").hidden=true;
  const av=$("#chat-avatar");
  if(av){
    av.className="avatar "+botColor(bot);
    const avSrc=window.m18AvatarForBot?.(bot.id);
    if(bot.id==="system")av.replaceChildren(svgIcon("system"));
    else if(bot.id==="plugins")av.replaceChildren(svgIcon("plugins"));
    else if(avSrc){
      av.classList.add("m18-has-img");
      const img=document.createElement("img");img.className="m18-avatar-img";img.src=avSrc;img.alt="";
      img.onerror=()=>{av.classList.remove("m18-has-img");av.textContent=botInitials(bot.name);};
      av.replaceChildren(img);
    }else av.textContent=botInitials(bot.name);
  }
  rosterView="";renderHome();
  $("#task-status").hidden=true;$("#stop").hidden=true;$("#send").hidden=false;$("#approvals").replaceChildren();$("#message").value=sessionStorage.getItem("draft."+bot.id)||"";
  $("#message").placeholder=planMode?"Describe a task to plan, run, and auto-review…":"Message "+bot.name+"…";
  pendingAttachments=[];renderAttachPreview();
  updateEditModeButton(bot.edit_mode||"default");
  anchorDismissed=false;
  setAnchor(JSON.parse(sessionStorage.getItem("draft.ref."+bot.id)||"null"));
  mountChatExtensions();
  showConnection("checking");
  try{await refresh();}catch(e){if(e.status!==401 && state.bot?.id===bot.id)offline();throw e;}
}
function pipelineBar(phase,state){
  const text=(phase||"").toLowerCase();
  if(!/(plan|review|replan|pass|execut)/.test(text))return null;
  const steps=["Plan","Run","Review","Done"];
  let idx=0,warn=false;
  if(state==="done"||text.includes("verified"))idx=3;
  else if(text.includes("review"))idx=2;
  else if(text.includes("execut")||text.includes("run")||["blocked","failed","interrupted","stopped"].includes(state)){idx=1;warn=["blocked","failed","interrupted","stopped"].includes(state);}
  else idx=0;
  const bar=el("div","pipeline-bar");
  steps.forEach((label,i)=>{
    const cls=i<idx||(idx===3&&i===3)?"pipeline-step done":i===idx?"pipeline-step "+(warn?"warn":"active"):"pipeline-step";
    bar.append(el("span",cls,label));
  });
  return bar;
}
function cleanCardText(raw=""){
  return String(raw||"").replace(/```[\s\S]*?```/g," ").replace(/[*_`#>]+/g," ").replace(/\s+/g," ").trim();
}
function cleanCardTitle(raw="",max=88){
  const first=String(raw||"").split(/\r?\n/).map(s=>s.trim()).find(Boolean)||"";
  const cleaned=cleanCardText(first);
  if(!cleaned)return "Untitled task";
  return cleaned.length>max?cleaned.slice(0,max-1).trimEnd()+"…":cleaned;
}
function cleanCardExcerpt(raw="",max=150){
  const cleaned=cleanCardText(raw);
  return cleaned.length>max?cleaned.slice(0,max-1).trimEnd()+"…":cleaned;
}
const openDetails=new Map();
function appendCardDetails(card,fullText,shownTitle,key=""){
  const full=String(fullText||"").trim();
  if(full.length<=shownTitle.length+35)return;
  const det=el("details","kanban-more");
  if(key&&openDetails.has(key))det.open=!!openDetails.get(key);
  if(key)det.addEventListener("toggle",()=>openDetails.set(key,det.open));
  det.append(el("summary","","Details"),el("p","",full.slice(0,1800)+(full.length>1800?"…":"")));
  card.append(det);
}
function board(){
  const dest=$("#lanes");if(!dest)return;
  dest.replaceChildren();
  const titleEl=$("#kanban-title");
  if(titleEl)titleEl.textContent=(state.bot?.name?state.bot.name+" · ":"")+"Project board";
  const openDecs=(botDecisions||[]).filter(d=>d.status==="open");
  const working=cards.filter(t=>t.state==="working");
  const attention=cards.filter(t=>["stopped","failed","interrupted","blocked"].includes(t.state));
  const done=cards.filter(t=>t.state==="done");

  // Highlight active loop stages in the visual explainer
  const hotStages=new Set();
  for(const t of working){
    const ph=(t.phase||"").toLowerCase();
    if(ph.includes("replan"))hotStages.add("replan");
    else if(ph.includes("review"))hotStages.add("review");
    else if(ph.includes("plan"))hotStages.add("plan");
    else hotStages.add("run");
  }
  if(attention.length)hotStages.add("replan");
  if(!hotStages.size&&done.length)hotStages.add("done");
  for(const node of document.querySelectorAll("#loop-steps .loop-node")){
    node.classList.toggle("hot",hotStages.has(node.dataset.stage));
  }

  // Pick a sensible default mobile tab if unset
  if(!kanbanTab||!["needs","run","warn","done"].includes(kanbanTab)){
    kanbanTab=openDecs.length?"needs":working.length?"run":attention.length?"warn":"done";
  }

  const makeCol=(key,title,dotCls,count)=>{
    const col=el("section","kanban-col"+(kanbanTab===key?" mobile-active":""));
    col.dataset.col=key;
    const head=el("div","kanban-col-head");
    const left=el("span","kanban-col-title");
    left.append(el("span","col-dot "+dotCls),document.createTextNode(title));
    head.append(left,el("span","count-badge"+(dotCls==="needs"?" dec":""),String(count)));
    col.append(head);
    return col;
  };

  // Column 1: Needs You (Open Decisions)
  const colNeeds=makeCol("needs","Needs you","needs",openDecs.length);
  if(!openDecs.length){
    colNeeds.append(el("div","kanban-empty","No open decisions or approvals waiting."));
  }else{
    for(const d of openDecs){
      const card=el("article","kanban-card dec"+(d.priority==="urgent"?" urgent":""));
      const tText=cleanCardTitle(d.title,96);
      card.append(el("div","kanban-card-title",tText));
      if(d.detail)card.append(el("p","kanban-card-excerpt",cleanCardExcerpt(d.detail,150)));
      appendCardDetails(card,d.detail,tText,"card:dec:"+d.id);
      const foot=el("div","kanban-card-foot");
      const answerDec=async(act,ans="")=>{
        await api("/api/decisions",{action:act,id:d.id,answer:ans});
        lastView="";decisionsSig="";await loadDecisions();await refresh();board();
      };
      const kOpts=Array.isArray(d.options)?d.options.slice(0,2):[];
      for(const [idx,opt] of kOpts.entries()){
        foot.append(button(opt,()=>answerDec("answer",opt),idx===0?"primary small":"small"));
      }
      if(!kOpts.some(o=>/^acknowledge$/i.test(String(o||"").trim()))){
        foot.append(button("Acknowledge",()=>answerDec("acknowledge","Acknowledged"),kOpts.length?"small":"primary small"));
      }
      card.append(foot);
      colNeeds.append(card);
    }
  }

  // Column 2: In Progress (Active Plan / Run / Review)
  const colRun=makeCol("run","In progress","run",working.length);
  if(!working.length){
    colRun.append(el("div","kanban-empty","No active runs. Tap “+ Planned task” to launch a Plan → Run → Review loop."));
  }else{
    for(const t of working){
      const card=el("article","kanban-card");
      const rawTitle=t.title||t.prompt;
      const tText=cleanCardTitle(rawTitle);
      card.append(el("div","kanban-card-title",tText),el("small","note",t.phase||"Working"));
      const bar=pipelineBar(t.phase,t.state);if(bar)card.append(bar);
      if(t.reply)card.append(el("p","kanban-card-excerpt",cleanCardExcerpt(plainForSpeech(t.reply).slice(-240),140)));
      appendCardDetails(card,rawTitle,tText,"card:"+t.id);
      const foot=el("div","kanban-card-foot");
      foot.append(button("View in chat",()=>{$("#kanban").close();document.getElementById("turn-"+t.id)?.scrollIntoView({block:"center"});},"small"));
      card.append(foot);
      colRun.append(card);
    }
  }

  // Column 3: Review / Blocked
  const colWarn=makeCol("warn","Review & blocked","warn",attention.length);
  if(!attention.length){
    colWarn.append(el("div","kanban-empty","Nothing blocked or paused."));
  }else{
    for(const t of attention){
      const card=el("article","kanban-card urgent");
      const rawTitle=t.title||t.prompt;
      const tText=cleanCardTitle(rawTitle);
      card.append(el("div","kanban-card-title",tText),el("small","note",t.phase||t.state));
      const bar=pipelineBar(t.phase,t.state);if(bar)card.append(bar);
      if(t.reply)card.append(el("p","kanban-card-excerpt",cleanCardExcerpt(plainForSpeech(t.reply).slice(-240),140)));
      appendCardDetails(card,rawTitle,tText,"card:"+t.id);
      const foot=el("div","kanban-card-foot");
      foot.append(button("Resume / reply",()=>{setAnchor(reference(t));$("#kanban").close();$("#message").focus();},"primary small"));
      foot.append(button("Dismiss",async()=>{
        try{await api(`/api/bots/${encodeURIComponent(state.bot.id)}/turns/${encodeURIComponent(t.id)}/dismiss`,{});}
        catch(_e){}
        cards=cards.filter(c=>c.id!==t.id);
        board();
      },"small"));
      card.append(foot);
      colWarn.append(card);
    }
  }

  // Column 4: Completed
  const colDone=makeCol("done","Completed","done",done.length);
  if(!done.length){
    colDone.append(el("div","kanban-empty","Completed tasks & verified outcomes will appear here."));
  }else{
    for(const t of done.slice(0,12)){
      const card=el("article","kanban-card");
      const rawTitle=t.title||t.prompt;
      const tText=cleanCardTitle(rawTitle);
      card.append(el("div","kanban-card-title",tText));
      const bar=pipelineBar(t.phase,t.state);if(bar)card.append(bar);
      const summary=cleanCardExcerpt(t.result?.summary||plainForSpeech(t.reply||""),150);
      if(summary)card.append(el("p","kanban-card-excerpt",summary));
      appendCardDetails(card,rawTitle,tText,"card:"+t.id);
      const foot=el("div","kanban-card-foot");
      foot.append(button("Follow up",()=>{setAnchor(reference(t));$("#kanban").close();$("#message").focus();},"small"));
      card.append(foot);
      colDone.append(card);
    }
  }

  // Mobile column switcher tabs
  const tabsEl=$("#kanban-tabs");
  if(tabsEl){
    tabsEl.replaceChildren();
    const tabMeta=[
      ["needs","Needs you",openDecs.length,"needs"],
      ["run","In progress",working.length,"run"],
      ["warn","Review",attention.length,"warn"],
      ["done","Done",done.length,"done"],
    ];
    for(const [key,label,cnt,dot] of tabMeta){
      const tab=el("button","kanban-tab"+(kanbanTab===key?" active":""));
      tab.type="button";tab.setAttribute("role","tab");tab.setAttribute("aria-selected",String(kanbanTab===key));
      tab.append(el("span","col-dot "+dot),document.createTextNode(label),el("span","count-badge",String(cnt)));
      tab.onclick=()=>{kanbanTab=key;board();};
      tabsEl.append(tab);
    }
  }

  dest.append(colNeeds,colRun,colWarn,colDone);
}
function draw(data){
  lastThreadData=data;
  turns=data.turns;cards=data.board||turns;botDecisions=data.decisions||[];
  const profPill=$("#chat-profile-pill");
  if(profPill){
    const bp=data.browser_profile;
    if(bp&&state.meshchief&&state.bot?.kind==="project"){
      profPill.hidden=false;
      profPill.textContent="🌐 "+(bp.name||state.bot.name);
      profPill.classList.toggle("has-tab",!!bp.active_tab);
      profPill.onclick=()=>{if(typeof agentTab!=="undefined"&&agentTab.expand)agentTab.expand();else{const ob=$("#open-browser");if(ob)ob.click();}};
    }else{
      profPill.hidden=true;
    }
  }
  updateEditModeButton(data.edit_mode||state.bot?.edit_mode||"default");
  const starLbl=$("#chat-star-btn .tool-label")||$("#chat-star-btn");
  if(starLbl)starLbl.textContent=data.starred?"Remove from My bots":"Pin to My bots";
  const history=$("#thread");history.replaceChildren();
  if(!history._m18ScrollBound){
    history._m18ScrollBound=true;
    let jumpBtn=$("#scroll-bottom-btn");
    if(!jumpBtn){
      jumpBtn=document.createElement("button");
      jumpBtn.id="scroll-bottom-btn";
      jumpBtn.type="button";
      jumpBtn.className="scroll-bottom-btn";
      jumpBtn.title="Jump to latest message";
      jumpBtn.setAttribute("aria-label","Jump to latest message");
      jumpBtn.innerHTML='<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5v14"/><path d="m19 12-7 7-7-7"/></svg>';
      jumpBtn.hidden=true;
      jumpBtn.addEventListener("click",()=>scrollToBottom(true));
      $("#chat")?.append(jumpBtn);
    }
    history.addEventListener("scroll",()=>{
      updateScrollBottomBtn();
      if(history.scrollTop<60&&lastThreadData&&visibleTurnLimit<lastThreadData.turns.length)loadMoreOlderTurns();
    },{passive:true});
    window.addEventListener("scroll",()=>{
      updateScrollBottomBtn();
      if(!deskMQ.matches&&!$("#chat").hidden&&window.scrollY<60&&lastThreadData&&visibleTurnLimit<lastThreadData.turns.length)loadMoreOlderTurns();
    },{passive:true});
  }
  requestAnimationFrame(updateScrollBottomBtn);
  const isEmpty=!turns.length&&!(data.decisions||[]).some(d=>d.status==="open");
  $("#chat").classList.toggle("empty-thread",isEmpty);
  if(isEmpty&&state.bot){
    const w=el("div","welcome");
    const av=makeBotAvatar(state.bot.id,state.bot.name,state.bot.color);
    const cur=state.bots.find(b=>b.id===state.bot.id)||state.bot;
    w.append(av,el("h2","",state.bot.name),el("p","",cur.role||"Ask anything, plan a task, or start a voice call. Hermes runs it with your tools and reports back here."));
    history.append(w);
  }
  const hiddenCount=Math.max(0,turns.length-visibleTurnLimit);
  const visibleTurns=hiddenCount?turns.slice(-visibleTurnLimit):turns;
  if(hiddenCount>0){
    const olderBar=el("div","older-turns-bar");
    olderBar.append(button("↑ Load older messages ("+hiddenCount+" more)",()=>loadMoreOlderTurns(),"small ghost-btn older-turns-btn"));
    history.append(olderBar);
  }
  let lastStamp=0;
  for(let ti=0;ti<visibleTurns.length;ti++){
    const t=visibleTurns[ti];
    const isLatestTurn=(ti===visibleTurns.length-1);
    if(t.started&&t.started-lastStamp>300){
      const label=formatTurnTime(t.started);
      if(label)history.append(el("div","time-divider",label));
      lastStamp=t.started;
    }
    const group=el("article","turn");group.dataset.turn=t.id;group.id="turn-"+t.id;
    const isRoutine=!!(t.phase&&t.phase.startsWith("Routine · "));
    if(isRoutine){
      group.append(el("div","routine-chip",t.phase));
    }else if((t.prompt||"").trim()){
      const refMatches=[...(t.prompt||"").matchAll(/\[ref:(decision|turn|cron):([A-Za-z0-9_-]{4,80})\]/g)];
      const cleanPrompt=(t.prompt||"").replace(/\s*\[ref:(?:decision|turn|cron):[A-Za-z0-9_-]{4,80}\]/g,"").trim();
      if(refMatches.length){
        const refRow=el("div","ag-ref-row");
        for(const m of refMatches)refRow.append(el("span","ag-ref-pill","Linked "+m[1]+" · "+m[2].slice(0,8)));
        group.append(refRow);
      }
      const promptBubble=el("div","bubble prompt");
      const rawP=cleanPrompt||t.prompt||"";
      const attRels=[];
      const textOnly=rawP
        .replace(/\[Attached file:\s*([^\]]+)\]/g,(_,r)=>{attRels.push(r.trim());return "";})
        .replace(/^Please inspect attached file:\s*(\S+)\s*$/gm,(_,r)=>{attRels.push(r.trim());return "";})
        .trim();
      if(attRels.length&&state.bot){
        const mGrid=el("div","prompt-media-grid");
        for(const rel of attRels){
          const isImg=/\.(png|jpe?g|webp|gif|bmp|avif)$/i.test(rel);
          const fUrl=url("files?name="+encodeURIComponent(rel)+"&preview=1");
          if(isImg){
            const a=document.createElement("a");a.href=fUrl;a.target="_blank";a.rel="noopener";a.className="prompt-media-link";
            const im=document.createElement("img");im.src=fUrl;im.alt=rel.split("/").pop()||"attachment";im.className="prompt-media-img";im.loading="lazy";
            a.append(im);mGrid.append(a);
          }else{
            const a=document.createElement("a");a.href=url("files?name="+encodeURIComponent(rel));a.target="_blank";a.rel="noopener";a.className="prompt-file-chip";
            a.textContent="📎 "+(rel.split("/").pop()||rel);
            mGrid.append(a);
          }
        }
        promptBubble.append(mGrid);
      }
      if(textOnly){
        const qm=textOnly.match(/^((?:>[ \t]?[^\n]*\n?)+)\n+([\s\S]+)$/);
        if(qm){
          const qClean=qm[1].replace(/^>[ \t]?/gm,"").trim();
          const qBox=el("div","prompt-quote");
          qBox.textContent=qClean;
          promptBubble.append(qBox,el("div","prompt-text",qm[2].trim()));
        }else{
          const pTxt=el("div","prompt-text",textOnly);
          promptBubble.append(pTxt);
        }
      }else if(!attRels.length){
        promptBubble.textContent=rawP;
      }
      const pQuoteBtn=button("↩",()=>quoteReplyTo(t,textOnly||rawP,"prompt"),"prompt-quote-btn");
      pQuoteBtn.title="Quote reply";
      pQuoteBtn.setAttribute("aria-label","Quote reply");
      promptBubble.append(pQuoteBtn);
      attachMessageActions(promptBubble,t,textOnly||rawP,"prompt");
      group.append(promptBubble);
    }
    const bar=pipelineBar(t.phase,t.state);if(bar)group.append(bar);
    const actList=Object.values(t.activity||{});
    const dur=formatDuration(t.started,t.ended);
    if(actList.length||dur){
      const det=el("details","run-details ag-worked-details");
      const rKey="run:"+t.id;
      if(openDetails.has(rKey))det.open=!!openDetails.get(rKey);
      det.addEventListener("toggle",()=>openDetails.set(rKey,det.open));
      const sumParts=[];
      if(t.state==="working")sumParts.push("Working…");
      else if(dur)sumParts.push("Worked for "+dur);
      if(actList.length)sumParts.push(actList.length+(actList.length===1?" step":" steps"));
      det.append(el("summary","ag-worked-summary",sumParts.join(" · ")+" ›"));
      if(actList.length){
        for(const c of actList)det.append(el("p","note",c.title+" · "+c.status));
      }else{
        det.append(el("p","note","Completed in "+dur));
      }
      group.append(det);
    }
    if(t.reply){
      let bodyText=t.reply;
      const planMatch=t.reply.match(/^\*\*Plan \(([^)]+)\):\s*([^*]+)\*\*\n([\s\S]*?)(?:\n+---\n([\s\S]*))?$/);
      if(planMatch){
        const [,attemptLbl,planTitle,rawSteps,execBody=""]=planMatch;
        const stepLines=rawSteps.split(/\r?\n/).map(l=>l.trim()).filter(Boolean).map(l=>l.replace(/^\d+\.\s*/,""));
        const pCard=el("details","plan-card");
        const execStarted=t.state==="done"||execBody.trim().length>0||/exec|review|verif|re-?plan/i.test(t.phase||"");
        const activeStep=inferPlanStep(stepLines,execBody,actList,t.phase,t.state);
        const pKey="plan:"+t.id;
        pCard.open=openDetails.has(pKey)?!!openDetails.get(pKey):!execStarted;
        pCard.addEventListener("toggle",()=>openDetails.set(pKey,pCard.open));
        const pillText=!stepLines.length?"Plan"
          :t.state==="done"?"Plan · "+stepLines.length+"/"+stepLines.length+" done"
          :activeStep>0?"Step "+activeStep+" / "+stepLines.length
          :"Plan · "+stepLines.length+(stepLines.length===1?" step":" steps");
        const sum=el("summary");
        sum.append(
          el("span","plan-pill",pillText),
          el("span","plan-title",planTitle.trim()+" ("+attemptLbl+")"),
          el("span","plan-chev","▸")
        );
        pCard.append(sum);
        if(stepLines.length){
          const ol=el("ol","plan-steps");
          stepLines.forEach((st,i)=>{
            const n=i+1;
            const status=t.state==="done"?"done":activeStep>0?(n<activeStep?"done":n===activeStep?"active":"pending"):"pending";
            const li=el("li","step-"+status);
            li.append(el("span","plan-step-mark",status==="done"?"✓":String(n)),el("span","",st));
            ol.append(li);
          });
          pCard.append(ol);
        }
        group.append(pCard);
        bodyText=execBody.replace(/^\s*\[STEP\s+\d+\]\s*$/gim,"").trim();
      }
      bodyText=stripToolMarkup(bodyText,t.outcomes);
      if(bodyText){
        const reply=el("div","bubble ag-reply");
        renderReply(reply,bodyText,state.bot,t.id,t.file_turn);
        decorateFileChips(reply);
        attachMessageActions(reply,t,bodyText,"reply");
        group.append(reply);
        const isRecentTurn = isLatestTurn || (ti >= Math.max(0, visibleTurns.length - 6));
        if(isRecentTurn){
          const sendChoice=(txt)=>{
            const msg=$("#message");
            if(msg){msg.value=txt;resize();$("#compose")?.requestSubmit?.();}
          };
          // 1. Inline 1-tap + Multi-select + "Do all" Choice Buttons (preserved on recent turns too!)
          if(/\b(choose (?:an option|one|between|from|which)|which (?:option|one|would you)|prefer\b[^.\n]{0,40}\?|pick (?:one|an option|from|a number)|reply with\b|select one|would you like|asking you to choose|kick off|which should (?:we|i)|want me to)\b/i.test(bodyText)){
            const tailText=bodyText.length>1200?bodyText.slice(-1200):bodyText;
            const rawMatches=[...tailText.matchAll(/(?:^|\n)\s*(?:Option\s*)?([1-6])[.):]\s+([^\n]{4,160})/gi)];
            let picked=[];
            for(const m of rawMatches){
              const num=Number(m[1]);
              if(num===1)picked=[m];
              else if(picked.length&&num===picked.length+1)picked.push(m);
            }
            if(picked.length>=2&&picked.length<=6){
              const cCard=el("div","ag-choices-card"+(isLatestTurn?"":" is-earlier"));
              const head=el("div","ag-choices-head");
              head.append(el("div","ag-choices-title",isLatestTurn?"Tap to choose":"Previous options (still actionable)"));
              let multiMode=false;
              const selected=new Set();
              const multiBtn=el("button","ag-multi-toggle","☑ Multi-select");
              multiBtn.type="button";
              head.append(multiBtn);
              cCard.append(head);

              const row=el("div","ag-choices-row");
              const openCronDecs=(botDecisions||[]).filter(d=>d.status==="open"&&/^scheduled task failed:/i.test(d.title||""));
              const parsedOpts=picked.map(m=>({
                num:m[1],
                clean:m[2].replace(/\[([^\]]+)\]\([^)]+\)/g,"$1").replace(/[`*_~]/g,"").replace(/[:—–-]+\s*$/,"").replace(/\s+/g," ").trim().slice(0,72),
              }));
              const nonSkipOpts=parsedOpts.filter(o=>!/^(skip|done|cancel|nothing|leave|pause|hold)\b/i.test(o.clean));

              const foot=el("div","ag-choices-foot");
              const runSelBtn=el("button","primary small ag-run-sel-btn","Run selected (0) ▶");
              runSelBtn.type="button";
              runSelBtn.hidden=true;
              runSelBtn.disabled=true;
              const doAllBtn=el("button","small ag-do-all-btn",`⚡ Do all (${nonSkipOpts.length})`);
              doAllBtn.type="button";
              doAllBtn.hidden=nonSkipOpts.length<2;

              function updateRunSel(){
                runSelBtn.textContent=`Run selected (${selected.size}) ▶`;
                runSelBtn.disabled=selected.size===0;
              }
              function renderOptButtons(){
                row.replaceChildren();
                parsedOpts.forEach((o,idx)=>{
                  if(multiMode){
                    const lbl=el("label","ag-choice-check"+(selected.has(o.num)?" is-checked":""));
                    const cb=el("input","");
                    cb.type="checkbox";cb.checked=selected.has(o.num);
                    cb.onchange=()=>{
                      if(cb.checked)selected.add(o.num);else selected.delete(o.num);
                      lbl.classList.toggle("is-checked",cb.checked);
                      updateRunSel();
                    };
                    lbl.append(cb,el("span","",o.num+". "+o.clean));
                    row.append(lbl);
                  }else{
                    row.append(button(o.num+". "+o.clean,async()=>{
                      for(const od of openCronDecs){
                        try{await api("/api/decisions",{action:"answer",id:od.id,answer:"Option "+o.num+": "+o.clean});}catch{}
                      }
                      if(openCronDecs.length)decisionsSig="";
                      sendChoice("Go with option "+o.num+": "+o.clean);
                    },(idx===0&&isLatestTurn?"primary ":"")+"small ag-choice-btn"));
                  }
                });
                runSelBtn.hidden=!multiMode;
                multiBtn.classList.toggle("is-on",multiMode);
                multiBtn.textContent=multiMode?"Single-tap":"☑ Multi-select";
              }
              multiBtn.onclick=()=>{multiMode=!multiMode;renderOptButtons();updateRunSel();};
              runSelBtn.onclick=async()=>{
                const chosen=parsedOpts.filter(o=>selected.has(o.num));
                if(!chosen.length)return;
                const summary=chosen.map(o=>`${o.num}. ${o.clean}`).join("; ");
                for(const od of openCronDecs){
                  try{await api("/api/decisions",{action:"answer",id:od.id,answer:"Selected: "+summary});}catch{}
                }
                if(openCronDecs.length)decisionsSig="";
                sendChoice("Execute all selected options in order:\n"+chosen.map(o=>`- Option ${o.num}: ${o.clean}`).join("\n"));
              };
              doAllBtn.onclick=async()=>{
                const targets=nonSkipOpts.length>=2?nonSkipOpts:parsedOpts;
                const summary=targets.map(o=>`${o.num}. ${o.clean}`).join("; ");
                for(const od of openCronDecs){
                  try{await api("/api/decisions",{action:"answer",id:od.id,answer:"Do all: "+summary});}catch{}
                }
                if(openCronDecs.length)decisionsSig="";
                sendChoice("Do all of the above in order:\n"+targets.map(o=>`- Option ${o.num}: ${o.clean}`).join("\n"));
              };
              renderOptButtons();
              foot.append(runSelBtn,doAllBtn);
              cCard.append(row,foot);
              group.append(cCard);
            }
          }
        }
        if(isLatestTurn){

          // 2. Universal Plain-English Recovery Cards & 1-Tap Blocked Pills
          const low=bodyText.toLowerCase();
          const apprMatch=bodyText.match(/approvalId\s*[=:]\s*([a-f0-9-]{8,64})/i)||bodyText.match(/\b([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})\b/i);
          const isApprovalReq=/code:approval_required|publish guardrail|approval card/i.test(bodyText);
          const isHumanOnly=/code:control_refused|code:protected_control|human-only|requires manual interaction|refused browser control/.test(low);
          const isConnectPending=/code:connect_pending|waiting for allow for/.test(low);
          const isAuthNeeded=!isHumanOnly&&!isApprovalReq&&/auth_required|not signed in|signed out|logged out|session expired|401 unauthorized|please sign in to|needs you to sign in|need(?:s)? your (?:login|password|credentials|2fa|verification)|don['’]t have (?:your |the )?(?:login|sign-?in|account )?credentials|no (?:saved )?credentials|can['’]t sign in|cannot sign in|unable to sign in|(?:sign|log) in (?:manually|first|yourself)|blocked by (?:a )?captcha|solve (?:the )?captcha|verify your account to continue/.test(low);
          const wantsUploadsOrAuto=/enable uploads|turn on uploads|agent[_ ]?uploads['":=\s]+false|uploads\s+(?:are\s+)?(?:off|disabled|false)|upload_auto_approve['":=\s]+false|approval[_ ]?mode['":=\s]+['"]?ask\b|approval=ask\b|switch(?:ed)?\s+to\s+auto_publish/.test(low);
          const isOffline=/meshchief_unreachable|econnrefused|pc helper offline|connect_timeout|device.*offline/.test(low);
          const isProRequired=/code:pro_required|requires meshchief pro|is a meshchief pro feature/.test(low);
          const isRemoteAdminOff=/code:remote_admin_disabled|full fleet control is off/.test(low);
          const isRemoteProfileNeeded=!isProRequired&&!isRemoteAdminOff&&/0 agent-enabled profiles|cannot be called remotely|agentsallowed:\s*false|only (?:the built-in )?[`"*]*temporary[`"*]* profile/.test(low);
          const isCronErr=/scheduled cron.*failed|failed rc=|exited with code [1-9]/.test(low);
          const isBlockedTurn=t.state==="blocked";
          const openBrowser=(mode="tabs")=>{if(typeof agentTab!=="undefined"&&agentTab.expand)agentTab.expand(mode);else{const ob=$("#open-browser");if(ob)ob.click();}};
          const makeFullPostingPill=()=>{
            const btn=button("⚡ Enable Uploads & Full Posting",async()=>{
              if(btn.dataset.enabled==="1"){
                sendChoice("Please retry that action now.");
                return;
              }
              const orig=btn.textContent;
              btn.disabled=true;
              btn.textContent="Enabling…";
              try{
                if(typeof agentTab!=="undefined"&&agentTab.enableFullPosting){
                  const saved=await agentTab.enableFullPosting();
                  if(saved?.synced){
                    btn.dataset.enabled="1";
                    btn.disabled=false;
                    btn.className="primary small";
                    btn.textContent="✓ Enabled live — Retry now";
                    notice("Enabled Uploads (200 MB) + Full Bot Posting live in MeshChief.");
                  }else{
                    btn.disabled=false;
                    btn.textContent=orig;
                    const errMsg=saved?.sync_error||"Saved in Hermes Mesh, but MeshChief refused live sync. Enable Full Fleet Control in MeshChief Settings on that computer.";
                    const card=btn.closest(".mc-assist-card");
                    if(card){
                      let note=card.querySelector(".mc-sync-warn");
                      if(!note){note=el("p","mc-sync-warn");card.append(note);}
                      note.textContent="⚠️ "+errMsg;
                    }
                    notice(errMsg);
                  }
                }else{
                  btn.disabled=false;btn.textContent=orig;
                  openBrowser("settings");
                }
              }catch(e){
                btn.disabled=false;btn.textContent=orig;
                notice(e?.message||"Could not update browser settings.");
              }
            },"small");
            return btn;
          };

          // Auto-open embedded browser once for fresh sign-in / human-only browser blocks
          if((isHumanOnly||isAuthNeeded)&&isBlockedTurn&&state.meshchief){
            window.__hermesAutoOpenedTurns=window.__hermesAutoOpenedTurns||new Set();
            const ageSec=(Date.now()/1000)-(t.ended||t.started||0);
            if(!window.__hermesAutoOpenedTurns.has(t.id)&&ageSec>=0&&ageSec<180){
              window.__hermesAutoOpenedTurns.add(t.id);
              setTimeout(()=>openBrowser("tabs"),250);
            }
          }

          if(isApprovalReq||isHumanOnly||isConnectPending||isAuthNeeded||wantsUploadsOrAuto||isProRequired||isRemoteAdminOff||isRemoteProfileNeeded||isOffline||isCronErr||isBlockedTurn){
            const hCard=el("div","mc-assist-card");
            let title="",copy="",acts=[];
            if(isApprovalReq){
              const aid=apprMatch?apprMatch[1]:"";
              title="⚡ Approval needed in MeshChief";
              copy="Approve this browser action right here in Hermes Mesh (or switch this bot to Full Bot Posting to run unattended).";
              const decideHere=async(decision,label)=>{
                try{
                  let targetId=aid;
                  if(!targetId){
                    const list=await api("/api/mesh18/browser/approvals").catch(()=>({approvals:[]}));
                    if(list.approvals&&list.approvals.length)targetId=list.approvals[0].id;
                  }
                  if(!targetId){notice("No active approval card found (it may have expired). Sending retry…");sendChoice("Please retry that action now.");return;}
                  await api("/api/mesh18/browser/approvals/"+encodeURIComponent(targetId)+"/decide",{decision});
                  notice(label+" — continuing…");
                  if(decision!=="deny")sendChoice("Allowed — please retry now.");
                }catch(e){
                  if(decision!=="deny"){
                    notice("Earlier approval expired — retrying now…");
                    sendChoice("Allowed — please retry now.");
                  }else{
                    notice(e?.message||"Approval already expired.");
                  }
                }
              };
              acts=[
                button("Allow once",()=>decideHere("once","Allowed once"),"primary small"),
                button("Allow for task",()=>decideHere("task","Allowed for task"),"small"),
                makeFullPostingPill(),
                button("Deny",()=>decideHere("deny","Denied"),"small"),
              ];
            }else if(isHumanOnly){
              title="🔐 Your turn in the browser";
              copy="MeshChief paused agent control on a sign-in or security page. Finish the step in the browser, then tap Continue.";
              acts=[
                button("🌐 Open & Take Control",()=>openBrowser("tabs"),"primary small"),
                button("✓ I’m done — continue",()=>sendChoice("I finished the sign-in / security step in the browser — please continue."),"small"),
                button("⚙ Browser Settings",()=>openBrowser("settings"),"small"),
              ];
            }else if(isConnectPending){
              title="🔌 Approve Hermes in MeshChief";
              copy="Open MeshChief → Agents & MCP on that computer and click Allow for Hermes, then tap Retry.";
              acts=[
                button("Open Connectors",()=>window.HermesV2?.openMcpHub?.(),"primary small"),
                button("↻ Retry now",()=>sendChoice("I approved Hermes in MeshChief — please retry now."),"small"),
              ];
            }else if(isAuthNeeded){
              title="🔑 Sign-in needed";
              copy="Sign into this bot’s browser profile right here, then tap Continue.";
              acts=[
                button("🌐 Open Browser & Sign In",()=>openBrowser("tabs"),"primary small"),
                ...(wantsUploadsOrAuto?[makeFullPostingPill()]:[]),
                button("✓ Signed in — continue",()=>sendChoice("I'm signed in now — please continue."),"small"),
                button("⚙ Browser Settings",()=>openBrowser("settings"),"small"),
              ];
            }else if(wantsUploadsOrAuto){
              title="⚙ Browser permissions needed";
              copy="Enable uploads or Full Bot Posting for this bot’s MeshChief profile in one tap.";
              acts=[
                makeFullPostingPill(),
                button("⚙ Browser Settings",()=>openBrowser("settings"),"small"),
                button("↻ Retry now",()=>sendChoice("Updated browser permissions — please retry now."),"small"),
              ];
            }else if(isProRequired){
              title="⭐ Unlock Full Fleet Control with MeshChief Pro";
              copy="Remote profile creation & cross-device settings sync are part of MeshChief Pro. Upgrade once to manage profiles across all your computers and servers.";
              acts=[
                button("⭐ Upgrade to MeshChief Pro →",()=>window.open("https://meshchief.com/pricing/","_blank","noopener"),"primary small"),
                button("🖥 Use local host instead",()=>sendChoice("Use the main host MeshChief browser profile instead."),"small"),
              ];
            }else if(isRemoteAdminOff){
              title="🔑 Enable Full Fleet Control (one-time)";
              copy="Open MeshChief on that computer → Settings → Agents & MCP → turn on “Allow full fleet control (Pro)” once so your server can create and sync profiles automatically.";
              acts=[
                button("✓ Enabled — retry now",()=>sendChoice("I enabled Full Fleet Control on that computer — please create the profile and retry now."),"primary small"),
                button("🖥 Use local host instead",()=>sendChoice("Use the main host MeshChief browser profile instead."),"small"),
              ];
            }else if(isRemoteProfileNeeded){
              title="🧩 Add an agent profile on that computer";
              copy="For security, MeshChief requires creating a profile once on the target computer: open MeshChief there → click + Add Profile → turn on Agents may use this profile.";
              acts=[
                button("✓ Profile created — retry now",()=>sendChoice("I created an agent-enabled profile on that computer — please retry now."),"primary small"),
                button("🖥 Use host browser instead",()=>sendChoice("Use the main host MeshChief browser profile instead."),"small"),
                button("Open Connectors",()=>window.HermesV2?.openMcpHub?.(),"small"),
              ];
            }else if(isOffline){
              title="💻 Computer unreachable";
              copy="The target MeshChief computer looks offline or asleep. Check Connectors to see which devices are online, or retry once it wakes up.";
              acts=[
                button("Open Connectors",()=>window.HermesV2?.openMcpHub?.(),"primary small"),
                button("↻ Retry",()=>sendChoice("Please retry now."),"small"),
              ];
            }else if(isCronErr){
              title="⏱ Scheduled task error";
              copy="Open Crons to inspect, re-run, or clear this schedule’s error state.";
              acts=[
                button("Open Crons",()=>document.querySelector('[data-act="timeline"]')?.click(),"primary small"),
                button("↻ Retry fix",()=>sendChoice("Please verify and re-check the scheduled task."),"small"),
              ];
            }else if(!group.querySelector(".ag-choices-card")){
              title="⏸ Agent needs your help";
              copy="Take a quick action below to unblock this task.";
              acts=[
                ...(state.meshchief?[button("🌐 Open Browser",()=>openBrowser("tabs"),"primary small"),button("⚙ Browser Settings",()=>openBrowser("settings"),"small")]:[]),
                button("✓ Fixed — continue",()=>sendChoice("I took care of that — please continue."),state.meshchief?"small":"primary small"),
                button("↻ Retry",()=>sendChoice("Please retry that step now."),"small"),
              ];
            }
            if(title){
              hCard.append(el("div","mc-assist-title",title),el("p","mc-assist-copy",copy));
              const hActs=el("div","mc-assist-actions");
              acts.forEach(a=>hActs.append(a));
              hCard.append(hActs);
              group.append(hCard);
            }
          }
        }
        const foot=el("div","reply-foot ag-msg-foot");
        const replyBtn=button("↩ Reply",()=>quoteReplyTo(t,bodyText,"reply"),"ag-foot-btn ag-reply-btn");
        replyBtn.title="Quote reply to this message (highlight text first to quote a snippet)";
        foot.append(replyBtn);
        const copyBtn=button("Copy",async()=>{
          try{
            if(navigator.clipboard?.writeText)await navigator.clipboard.writeText(bodyText);
            copyBtn.textContent="✓ Copied";
            copyBtn.classList.add("is-copied");
            setTimeout(()=>{copyBtn.textContent="Copy";copyBtn.classList.remove("is-copied");},1500);
          }catch{}
        },"ag-foot-btn");
        foot.append(copyBtn);
        if(window.speechSynthesis&&bodyText.length>40){
          const speakBtn=button(speakingId===t.id?"Stop":"Read aloud",()=>{
            if(speakingId===t.id){speechSynthesis.cancel();speakingId="";speakBtn.textContent="Read aloud";return;}
            speechSynthesis.cancel();
            const u=new SpeechSynthesisUtterance(bodyText.replace(/[#*_`>[\]()]/g," ").slice(0,3000));
            speakingId=t.id;speakBtn.textContent="Stop";
            u.onend=u.onerror=()=>{speakingId="";speakBtn.textContent="Read aloud";};
            speechSynthesis.speak(u);
          },"ag-foot-btn");
          foot.append(speakBtn);
        }
        const moreBtn=button("⋯",()=>openMessageSheet(t,bodyText,"reply"),"ag-foot-btn");
        moreBtn.title="More actions (reply, retry, delete)";
        foot.append(moreBtn);
        const ts=relTime(t.ended||t.started);
        if(ts)foot.append(el("span","ag-foot-time",ts));
        reply.after(foot);
      }
    }
    if(t.result?.staged_extension){
      const ext=t.result.staged_extension;
      const isStaged=(state.extensions?.staged||[]).some(x=>x.id===ext.id);
      const isEnabled=(state.extensions?.installed||[]).some(x=>x.id===ext.id&&x.enabled);
      const alreadyDone=!isStaged&&isEnabled;
      const card=el("section","staged-card");
      const h=el("header");h.append(el("strong","",ext.name+" · v"+ext.version),el("small","",alreadyDone?"Enabled":(ext.doctor_ok?"Doctor PASS":"Doctor FAIL")));
      card.append(h,el("p","note",ext.description||ext.id));
      card.append(el("small","","Slots: "+(ext.slots.join(", ")||"none")+" · Permissions: "+(ext.permissions.join(", ")||"none")));
      const statusEl=el("p","note",alreadyDone?"✓ Approved & enabled and ready to use.":"");
      const acts=el("div","ext-actions");
      if(alreadyDone){
        const doneBtn=el("button","primary","✓ Approved & Enabled");doneBtn.type="button";doneBtn.disabled=true;
        acts.append(doneBtn);
      }else if(ext.doctor_ok){
        const approveBtn=button("Approve & Enable",async()=>{
          approveBtn.disabled=true;approveBtn.textContent="Approving & enabling…";
          statusEl.textContent="Running doctor checks & enabling "+ext.name+"…";
          try{
            const r=await api("/api/extensions",{action:"approve",id:ext.id});
            syncExtensions(r.extensions);
            approveBtn.textContent="✓ Approved & Enabled";
            statusEl.textContent="✓ Approved & enabled "+ext.name+".";
            notice("Approved & enabled "+ext.name+".");
            lastView="";await refresh();
          }catch(err){
            approveBtn.disabled=false;approveBtn.textContent="Approve & Enable";
            statusEl.textContent="Approve failed: "+(err?.message||err);
            notice("Approve failed: "+(err?.message||err));
            throw err;
          }
        },"primary");
        acts.append(approveBtn);
      }
      acts.append(button("Open Extensions",()=>{renderExtensionsDialog();$("#ext-dialog").showModal();}));
      card.append(statusEl,acts);group.append(card);
    }
    if(t.result?.outcomes?.length){
      const result=el("details","finish"),body=el("div");
      result.append(el("summary","","Reported outcomes · "+t.result.outcomes.length));
      for(const o of t.result.outcomes)body.append(el("strong","",o.check+" · "+o.state),el("p","",o.finding));
      if(t.result.next_step)body.append(el("small","","Next · "+t.result.next_step));
      result.append(body);group.append(result);
    }
    if(["blocked","failed"].includes(t.state)){
      const bOuts=(t.result?.outcomes||[]).filter(o=>["blocked","failed"].includes(String(o.state||"").toLowerCase()));
      const box=el("div","blocker-callout");
      const head=el("div","blocker-callout-head");
      head.append(el("strong","",t.state==="failed"?"⚠️ Task failed":"⚠️ Blocked — needs your input"));
      const dismissBtn=button("Clear blocked",async()=>{
        if(!state.bot)return;
        try{
          await api(url("clear-blocked",state.bot),{turn:t.id});
          lastView="";decisionsSig="";await loadDecisions();await refresh();
        }catch(e){notice(e.message||"Could not clear blocked status.");}
      },"small");
      head.append(dismissBtn);
      box.append(head);
      if(bOuts.length){
        for(const o of bOuts){
          const row=el("p","blocker-callout-item");
          row.append(el("b","",o.check+": "),document.createTextNode(o.finding||"Blocked"));
          box.append(row);
        }
      }else if(t.result?.next_step){
        box.append(el("p","blocker-callout-item",t.result.next_step));
      }else if(t.phase&&t.phase.toLowerCase()!=="blocked"){
        box.append(el("p","blocker-callout-item",t.phase));
      }
      if(t.result?.next_step&&bOuts.length){
        box.append(el("small","blocker-callout-next","Next: "+t.result.next_step));
      }
      group.append(box);
    }else if(t.state&&t.state!=="done"){
      group.append(el("small","note",t.phase||t.state));
    }
    history.append(group);
  }
  const latestTurn=turns.length?turns[turns.length-1]:null;
  const latestEnd=latestTurn?Number(latestTurn.ended||latestTurn.started||0):0;
  const openDecs=botDecisions.filter(d=>{
    if(d.status!=="open")return false;
    if(/^scheduled task failed:/i.test(d.title||"")){
      // Hide stale "Ask bot to diagnose & fix" card if the bot is already working on it or already replied after it was filed.
      if(data.active)return false;
      if(latestTurn&&latestTurn.state==="done"&&latestEnd>Number(d.created||0))return false;
    }
    return true;
  });
  for(const d of openDecs){
    history.append(renderDecisionCard(d,{compact:true,onChange:async()=>{lastView="";await loadDecisions();await refresh();}}));
  }
  renderStatus(data);
  const approvals=$("#approvals");approvals.replaceChildren();
  for(const p of data.permissions){const row=el("div","permission");row.append(el("strong","",p.title));
    for(const o of p.options)row.append(button(o.name,async()=>{await api(url("permission"),{turn:data.active,id:p.id,option:o.optionId});await refresh();}));approvals.append(row);}
  state.queue=Array.isArray(data.queue)?data.queue:[];
  state.automationsPaused=!!data.automations_paused;
  state.maxDailyRuns=Number(data.max_daily_runs||0);
  state.runsToday=Number(data.runs_today||0);
  renderChatSafetyStrip(data);
  syncPauseAutoButtons();
  drawWaiting();$("#stop").hidden=!data.active;$("#send").hidden=false;
  $("#send").title=data.active?"Queue message":"Send";
  $("#stop").onclick=()=>action(async()=>{await api(url("stop"),{turn:data.active});await refresh();});
  if(callActive)handleCallSync(data);
  if($("#kanban").open)board();
}
function extractBlockerReason(turns,cards){
  const list=Array.isArray(turns)?turns:[];
  for(let i=list.length-1;i>=0;i--){
    const t=list[i];
    if(!["blocked","failed","interrupted"].includes(t.state))continue;
    const bOut=(t.result?.outcomes||[]).find(o=>["blocked","failed"].includes(String(o.state||"").toLowerCase()));
    if(bOut){
      const txt=(bOut.check?bOut.check+" — ":"")+(bOut.finding||"Blocked");
      return txt.length>150?txt.slice(0,147)+"…":txt;
    }
    if(t.result?.next_step)return t.result.next_step;
    if(t.phase&&!/^(blocked|failed|interrupted)$/i.test(t.phase))return t.phase;
  }
  return cards.find(c=>["interrupted","blocked","failed","working"].includes(c.state))?.title||"";
}
function renderStatus(data){
  const openDecs=(data.decisions||[]).filter(d=>d.status==="open");
  const waiting=data.permissions.length+openDecs.length;
  const working=cards.filter(c=>c.state==="working").length;
  const blocked=cards.filter(c=>["interrupted","blocked","failed"].includes(c.state)).length;
  const status=$("#task-status");
  const labels=[waiting&&waiting+" needs you",working&&working+" working",blocked&&blocked+" blocked"].filter(Boolean);
  status.hidden=!labels.length;
  if(!labels.length)return;
  const headline=openDecs[0]?.title||data.permissions[0]?.title||(blocked?extractBlockerReason(data.turns,cards):cards.find(c=>c.state==="working")?.title)||"";
  const headEl=status.querySelector(".ps-head"), subEl=status.querySelector(".ps-sub"), body=status.querySelector(".ps-body");
  if(headEl)headEl.textContent=labels.join(" · ");
  if(subEl)subEl.textContent=headline;
  if(body){
    const clearBtn = blocked ? [button("Clear "+blocked+" blocked", async () => {
      if (!state.bot) return;
      try {
        await api(url("clear-blocked", state.bot), {});
        status.open = false;
        lastView = "";
        decisionsSig = "";
        await loadDecisions();
        await refresh();
      } catch (e) { notice(e.message || "Could not clear blocked turns."); }
    }, "small danger")] : [];
    body.replaceChildren(
      ...openDecs.map(d=>renderDecisionCard(d,{compact:true,onChange:async()=>{lastView="";await loadDecisions();await refresh();}})),
      ...cards.filter(c=>["working","interrupted","blocked","failed"].includes(c.state)).map(c=>{
        const raw = (c.title || c.prompt || "").replace(/\s+/g, " ").trim();
        const label = (raw.length > 110 ? raw.slice(0, 107) + "…" : raw) + " · " + (c.phase || c.state);
        return button(label,()=>{status.open=false;setAnchor(reference(c));$("#message").focus();},"small");
      }),
      ...clearBtn
    );
  }
}
async function runtime(bot,fallback){
  const previous=probing.get(bot.id);
  const interval=previous?.status==="unavailable"||fallback?.state==="unavailable"?15000:60000;
  if(!previous||Date.now()-previous.time>interval){
    const mark={time:Date.now(),status:"checking"};probing.set(bot.id,mark);
    try{
      const info=await api(url("readiness",bot),{});
      mark.status=info.state;
      return info.state;
    }catch(err){if(probing.get(bot.id)===mark)probing.delete(bot.id);throw err;}
  }
  if(fallback)previous.status=fallback.state;
  return previous.status;
}
async function deliver(bot,runState){
  if(!state.authenticated||!device||!hostReachable||document.hidden)return;
  const key=localKey("send",bot.id),scope=device;
  if(!localStorage.getItem(key)||inDelivery.has(key))return;
  inDelivery.add(key);
  try{
    await locked(key,async()=>{
      const item=JSON.parse(localStorage.getItem(key)||"null");
      if(!item||scope!==device||document.hidden)return;
      const payload=item.payload,endpoint=url("thread",bot);
      if(item.attempted){
        try{
          const receipt=await api(url("turns/"+payload.id,bot));
          if(receipt.message!==payload.message||receipt.reply_to!==(payload.reply_to||"")||receipt.revision!==(payload.revision||""))throw Error("This message ID belongs to another request.");
          localStorage.removeItem(key);return;
        }catch(e){if(e.status!==404)throw e;}
      }
      if(runState!=="ready"&&runState!=="working")return;
      item.attempted=true;localStorage.setItem(key,JSON.stringify(item));drawWaiting();
      try{const res=await api(endpoint,payload);localStorage.removeItem(key);if(res&&res.queued)notice("Added to queue — bot will run it next.");}
      catch(e){
        if(e.status===409 && e.message==="Wait for or stop the current run."){
          item.attempted=false;localStorage.setItem(key,JSON.stringify(item));return;
        }
        if([400,404,409,412].includes(e.status)){
          localStorage.removeItem(key);
          const draft=sessionStorage.getItem("draft."+bot.id)||"";
          const restored=[payload.message,draft].filter(Boolean).join("\n\n");
          sessionStorage.setItem("draft."+bot.id,restored);
          sessionStorage.removeItem("draft.ref."+bot.id);
          if(state.bot?.id===bot.id){$("#message").value=restored;setAnchor(null);notice(e.message);}
        }else throw e;
      }
    });
  }finally{inDelivery.delete(key);drawWaiting();}
}
function openHandoffDialog(seedText=""){
  const dlg=$("#handoff-dialog"), form=$("#ho-form"), botSel=$("#ho-bot"), thIn=$("#ho-thread"), taskIn=$("#ho-task");
  if(!dlg||!form||!botSel)return;
  const curId=state.bot?.id||"";
  const others=(state.bots||[]).filter(b=>b.id!==curId);
  botSel.replaceChildren(...others.map(b=>new Option(b.name,b.id)));
  thIn.value="";
  taskIn.value=String(seedText||"").trim().slice(0,12000);
  form.onsubmit=ev=>{
    ev.preventDefault();
    const to_bot=botSel.value;
    const task=taskIn.value.trim();
    const thread_title=thIn.value.trim();
    if(!to_bot||!task)return;
    action(async()=>{
      const res=await api("/api/handoff",{
        to_bot,
        from_bot:state.bot?.name||"Owner",
        thread_title,
        task,
      });
      dlg.close();
      const targetName=res?.handoff?.to_bot_name||"bot";
      notice(res?.started?`Assigned & started on ${targetName}.`:`Queued for ${targetName} (will run as soon as it's idle).`);
      await refresh();
    });
  };
  if(!dlg.open)dlg.showModal();
  setTimeout(()=>botSel.focus(),40);
}
let threadRolePresets=[
  {id:"",name:"Blank",icon:"💬",default_title:"",default_strict:false,default_schedule_mins:0,default_schedule_mode:"review",role_prompt:"",tasks:[]},
  {id:"social",name:"Social Posting",icon:"📣",default_title:"Social Posting",default_strict:true,default_schedule_mins:0,default_schedule_mode:"review",role_prompt:"Draft, schedule, and publish X/Reddit/LinkedIn posts in this project's isolated MeshChief profile with approvals.",tasks:["Pre-flight: verify residential host, existing auth & profile approvals","Check notifications & reply naturally to unread mentions (Reddit / X)","Warm-browse target feed/subreddits & draft 3 on-brand posts with hooks","Publish approved post via modern UI & verify live card / persistence"]},
  {id:"dev",name:"Design & Code",icon:"🎨",default_title:"Design & Code",default_strict:true,default_schedule_mins:0,default_schedule_mode:"review",role_prompt:"UI/UX polish, Light/Dark CSS, architecture, and shipping clean features with real tests and visual checks.",tasks:["Inspect current code, theme tokens & UX layout","Implement clean design & feature changes with minimal diff","Run syntax checks, tests & live visual verification"]},
  {id:"marketing",name:"Marketing & Growth",icon:"🚀",default_title:"Marketing & Growth",default_strict:true,default_schedule_mins:1440,default_schedule_mode:"decisions",role_prompt:"Positioning, launch campaigns, conversion funnels, landing hooks, and growth experiments ending with 1-tap Choose an option decisions.",tasks:["Audit homepage & funnel conversion hooks","Design 3 high-leverage launch/growth campaigns","Review campaign results & propose next 1-tap implementation decisions"]},
  {id:"scraper",name:"Web Scraper & Intel",icon:"🕸️",default_title:"Web Scraper & Intel",default_strict:true,default_schedule_mins:240,default_schedule_mode:"scrape",role_prompt:"Headless scraping & intelligence gathering (competitors, pricing, trending posts, leads). Summarize deltas and propose 1-tap next-step decisions.",tasks:["Define target URLs, queries & structured fields to track","Run headless scrape pass & extract clean structured summary","Compare against previous run & propose 1-tap next-step decisions"]},
  {id:"bugfix",name:"Bug Fixer",icon:"🛠️",default_title:"Bug Fixer",default_strict:true,default_schedule_mins:0,default_schedule_mode:"review",role_prompt:"Diagnose root cause, apply the minimal safe patch, run tests/verification, and report the diff.",tasks:["Check recent logs & reproduce the exact failure","Trace root cause & apply the minimal safe patch","Run tests & verify the fix live"]},
  {id:"seo",name:"SEO & Content",icon:"📈",default_title:"SEO & Content",default_strict:true,default_schedule_mins:0,default_schedule_mode:"review",role_prompt:"Keyword research, landing copy, meta/OG/schema tags, and structured guides.",tasks:["Audit page titles, H1s, meta descriptions & schema","Draft high-intent landing copy & FAQ answers","Verify sitemap, canonicals & internal links"]},
  {id:"research",name:"Research Scout",icon:"🔍",default_title:"Research Scout",default_strict:true,default_schedule_mins:0,default_schedule_mode:"decisions",role_prompt:"Read-only web & codebase research (prefer headless browsing), synthesize options with sources.",tasks:["Survey top competitors, pricing & positioning","Summarize top 3 actionable opportunities with sources","Prepare handoff brief for the target execution thread"]},
  {id:"qa",name:"QA & Verifier",icon:"✅",default_title:"QA & Verifier",default_strict:true,default_schedule_mins:0,default_schedule_mode:"review",role_prompt:"End-to-end verification, log checks, and pass/fail release readiness checklist.",tasks:["Run core user flow end-to-end & capture proof","Check error logs, status codes & responsive layout","Deliver pass/fail release readiness checklist"]},
  {id:"ops",name:"Ops & Crons",icon:"⚙️",default_title:"Ops & Crons",default_strict:true,default_schedule_mins:0,default_schedule_mode:"review",role_prompt:"Monitor systemd services, cron health, disk/RAM, and backups without touching product features.",tasks:["Check systemd services & recent cron run statuses","Inspect disk, memory & error logs for anomalies","Verify backups & restart/heal paths"]},
  {id:"custom",name:"Custom Role",icon:"✨",default_title:"",default_strict:true,default_schedule_mins:0,default_schedule_mode:"review",role_prompt:"",tasks:[]},
];
function formatSchedBadge(mins){
  const m=Number(mins||0);
  if(!m)return "";
  if(m<60)return `⏰ ${m}m`;
  if(m<1440)return `⏰ ${Math.round(m/60)}h`;
  if(m===1440)return "⏰ Daily";
  if(m===10080)return "⏰ Weekly";
  return `⏰ ${Math.round(m/1440)}d`;
}
let roleBarCollapsed={};
function openThreadDialog({mode="create",thread=null,branchTurn=null,branchText=""}={}){
  const bot=state.bot;
  const dlg=$("#thread-dialog");
  if(!bot||!dlg)return;
  const heading=$("#td-heading"), form=$("#td-form"), titleIn=$("#td-title"), modelSel=$("#td-model");
  const roleGrid=$("#td-role-grid"), guidedBox=$("#td-guided-fields"), customBuilder=$("#td-custom-builder");
  const customGoalIn=$("#td-custom-goal"), draftBtn=$("#td-draft-role"), grillBtn=$("#td-grill-role"), builderStatus=$("#td-builder-status");
  const strictIn=$("#td-strict"), promptIn=$("#td-role-prompt"), tasksIn=$("#td-tasks");
  const dosIn=$("#td-dos"), dontsIn=$("#td-donts");
  const schedMinsIn=$("#td-sched-mins"), schedModeIn=$("#td-sched-mode");
  const preview=$("#td-branch-preview"), submitBtn=$("#td-submit"), archBtn=$("#td-archive"), resetBtn=$("#td-reset-ctx");
  let archArmed=false;
  let selectedRole=mode==="edit"&&thread?(thread.role||""):"";
  fillModelSelect(modelSel,state.models||[],"Use bot model (default)",thread?.model||"");

  function applyRoleSelection(roleId,{seedFields=false}={}){
    selectedRole=roleId||"";
    const preset=threadRolePresets.find(p=>p.id===selectedRole)||threadRolePresets[0];
    roleGrid.querySelectorAll(".td-role-card").forEach(btn=>{
      const on=(btn.dataset.role||"")===selectedRole;
      btn.classList.toggle("is-selected",on);
      btn.setAttribute("aria-checked",on?"true":"false");
    });
    const isGuided=!!selectedRole;
    guidedBox.hidden=!isGuided;
    if(customBuilder)customBuilder.hidden=(selectedRole!=="custom");
    if(builderStatus)builderStatus.textContent="";
    if(seedFields){
      if(preset.default_title&&(!titleIn.value.trim()||threadRolePresets.some(p=>p.default_title===titleIn.value.trim()))){
        titleIn.value=preset.default_title;
      }else if(!isGuided&&threadRolePresets.some(p=>p.default_title===titleIn.value.trim())){
        titleIn.value="";
      }
      strictIn.checked=!!preset.default_strict;
      promptIn.value=preset.role_prompt||"";
      tasksIn.value=(preset.tasks||[]).join("\n");
      if(schedMinsIn)schedMinsIn.value=String(preset.default_schedule_mins||0);
      if(schedModeIn)schedModeIn.value=String(preset.default_schedule_mode||"review");
    }
  }

  roleGrid.replaceChildren();
  for(const p of threadRolePresets){
    const btn=el("button","td-role-card");
    btn.type="button";
    btn.dataset.role=p.id;
    btn.setAttribute("role","radio");
    btn.append(el("span","td-role-ico",p.icon||"💬"),el("span","td-role-name",p.name));
    btn.onclick=()=>applyRoleSelection(p.id,{seedFields:true});
    roleGrid.append(btn);
  }

  if(mode==="edit"&&thread){
    heading.textContent="Edit thread";
    titleIn.value=thread.title||"";
    strictIn.checked=!!thread.strict;
    promptIn.value=thread.role_prompt||"";
    tasksIn.value=(thread.tasks||[]).map(t=>t.text||"").filter(Boolean).join("\n");
    if(dosIn)dosIn.value=thread.dos||"";
    if(dontsIn)dontsIn.value=thread.donts||"";
    if(schedMinsIn)schedMinsIn.value=String(thread.schedule_mins||0);
    if(schedModeIn)schedModeIn.value=String(thread.schedule_mode||"review");
    applyRoleSelection(thread.role||"",{seedFields:false});
    if(thread.role_prompt||(thread.tasks&&thread.tasks.length)||Number(thread.schedule_mins||0)>0)guidedBox.hidden=false;
    preview.hidden=true;
    submitBtn.textContent="Save";
    if(resetBtn)resetBtn.hidden=false;
    archBtn.hidden=false;
    archBtn.textContent="Archive";
    archBtn.classList.remove("is-armed");
  }else if(mode==="branch"){
    heading.textContent="Branch into new thread";
    const snip=String(branchText||branchTurn?.prompt||"").replace(/\s+/g," ").trim();
    titleIn.value="";
    if(dosIn)dosIn.value="";
    if(dontsIn)dontsIn.value="";
    applyRoleSelection("",{seedFields:true});
    preview.hidden=!snip;
    preview.textContent=snip?("Context: "+snip.slice(0,140)+(snip.length>140?"…":"")):"";
    submitBtn.textContent="Branch thread";
    if(resetBtn)resetBtn.hidden=true;
    archBtn.hidden=true;
  }else{
    heading.textContent="New thread";
    titleIn.value="";
    if(dosIn)dosIn.value="";
    if(dontsIn)dontsIn.value="";
    applyRoleSelection("",{seedFields:true});
    preview.hidden=true;
    submitBtn.textContent="Create thread";
    if(resetBtn)resetBtn.hidden=true;
    archBtn.hidden=true;
  }
  if(draftBtn){
    draftBtn.onclick=()=>{
      const goal=(customGoalIn?.value||titleIn.value||"").trim();
      if(!goal){
        if(builderStatus)builderStatus.textContent="Type a short goal first.";
        customGoalIn?.focus();
        return;
      }
      if(builderStatus)builderStatus.textContent="Drafting…";
      action(async()=>{
        const res=await api(url("threads",bot),{action:"draft_role",goal});
        const d=res?.draft;
        if(d){
          if(d.title)titleIn.value=d.title;
          promptIn.value=d.role_prompt||"";
          tasksIn.value=(d.tasks||[]).join("\n");
          strictIn.checked=d.strict!==false;
          if(schedMinsIn)schedMinsIn.value=String(d.schedule_mins||0);
          if(schedModeIn)schedModeIn.value=String(d.schedule_mode||"review");
          if(builderStatus)builderStatus.textContent="Drafted ✓ — edit below or click Grill me";
        }
      });
    };
  }
  if(grillBtn){
    grillBtn.onclick=()=>{
      const goal=(customGoalIn?.value||promptIn.value||titleIn.value||"").trim();
      const title=titleIn.value.trim();
      const model=modelSel.value||"";
      action(async()=>{
        const res=await api(url("threads",bot),{action:"plan_role",goal,title,model});
        dlg.close();
        const tid=res?.thread_id||"";
        if(tid){
          activeThreadId=tid;
          sessionStorage.setItem("thread."+bot.id,tid);
          lastView="";visibleTurnLimit=50;
          await sync();
          notice("Opened role-planning interview in your new thread!");
        }
      });
    };
  }
  if(resetBtn){
    resetBtn.onclick=()=>{
      if(!thread?.id)return;
      action(async()=>{
        await api(url("threads",bot),{action:"reset_session",thread_id:thread.id});
        dlg.close();
        notice(`Context reset for "${thread.title}" — next message starts fresh (role & tasks kept).`);
      });
    };
  }
  archBtn.onclick=()=>{
    if(!thread?.id)return;
    if(!archArmed){
      archArmed=true;
      archBtn.textContent="Tap again to archive";
      archBtn.classList.add("is-armed");
      return;
    }
    action(async()=>{
      await api(url("threads",bot),{action:"archive",thread_id:thread.id});
      dlg.close();
      activeThreadId="";
      sessionStorage.removeItem("thread."+bot.id);
      lastView="";
      await sync();
      notice(`Archived "${thread.title}".`);
    });
  };
  form.onsubmit=ev=>{
    ev.preventDefault();
    const title=titleIn.value.trim();
    if(!title)return;
    const model=modelSel.value||"";
    const role=selectedRole;
    const strict=role?!!strictIn.checked:false;
    const role_prompt=role?promptIn.value.trim():"";
    const tasks=role?tasksIn.value.split("\n").map(s=>s.trim()).filter(Boolean):[];
    const schedule_mins=role?Number(schedMinsIn?.value||0):0;
    const schedule_mode=role?String(schedModeIn?.value||"review"):"review";
    const dos=(dosIn?.value||"").trim();
    const donts=(dontsIn?.value||"").trim();
    action(async()=>{
      if(mode==="edit"&&thread?.id){
        const existingMap=new Map((thread.tasks||[]).map(t=>[t.text,t]));
        const mergedTasks=tasks.map(txt=>existingMap.get(txt)||{text:txt,done:false});
        await api(url("threads",bot),{action:"update",thread_id:thread.id,title,model,role,role_prompt,strict,tasks:mergedTasks,schedule_mins,schedule_mode,dos,donts});
        dlg.close();
        lastView="";
        await sync();
        notice(`Saved thread "${title}".`);
      }else if(mode==="branch"){
        const res=await api(url("threads",bot),{
          action:"branch",title,model,role,role_prompt,strict,tasks,schedule_mins,schedule_mode,dos,donts,
          turn_id:branchTurn?.id||"",
          excerpt:branchTurn?.id?"":String(branchText||"").slice(0,3000),
        });
        dlg.close();
        const tid=res?.thread_id||res?.thread?.id||"";
        if(tid){
          activeThreadId=tid;
          sessionStorage.setItem("thread."+bot.id,tid);
          lastView="";visibleTurnLimit=50;
          await sync();
          notice(`Branched into "${title}".`);
        }
      }else{
        const res=await api(url("threads",bot),{action:"create",title,model,role,role_prompt,strict,tasks,schedule_mins,schedule_mode,dos,donts});
        dlg.close();
        const tid=res?.thread_id||res?.thread?.id||"";
        if(tid){
          activeThreadId=tid;
          sessionStorage.setItem("thread."+bot.id,tid);
          lastView="";visibleTurnLimit=50;
          await sync();
          notice(`Created ${role?"guided ":""}thread "${title}".`);
        }
      }
    });
  };
  if(!dlg.open)dlg.showModal();
  setTimeout(()=>titleIn.focus(),40);
}
function renderThreadRoleBar(threadObj){
  const bar=$("#thread-role-bar");
  const bot=state.bot;
  if(!bar||!bot||bot.kind!=="project"||!threadObj||!threadObj.id||(!threadObj.role&&!threadObj.role_prompt&&!(threadObj.tasks&&threadObj.tasks.length)&&!threadObj.dos&&!threadObj.donts)){
    if(bar){bar.hidden=true;bar.replaceChildren();}
    return;
  }
  bar.hidden=false;
  const collapsed=!!roleBarCollapsed[threadObj.id];
  const tasks=Array.isArray(threadObj.tasks)?threadObj.tasks:[];
  const doneCount=tasks.filter(t=>t.done).length;
  bar.replaceChildren();
  bar.classList.toggle("is-strict",!!threadObj.strict);
  bar.classList.toggle("is-collapsed",collapsed);

  const head=el("div","trb-head");
  const left=el("div","trb-left");
  left.append(
    el("span","trb-ico",threadObj.role_icon||"✨"),
    el("span","trb-title",threadObj.role_name||threadObj.title||"Guided role"),
  );
  const strictBtn=el("button","trb-strict-pill"+(threadObj.strict?" is-on":""),threadObj.strict?"🔒 Strict":"✦ Flexible");
  strictBtn.type="button";
  strictBtn.title=threadObj.strict?"Strict lock ON: bot stays strictly within this role. Click to switch to Flexible.":"Flexible guidance: click to lock bot strictly to this role.";
  strictBtn.onclick=()=>action(async()=>{
    await api(url("threads",bot),{action:"update",thread_id:threadObj.id,strict:!threadObj.strict});
    lastView="";
    await sync();
    notice(threadObj.strict?"Switched thread to Flexible guidance.":"Strict guided lock enabled.");
  });
  left.append(strictBtn);
  const schedLbl=formatSchedBadge(threadObj.schedule_mins);
  if(schedLbl){
    const sb=el("span","trb-sched-pill",schedLbl);
    sb.title=`Recurring thread schedule (${threadObj.schedule_mode||"review"})`;
    left.append(sb);
    if(!state.automationsPaused&&threadObj.schedule_hold){
      const hp=el("span","trb-held-pill is-"+threadObj.schedule_hold,
        threadObj.schedule_hold==="error"?"⏸ Cron held · error":"⏸ Cron held · approval");
      hp.title=threadObj.schedule_hold==="error"
        ? "Scheduled runs are paused until this error/blocker is resolved."
        : "Scheduled runs are paused until you approve or reply to the previous round.";
      left.append(hp);
    }
  }
  if(tasks.length){
    left.append(el("span","trb-progress",`${doneCount}/${tasks.length} done`));
  }
  const doLines=String(threadObj.dos||"").split(/\r?\n/).map(s=>s.trim()).filter(Boolean);
  const dontLines=String(threadObj.donts||"").split(/\r?\n/).map(s=>s.trim()).filter(Boolean);
  if(doLines.length){
    const dp=el("span","trb-guard-pill is-do",`✅ ${doLines.length} Do${doLines.length===1?"":"'s"}`);
    dp.title="Do's:\n"+doLines.join("\n");
    left.append(dp);
  }
  if(dontLines.length){
    const dnp=el("span","trb-guard-pill is-dont",`🚫 ${dontLines.length} Don't${dontLines.length===1?"":"s"}`);
    dnp.title="Don'ts:\n"+dontLines.join("\n");
    left.append(dnp);
  }
  if(state.automationsPaused){
    const pp=el("button","trb-paused-pill","⏸ Paused");
    pp.type="button";pp.title="Thread automations are paused for this project — tap to resume";
    pp.onclick=()=>action(()=>toggleBotAutomations(bot.id,false));
    left.append(pp);
  }

  const right=el("div","trb-right");
  const editBtn=el("button","trb-btn","Edit");
  editBtn.type="button";
  editBtn.onclick=()=>openThreadDialog({mode:"edit",thread:threadObj});
  const togBtn=el("button","trb-btn trb-chev",collapsed?"▸":"▾");
  togBtn.type="button";
  togBtn.title=collapsed?"Expand role & tasks":"Collapse role & tasks";
  togBtn.onclick=()=>{roleBarCollapsed[threadObj.id]=!collapsed;renderThreadRoleBar(threadObj);};
  right.append(editBtn,togBtn);
  head.append(left,right);
  bar.append(head);

  if(collapsed)return;
  const body=el("div","trb-body");
  if(threadObj.role_prompt){
    body.append(el("p","trb-prompt",threadObj.role_prompt));
  }
  const list=el("div","trb-tasks");
  for(const tk of tasks){
    const row=el("div","trb-task"+(tk.done?" is-done":""));
    const cb=el("input","trb-cb");
    cb.type="checkbox";cb.checked=!!tk.done;
    cb.onchange=()=>action(async()=>{
      await api(url("threads",bot),{action:"toggle_task",thread_id:threadObj.id,task_id:tk.id});
      lastView="";await sync();
    });
    const lbl=el("span","trb-task-text",tk.text);
    const runBtn=el("button","trb-run-btn","Run ▶");
    runBtn.type="button";
    runBtn.title="Send this starter task to the bot";
    runBtn.onclick=()=>{
      const box=$("#message");
      if(box){
        box.value=tk.text;
        box.dispatchEvent(new Event("input"));
        $("#compose")?.requestSubmit();
      }
    };
    const rmBtn=el("button","trb-rm-btn","×");
    rmBtn.type="button";rmBtn.title="Remove task";
    rmBtn.onclick=()=>action(async()=>{
      await api(url("threads",bot),{action:"remove_task",thread_id:threadObj.id,task_id:tk.id});
      lastView="";await sync();
    });
    row.append(cb,lbl,runBtn,rmBtn);
    list.append(row);
  }
  body.append(list);

  const addForm=el("form","trb-add-form");
  const addIn=el("input","trb-add-input");
  addIn.placeholder="+ Add a guided task for this thread…";
  addIn.maxLength=240;
  const addBtn=el("button","trb-btn","Add");
  addBtn.type="submit";
  addForm.onsubmit=ev=>{
    ev.preventDefault();
    const txt=addIn.value.trim();
    if(!txt)return;
    addIn.value="";
    action(async()=>{
      await api(url("threads",bot),{action:"add_task",thread_id:threadObj.id,text:txt});
      lastView="";await sync();
    });
  };
  addForm.append(addIn,addBtn);
  body.append(addForm);
  bar.append(body);
}
function openThreadsDrawer(sorted){
  const dlg=$("#threads-drawer-dialog"), list=$("#tdr-list"), ttl=$("#tdr-title"), newBtn=$("#tdr-new");
  const bot=state.bot;
  if(!dlg||!list||!bot)return;
  if(ttl)ttl.textContent=`${bot.name} · Threads (${sorted.length})`;
  syncPauseAutoButtons();
  if(newBtn)newBtn.onclick=()=>{dlg.close();openThreadDialog({mode:"create"});};
  list.replaceChildren();
  for(const t of sorted){
    const isAct=(t.id||"")===activeThreadId;
    const isWait=!!(t.blocked||t.needs_reply);
    const row=el("div","tdr-row"+(isAct?" is-active":"")+(isWait?" is-waiting":""));
    const main=el("button","tdr-main");main.type="button";
    const nameLine=el("div","tdr-name",(t.role_icon?t.role_icon+" ":"")+(t.title||"General"));
    const subParts=[];
    if(t.blocked)subParts.push("⚠️ Blocked");
    else if(t.needs_reply)subParts.push("? Waiting on you");
    else if(t.working)subParts.push("● Working");
    if((t.unread||0)>0&&!isAct)subParts.push(`${t.unread} unread`);
    if(t.schedule_mins>0){
      subParts.push("⏰ "+formatSchedBadge(t.schedule_mins)+(t.schedule_hold==="error"?" · ⏸ Held (error)":t.schedule_hold==="approval"?" · ⏸ Held (approval)":""));
    }
    if(t.strict)subParts.push("🔒 Strict");
    const subLine=el("small","tdr-sub",subParts.join(" · ")||"Idle");
    main.append(nameLine,subLine);
    main.onclick=()=>{
      dlg.close();
      if((t.id||"")===activeThreadId)return;
      activeThreadId=t.id||"";
      if(activeThreadId)sessionStorage.setItem("thread."+bot.id,activeThreadId);
      else sessionStorage.removeItem("thread."+bot.id);
      lastView="";visibleTurnLimit=50;
      action(()=>refresh(true));
    };
    const acts=el("div","tdr-acts");
    if(t.id){
      const editBtn=el("button","small ghost-btn","Edit");editBtn.type="button";
      editBtn.onclick=ev=>{ev.stopPropagation();dlg.close();openThreadDialog({mode:"edit",thread:t});};
      acts.append(editBtn);
    }
    row.append(main,acts);
    list.append(row);
  }
  dlg.showModal();
}
function renderThreadStrip(threads){
  const strip=$("#thread-strip");
  if(!strip)return;
  const bot=state.bot;
  if(!bot||bot.kind!=="project"||!Array.isArray(threads)||!threads.length){
    strip.hidden=true;
    strip.replaceChildren();
    return;
  }
  strip.hidden=false;
  strip.replaceChildren();
  const sorted=[...threads].sort((a,b)=>{
    if(!a.id)return -1;
    if(!b.id)return 1;
    const aw=(a.blocked||a.needs_reply)?1:0, bw=(b.blocked||b.needs_reply)?1:0;
    if(aw!==bw)return bw-aw;
    const au=(a.unread||0)>0?1:0, bu=(b.unread||0)>0?1:0;
    if(au!==bu)return bu-au;
    return (b.last_activity||0)-(a.last_activity||0);
  });
  if(sorted.length>1){
    const allBtn=el("button","thread-pill thread-all-btn",`☰ ${sorted.length}`);
    allBtn.type="button";
    allBtn.title="View all threads in a vertical list";
    allBtn.onclick=()=>openThreadsDrawer(sorted);
    strip.append(allBtn);
  }
  for(const t of sorted){
    const isAct=(t.id||"")===activeThreadId;
    const isWaiting=!!(t.blocked||t.needs_reply);
    const pill=el("button","thread-pill"+(isAct?" is-active":"")+(isWaiting&&!isAct?" is-waiting":""));
    pill.type="button";
    pill.setAttribute("role","tab");
    pill.setAttribute("aria-selected",isAct?"true":"false");
    if(t.role_icon){
      const ico=el("span","thread-role-ico",t.role_icon);
      ico.title=(t.role_name||"Guided role")+(t.strict?" (Strict lock)":"");
      pill.append(ico);
    }
    pill.append(el("span","thread-pill-label",t.title||"General"));
    if(t.strict){
      const lk=el("span","thread-lock-dot","🔒");
      lk.title="Strict guided lock enabled";
      pill.append(lk);
    }
    if(t.model){
      const bolt=el("span","thread-model-dot","⚡");
      bolt.title="Custom model: "+t.model;
      pill.append(bolt);
    }
    if(!isAct&&(t.unread||0)>0){
      const ub=el("span","thread-unread-badge",String(t.unread));
      ub.title=`${t.unread} unseen ${t.unread===1?"reply":"replies"}`;
      pill.append(ub);
    }
    if(t.blocked){
      const dot=el("span","thread-dot is-blocked");dot.title="Blocked — needs attention";pill.append(dot);
    }else if(t.needs_reply&&!isAct){
      const wb=el("span","thread-wait-badge","?");wb.title="Waiting on your answer";pill.append(wb);
    }else if(t.working){
      const dot=el("span","thread-dot is-working");dot.title="Working";pill.append(dot);
    }
    pill.onclick=()=>{
      if((t.id||"")===activeThreadId)return;
      activeThreadId=t.id||"";
      if(activeThreadId)sessionStorage.setItem("thread."+bot.id,activeThreadId);
      else sessionStorage.removeItem("thread."+bot.id);
      lastView="";
      visibleTurnLimit=50;
      // Instant optimistic UI feedback (<16ms): highlight tapped tab & show crisp loading state immediately
      for(const b of strip.querySelectorAll(".thread-pill")){
        b.classList.remove("is-active");
        b.setAttribute("aria-selected","false");
      }
      pill.classList.add("is-active");
      pill.classList.remove("is-waiting");
      pill.setAttribute("aria-selected","true");
      pill.querySelector(".thread-unread-badge")?.remove();
      const thBox=$("#thread");
      if(thBox){
        thBox.replaceChildren(el("div","thread-switching-hint","Loading "+(t.title||"General")+"…"));
      }
      const box=$("#message");
      if(box&&state.bot){
        const tName=activeThreadId?(t.title||""):"";
        box.placeholder=planMode?"Describe a task to plan, run, and auto-review…":("Message "+state.bot.name+(tName?" · "+tName:"")+"…");
      }
      refresh(true);
    };
    if(isAct&&t.id){
      const more=el("span","thread-more","⋯");
      more.title="Edit, change model, or archive thread";
      more.onclick=ev=>{
        ev.stopPropagation();
        openThreadDialog({mode:"edit",thread:t});
      };
      pill.append(more);
    }
    strip.append(pill);
  }
  const add=el("button","thread-pill thread-add","+ Thread");
  add.type="button";
  add.title="Start a new isolated sub-conversation inside this bot";
  add.onclick=()=>openThreadDialog({mode:"create"});
  strip.append(add);
}
async function refresh(){
  const gen=generation,seq=++refreshSeq,bot=state.bot;
  const d=await api("/api/bots");
  if(gen!==generation||seq!==refreshSeq)return;
  hostReachable=true;$("#retry").hidden=true;
  state.authenticated=true;state.bots=d.bots;state.studioBots=d.studio_bots||[];state.appSettings=d.app_settings||{};state.transport=d.transport||"local";state.meshchief=!!d.meshchief;state.voiceLocal=!!d.voice_local;state.ttsLocal=!!d.tts_local;state.ready=!!d.ready;state.models=d.models||[];
  refreshVoiceAvailability();
  if($("#new"))$("#new").hidden=false;
  if(d.extensions)syncExtensions(d.extensions);
  openLive();
  renderTransportCard();
  updatePwaStrip();
  loadDecisions();
  loadDigest();
  loadHomeModels();
  if(device!==d.device){
    if(localStorage.getItem("hermes-mesh.device")!==d.device)forgetDevice();
    device=d.device;localStorage.setItem("hermes-mesh.device",device);
    for(const project of d.bots){
      const old=sessionStorage.getItem("pending."+project.id);
      if(old && !localStorage.getItem(localKey("send",project.id))){
        const payload=JSON.parse(old);
        localStorage.setItem(localKey("send",project.id),JSON.stringify({payload,attempted:true}));
        sessionStorage.removeItem("pending."+project.id);
        if(sessionStorage.getItem("draft."+project.id)===payload.message)sessionStorage.removeItem("draft."+project.id);
      }
    }
  }
  $("#settings").hidden=false;$("#gate").hidden=true;
  const conn=$("#connection");conn.textContent=d.ready?"Host online":d.checking?"Checking host…":"Host online";conn.className="conn-pill online";
  $("#runtime-check").textContent=d.check_error||"";$("#runtime-check").hidden=!d.check_error;
  $("#open-browser").hidden=!d.meshchief;
  renderHome();
  if(alertProject){
    const target=d.bots.find(project=>project.id===alertProject);
    alertProject="";
    if(!target && citedTurn){citedTurn=null;notice("This project is unavailable on the paired host.");}
    if(target && target.id!==bot?.id){await select(target);return;}
  }
  if(!bot){
    $("#home").hidden=false;
    const savedId=sessionStorage.getItem("bot")||(!initialBotRestored&&activeTab==="bots"&&window.innerWidth>=900?localStorage.getItem(localKey("last")):"");
    initialBotRestored=true;
    const saved=allBots().find(b=>b.id===savedId);
    if(saved){await select(saved);return;}
    renderDesktopWelcome();
  }else{
    const current=allBots().find(b=>b.id===bot.id);
    if(!current){goHome();return;}
    const picker=$("#model");
    if(document.activeElement!==picker){picker.replaceChildren(new Option("Hermes default",""),...d.models.map(m=>new Option(m.name,m.modelId)));picker.value=current.model;syncModelButton();}
    const threadPath=activeThreadId?("thread?thread="+encodeURIComponent(activeThreadId)):"thread";
    let data=await api(url(threadPath,bot));
    if(gen!==generation||seq!==refreshSeq)return;
    if(!threadAutoLanded&&bot.kind==="project"&&Array.isArray(data.threads)){
      threadAutoLanded=true;
      const curId=data.thread_id||"";
      const curObj=data.threads.find(t=>(t.id||"")===curId);
      const blockedOther=!curObj?.blocked&&data.threads.find(t=>t.blocked&&(t.id||"")!==curId);
      if(blockedOther){
        activeThreadId=blockedOther.id||"";
        if(activeThreadId)sessionStorage.setItem("thread."+bot.id,activeThreadId);
        else sessionStorage.removeItem("thread."+bot.id);
        const bPath=activeThreadId?("thread?thread="+encodeURIComponent(activeThreadId)):"thread";
        data=await api(url(bPath,bot));
        if(gen!==generation||seq!==refreshSeq)return;
        notice(`Opened "${blockedOther.title}" — needs your attention.`);
      }
    }
    activeThreadId=data.thread_id||"";
    botThreads=data.threads||[];
    if(Array.isArray(data.role_presets)&&data.role_presets.length)threadRolePresets=data.role_presets;
    renderThreadStrip(botThreads);
    const activeThreadObj=botThreads.find(t=>(t.id||"")===activeThreadId);
    renderThreadRoleBar(activeThreadObj);
    const msgBox=$("#message");
    if(msgBox&&!msgBox.value){
      const tName=activeThreadId&&activeThreadObj?(" · "+activeThreadObj.title):"";
      msgBox.placeholder=planMode?"Describe a task to plan, run, and auto-review…":("Message "+current.name+tName+"…");
    }
    memory=data.memory;active=data.active;
    const ready=await runtime(bot,data.readiness);
    if(gen!==generation||seq!==refreshSeq)return;
    showConnection(ready);
    const snapshot=JSON.stringify([data.thread_id,data.threads,data.turns,data.board,data.permissions,data.decisions,data.edit_mode,data.starred,data.active]);
    if(snapshot!==lastView){
      const nearEnd=!lastView||isNearBottom();
      draw(data);lastView=snapshot;
      if(nearEnd&&!document.querySelector("dialog[open]"))scrollToBottom();
    }
    await openCitation(bot);
    agentTab.sync(data.tab);
    if(current.unread&&!document.hidden)await api(url("read",bot),{});
    await deliver(bot,ready);
  }
  // Leaving a conversation should not strand a queued message while the app is open.
  for(const other of d.bots){
    if(gen!==generation||seq!==refreshSeq||device!==d.device)return;
    if(other.id===bot?.id || !outbox(other))continue;
    const info=await api(url("readiness",other),{});
    await deliver(other,info.state);
  }
}
async function sync(){
  if(pending||document.hidden||(!state.authenticated&&!$("#gate").hidden))return;
  pending=true;
  try{
    do{
      liveDirty=false;
      await refresh();
    }while(liveDirty&&state.authenticated&&!document.hidden);
  }catch(e){if(e.status!==401)offline();}finally{pending=false;}
}
function foreground(){
  if(document.hidden){closeLive();return;}
  openLive();
  if(state.bot){probing.delete(state.bot.id);showConnection("checking");}
  action(async()=>{try{await refresh();}catch(e){if(e.status!==401)offline();}});
}
window.addEventListener("online",foreground);
window.addEventListener("offline",offline);
window.addEventListener("deskforeground",foreground);
document.addEventListener("visibilitychange",()=>{if(document.hidden)closeLive();else foreground();});
$("#retry").onclick=foreground;
function openHtmlPreview(rawHtml){
  const dlg=$("#html-preview-dialog"), fr=$("#html-preview-frame");
  if(!dlg||!fr)return;
  const doc=/<html/i.test(rawHtml)?rawHtml:`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{font-family:system-ui,sans-serif;padding:16px;margin:0}</style></head><body>${rawHtml}</body></html>`;
  fr.srcdoc=doc;
  if(!dlg.open)dlg.showModal();
}
window.openHtmlPreview=openHtmlPreview;

function renderChatSafetyStrip(data){
  const strip=$("#chat-safety-strip");
  if(!strip||!state.bot)return;
  if(state.bot.kind!=="project"){strip.hidden=true;return;}
  strip.hidden=false;
  const modeMap={ask:"🛡 Ask",accept_edits:"✏️ Accept edits",auto:"⚡ Auto",read:"👁 Read-only",default:"🛡 Ask"};
  const modeLbl=modeMap[data.edit_mode||"default"]||"🛡 Ask";
  const cap=Number(data.max_daily_runs||0), used=Number(data.runs_today||0);
  const capLbl=cap>0?`📊 ${used}/${cap} today`:`📊 ${used} today`;
  const scheds=(data.threads||[]).filter(t=>Number(t.schedule_mins||0)>0).length;
  const prof=data.browser_profile?.profile_name?"🔒 "+data.browser_profile.profile_name:"🔒 Isolated workspace";
  strip.replaceChildren();
  const mkChip=(txt,cls,onClick)=>{
    const b=el("button","cs-chip "+(cls||""),txt);
    b.type="button";
    if(onClick)b.onclick=onClick;
    return b;
  };
  strip.append(
    mkChip(prof,"",()=>{const pp=$("#chat-profile-pill");if(pp&&!pp.hidden)pp.click();else notice("Each bot runs in its own isolated workspace & browser profile.");}),
    mkChip(modeLbl,"",()=>{const eb=$("#edit-mode-btn");if(eb)eb.click();}),
    mkChip(capLbl,cap>0&&used>=cap?"is-warn":"",()=>promptBotRunCap()),
    ...(scheds? [mkChip(`⏱ ${scheds} sched${scheds===1?"":"s"}`,"",()=>{const tb=$("#thread-strip .thread-manage-btn");if(tb)tb.click();})] : [])
  );
  const capBtn=$("#chat-run-cap");
  if(capBtn){
    const lbl=capBtn.querySelector(".tool-label");
    if(lbl)lbl.textContent="Daily run cap · "+(cap>0?`${cap}/day (${used} used)`:"Unlimited");
    capBtn.onclick=()=>{const d=$("#chat-tools-dialog");if(d?.open)d.close();promptBotRunCap();};
  }
  const expBtn=$("#chat-export-bp");
  if(expBtn){
    expBtn.onclick=()=>action(async()=>{
      const d=$("#chat-tools-dialog");if(d?.open)d.close();
      const bp=await api("/api/bots/"+encodeURIComponent(state.bot.id)+"/export");
      const blob=new Blob([JSON.stringify(bp,null,2)],{type:"application/json"});
      const a=document.createElement("a");
      a.href=URL.createObjectURL(blob);
      a.download=(state.bot.name||"bot").toLowerCase().replace(/[^a-z0-9]+/g,"-")+"-blueprint.json";
      a.click();
      setTimeout(()=>URL.revokeObjectURL(a.href),1500);
      notice("Exported secret-free Bot Blueprint (.json).");
    });
  }
}

async function promptBotRunCap(){
  if(!state.bot)return;
  const cur=Number(state.maxDailyRuns||0);
  const val=window.prompt(`Daily scheduled run cap for ${state.bot.name}\n(Enter 0 for Unlimited, or a number like 5, 10, 25, 50):`,String(cur));
  if(val===null)return;
  const n=Math.max(0,Math.min(500,parseInt(val,10)||0));
  await api("/api/bots/"+encodeURIComponent(state.bot.id)+"/limits",{max_daily_runs:n});
  notice(n>0?`Daily run cap set to ${n}/day for ${state.bot.name}.`:`Daily run cap set to Unlimited for ${state.bot.name}.`);
  await sync();
}

if($("#new-import-bp-btn")&&$("#new-import-bp-file")){
  $("#new-import-bp-btn").onclick=()=>$("#new-import-bp-file").click();
  $("#new-import-bp-file").onchange=e=>{
    const f=e.target.files?.[0];
    e.target.value="";
    if(!f)return;
    action(async()=>{
      const txt=await f.text();
      const bp=JSON.parse(txt);
      const r=await api("/api/bots/import",bp);
      $("#create").close();
      notice(`Imported ${r.name} (${r.threads_imported||0} threads).`);
      await refresh();
      await select({id:r.id,name:r.name,kind:"project"});
    });
  };
}

let _deepSearchTimer=null, _deepSearchSeq=0;
async function runDeepSearch(q){
  const box=$("#deep-search-results");
  if(!box)return;
  const trimmed=(q||"").trim();
  if(trimmed.length<2){box.hidden=true;box.replaceChildren();return;}
  const seq=++_deepSearchSeq;
  try{
    const res=await api("/api/search?q="+encodeURIComponent(trimmed));
    if(seq!==_deepSearchSeq)return;
    const items=res?.results||[];
    if(!items.length){box.hidden=true;box.replaceChildren();return;}
    box.hidden=false;
    box.replaceChildren(el("div","roster-group-head",`🔎 Threads & Replies (${items.length})`));
    for(const it of items){
      const btn=el("button","ds-item");
      btn.type="button";
      const top=el("div","ds-top");
      top.append(el("strong","",it.bot_name+" · "+it.thread_title),el("span","ds-tag",it.kind==="thread"?"Thread":"Reply"));
      btn.append(top,el("small","ds-snip",it.snippet||""));
      btn.onclick=async()=>{
        const target=allBots().find(b=>b.id===it.bot_id)||{id:it.bot_id,name:it.bot_name,kind:"project"};
        await select(target,it.thread_id||"");
      };
      box.append(btn);
    }
  }catch{
    if(seq===_deepSearchSeq){box.hidden=true;}
  }
}
if($("#bot-search"))$("#bot-search").oninput=e=>{
  botFilter=e.target.value||"";
  renderHome();
  clearTimeout(_deepSearchTimer);
  _deepSearchTimer=setTimeout(()=>runDeepSearch(botFilter),220);
};
$("#new").onclick=()=>$("#create").showModal();
document.querySelectorAll("#new-blueprint-grid .bp-chip").forEach(btn=>{
  btn.onclick=()=>{
    document.querySelectorAll("#new-blueprint-grid .bp-chip").forEach(x=>{x.classList.remove("is-active");x.setAttribute("aria-checked","false");});
    btn.classList.add("is-active");btn.setAttribute("aria-checked","true");
    if($("#new-blueprint"))$("#new-blueprint").value=btn.dataset.bp||"blank";
  };
});
$("#new-form").onsubmit=e=>{e.preventDefault();action(async()=>{
  const name=$("#name").value.trim(),role=($("#new-role")?.value||"").trim(),color=$("#new-color")?.value||"iris",blueprint=($("#new-blueprint")?.value||"blank");
  const r=await api("/api/bots",{name,role,color,blueprint});
  $("#create").close();$("#name").value="";if($("#new-role"))$("#new-role").value="";
  if(blueprint!=="blank")notice(`Created ${name} with 3 starter role threads.`);
  await select({id:r.id,name,role,color,kind:"project"});
});};
$("#pair").onsubmit=e=>{e.preventDefault();action(async()=>{await api("/api/pair",{key:$("#code").value.trim(),label:$("#device").value});$("#code").value="";$("#open-app").removeAttribute("href");$("#open-app").hidden=true;await refresh();});};
function renderNotifPrefs(){
  const cfg=notifConfig();
  const en=$("#nf-enabled"), fc=$("#nf-failed-crons"), ap=$("#nf-approvals"), br=$("#nf-bot-replies");
  const ci=$("#nf-cron-interval"), rc=$("#nf-reply-cooldown"), sj=$("#nf-social-jitter"), mc=$("#nf-max-concurrent"), qs=$("#nf-quiet-start"), qe=$("#nf-quiet-end");
  const sum=$("#prefs-notif-summary"), permBtn=$("#nf-perm-btn");
  if(!en)return;
  en.checked=cfg.enabled;
  if(fc)fc.checked=cfg.failed_crons;
  if(ap)ap.checked=cfg.approvals;
  if(br)br.checked=cfg.bot_replies;
  if(ci)ci.value=String(cfg.failed_cron_interval_min);
  if(rc)rc.value=String(cfg.reply_cooldown_min);
  if(sj)sj.value=String(cfg.social_cron_jitter_min);
  if(mc)mc.value=String(cfg.max_concurrent_bots??4);
  if(qs)qs.value=cfg.quiet_start;
  if(qe)qe.value=cfg.quiet_end;
  if(sum){
    if(!cfg.enabled)sum.textContent="Muted";
    else{
      const lbl=ci&&ci.selectedOptions[0]?ci.selectedOptions[0].textContent:`${cfg.failed_cron_interval_min}m`;
      sum.textContent=`Crons: ${lbl}`;
    }
  }
  if(permBtn){
    if(!window.Notification){permBtn.hidden=true;}
    else if(Notification.permission==="granted"){permBtn.textContent="Browser alerts active ✓";permBtn.disabled=true;}
    else{permBtn.textContent="Enable browser alerts";permBtn.disabled=false;}
  }
}
async function saveNotifPrefs(){
  const st=$("#prefs-notif-status");
  const payload={
    notifications:{
      enabled: !!$("#nf-enabled")?.checked,
      failed_crons: !!$("#nf-failed-crons")?.checked,
      approvals: !!$("#nf-approvals")?.checked,
      bot_replies: !!$("#nf-bot-replies")?.checked,
      failed_cron_interval_min: Number($("#nf-cron-interval")?.value ?? 15),
      reply_cooldown_min: Number($("#nf-reply-cooldown")?.value ?? 0),
      social_cron_jitter_min: Number($("#nf-social-jitter")?.value ?? 15),
      max_concurrent_bots: Number($("#nf-max-concurrent")?.value ?? 4),
      quiet_start: String($("#nf-quiet-start")?.value || ""),
      quiet_end: String($("#nf-quiet-end")?.value || ""),
    }
  };
  try{
    const updated=await api("/api/studio/settings",payload);
    if(updated)state.appSettings=updated;
    renderNotifPrefs();
    if(st){st.textContent="Saved";setTimeout(()=>{if(st.textContent==="Saved")st.textContent="";},1800);}
  }catch(e){
    if(st)st.textContent=e.message||"Could not save";
  }
}
for(const id of ["#nf-enabled","#nf-failed-crons","#nf-approvals","#nf-bot-replies","#nf-cron-interval","#nf-reply-cooldown","#nf-social-jitter","#nf-max-concurrent","#nf-quiet-start","#nf-quiet-end"]){
  if($(id))$(id).onchange=()=>saveNotifPrefs();
}
let spData={growth:"",learned:"",playbook:""}, spWhich="growth";
function selectSpTab(which){
  if($("#sp-editor")&&spData[spWhich]!==undefined)spData[spWhich]=$("#sp-editor").value;
  spWhich=which;
  for(const k of ["growth","learned","playbook"]){
    $("#sp-tab-"+k)?.classList.toggle("is-selected",k===which);
  }
  if($("#sp-editor"))$("#sp-editor").value=spData[which]||"";
}
async function openSocialPlaybooksDialog(initialTab="growth"){
  const dlg=$("#social-playbooks-dialog"), ed=$("#sp-editor"), st=$("#sp-status");
  if(!dlg||!ed)return;
  if(st)st.textContent="Loading…";
  try{
    spData=await api("/api/social/playbooks");
    spWhich=initialTab;
    for(const k of ["growth","learned","playbook"])$("#sp-tab-"+k)?.classList.toggle("is-selected",k===initialTab);
    ed.value=spData[initialTab]||"";
    if(st)st.textContent="";
  }catch(e){
    if(st)st.textContent=e.message||"Could not load";
  }
  if(!dlg.open)dlg.showModal();
}
if($("#prefs-social-playbooks"))$("#prefs-social-playbooks").onclick=()=>openSocialPlaybooksDialog("growth");
if($("#inbox-growth-btn"))$("#inbox-growth-btn").onclick=()=>openSocialPlaybooksDialog("growth");
if($("#sp-tab-growth"))$("#sp-tab-growth").onclick=()=>selectSpTab("growth");
if($("#sp-tab-learned"))$("#sp-tab-learned").onclick=()=>selectSpTab("learned");
if($("#sp-tab-playbook"))$("#sp-tab-playbook").onclick=()=>selectSpTab("playbook");
if($("#sp-save"))$("#sp-save").onclick=async()=>{
  const st=$("#sp-status"), ed=$("#sp-editor");
  if(!ed)return;
  spData[spWhich]=ed.value;
  if(st)st.textContent="Saving…";
  try{
    await api("/api/social/playbooks",{which:spWhich,content:ed.value});
    if(st){st.textContent="Saved ✓";setTimeout(()=>{if(st.textContent==="Saved ✓")st.textContent="";},1800);}
  }catch(e){
    if(st)st.textContent=e.message||"Save failed";
  }
};
if($("#nf-perm-btn"))$("#nf-perm-btn").onclick=async()=>{
  if(!window.Notification)return;
  try{await Notification.requestPermission();}catch{}
  renderNotifPrefs();
};
$("#settings").onclick=()=>{$("#server").textContent=location.origin;renderTransportCard();renderNotifPrefs();if($("#pair-link-box"))$("#pair-link-box").hidden=true;if($("#handoff-app"))$("#handoff-app").hidden=embedded||!/Android/i.test(navigator.userAgent||"");$("#prefs").showModal();};
if($("#handoff-app"))$("#handoff-app").onclick=()=>action(async()=>{const r=await api("/api/pair-handoff",{});$("#prefs").close();location.href=r.intent;});
if($("#pair-another"))$("#pair-another").onclick=()=>action(async()=>{
  const r=await api("/api/pair-handoff",{});
  const magic=r.origin+"/hermes-mesh/app#pair="+r.code;
  $("#pair-link-input").value=magic;$("#pair-link-box").hidden=false;
});
if($("#copy-pair-link"))$("#copy-pair-link").onclick=()=>action(async()=>{
  const val=$("#pair-link-input").value;
  if(navigator.clipboard?.writeText)await navigator.clipboard.writeText(val);
  notice("Copied 1-tap pairing link (expires in 10 min).");
});
if($("#welcome-new"))$("#welcome-new").onclick=()=>$("#create").showModal();
if($("#welcome-decisions"))$("#welcome-decisions").onclick=()=>setRailTab("decisions");
if($("#welcome-studio"))$("#welcome-studio").onclick=()=>setRailTab("studio");
for(const tabBtn of document.querySelectorAll("#rail-tabs [role='tab']"))tabBtn.onclick=()=>setRailTab(tabBtn.dataset.tab);
if($("#pwa-dismiss"))$("#pwa-dismiss").onclick=()=>{localStorage.setItem("hermes-mesh.pwa-dismissed","1");$("#pwa-strip").hidden=true;};
$("#change-host").hidden=!embedded;$("#check").onclick=()=>action(async()=>{await api("/api/check",{});await refresh();});
$("#logout").onclick=()=>action(async()=>{await api("/api/logout",{});$("#prefs").close();gate();});
$("#back").onclick=()=>action(async()=>{goHome();await refresh();});$("#board").onclick=()=>{board();$("#kanban").showModal();};
let pendingModelSave=null;
$("#model").onchange=e=>{const val=e.target.value;if(state.bot){state.bot.model=val;const cur=state.bots.find(b=>b.id===state.bot.id);if(cur)cur.model=val;}const p=action(async()=>{await api(url("model"),{model:val});await refresh();});pendingModelSave=p;p.finally(()=>{if(pendingModelSave===p)pendingModelSave=null;});};
$("#message").oninput=e=>{
  resize();
  if(!state.bot)return;
  sessionStorage.setItem("draft."+state.bot.id,e.target.value);
  if(!e.target.value.trim()){anchorDismissed=false;setAnchor(null);}
};
$("#message").addEventListener("keydown",e=>{
  if(e.key==="Enter"&&!e.shiftKey&&!e.ctrlKey&&!e.metaKey&&!e.altKey&&!e.isComposing){
    const isTouch=window.matchMedia&&window.matchMedia("(pointer: coarse)").matches&&window.innerWidth<900;
    if(isTouch)return;
    e.preventDefault();
    if($("#message").value.trim()||pendingAttachments.length)$("#compose")?.requestSubmit?.();
  }
});
function setPlanMode(on){
  planMode=!!on;
  const btn=$("#plan-mode");
  if(btn){
    btn.setAttribute("aria-pressed",String(planMode));
    const lbl=btn.querySelector(".tool-label")||btn;
    lbl.textContent=planMode?"Plan loop · On":"Plan loop · Off";
  }
  if($("#plan-badge"))$("#plan-badge").hidden=!planMode;
  $("#message").placeholder=planMode?"Describe a task to plan, run, and auto-review…":"Message "+(state.bot?.name||"project")+"…";
}
$("#plan-mode").onclick=()=>{setPlanMode(!planMode);$("#chat-tools-dialog")?.close();};
if($("#kanban-start-plan"))$("#kanban-start-plan").onclick=()=>{setPlanMode(true);$("#kanban").close();$("#message").focus();notice("Plan loop enabled — describe your task below.");};
if($("#chat-more"))$("#chat-more").onclick=()=>$("#chat-tools-dialog").showModal();
if($("#open-browser"))$("#open-browser").addEventListener("click",()=>$("#chat-tools-dialog")?.close());
if($("#home-decisions-pill"))$("#home-decisions-pill").onclick=()=>setRailTab("decisions");
if($("#brief-open"))$("#brief-open").onclick=()=>{
  const b=state.digest?.briefing;if(!b)return;
  $("#brief-modal-date").textContent=b.date_label||"";
  $("#brief-modal-title").textContent=b.name||"Daily briefing";
  const body=$("#brief-modal-body");body.replaceChildren();
  renderReply(body,b.body||"",{id:"home"}, "brief", null);
  $("#brief-dialog").showModal();
};
if($("#prefs-routines"))$("#prefs-routines").onclick=()=>{$("#prefs").close();action(openRoutinesDialog);};
if($("#prefs-doctor"))$("#prefs-doctor").onclick=()=>action(async()=>{
  const out=$("#runtime-check");
  if(out){out.hidden=false;out.textContent="Running Setup Doctor…";}
  const res=await api("/api/mesh18/doctor");
  if(out){
    out.replaceChildren();
    const wrap=el("div","doctor-list");
    wrap.style.cssText="display:flex;flex-direction:column;gap:6px;margin:8px 0;font-size:13px;";
    for(const c of (res.checks||[])){
      const icon=c.status==="ok"?"✅":c.status==="warn"?"⚠️":"❌";
      const row=el("div","");
      row.style.cssText="display:flex;gap:6px;align-items:flex-start;";
      row.append(el("span","",icon),el("strong","",c.label+":"),el("span","",c.detail||""));
      wrap.append(row);
    }
    out.append(wrap);
    out.hidden=false;
  }
});
if($("#open-routines-inline"))$("#open-routines-inline").onclick=e=>{e.preventDefault();e.stopPropagation();action(openRoutinesDialog);};
if($("#routines-sync"))$("#routines-sync").onclick=()=>action(async()=>{
  const inv=await api("/api/routines",{action:"sync"});
  renderRoutinesDialog(inv);digestSig="";loadDigest();
  notice(inv.delivered?("Synced "+inv.delivered+" new routine update"+(inv.delivered===1?"":"s")+"."):"All linked routines are up to date.");
});
if($("#toggle-all-bots"))$("#toggle-all-bots").onclick=()=>{showAllBots=!showAllBots;rosterView="";renderHome();};
function openDecisionCreate(defaultBotId=""){
  const sel=$("#dec-bot");
  if(sel){
    sel.replaceChildren(...state.bots.map(b=>new Option(b.name,b.id)));
    if(defaultBotId)sel.value=defaultBotId;
  }
  $("#dec-title").value="";$("#dec-detail").value="";$("#dec-options").value="";$("#dec-priority").value="normal";
  $("#decision-create").showModal();
}
if($("#new-decision-btn"))$("#new-decision-btn").onclick=()=>openDecisionCreate(state.bot?.id||"");
if($("#desk-new-decision"))$("#desk-new-decision").onclick=()=>openDecisionCreate("");
if($("#chat-new-decision"))$("#chat-new-decision").onclick=()=>{$("#chat-tools-dialog")?.close();openDecisionCreate(state.bot?.id||"");};
if($("#decision-form"))$("#decision-form").onsubmit=e=>{e.preventDefault();action(async()=>{
  const opts=$("#dec-options").value.split(",").map(s=>s.trim()).filter(Boolean);
  await api("/api/decisions",{action:"create",bot_id:$("#dec-bot").value,title:$("#dec-title").value.trim(),detail:$("#dec-detail").value.trim(),priority:$("#dec-priority").value,options:opts});
  $("#decision-create").close();decisionsSig="";lastView="";await loadDecisions();await refresh();
  notice("Decision created.");
});};
if($("#chat-star-btn"))$("#chat-star-btn").onclick=()=>action(async()=>{
  if(!state.bot)return;
  const cur=state.bots.find(b=>b.id===state.bot.id);
  await api("/api/bots/"+encodeURIComponent(state.bot.id)+"/star",{starred:!cur?.starred});
  $("#chat-tools-dialog")?.close();rosterView="";lastView="";await refresh();
});
const EDIT_MODES=[
  {id:"default",icon:"shield",title:"Ask before edits",desc:"Confirm file edits and tool actions before Hermes runs them."},
  {id:"accept_edits",icon:"edit",title:"Accept file edits",desc:"Auto-approve workspace file edits; still ask before shell or network actions."},
  {id:"dont_ask",icon:"bolt",title:"Auto-approve tools",desc:"Run tools without prompting (best for isolated sandboxes)."},
];
function openEditModePicker(){
  if(!state.bot)return;
  const cur=state.bots.find(b=>b.id===state.bot.id)?.edit_mode||"default";
  const box=$("#edit-mode-list");if(!box)return;
  box.replaceChildren();
  for(const m of EDIT_MODES){
    const row=el("button","mode-option");row.type="button";
    row.setAttribute("role","radio");row.setAttribute("aria-checked",String(cur===m.id));
    const ico=el("span","mode-ico");ico.setAttribute("aria-hidden","true");ico.append(svgIcon(m.icon,"sm"));
    const copy=el("span","mode-copy");
    copy.append(el("strong","",m.title),el("small","",m.desc));
    row.append(ico,copy);
    if(cur===m.id)row.append(el("span","mode-check","✓"));
    row.onclick=()=>action(async()=>{
      await api(url("edit-mode"),{mode:m.id});
      updateEditModeButton(m.id);
      $("#edit-mode-dialog").close();
      await refresh();
    });
    box.append(row);
  }
  $("#edit-mode-dialog").showModal();
}
if($("#edit-mode-btn"))$("#edit-mode-btn").onclick=openEditModePicker;
function renderAttachPreview(){
  const tray=$("#attach-preview");if(!tray)return;
  tray.replaceChildren();
  if(!pendingAttachments.length){tray.hidden=true;return;}
  tray.hidden=false;
  pendingAttachments.forEach((att,idx)=>{
    const item=el("div","att-thumb");
    if(att.previewUrl){
      const img=document.createElement("img");img.src=att.previewUrl;img.alt=att.name||"image";
      item.append(img);
    }else{
      const chip=el("span","att-thumb-file","📎 "+(att.name||"file"));
      item.append(chip);
    }
    const rm=el("button","att-thumb-rm","×");rm.type="button";rm.setAttribute("aria-label","Remove "+(att.name||"attachment"));
    rm.onclick=()=>{
      if(att.previewUrl&&att.previewUrl.startsWith("blob:"))try{URL.revokeObjectURL(att.previewUrl);}catch{}
      pendingAttachments.splice(idx,1);
      renderAttachPreview();
    };
    item.append(rm);
    tray.append(item);
  });
}
if($("#attach-btn"))$("#attach-btn").onclick=()=>$("#attach-input")?.click();
if($("#attach-input"))$("#attach-input").onchange=ev=>action(async()=>{
  const files=Array.from(ev.target.files||[]);ev.target.value="";if(!files.length||!state.bot)return;
  for(const file of files){
    const fd=new FormData();fd.append("file",file);
    const resp=await fetch(url("upload"),{method:"POST",body:fd,cache:"no-store"});
    if(!resp.ok)throw Error((await resp.text()).slice(0,300));
    const uploaded=await resp.json();
    const isImg=(file.type||"").startsWith("image/")||/\.(png|jpe?g|webp|gif|bmp|avif)$/i.test(file.name||"");
    uploaded.previewUrl=isImg?url("files?name="+encodeURIComponent(uploaded.rel)+"&preview=1"):"";
    pendingAttachments.push(uploaded);
  }
  renderAttachPreview();
});

/* 3-Tier Voice (Android APK native bridge -> Server warm faster-whisper -> Browser SpeechRecognition) + Full-Tool Talk Call */
const nativeVoice={port:null,speak:false,listen:false,serial:0,current:null};
function nativeCommand(act,text="",forCall=false){
  if(!nativeVoice.port)return;
  const id=String(++nativeVoice.serial);
  nativeVoice.current={id,action:act,call:forCall};
  nativeVoice.port.postMessage(JSON.stringify({id,action:act,text}));
}
if(embedded)window.addEventListener("message",e=>{
  if(e.data!=="hermesmesh-voice"||!e.isTrusted||!e.ports?.[0]||e.source)return;
  nativeVoice.port?.close();
  const port=e.ports[0];nativeVoice.port=port;
  port.onmessage=msg=>{
    const res=JSON.parse(msg.data);
    if(res.type==="ready"){nativeVoice.speak=!!res.speak;nativeVoice.listen=!!res.listen;refreshVoiceAvailability();return;}
    const cur=nativeVoice.current;if(cur?.id!==res.id)return;
    nativeVoice.current=null;
    $("#voice-btn")?.classList.remove("listening");
    hideVoicePill();
    if(res.type==="words"){
      const heard=(res.text||"").trim();
      if(cur.call&&callActive){if(heard)sendCallUtterance(heard);else startCallListen();}
      else if(heard)appendDraftText(heard);
    }else if(res.type==="done"){
      if(cur.call&&callActive)startCallListen();
    }else{
      if(cur.call&&callActive)endVoiceCall();
      if(res.text)notice(res.text);
    }
  };
});
function appendDraftText(text){
  const box=$("#message");if(!box||!text)return;
  box.value=(box.value?box.value.trimEnd()+" ":"")+text;
  box.dispatchEvent(new Event("input"));resize();box.focus();
}
function inferPlanStep(stepLines,execBody,actList,phase,turnState){
  const total=stepLines.length;
  if(!total)return 0;
  if(turnState==="done")return total;
  // 1. Prefer explicit [STEP N] markers emitted by the execution agent
  let explicit=0;
  for(const m of String(execBody||"").matchAll(/\[STEP\s+(\d+)\]/gi)){
    const n=parseInt(m[1],10);
    if(n>=1&&n<=total&&n>explicit)explicit=n;
  }
  if(explicit)return explicit;
  // 2. Review/verify phase maps to the final step
  const ph=String(phase||"").toLowerCase();
  if(ph.includes("review")||ph.includes("verif"))return total;
  if(!ph.includes("exec")&&!actList.length)return 0;
  // 3. Infer from recent tool activity matching filenames/keywords in each step
  const recent=actList.slice(-10).map(a=>String(a.title||"").toLowerCase()).join(" ");
  let bestStep=0, bestScore=0;
  stepLines.forEach((line,idx)=>{
    const low=line.toLowerCase();
    const tokens=(low.match(/[a-z0-9_.-]{4,}/g)||[]).filter(w=>!["check","update","implement","files","tests","verify","clean","across","current","within","before","after","without"].includes(w));
    let score=0;
    for(const tok of new Set(tokens)){
      if(recent.includes(tok))score+=(tok.includes(".")||tok.includes("_")?3:1);
    }
    if(score>0&&score>=bestScore){bestScore=score;bestStep=idx+1;}
  });
  return bestStep||1;
}
function stripToolMarkup(text,outcomes){
  let out=String(text||"")
    .replace(/<tool_(?:call|response)>[\s\S]*?(?:<\/tool_(?:call|response)>|$)/gi,"")
    .replace(/\n*```(?:json|mesh-result)?\s*\{\s*"(?:reported_outcomes|outcomes|summary)"[\s\S]*?(?:```|$)\n*/gi,"\n\n")
    .replace(/\n*\{\s*"(?:summary|reported_outcomes|outcomes)"\s*:[\s\S]*?"(?:outcomes|reported_outcomes)"\s*:\s*\[[\s\S]*?\]\s*\}\s*\n*/gi,"\n\n")
    .replace(/\n{3,}/g,"\n\n")
    .trim();
  // Strip redundant trailing outcome summary/detail paragraphs that are already shown in the collapsible "Reported outcomes" disclosure
  if(Array.isArray(outcomes)&&outcomes.length&&out){
    const dupSet=new Set();
    for(const o of outcomes){
      for(const k of ["summary","detail","blocker","title"]){
        const v=String(o?.[k]||"").replace(/\s+/g," ").trim();
        if(v.length>=18)dupSet.add(v);
      }
    }
    if(dupSet.size){
      const paras=out.split(/\n{2,}/);
      while(paras.length>1){
        const tail=paras[paras.length-1].replace(/\s+/g," ").trim();
        if(dupSet.has(tail))paras.pop();
        else break;
      }
      out=paras.join("\n\n").trim();
    }
  }
  return out;
}
function plainForSpeech(text){
  text=stripToolMarkup(text);
  return String(text||"")
    .replace(/```[\s\S]*?```/g," ")
    .replace(/\[([^\]]+)\]\([^)]+\)/g,"$1")
    .replace(/https?:\/\/\S+/g,"")
    .replace(/[*_`#>|~]+/g," ")
    .replace(/\s+/g," ")
    .trim()
    .slice(0,1200);
}
function refreshVoiceAvailability(){
  const hasNative=nativeVoice.listen;
  const hasLocal=!!(state.voiceLocal&&navigator.mediaDevices?.getUserMedia&&window.MediaRecorder);
  const hasBrowser=!!(window.SpeechRecognition||window.webkitSpeechRecognition);
  const hasAnyMic=hasNative||hasLocal||hasBrowser;
  const hasSpeak=state.ttsLocal||nativeVoice.speak||"speechSynthesis" in window;
  if($("#voice-btn"))$("#voice-btn").hidden=!hasAnyMic;
  if($("#voice-call"))$("#voice-call").hidden=!(hasAnyMic&&hasSpeak);
}
let voicePillStart=0, voicePillInterval=null;
function setWaveMode(waveEl,mode){
  if(!waveEl)return;
  waveEl.classList.toggle("live",mode==="live");
  waveEl.classList.toggle("auto",mode==="auto");
}
function setWaveLevels(waveEl,levels){
  if(!waveEl)return;
  for(let i=0;i<5;i++)waveEl.style.setProperty("--v"+i,String(Math.max(0.22,Math.min(1,levels[i]||0.25))));
}
function showVoicePill(mode="listening",label="Listening…"){
  const pill=$("#voice-pill"), wave=$("#dictate-wave"), lbl=$("#voice-pill-label"), tm=$("#voice-pill-timer"), done=$("#voice-done"), cancel=$("#voice-cancel");
  if(!pill)return;
  pill.hidden=false;
  pill.classList.toggle("transcribing",mode==="transcribing");
  if(lbl)lbl.textContent=label;
  if(done)done.hidden=mode==="transcribing";
  if(cancel)cancel.hidden=mode==="transcribing";
  if(mode==="listening"){
    voicePillStart=Date.now();
    if(tm)tm.textContent="0:00";
    clearInterval(voicePillInterval);
    voicePillInterval=setInterval(()=>{
      const s=Math.floor((Date.now()-voicePillStart)/1000);
      if(tm)tm.textContent=Math.floor(s/60)+":"+String(s%60).padStart(2,"0");
    },500);
    setWaveMode(wave,"auto");
  }else{
    clearInterval(voicePillInterval);voicePillInterval=null;
    setWaveMode(wave,"auto");
  }
}
function hideVoicePill(){
  clearInterval(voicePillInterval);voicePillInterval=null;
  const pill=$("#voice-pill"), wave=$("#dictate-wave");
  if(pill){pill.hidden=true;pill.classList.remove("transcribing");}
  setWaveMode(wave,"idle");
}
function stopDictation(discard=false){
  if(mediaRec){
    mediaRec.discard=discard;
    clearTimeout(mediaRec.timer);
    if(mediaRec.vadRaf)cancelAnimationFrame(mediaRec.vadRaf);
    try{mediaRec.audioCtx?.close();}catch{}
    try{if(mediaRec.recorder.state==="recording")mediaRec.recorder.stop();}catch{}
    mediaRec.stream.getTracks().forEach(t=>t.stop());
    if(discard)mediaRec=null;
  }
  if(voiceRec){try{voiceRec.onend=null;voiceRec.abort();}catch{}voiceRec=null;}
  if(discard&&nativeVoice.port&&nativeVoice.current?.action==="listen")nativeCommand("cancel","",false);
  $("#voice-btn")?.classList.remove("listening");
  if(discard)hideVoicePill();
}
async function startLocalWhisperRecording(forCall=false){
  stopDictation(true);
  const gen=generation;
  let stream;
  try{stream=await navigator.mediaDevices.getUserMedia({audio:true});}
  catch{
    if(forCall)endVoiceCall();
    notice("Microphone access was denied.");return;
  }
  if(gen!==generation||(forCall&&!callActive)){stream.getTracks().forEach(t=>t.stop());return;}
  const recorder=new MediaRecorder(stream), chunks=[];
  const rec={stream,recorder,discard:false,forCall,timer:null,vadRaf:0,audioCtx:null};
  mediaRec=rec;
  recorder.ondataavailable=e=>{if(e.data?.size)chunks.push(e.data);};
  recorder.onerror=()=>{stopDictation(true);if(forCall)endVoiceCall();notice("Microphone recording failed.");};
  recorder.onstop=async()=>{
    clearTimeout(rec.timer);
    if(rec.vadRaf)cancelAnimationFrame(rec.vadRaf);
    try{rec.audioCtx?.close();}catch{}
    stream.getTracks().forEach(t=>t.stop());
    if(mediaRec===rec)mediaRec=null;
    $("#voice-btn")?.classList.remove("listening");
    if(rec.discard||gen!==generation||(forCall&&!callActive)){hideVoicePill();return;}
    if(!chunks.length){hideVoicePill();if(forCall&&callActive)startCallListen();return;}
    if(forCall)setCallUI("working","Transcribing…","Processing speech on your Hermes host");
    else showVoicePill("transcribing","Transcribing…");
    try{
      const resp=await fetch("/api/voice",{method:"POST",body:new Blob(chunks,{type:recorder.mimeType||"audio/webm"}),cache:"no-store"});
      if(!resp.ok)throw Error((await resp.text()).slice(0,260));
      const res=await resp.json();
      if(gen!==generation)return;
      hideVoicePill();
      const text=(res.text||"").trim();
      if(forCall){
        if(!callActive)return;
        if(text)sendCallUtterance(text);
        else{setCallUI("listening","Didn't catch that","Listening again — speak naturally");startCallListen();}
      }else{
        if(text){appendDraftText(text);notice("");}
        else notice("No speech detected.");
      }
    }catch(err){
      hideVoicePill();
      if(forCall&&callActive)endVoiceCall();
      notice(err.message||"Transcription failed.");
    }
  };
  recorder.start();
  rec.timer=setTimeout(()=>{if(recorder.state==="recording")recorder.stop();},55000);
  $("#voice-btn")?.classList.add("listening");
  if(forCall)setCallUI("listening","Listening…","Pause when done, or tap Send now");
  else showVoicePill("listening","Listening…");
  // Live Web Audio waveform for both dictation & call (+ silence VAD for hands-free call)
  try{
    const Ctx=window.AudioContext||window.webkitAudioContext;
    if(Ctx){
      const ctx=new Ctx(), src=ctx.createMediaStreamSource(stream), analyser=ctx.createAnalyser();
      analyser.fftSize=256;analyser.smoothingTimeConstant=0.72;src.connect(analyser);rec.audioCtx=ctx;
      const timeBuf=new Uint8Array(analyser.fftSize), freqBuf=new Uint8Array(analyser.frequencyBinCount);
      const waveEl=forCall?$("#call-wave"):$("#dictate-wave");
      setWaveMode(waveEl,"live");
      let heardSpeech=false, silenceStart=0;
      const startedAt=performance.now();
      const bins=[2,5,9,15,24];
      const tick=()=>{
        if(mediaRec!==rec||recorder.state!=="recording")return;
        analyser.getByteFrequencyData(freqBuf);
        setWaveLevels(waveEl,bins.map(b=>0.22+Math.min(0.78,(freqBuf[b]||0)/155)));
        if(forCall){
          analyser.getByteTimeDomainData(timeBuf);
          let peak=0;
          for(let i=0;i<timeBuf.length;i++){const v=Math.abs(timeBuf[i]-128)/128;if(v>peak)peak=v;}
          const now=performance.now();
          if(peak>0.045){heardSpeech=true;silenceStart=0;}
          else if(heardSpeech){
            if(!silenceStart)silenceStart=now;
            else if(now-silenceStart>1450&&now-startedAt>900){recorder.stop();return;}
          }
        }
        rec.vadRaf=requestAnimationFrame(tick);
      };
      rec.vadRaf=requestAnimationFrame(tick);
    }
  }catch{}
}
function startBrowserSpeech(forCall=false){
  const SR=window.SpeechRecognition||window.webkitSpeechRecognition;
  if(!SR){if(forCall)endVoiceCall();notice("Voice input unavailable in this browser.");return;}
  stopDictation(true);
  const rec=new SR();voiceRec=rec;rec.lang=navigator.language||"en-US";rec.interimResults=false;
  $("#voice-btn")?.classList.add("listening");
  if(forCall)setCallUI("listening","Listening…","Speak naturally");
  else showVoicePill("listening","Listening…");
  rec.onresult=e=>{
    const text=Array.from(e.results).map(r=>r[0]?.transcript||"").join(" ").trim();
    hideVoicePill();
    if(forCall&&callActive){if(text)sendCallUtterance(text);else startCallListen();}
    else if(text)appendDraftText(text);
  };
  rec.onerror=e=>{
    voiceRec=null;$("#voice-btn")?.classList.remove("listening");hideVoicePill();
    if(forCall&&callActive)endVoiceCall();
    notice("Voice input: "+(e.error||"unavailable"));
  };
  rec.onend=()=>{voiceRec=null;$("#voice-btn")?.classList.remove("listening");hideVoicePill();};
  try{rec.start();}catch{voiceRec=null;$("#voice-btn")?.classList.remove("listening");hideVoicePill();if(forCall)endVoiceCall();}
}
function toggleDictation(){
  if(callActive){endVoiceCall();return;}
  if(mediaRec&&mediaRec.recorder.state==="recording"){mediaRec.recorder.stop();return;}
  if(voiceRec){voiceRec.stop();return;}
  if(nativeVoice.listen){
    if(nativeVoice.current?.action==="listen"){nativeVoice.port.postMessage(JSON.stringify({action:"finish"}));}
    else{$("#voice-btn")?.classList.add("listening");showVoicePill("listening","Listening…");nativeCommand("listen","",false);}
    return;
  }
  if(state.voiceLocal&&navigator.mediaDevices?.getUserMedia&&window.MediaRecorder){
    startLocalWhisperRecording(false);return;
  }
  startBrowserSpeech(false);
}
if($("#voice-cancel"))$("#voice-cancel").onclick=()=>stopDictation(true);
if($("#voice-done"))$("#voice-done").onclick=()=>{
  if(mediaRec&&mediaRec.recorder.state==="recording")mediaRec.recorder.stop();
  else if(voiceRec)voiceRec.stop();
  else if(nativeVoice.listen&&nativeVoice.current?.action==="listen")nativeVoice.port.postMessage(JSON.stringify({action:"finish"}));
};
function setCallUI(stage,title,hint){
  callStage=stage;
  const bar=$("#call-bar");if(!bar)return;
  bar.hidden=!callActive;
  bar.className="call-bar "+stage;
  $("#call-state").textContent=title;
  $("#call-hint").textContent=hint;
  const wave=$("#call-wave");
  if(stage==="speaking"||stage==="working")setWaveMode(wave,"auto");
  else if(stage==="listening"&&!mediaRec?.audioCtx)setWaveMode(wave,"auto");
  const act=$("#call-action");
  if(act){
    if(stage==="listening"){act.textContent="Send now";act.hidden=false;}
    else if(stage==="speaking"){act.textContent="Interrupt";act.hidden=false;}
    else{act.hidden=true;}
  }
}
const SILENT_WAV="data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA";
let callAudio=null, callSpeakSeq=0, callAudioUrl="";
function unlockCallAudio(){
  try{
    if(!callAudio){callAudio=new Audio();callAudio.preload="auto";}
    callAudio.src=SILENT_WAV;
    const p=callAudio.play();
    if(p&&p.catch)p.catch(()=>{});
  }catch{}
}
function stopCallAudio(){
  callSpeakSeq++;
  if(callAudio){try{callAudio.pause();callAudio.currentTime=0;}catch{}}
  if(callAudioUrl){URL.revokeObjectURL(callAudioUrl);callAudioUrl="";}
  window.speechSynthesis?.cancel();
}
function splitSpeechChunks(text){
  const clean=plainForSpeech(text);
  if(!clean)return [];
  const raw=clean.match(/[^.!?]+[.!?]*\s*/g)||[clean];
  const chunks=[];
  let cur="";
  for(const part of raw){
    const s=part.trim();if(!s)continue;
    if(cur&&(cur.length+s.length+1)>240){chunks.push(cur);cur=s;}
    else cur=cur?cur+" "+s:s;
  }
  if(cur)chunks.push(cur);
  return chunks.slice(0,8);
}
async function fetchTTSBlob(text){
  const resp=await fetch("/api/tts",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({text}),cache:"no-store"});
  if(!resp.ok)throw Error("TTS unavailable");
  return resp.blob();
}
function playBlobOnCallAudio(blob,seq){
  return new Promise((resolve,reject)=>{
    if(seq!==callSpeakSeq||!callActive){resolve(false);return;}
    if(!callAudio)callAudio=new Audio();
    if(callAudioUrl){URL.revokeObjectURL(callAudioUrl);callAudioUrl="";}
    const u=URL.createObjectURL(blob);callAudioUrl=u;
    callAudio.onended=()=>{if(callAudioUrl===u){URL.revokeObjectURL(u);callAudioUrl="";}resolve(true);};
    callAudio.onerror=()=>{if(callAudioUrl===u){URL.revokeObjectURL(u);callAudioUrl="";}reject(Error("Audio playback failed"));};
    callAudio.src=u;
    const p=callAudio.play();
    if(p&&p.catch)p.catch(err=>{if(callAudioUrl===u){URL.revokeObjectURL(u);callAudioUrl="";}reject(err);});
  });
}
async function speakForCall(text){
  const chunks=splitSpeechChunks(text);
  if(!chunks.length){if(callActive)startCallListen();return;}
  const seq=++callSpeakSeq;
  setCallUI("speaking","Speaking…",chunks[0].slice(0,95));
  if(state.ttsLocal){
    try{
      let nextPromise=fetchTTSBlob(chunks[0]);
      for(let i=0;i<chunks.length;i++){
        if(seq!==callSpeakSeq||!callActive)return;
        const blob=await nextPromise;
        if(i+1<chunks.length)nextPromise=fetchTTSBlob(chunks[i+1]);
        if(seq!==callSpeakSeq||!callActive)return;
        setCallUI("speaking","Speaking…",chunks[i].slice(0,95));
        await playBlobOnCallAudio(blob,seq);
      }
      if(seq===callSpeakSeq&&callActive){
        setTimeout(()=>{if(seq===callSpeakSeq&&callActive&&callStage==="speaking")startCallListen();},260);
      }
      return;
    }catch{}
  }
  if(seq!==callSpeakSeq||!callActive)return;
  const full=chunks.join(" ");
  if(nativeVoice.speak){nativeCommand("speak",full,true);return;}
  if(!window.speechSynthesis){if(callActive)startCallListen();return;}
  window.speechSynthesis.cancel();
  const u=new SpeechSynthesisUtterance(full);
  u.onend=()=>{if(seq===callSpeakSeq&&callActive&&callStage==="speaking")setTimeout(()=>{if(callActive&&callStage==="speaking")startCallListen();},250);};
  u.onerror=()=>{if(seq===callSpeakSeq&&callActive&&callStage==="speaking")startCallListen();};
  window.speechSynthesis.speak(u);
}
function startCallListen(){
  if(!callActive||!state.bot)return;
  if(nativeVoice.listen){setCallUI("listening","Listening…","Tap Send now when finished");nativeCommand("listen","",true);return;}
  if(state.voiceLocal&&navigator.mediaDevices?.getUserMedia&&window.MediaRecorder){startLocalWhisperRecording(true);return;}
  startBrowserSpeech(true);
}
async function sendCallUtterance(text){
  if(!callActive||!state.bot||!device)return;
  const bot=state.bot, key=localKey("send",bot.id), turnId=crypto.randomUUID();
  callWaitingTurn=turnId;
  setCallUI("working","Hermes is working…","“"+text.slice(0,80)+"”");
  const current=state.bots.find(b=>b.id===bot.id);
  const payload={id:turnId,message:text,reply_to:"",revision:"",expected_model:current?.model||"",mode:"voice"};
  await locked(key,()=>{localStorage.setItem(key,JSON.stringify({payload,attempted:false}));});
  drawWaiting();
  try{
    await deliver(bot,"ready");
    await sync();
  }
  catch(err){if(err.status!==401)offline();endVoiceCall();}
}
const CALL_ACKS=[
  "One sec, let me check on that.",
  "Let me look into that.",
  "Give me a moment while I check.",
];
const callAckBlobs=new Map();
let callAckedTurn="", callAckIdx=0, callAckTimer=null;
function preloadCallAcks(){
  if(!state.ttsLocal)return;
  for(const phrase of CALL_ACKS){
    if(callAckBlobs.has(phrase))continue;
    fetchTTSBlob(phrase).then(blob=>{callAckBlobs.set(phrase,blob);}).catch(()=>{});
  }
}
async function speakAckForCall(phrase){
  if(!callActive||callStage!=="working")return;
  const seq=++callSpeakSeq;
  const cached=callAckBlobs.get(phrase);
  if(cached){
    try{await playBlobOnCallAudio(cached,seq);return;}catch{}
  }
  if(state.ttsLocal){
    try{
      const blob=await fetchTTSBlob(phrase);
      callAckBlobs.set(phrase,blob);
      if(seq===callSpeakSeq&&callActive&&callStage==="working")await playBlobOnCallAudio(blob,seq);
      return;
    }catch{}
  }
  if(seq!==callSpeakSeq||!callActive||callStage!=="working")return;
  if(nativeVoice.speak){nativeCommand("speak",phrase,false);return;}
  if("speechSynthesis" in window){
    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(new SpeechSynthesisUtterance(phrase));
  }
}
function triggerCallAck(turnId){
  if(!callActive||callStage!=="working"||!turnId||callAckedTurn===turnId)return;
  callAckedTurn=turnId;
  clearTimeout(callAckTimer);callAckTimer=null;
  const phrase=CALL_ACKS[callAckIdx++%CALL_ACKS.length];
  speakAckForCall(phrase);
}
function handleCallSync(data){
  if(!callActive)return;
  if(data.permissions?.length&&callStage!=="permission"){
    clearTimeout(callAckTimer);callAckTimer=null;
    setCallUI("working","Needs your approval","Tap Allow or Deny below to continue");
    callStage="permission";
    if(state.ttsLocal){fetchTTSBlob("One step needs your approval on screen.").then(b=>playBlobOnCallAudio(b,callSpeakSeq)).catch(()=>{});}
    else if("speechSynthesis" in window){window.speechSynthesis.cancel();window.speechSynthesis.speak(new SpeechSynthesisUtterance("One step needs your approval on screen."));}
    return;
  }
  if(!callWaitingTurn)return;
  const row=(data.turns||[]).find(t=>t.id===callWaitingTurn);
  if(!row)return;
  if(row.state==="working"){
    const steps=Object.values(row.activity||{});
    const lastStep=steps.length?steps[steps.length-1].title:"";
    setCallUI("working","Hermes is working…",lastStep||row.phase||"Running tools");
    if(steps.length)triggerCallAck(row.id);
    return;
  }
  if(callSpokeTurn===row.id)return;
  clearTimeout(callAckTimer);callAckTimer=null;
  callSpokeTurn=row.id;
  callWaitingTurn="";
  speakForCall(row.reply||row.phase||"Done.");
}
function startVoiceCall(){
  if(!state.bot)return;
  if(active){notice("Wait for the current reply to finish before starting a call.");return;}
  unlockCallAudio();
  clearTimeout(callAckTimer);callAckTimer=null;
  callActive=true;callWaitingTurn="";callSpokeTurn="";callAckedTurn="";
  $("#voice-call")?.classList.add("active");
  if(state.voiceLocal)fetch("/api/voice?warm=1",{cache:"no-store"}).catch(()=>{});
  if(state.ttsLocal){fetch("/api/tts?warm=1",{cache:"no-store"}).catch(()=>{});preloadCallAcks();}
  startCallListen();
}
function endVoiceCall(){
  clearTimeout(callAckTimer);callAckTimer=null;
  callActive=false;callWaitingTurn="";callSpokeTurn="";callAckedTurn="";callStage="idle";
  stopDictation(true);
  stopCallAudio();
  if(nativeVoice.port)nativeCommand("cancel","",false);
  $("#voice-call")?.classList.remove("active");
  if($("#call-bar"))$("#call-bar").hidden=true;
}
if($("#voice-btn"))$("#voice-btn").onclick=toggleDictation;
if($("#voice-call"))$("#voice-call").onclick=()=>{if(callActive)endVoiceCall();else startVoiceCall();};
if($("#call-end"))$("#call-end").onclick=endVoiceCall;
if($("#call-action"))$("#call-action").onclick=()=>{
  if(callStage==="listening"){
    if(mediaRec&&mediaRec.recorder.state==="recording")mediaRec.recorder.stop();
    else if(voiceRec)voiceRec.stop();
    else if(nativeVoice.listen&&nativeVoice.current?.action==="listen")nativeVoice.port.postMessage(JSON.stringify({action:"finish"}));
  }else if(callStage==="speaking"){
    stopCallAudio();
    if(nativeVoice.port)nativeCommand("cancel","",false);
    startCallListen();
  }
};
refreshVoiceAvailability();
$("#compose").onsubmit=e=>{e.preventDefault();action(async()=>{
  if(!state.bot||!device)return;
  const bot=state.bot,box=$("#message"),rawMsg=box.value.trim(),key=localKey("send",bot.id);
  const ref=anchor;
  const quotedMsg=(ref?.quote&&rawMsg&&!rawMsg.startsWith("> "))?("> "+ref.quote.replace(/\n+/g," ")+"\n\n"+rawMsg):rawMsg;
  const atts=pendingAttachments.slice();
  const attTags=atts.map(a=>"[Attached file: "+a.rel+"]").join("\n");
  const message=atts.length?(quotedMsg?quotedMsg+"\n\n"+attTags:attTags):quotedMsg;
  if(!message)return;
  if(pendingModelSave){try{await pendingModelSave;}catch{}}
  const current=state.bots.find(b=>b.id===bot.id);
  const expectedModel=$("#model")?$("#model").value:(current?.model||"");
  const payload={id:crypto.randomUUID(),message,reply_to:ref?.id||"",revision:ref?.revision||"",expected_model:expectedModel,thread_id:activeThreadId||"",...(planMode?{mode:"plan"}:{})};
  await locked(key,()=>{
    if(localStorage.getItem(key))throw Error("This project already has a message waiting to send.");
    localStorage.setItem(key,JSON.stringify({payload,attempted:false}));
    if(state.bot?.id===bot.id&&box.value.trim()===rawMsg){
      box.value="";pendingAttachments=[];renderAttachPreview();setAnchor(null);sessionStorage.removeItem("draft."+bot.id);resize();
    }
  });
  drawWaiting();
  try{await deliver(bot,connection);await sync();}catch(err){if(err.status!==401)offline();}
});};
$("#cancel-send").onclick=()=>action(async()=>{
  const bot=state.bot,key=localKey("send",bot.id);
  const localItem=outbox(bot);
  if(localItem){
    await locked(key,()=>{
      const item=outbox(bot);
      if(!item||item.attempted)return;
      const priorDraft=sessionStorage.getItem("draft."+bot.id)||"";
      const restored=[item.payload.message,priorDraft].filter(Boolean).join("\n\n");
      sessionStorage.setItem("draft."+bot.id,restored);
      if(state.bot?.id===bot.id){
        $("#message").value=restored;
        if(!priorDraft&&item.payload.reply_to)setAnchor({id:item.payload.reply_to,revision:item.payload.revision,label:"Saved task"});
      }
      localStorage.removeItem(key);
    });
    drawWaiting();
    return;
  }
  const first=(state.queue||[])[0];
  if(first){
    await api(url("queue/"+encodeURIComponent(first.id),bot),undefined,"DELETE");
    notice("Removed from queue.");
    await sync();
  }
});
const steerSendBtn=$("#steer-send");
if(steerSendBtn)steerSendBtn.onclick=()=>action(async()=>{
  const bot=state.bot;if(!bot||!device)return;
  const key=localKey("send",bot.id);
  if(outbox(bot)){
    let payload=null;
    await locked(key,()=>{
      const item=outbox(bot);
      if(!item||item.attempted)return;
      item.attempted=true;
      localStorage.setItem(key,JSON.stringify(item));
      payload=item.payload;
    });
    drawWaiting();
    if(!payload)return;
    try{
      await api(url("steer",bot),payload);
      localStorage.removeItem(key);
      drawWaiting();
      notice("Steered active run with your update.");
      await sync();
    }catch(e){
      await locked(key,()=>{
        const cur=outbox(bot);
        if(cur){cur.attempted=false;localStorage.setItem(key,JSON.stringify(cur));}
      });
      drawWaiting();
      throw e;
    }
    return;
  }
  const first=(state.queue||[])[0];
  if(first){
    await api(url("queue/"+encodeURIComponent(first.id)+"/steer",bot),{});
    notice("Steered active run with queued task.");
    await sync();
  }
});
window.addEventListener("storage",e=>{if(device&&state.bot&&e.key===localKey("send",state.bot.id))drawWaiting();});
$("#project-memory").onclick=()=>{
  $("#chat-tools-dialog")?.close();
  initialNote=memory;$("#note").value=memory;
  const checkpoint=$("#checkpoint");checkpoint.replaceChildren();
  if(cards.length)checkpoint.append(el("h3","","Recent task records"));
  for(const c of cards.slice(0,6)){
    const d=el("details");
    d.append(el("summary","",c.title||c.prompt),el("p","",c.result?.summary||c.reply||c.phase||c.state));
    if(c.result?.next_step)d.append(el("p","","Next · "+c.result.next_step));
    d.append(button("Use this result in chat",()=>{$("#memory-dialog").close();setAnchor(reference(c));$("#message").focus();}));
    checkpoint.append(d);
  }
  $("#memory-dialog").showModal();
};
$("#save-note").onclick=()=>action(async()=>{
  const value=$("#note").value.trim();
  const d=await api(url("memory"),{previous:initialNote,text:value});memory=initialNote=d.text;$("#memory-dialog").close();
});
for(const b of document.querySelectorAll(".dismiss"))b.onclick=()=>b.closest("dialog").close();
function deskBack(){
  const dialogs=[...document.querySelectorAll("dialog[open]")];
  if(dialogs.length){dialogs[dialogs.length-1].close();return true;}
  if($("#settings")&&!$("#settings").hidden){
    $("#settings").hidden=true;
    if(state.bot)$("#chat").hidden=false;else $("#home").hidden=false;
    return true;
  }
  if(state.bot){goHome();action(refresh);return true;}
  if(activeTab!=="bots"){setRailTab("bots");return true;}
  return false;
}
function hasBackTarget(){
  return !!document.querySelector("dialog[open]")
    || ($("#settings")&&!$("#settings").hidden)
    || !!state.bot
    || activeTab!=="bots";
}
function ensureBackGuard(){
  if(embedded)return;
  try{
    if(!history.state||!history.state.hermesNav){
      history.pushState({hermesNav:1},"");
    }
  }catch(_e){}
}
if(!embedded&&window.history&&typeof history.pushState==="function"){
  const origShowModal=HTMLDialogElement.prototype.showModal;
  if(origShowModal){
    HTMLDialogElement.prototype.showModal=function(){
      origShowModal.apply(this,arguments);
      ensureBackGuard();
    };
  }
  window.addEventListener("popstate",()=>{
    if(deskBack()&&hasBackTarget()){
      setTimeout(ensureBackGuard,0);
    }
  });
}
function defaultDeviceLabel(){
  const ua=navigator.userAgent||"";
  if(embedded)return "Hermes Mesh Android";
  if(/Android/i.test(ua))return "Android browser";
  if(/iPhone|iPad|iPod/i.test(ua))return "iPhone browser";
  return "Web browser";
}
function updateAppInstallControls(){
  const ua=navigator.userAgent||"";
  const qpBar=$("#quick-prompt-chips");
  if(qpBar&&!qpBar.dataset.bound){
    qpBar.dataset.bound="1";
    const qpMap={
      "root-cause":"Check the real logs, state files, and downstream watchers first, fix the root cause without breaking existing contracts, and verify with a real test or dry-run before replying.",
      "check-only":"Read-only check: inspect the real logs and state files, explain the root cause in plain language, and give me options before changing anything.",
      "options":"Explain what's happening in plain language first, then give me 2–3 numbered options with your recommendation first.",
      "verify":"Run a real dry-run / end-to-end verification and report the exact output, any warnings or silent fallbacks, and what's left."
    };
    qpBar.onclick=e=>{
      const btn=e.target.closest(".qp-chip");
      if(!btn)return;
      const snippet=qpMap[btn.dataset.qp];
      const field=$("#message");
      if(!snippet||!field)return;
      const cur=field.value.trim();
      if(!cur.includes(snippet)){
        field.value=cur?(cur+"\n\n"+snippet):snippet;
        field.dispatchEvent(new Event("input"));
        if(typeof resize==="function")resize();
      }
      field.focus();
      btn.classList.add("is-added");
      setTimeout(()=>btn.classList.remove("is-added"),900);
      const cmp=$("#compose");if(cmp)cmp.classList.remove("chips-open");
      const tBtn=$("#toggle-chips-btn");if(tBtn){tBtn.classList.remove("is-active");tBtn.setAttribute("aria-expanded","false");}
    };
  }
  const toggleChipsBtn=$("#toggle-chips-btn");
  if(toggleChipsBtn&&!toggleChipsBtn.dataset.bound){
    toggleChipsBtn.dataset.bound="1";
    toggleChipsBtn.onclick=()=>{
      const cmp=$("#compose");if(!cmp)return;
      const open=cmp.classList.toggle("chips-open");
      toggleChipsBtn.classList.toggle("is-active",open);
      toggleChipsBtn.setAttribute("aria-expanded",open?"true":"false");
    };
  }
  const apkBtn=$("#android-apk-btn");
  if(apkBtn){
    apkBtn.hidden=false;
    apkBtn.removeAttribute("download");
    apkBtn.href="#";
    apkBtn.textContent="Phone App & Customize";
    apkBtn.onclick=e=>{
      e.preventDefault();
      $("#prefs")?.close?.();
      if(window.HermesAppBuilder?.open)window.HermesAppBuilder.open();
      else notice("Open menu (⋯) → Build Phone App.");
    };
    if(window.HermesNative&&typeof window.HermesNative.openSettings==="function"&&!$("#phone-native-settings-btn")){
      const nativeBtn=document.createElement("button");
      nativeBtn.id="phone-native-settings-btn";
      nativeBtn.type="button";
      nativeBtn.className="small primary";
      nativeBtn.textContent="Phone Notifications & Permissions";
      nativeBtn.onclick=()=>{
        $("#prefs")?.close?.();
        window.HermesNative.openSettings();
      };
      apkBtn.insertAdjacentElement("beforebegin",nativeBtn);
    }
  }
  const iosTip=$("#ios-install-tip");
  if(iosTip){
    const standalone=window.matchMedia?.("(display-mode: standalone)")?.matches||navigator.standalone===true;
    iosTip.hidden=!(/iPhone|iPad|iPod/i.test(ua)&&!standalone);
  }
}
updateAppInstallControls();
let deferredInstallPrompt=null;
async function triggerPwaInstall(){
  if(!deferredInstallPrompt)return;
  deferredInstallPrompt.prompt();
  try{await deferredInstallPrompt.userChoice;}catch{}
  deferredInstallPrompt=null;
  if($("#install-pwa"))$("#install-pwa").hidden=true;
  updatePwaStrip();
}
window.addEventListener("beforeinstallprompt",e=>{
  e.preventDefault();deferredInstallPrompt=e;
  const btn=$("#install-pwa");if(btn)btn.hidden=false;
  updatePwaStrip();
});
window.addEventListener("appinstalled",()=>{
  deferredInstallPrompt=null;
  if($("#install-pwa"))$("#install-pwa").hidden=true;
  if($("#pwa-strip"))$("#pwa-strip").hidden=true;
});
if("serviceWorker" in navigator&&!embedded){
  navigator.serviceWorker.register("/sw.js").catch(()=>{});
}
window.addEventListener("DOMContentLoaded",async()=>{
  readCitation();
  const code=new URLSearchParams(location.hash.slice(1)).get("pair");
  const validCode=!!(code&&/^[a-f0-9]{20}$/.test(code));
  if(code){history.replaceState(null,"",location.pathname);if(validCode){
    $("#code").value=code;
    if(!$("#device").value.trim())$("#device").value=defaultDeviceLabel();
    $("#open-app").href="intent://pair?server="+encodeURIComponent(location.origin)+"&code="+code+"#Intent;scheme=hermesmesh;package=dev.botdesk.companion;end";$("#open-app").hidden=embedded;}}
  try{await refresh();}catch(e){if(e.status!==401)offline();}
  if(validCode&&!$("#gate").hidden){notice("Signing in with your one-time link…");$("#pair").requestSubmit();}
  if($("#install-pwa"))$("#install-pwa").onclick=triggerPwaInstall;
  if($("#pwa-install-btn"))$("#pwa-install-btn").onclick=triggerPwaInstall;
  timer=setInterval(()=>{
    if(liveSource&&liveSource.readyState===EventSource.OPEN)return;
    sync();
  },2200);
  setInterval(()=>{if(liveSource&&liveSource.readyState===EventSource.OPEN)sync();},7000);
});
(()=>{
  const modes=["auto","light","dark"];
  const palettes=["slate","forest","sand","iris"];
  const applyTheme=mode=>{
    const valid=modes.includes(mode)?mode:"auto";
    if(valid==="auto")delete document.documentElement.dataset.theme;else document.documentElement.dataset.theme=valid;
    for(const b of document.querySelectorAll("#theme-modes [data-theme-val]")){
      b.setAttribute("aria-checked",String(b.dataset.themeVal===valid));
    }
  };
  const applyPalette=pal=>{
    const valid=palettes.includes(pal)?pal:"slate";
    if(valid==="slate")delete document.documentElement.dataset.palette;else document.documentElement.dataset.palette=valid;
    for(const b of document.querySelectorAll("#palette-picker [data-palette-val]")){
      b.setAttribute("aria-checked",String(b.dataset.paletteVal===valid));
    }
  };
  applyTheme(localStorage.getItem("hermes-mesh.theme")||"auto");
  applyPalette(localStorage.getItem("hermes-mesh.palette")||"slate");
  for(const b of document.querySelectorAll("#theme-modes [data-theme-val]")){
    b.onclick=()=>{localStorage.setItem("hermes-mesh.theme",b.dataset.themeVal);applyTheme(b.dataset.themeVal);};
  }
  for(const b of document.querySelectorAll("#palette-picker [data-palette-val]")){
    b.onclick=()=>{localStorage.setItem("hermes-mesh.palette",b.dataset.paletteVal);applyPalette(b.dataset.paletteVal);};
  }
  const openExt=()=>{renderExtensionsDialog();$("#ext-status").textContent="";$("#ext-dialog").showModal();};
  if($("#open-extensions"))$("#open-extensions").onclick=openExt;
  if($("#home-open-extensions"))$("#home-open-extensions").onclick=openExt;
  if($("#prefs-extensions"))$("#prefs-extensions").onclick=()=>{$("#prefs").close();openExt();};
  if($("#ext-safe-mode"))$("#ext-safe-mode").onclick=()=>action(async()=>{
    const r=await api("/api/extensions",{action:"safe_mode",enabled:!state.extensions?.safe_mode});
    $("#ext-status").textContent=r.safe_mode?"Safe Mode enabled.":"Safe Mode disabled.";
    syncExtensions(r.extensions);renderExtensionsDialog();
  });
  if($("#ext-snapshot"))$("#ext-snapshot").onclick=()=>action(async()=>{
    const r=await api("/api/studio/snapshots",{action:"create",label:"manual"});
    $("#ext-status").textContent="Saved snapshot "+r.snapshot.name;
  });
  if($("#ext-git-form"))$("#ext-git-form").onsubmit=ev=>{ev.preventDefault();action(async()=>{
    const urlVal=$("#ext-git-url").value.trim();if(!urlVal)return;
    $("#ext-status").textContent="Fetching and running extension doctor…";
    const r=await api("/api/extensions",{action:"import_git",url:urlVal});
    $("#ext-git-url").value="";
    $("#ext-status").textContent=r.doctor.ok?"Staged "+r.doctor.manifest.name+" — review and tap Approve & Enable.":"Doctor failed: "+r.doctor.errors.join("; ");
    syncExtensions(r.extensions);renderExtensionsDialog();
  });};
  if($("#ext-archive"))$("#ext-archive").onchange=ev=>action(async()=>{
    const f=ev.target.files?.[0];ev.target.value="";if(!f)return;
    $("#ext-status").textContent="Importing archive and running doctor…";
    const resp=await fetch("/api/extensions/import",{method:"POST",body:f,cache:"no-store"});
    if(!resp.ok)throw Error((await resp.text()).slice(0,300));
    const r=await resp.json();
    $("#ext-status").textContent=r.doctor.ok?"Staged "+r.doctor.manifest.name+" — review and tap Approve & Enable.":"Doctor failed: "+r.doctor.errors.join("; ");
    syncExtensions(r.extensions);renderExtensionsDialog();
  });
})();
