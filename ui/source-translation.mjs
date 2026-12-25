import { icon, refreshDropdown } from "./shared.mjs";
import { languages } from "./translation.mjs";

const endpoint = "/api/book-source/translation";
const button = (name, title, symbol, text = "") =>
  `<button type="button" class="catalog-action" data-${name} title="${title}" aria-label="${title}">${icon(symbol)}${text}</button>`;

export function createSourceTranslation({ page, api, post, toast }) {
  const form = page.querySelector("[data-search]");
  const query = form.elements.query;
  const panel = document.createElement("section");
  panel.className = "catalog-translation";
  panel.setAttribute("aria-label", "译文");
  panel.innerHTML = `<div class="catalog-tools">
    <select aria-label="翻译服务"><option value="google">Google 翻译</option><option value="ai">AI 翻译</option></select>
    <select aria-label="译文语言">${Object.entries(languages).map(([key,name]) =>
      `<option value="${key}">${key === "auto" ? "中英互译" : name}</option>`).join("")}</select>
    ${button("retry", "重新翻译", "refresh")}
    ${button("copy", "复制译文", "copy")}
    ${button("close", "关闭翻译", "close")}
  </div>
  <div class="catalog-output" dir="auto"></div>
  <span role="status"></span>
  <button type="button" class="catalog-action" data-switch></button>
  <a href="#/settings/translation">翻译设置</a>
  <button type="button" class="catalog-action" data-use>用译文搜索</button>`;
  const [service, target] = panel.querySelectorAll("select");
  const $ = selector => panel.querySelector(selector);
  const output = $(".catalog-output"), status = $("[role=status]");
  const cancel = id => post(endpoint + "/cancel", {id}).catch(() => {});
  let trigger, text, translated, active, revision = 0, aiReady;
  // Searching in English and reading in Chinese often happen in the same session.
  const targets = { query:"auto", content:"auto" };
  const mode = () => trigger === queryButton ? "query" : "content";
  function stop() {
    revision++;
    if (active) cancel(active);
    active = null;
  }
  function close(focus = false) {
    stop();
    panel.removeAttribute("aria-busy");
    panel.remove();
    output.replaceChildren();
    trigger?.setAttribute("aria-expanded", "false");
    if (focus) trigger?.focus({preventScroll:true});
    trigger = text = translated = null;
  }
  function failure(message) {
    status.textContent = message;
    panel.removeAttribute("aria-busy");
    $("[data-retry]").hidden = false;
    const google = service.value === "google";
    $("[data-switch]").hidden = google && !aiReady;
    $("[data-switch]").textContent = google ? "改用 AI 翻译" : "改用 Google 翻译";
    $("a").hidden = aiReady;
  }
  function loading() {
    output.replaceChildren();
    for (const item of panel.querySelectorAll("[data-switch],[data-retry],[data-copy],[data-use],a")) item.hidden = true;
    status.textContent = "正在翻译…";
    panel.setAttribute("aria-busy", "true");
  }
  async function translate() {
    stop();
    const version = revision;
    loading();
    if (text.length > 6000) {
      panel.removeAttribute("aria-busy");
      status.textContent = "原文超过 6000 字符，请在详情中选中要翻译的部分。";
      return;
    }
    if (service.value === "ai" && !aiReady) return failure("AI 翻译尚未配置。");
    try {
      let job = await post(endpoint, {text, provider:service.value, targetLanguage:target.value});
      if (version !== revision) {
        if (job.status === "running") cancel(job.id);
        return;
      }
      active = job.id;
      while (job.status === "running") {
        await new Promise(resolve => setTimeout(resolve, 300));
        if (version !== revision) return;
        job = await api(endpoint + "?id=" + encodeURIComponent(active));
        if (version !== revision) return;
      }
      active = null;
      if (job.status !== "ready") return failure(job.error || "翻译已停止。");
      panel.removeAttribute("aria-busy");
      translated = job.result.translation;
      // Render only the service's sanitized Markdown/MathML, never raw catalog HTML.
      if (job.result.html) output.innerHTML = job.result.html;
      else output.textContent = translated;
      status.textContent = job.result.formulaWarning || "";
      $("[data-retry]").hidden = $("[data-copy]").hidden = false;
      $("[data-use]").hidden = trigger !== queryButton || translated.length > query.maxLength;
    } catch (error) {
      if (version !== revision) return;
      stop();
      failure(error.message);
    }
  }
  function switchProvider(provider) {
    service.value = provider;
    refreshDropdown(service);
    translate();
  }
  service.onchange = translate;
  target.onchange = () => {
    targets[mode()] = target.value;
    translate();
  };
  $("[data-retry]").onclick = () => service.disabled ? loadSettings() : translate();
  $("[data-switch]").onclick = () => switchProvider(service.value === "google" ? "ai" : "google");
  $("[data-copy]").onclick = async () => {
    try { await navigator.clipboard.writeText(translated); toast("已复制。"); }
    catch { toast("请选中译文后复制。"); }
  };
  $("[data-close]").onclick = () => close(true);
  $("[data-use]").onclick = () => {
    query.value = translated.trim();
    close();
    form.requestSubmit();
  };

  function open(action, original, anchor) {
    if (trigger === action && text === original.trim()) return close(true);
    close();
    trigger = action;
    text = original.trim();
    trigger.setAttribute("aria-expanded", "true");
    target.value = targets[mode()];
    anchor.after(panel);
    loadSettings();
  }
  async function loadSettings() {
    const version = revision;
    loading();
    service.disabled = target.disabled = true;
    refreshDropdown(service);
    refreshDropdown(target);
    const box = panel.getBoundingClientRect();
    if (box.top > innerHeight - 160 || box.top < 90) panel.scrollIntoView({block:"center"});
    try {
      const settings = await api("/api/translation/status");
      if (version !== revision) return;
      aiReady = settings.aiReady;
      service.disabled = target.disabled = false;
      refreshDropdown(target);
      service.querySelector('[value="ai"]').disabled = !aiReady;
      switchProvider(settings.provider);
    } catch (error) {
      if (version !== revision) return;
      panel.removeAttribute("aria-busy");
      status.textContent = error.message;
      $("[data-retry]").hidden = false;
    }
  }

  const selections = new WeakMap();
  function bind(action, node, original, anchor) {
    const selected = () => {
      const sel = window.getSelection();
      return sel && node.contains(sel.anchorNode) && node.contains(sel.focusNode) ? sel.toString().trim() : "";
    };
    action.setAttribute("aria-expanded", "false");
    action.setAttribute("aria-keyshortcuts", "Meta+Shift+T Control+Shift+T");
    action.onmousedown = event => { if (selected()) event.preventDefault(); };
    action.onclick = () => open(action, selected() || original, anchor);
    selections.set(node, action);
  }
  document.addEventListener("keydown", event => {
    if (page.hidden || event.isComposing || event.defaultPrevented || event.altKey) return;
    if (event.key === "Escape" && trigger) {
      event.preventDefault();
      close(true);
    }
    if (!(event.metaKey || event.ctrlKey) || !event.shiftKey || event.key.toLowerCase() !== "t") return;
    const selection = window.getSelection();
    let node = selection?.anchorNode;
    while (node && !selections.has(node)) node = node.parentNode;
    if (event.target !== query && (selection?.isCollapsed || !node?.contains(selection?.focusNode))) return;
    const action = event.target === query ? queryButton : selections.get(node);
    if (action?.getClientRects().length) {
      event.preventDefault();
      action.click();
    }
  });

  form.querySelector('[type="submit"]').insertAdjacentHTML("beforebegin",button("translate-query","翻译搜索词","translate"));
  const queryButton = form.querySelector("[data-translate-query]");
  function updateQuery() {
    queryButton.hidden = form.elements.provider.value === "fanqie" || !query.value.trim();
    if (trigger === queryButton) close();
  }
  query.addEventListener("input",updateQuery);
  queryButton.onclick = () => open(queryButton, query.value.slice(query.selectionStart,query.selectionEnd).trim() || query.value, form);
  return {
    close, updateQuery,
    results(container, rows) {
      for (const card of container.querySelectorAll(".source-result")) {
        const row = rows[Number(card.dataset.index)];
        const abstract = row.ref?.startsWith("arxiv:") && row.description;
        const label = abstract ? "翻译标题和摘要" : "翻译标题";
        const wrap = document.createElement("div");
        wrap.className = "catalog-hit";
        card.before(wrap);
        wrap.append(card);
        wrap.insertAdjacentHTML("beforeend", button("translate-hit",label,"translate"));
        bind(wrap.lastElementChild,card,abstract ? row.title + "\n\n" + abstract : row.title || "",wrap);
      }
    },
    detail(root, book) {
      const title = root.querySelector(".source-detail-title h1");
      const controls = root.querySelector(".source-acquire");
      if (title && book.title) {
        controls.insertAdjacentHTML("beforeend",button("translate-title","翻译标题","translate","翻译标题"));
        bind(controls.lastElementChild,title,book.title,root.querySelector(".source-detail-hero"));
      }
      const header = root.querySelector(".source-description h2");
      if (!header || !book.description) return;
      const name = book.ref.startsWith("arxiv:") ? "翻译摘要" : "翻译简介";
      const paragraph = header.nextElementSibling;
      const heading = document.createElement("div");
      heading.className = "catalog-heading";
      header.before(heading);
      heading.append(header);
      heading.insertAdjacentHTML("beforeend",button("translate-description",name,"translate","翻译"));
      bind(heading.lastElementChild,paragraph,book.description,heading);
    },
  };
}
