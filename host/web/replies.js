"use strict";

// Parse Markdown, then construct only the elements supported by the conversation.
const replyMarkdown = window.markdownit?.({html:false, linkify:true, breaks:false});
const loadedReplyImages = new Set();
const replyTags = new Set(["p","em","strong","s","blockquote","ol","ul","li","table","thead","tbody","tr","th","td","h1","h2","h3","h4","h5","h6"]);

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
function replyImage(token,bot,turn,fileTurn) {
  const alt=token.content || "Image";
  const dest=replyTarget(token.attrGet("src"),bot,fileTurn);
  if (!dest || !["web","file"].includes(dest.type))return document.createTextNode(alt);
  const box=el("span","reply-media");
  const link=replyAnchor(dest);
  link.textContent=dest.type==="file"?"Download "+dest.name.split("/").pop():"Open image source";
  const local=dest.type==="file";
  const raster=local && /\.(png|jpe?g|gif|webp)$/i.test(dest.name);
  const key=JSON.stringify([bot.id,turn,dest.href]);
  function show(){
    const img=document.createElement("img");
    img.alt=alt;img.loading="lazy";img.decoding="async";img.referrerPolicy="no-referrer";
    img.onerror=()=>{img.replaceWith(el("span","note","Image unavailable · "+alt));};
    img.src=local?dest.href+"&preview=1":dest.href;
    box.replaceChildren(img,link);
  }
  if(raster || (!local && loadedReplyImages.has(key)))show();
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
  const stack=[parent];
  function append(tokens){
    for(const t of tokens){
      const current=stack[stack.length-1];
      if(t.type==="inline"){append(t.children||[]);continue;}
      if(t.type==="image"){current.append(replyImage(t,bot,turn,fileTurn));continue;}
      if(t.type==="fence" || t.type==="code_block"){
        const rawCode=t.content.replace(/\n$/,"");
        const lang=(t.info||"").trim().split(/\s+/)[0].toLowerCase();
        const card=el("div","code-card");
        const bar=el("div","code-card-bar");
        bar.append(el("span","code-card-lang",lang||"code"));
        const acts=el("div","code-card-acts");
        const isHtml=lang==="html"||lang==="svg"||/^\s*(?:<!doctype\s+html|<html|<svg|<div\b|<section\b)/i.test(rawCode);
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
      if(t.type==="code_inline"){current.append(el("code","",t.content));continue;}
      if(t.type==="softbreak" || t.type==="hardbreak"){current.append(el("br"));continue;}
      if(t.type==="hr"){current.append(el("hr"));continue;}
      if(t.nesting===1){
        let node;
        if(t.type==="link_open"){const dest=replyTarget(t.attrGet("href"),bot,fileTurn);node=dest?replyAnchor(dest):el("span");}
        else if(replyTags.has(t.tag)){node=el(t.tag);}
        else node=el("span");
        if(t.tag==="ol" && t.attrGet("start"))node.start=Number(t.attrGet("start"));
        if(t.tag==="table"){
          const wrap=el("div","reply-table");wrap.tabIndex=0;wrap.setAttribute("role","region");
          wrap.setAttribute("aria-label","Scrollable table");current.append(wrap);wrap.append(node);
        }else current.append(node);
        stack.push(node);
      }else if(t.nesting===-1){if(stack.length>1)stack.pop();}
      else current.append(document.createTextNode(t.content || ""));
    }
  }
  append(replyMarkdown.parse(text,{}));
}
