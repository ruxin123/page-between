import { icon, escapeHTML as esc } from "./shared.mjs";

export function createFeedControls({feed,toast,onChange}) {
  const dialog=document.createElement("dialog");
  dialog.className="modal-shell feed-preferences";
  dialog.setAttribute("aria-labelledby","feed-title");
  dialog.innerHTML=`<div class="dialog-heading"><h2 id="feed-title"></h2>
    <button class="icon-button" aria-label="关闭">${icon("close")}</button></div>
    <div class="dialog-body"></div>`;
  document.body.append(dialog);
  const body=dialog.querySelector(".dialog-body");
  const title=dialog.querySelector("h2");
  const warn=error=>toast(error.message,{kind:"error"});
  dialog.querySelector("button").onclick=()=>dialog.close();
  dialog.onclick=event=>{
    if(event.target!==dialog) return;
    const r=dialog.getBoundingClientRect();
    if(event.clientX<r.left || event.clientX>r.right || event.clientY<r.top || event.clientY>r.bottom) dialog.close();
  };
  function show(name) {
    title.textContent=name;
    if(!dialog.open) dialog.showModal();
  }
  function options(book) {
    const actions=[["category","少看这个题材",book.category],["author","不看这位作者",book.author]].filter(a=>a[2]);
    body.innerHTML=`<div class="feed-explanation">推荐原因　${esc(feed.reason(book.ref))}</div>`+
      actions.map(([kind,label,name],i)=>`<button class="feed-rule" data-choice="${i}"><span>${label}
        ${kind==="category"?" · 30 天":""}</span><strong>${esc(name)}</strong></button>`).join("");
    body.onclick=async event=>{
      const btn=event.target.closest("[data-choice]");
      if(!btn) return;
      const [kind,,name]=actions[Number(btn.dataset.choice)];
      btn.disabled=true;
      try {
        await feed.rule(kind,name);
        dialog.close();
        onChange(kind,name);
        toast(kind==="category" ? "将减少此题材推荐" : "已屏蔽这位作者",
          {undo:()=>feed.rule(kind,name,true).catch(warn)});
      } catch(e) {warn(e);btn.disabled=false;}
    };
    show(book.title);
  }
  async function preferences(tab="like") {
    let snapshot;
    try {snapshot=await feed.preferences();} catch(e) {warn(e);return;}
    const tabs=[["like","喜欢过"],["hide","已隐藏"],["rules","题材与作者"]];
    const items=tab==="rules"?snapshot.rules:snapshot.signals.filter(r=>r.action===tab);
    body.innerHTML=`<div class="feed-tabs">${tabs.map(([key,name])=>`<button data-tab="${key}" aria-pressed="${tab===key}">${name}</button>`).join("")}</div>
      <div class="feed-decisions">${items.map((r,i)=>{
        const label=r.kind ? (r.kind==="author"?"已屏蔽作者":"少看至 "+new Date(r.until).toLocaleDateString()) :
          [r.author,r.category].filter(Boolean).join(" · ");
        const word=r.kind?"解除":tab==="like"?"取消喜欢":"取消隐藏";
        return `<div class="feed-decision">
          ${r.kind?"<div>":`<a href="#/source/book/${encodeURIComponent(r.ref)}">`}<strong>${esc(r.name||r.title||"未命名")}</strong>
          <small>${esc(label)}</small>${r.kind?"</div>":"</a>"}
          <button class="secondary-button" data-remove="${i}">${word}</button></div>`;
      }).join("")||'<p class="feed-explanation">暂无记录</p>'}</div>`;
    body.onclick=async e=>{
      const tabButton=e.target.closest("[data-tab]");
      if(tabButton) return preferences(tabButton.dataset.tab);
      if(e.target.closest("a")) return dialog.close();
      const btn=e.target.closest("[data-remove]");
      if(!btn) return;
      const row=items[Number(btn.dataset.remove)];
      btn.disabled=true;
      try {
        if(row.kind) await feed.rule(row.kind,row.name,true);
        else await feed.record(row,null);
        onChange("list");
        if(dialog.open) await preferences(tab);
      } catch(error) { warn(error);btn.disabled=false; }
    };
    show("推荐偏好");
    body.scrollTop=0;
  }
  return {options,preferences};
}

// A generated row is only reserved. Visibility or direct interaction confirms it.
export function observeFeed({root,container,active,feed,rowAt}) {
  const timers=new Map();
  function stop(el) {
    clearTimeout(timers.get(el));
    timers.delete(el);
  }
  function visible() {
    return active() && !document.querySelector("dialog[open]");
  }
  const observer=new IntersectionObserver(entries=>{
    for(const entry of entries) {
      const el=entry.target;
      stop(el);
      if(!visible() || entry.intersectionRatio<.5) continue;
      const book=rowAt(el);
      if(!book) continue;
      timers.set(el,setTimeout(()=>{
        stop(el);
        if(!visible() || !el.isConnected || rowAt(el)!==book) return;
        feed.seen(book);
        observer.unobserve(el);
      },800));
    }
  },{root,threshold:.5});
  function reset(){
    observer.disconnect();
    for(const el of timers.keys()) stop(el);
    if(visible()) for(const el of container.querySelectorAll(".feed-book")) observer.observe(el);
    else feed.flush();
  }
  new MutationObserver(reset).observe(container,{childList:true});
  new MutationObserver(records=>{
    if(records.some(r=>r.target.tagName==="DIALOG")) reset();
  }).observe(document.body,{attributes:true,attributeFilter:["open"],subtree:true});
  document.addEventListener("visibilitychange",reset);
  window.addEventListener("pagehide",()=>{feed.flush();feed.release();});
  return reset;
}
