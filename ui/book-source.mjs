import { createFeedControls, observeFeed } from "./fanqie-controls.mjs";
import { createSourceTranslation } from "./source-translation.mjs";
import { createFanqieFeed } from "./fanqie-feed.mjs";
import { paperFilters, paperRow, paperDetail } from "./papers.mjs";
import { scene } from "./lake.mjs";
import { jacket } from "./jacket.mjs";
import { escapeHTML as esc, icon, refreshDropdown } from "./shared.mjs";

const isNovel = row => row.ref?.startsWith("fanqie:");
const serialLabel = value => value === true ? "连载中" : value === false ? "已完结" : "";
const wordsLabel = value => value > 0 ? (value >= 10000 ? `${+(value / 10000).toFixed(1)} 万字` : `${value.toLocaleString("zh-CN")} 字`) : "";
const coverImage = row => row.cover && isNovel(row)
  ? `<img data-source-cover src="/api/book-source/cover?url=${esc(encodeURIComponent(row.cover))}" alt="" loading="lazy" decoding="async">` : "";
const sourceCover = (row, large = false) => `<span class="source-cover${large ? " source-cover-large" : ""}" aria-hidden="true">${jacket(row.title || "未命名", isNovel(row) ? row.author : row.format)}${coverImage(row)}</span>`;
const ratingBadge = value => value ? `<span class="source-rating" aria-label="评分 ${esc(value)} 分"><span aria-hidden="true">★</span> ${esc(value)}</span>` : "";
const novelFacts = row => ratingBadge(row.rating) + [wordsLabel(row.words), serialLabel(row.serial)]
  .filter(Boolean).map(value => `<span class="source-fact">${esc(value)}</span>`).join("");

const providers = [
  ["fanqie", "番茄小说", "pages"], ["arxiv", "arXiv 论文", "scroll"], ["zlibrary", "Z-Library", "library"],
];
const boards = [["feed", "为你推荐"], ["premium", "精品推荐"], ["recommend", "推荐榜"], ["finished", "完本榜"], ["peak", "巅峰榜"], ["1", "新书榜"], ["2", "阅读榜"]];
const chartFacts = row => ratingBadge(row.rating) + esc(row.audience || wordsLabel(row.words) || serialLabel(row.serial));
const bookCopy = (row, search=false) => `${sourceCover(row)}
  <span class="rank-copy"><strong>${esc(row.title)}</strong>
    <small>${esc([row.author, row.category].filter(Boolean).join(" · "))}</small>
    <small data-novel-facts>${search ? novelFacts(row) : chartFacts(row)}</small>
  </span>`;
const rankEntry = (row, index, numbered=false) => `<button class="source-result ranked-book" data-index="${index}">
  <span class="rank-number" data-rank="${row.rank}" aria-label="第 ${row.rank} 名">${String(row.rank).padStart(2, "0")}</span>
  ${bookCopy(row, numbered)}
</button>`;

const searchEntry = (row, i) => rankEntry({...row,rank:i+1}, i, true);
const choice = (attributes, options) => `<div class="source-choice"><select ${attributes}>${options}</select></div>`;

function metadataText(value) {
  if (Array.isArray(value)) return value.map(metadataText).filter(Boolean).join("、");
  if (value && typeof value === "object") return metadataText(value.name ?? value.title ?? value.value ?? value.rating ?? value.score);
  return value == null ? "" : String(value);
}
export function metadataHTML(detail) {
  const fields = [["出版社", detail.publisher], ["年份", detail.year], ["语言", detail.language], ["页数", detail.pages], ["章节", detail.chapter_count], ["字数", wordsLabel(detail.words)], ["状态", serialLabel(detail.serial)], ["文件", [detail.format?.toUpperCase(), detail.size_mb ? detail.size_mb + " MB" : ""].filter(Boolean).join(" · ")], ["ISBN", detail.isbn], ["系列", detail.series], ["版次", detail.edition], ["译者", detail.translator], ["分类", detail.categories || detail.category], ["评分", isNovel(detail) ? "" : detail.rating]];
  const facts = fields.map(([name, value]) => [name, metadataText(value)]).filter(([, value]) => value);
  const metadata = facts.length ? `<dl class="source-metadata">${facts.map(([name, value]) => `<div><dt>${name}</dt><dd>${esc(value)}</dd></div>`).join("")}</dl>` : "";
  return `${metadata}${detail.description ? `<section class="source-description"><h2>${detail.description_truncated ? "简介节选" : "简介"}</h2><p>${esc(detail.description)}</p></section>` : ""}`;
}

export function createBookSource({ api, post, refresh, library, toast }) {
  const page = document.getElementById("book-source-view");
  const rail = document.getElementById("source-navigation");
  const scroller = page.closest(".workspace-main");
  const recentlyViewed = new Map();
  const catalogs = new Map();
  rail.innerHTML = `<h2 class="rail-section-title">书源</h2>
    ${providers.map(([key,label,symbol]) => `<button class="provider-link" data-provider-key="${key}">${icon(symbol)}${label}</button>`).join("")}
    <div data-recent-books></div>`;
  const native = window.webkit?.messageHandlers?.appNative;
  page.innerHTML = `<div data-catalog>
    <form data-search class="source-search">
      <div class="discovery-banner">
        <div class="discovery-sky" aria-hidden="true"></div>
        <header class="page-heading"><div><h1>找书</h1></div><a class="secondary-button" href="#/settings/source">书源设置</a></header>
        <div class="search-field source-combo">
          ${choice('name="provider" aria-label="书源"', providers.map(([key,label]) => `<option value="${key}">${label}</option>`).join(""))}
          <label class="source-query">${icon("search")}<input name="query" type="search" maxlength="500" placeholder="书名、作者或 ISBN" aria-label="搜索书籍"></label>
          <button type="submit" class="primary-button">搜索</button>
        </div>
      </div>
      ${paperFilters}
      <details class="source-filters"><summary>筛选 ${icon("down")}</summary><div>
        <label class="search-field source-filter-author"><input name="author" placeholder="作者" aria-label="作者" maxlength="200"></label>
        ${choice('name="format" aria-label="文件格式"', '<option value="">所有格式</option><option>epub</option><option>pdf</option><option>txt</option><option>mobi</option><option>azw3</option>')}
        ${choice('name="language" aria-label="语言"', '<option value="">所有语言</option><option value="chinese">中文</option><option value="english">英文</option><option value="japanese">日文</option><option value="french">法文</option><option value="german">德文</option>')}
        <label><input name="exact" type="checkbox">精确匹配</label>
      </div></details>
    </form>
    <div data-discovery class="source-discovery" hidden>
      <div class="source-discovery-title">
        <div class="novel-boards" role="group" aria-label="榜单">
          ${boards.map(([key, title]) => `<button type="button" data-board="${key}">${title}</button>`).join("")}
        </div>
        <button type="button" data-rank-expand class="source-refresh" hidden></button>
        <button type="button" data-feed-prefs class="icon-button" aria-label="推荐偏好" title="推荐偏好" hidden>${icon("settings")}</button>
        <button type="button" data-rank-next class="source-refresh" hidden>${icon("refresh")}<span>换一批</span></button>
      </div>
      <div class="filter-chips source-rank-controls" role="group" aria-label="榜单筛选">
        ${choice('data-rank-group aria-label="频道"', '<option value="1">男生频道</option><option value="0">女生频道</option>')}
        ${choice('data-rank-category aria-label="题材"', '<option value="">默认题材</option>')}
      </div>
    </div><button type="button" data-return-rank class="secondary-button" hidden>${icon("back")}返回推荐</button>
    <div data-writer-hit hidden></div>
    <div class="source-results-heading" hidden><p data-status role="status" aria-live="polite"></p><button type="button" class="secondary-button" data-search-retry hidden>重试</button>${native ? '<button type="button" data-source-web class="secondary-button" hidden>打开书源网页</button>' : ''}</div><div class="source-browser"><div data-results></div></div><button data-more hidden class="secondary-button">更多结果</button>
    <div data-feed-end hidden><span role="status"></span><button class="secondary-button">加载更多</button></div>
    </div><article data-writer-page hidden>
      <a class="writer-back" href="#/source">${icon("back")}<span>返回搜索结果</span></a>
      <div data-writer-heading></div>
      <div class="search-chart" data-writer-list></div>
      <p role="status" data-writer-status></p>
      <button class="secondary-button" data-writer-more hidden>更多作品</button>
    </article><article data-detail-page class="source-detail-page" hidden><div class="detail-nav">
      <a class="source-back" href="#/source">${icon("back")}<span data-source-back>返回搜索结果</span></a>
      <div data-siblings hidden><button class="icon-button" data-step="-1" aria-label="上一个结果">${icon("back")}</button><span></span><button class="icon-button" data-step="1" aria-label="下一个结果">${icon("forward")}</button></div>
    </div><div data-detail></div><p data-detail-status role="status" aria-live="polite"></p></article>`;
  const $ = (selector) => page.querySelector(selector);
  page.addEventListener("error", event => {
    if (event.target.matches?.("[data-source-cover]")) event.target.remove();
  }, true);
  const translation = createSourceTranslation({ page, api, post, toast });
  const sourceWeb = $("[data-source-web]");
  if (sourceWeb) sourceWeb.onclick = () => native.postMessage({ action: "bookSource" });
  let supported, formatsRequest;
  async function formats() {
    if (supported) return supported;
    if (!formatsRequest) formatsRequest = api("/api/formats")
      .then(data => supported = new Set(data.formats.map(item => item.extension.slice(1))))
      .catch(() => null).finally(() => { formatsRequest = null; });
    return formatsRequest;
  }
  const taskBar = document.createElement("div");
  taskBar.className = "source-task";
  taskBar.hidden = true;
  page.prepend(taskBar);
  const taskLink = document.createElement("a");
  taskLink.href = "#/source";
  taskLink.hidden = true;
  taskLink.className = "source-task-link";
  document.querySelector(".rail-foot").prepend(taskLink);
  const searchForm = $("[data-search]");
  const provider = searchForm.elements.provider;
  const query = searchForm.elements.query;
  // Only the search field stays at the top when the illustration scrolls away.
  const combo = $(".source-combo");
  const measure = () => {
    if (page.hidden || $("[data-catalog]").hidden) return;
    const offset = combo.getBoundingClientRect().top - searchForm.getBoundingClientRect().top;
    searchForm.style.setProperty("--search-top", (10 - offset) + "px");
  };
  new ResizeObserver(measure).observe(searchForm);
  taskLink.addEventListener("click", () => {
    listScroll = 0;
    scroller.scrollTop = 0;
    if (!page.hidden) taskBar.querySelector("a,button")?.focus({preventScroll:true});
  });
  const searchButton = searchForm.querySelector('button[type="submit"]');
  const moreButton = $("[data-more]");
  const rankNext = $("[data-rank-next]");
  const results = $("[data-results]");
  const expand = $("[data-rank-expand]");
  let nextRankOffset, board = "feed", expanded = false;
  const isMall = () => ["recommend", "finished", "peak"].includes(board);
  const feedBoard = () => board === "feed" || board === "premium";
  const inFeed = () => browsing && feedBoard();
  const emptyFeed = () => board === "premium" ? "暂无评分高于 8 分的作品" : "暂无推荐";
  const feedActive = () => inFeed() && !page.hidden && !document.hidden && !$("[data-catalog]").hidden;
  const warn = message => toast(message, {kind:"error"});
  const feed = createFanqieFeed({
    request: query => post("/api/book-source/query", { operation: "catalog", provider: "fanqie", ...query }),
    library,
    active: feedActive, warn,
    store: data => post("/api/book-source/feed", data, {keepalive:["seen", "release"].includes(data.op)}),
  });
  const feedEnd = $("[data-feed-end]");
  let feedError = "";
  function feedEntry(row, index) {
    return `<div class="feed-book">
      <button class="source-result ranked-book" data-index="${index}">${bookCopy(row)}</button>
      <div class="feed-actions">
        <button class="icon-button" data-like aria-label="喜欢《${esc(row.title)}》" title="喜欢" aria-pressed="${feed.liked(row.ref)}">${icon("heart")}</button>
        <button class="icon-button" data-hide aria-label="对《${esc(row.title)}》不感兴趣" title="不感兴趣">${icon("dismiss")}</button>
        <button class="icon-button" data-feed-options aria-label="《${esc(row.title)}》推荐选项" title="推荐选项">${icon("more")}</button>
      </div>
    </div>`;
  }
  const observer = new IntersectionObserver(entries => {
    if (entries.some(e => e.isIntersecting) && inFeed() && !page.hidden && !$("[data-catalog]").hidden &&
        !rankNext.hasAttribute("aria-busy") && !feedError && rows.length) loadFeed(true);
  }, {root: scroller, rootMargin: "0px 0px 220px"});
  function feedFooter(loading = false) {
    observer.disconnect();
    feedEnd.hidden = !inFeed() || !rows.length;
    if (feedEnd.hidden) return;
    feedEnd.querySelector("span").textContent = loading ? "正在加载…" : feedError;
    const next = feedEnd.querySelector("button");
    next.hidden = loading;
    next.textContent = feedError ? "重试" : "加载更多";
    if (!next.hidden && !feedError) observer.observe(feedEnd);
  }
  feedEnd.querySelector("button").onclick = () => loadFeed(true, true);
  async function loadFeed(append, manual = false) {
    const version = ++revision;
    rankNext.hidden = !rows.length;
    rankNext.setAttribute("aria-disabled", "true");
    rankNext.setAttribute("aria-busy", "true");
    feedError = "";
    feedFooter(true);
    status(rows.length ? "" : "正在加载推荐…");
    try {
      const batch = await feed.next(() => revision === version, board, manual);
      if (version !== revision) return;
      if (!batch.rows.length) {
        feedError = "暂时没有新推荐";
        if (rows.length && !append) toast(feedError);
      }
      if (append && batch.rows.length) {
        results.insertAdjacentHTML("beforeend", batch.rows.map((row, i) => feedEntry(row, rows.length + i)).join(""));
        rows.push(...batch.rows);
      } else if (batch.rows.length || !rows.length) {
        feed.release(rows);
        rows = batch.rows;
        listScroll = scroller.scrollTop = 0;
        renderRows(emptyFeed());
      }
      status("");
      if (batch.rows.length) setTimeout(warmFeed, 600);
    } catch (error) {
      if (version !== revision) return;
      if (rows.length) {
        feedError = error.message;
        if (!append) toast(error.message, { kind: "error" });
      } else status(error.message, true);
    } finally {
      if (version === revision) {
        rankNext.removeAttribute("aria-disabled");
        rankNext.removeAttribute("aria-busy");
        rankNext.hidden = !rows.length && !feedError;
        feedFooter();
      }
    }
  }
  function warmFeed() {
    if (feedActive() && !rankNext.hasAttribute("aria-busy")) feed.replenish()?.catch(() => {});
  }
  function renewFeed() {
    if (!inFeed() || page.hidden || document.hidden || $("[data-catalog]").hidden ||
        rankNext.hasAttribute("aria-busy") || $(".source-results-heading").hasAttribute("data-error")) return;
    if (rows.some(row => row.expiresAt <= Date.now()) || !rows.length && feed.due()) discover();
    else if (rows.length) warmFeed();
  }
  setInterval(renewFeed, 60000);
  document.addEventListener("visibilitychange", renewFeed);
  window.addEventListener("pageshow", renewFeed);
  window.addEventListener("focus", renewFeed);

  function showRanks() {
    expand.hidden = rows.length <= 8 || !isMall();
    expand.setAttribute("aria-expanded", String(expanded));
    expand.innerHTML = (expanded ? "收起榜单" : "完整榜单") + icon(expanded ? "down" : "forward");
    const count = expanded || !isMall() ? rows.length : Math.min(rows.length, 8);
    results.style.setProperty("--rank-rows", Math.ceil(count / 2));
    [...results.children].forEach((item, i) => { item.hidden = i >= count; });
  }
  expand.onclick = () => { expanded = !expanded; showRanks(); };
  for (const button of page.querySelectorAll("[data-board]")) {
    button.onclick = () => {
      board = button.dataset.board;
      discover();
    };
  }
  let cursor, submittedQuery, revision = 0, detailRevision = 0, rows = [], selected, listScroll = 0, browsing = false;
  const isArxiv = () => searchForm.elements.provider.value === "arxiv";
  const isFanqie = () => searchForm.elements.provider.value === "fanqie";
  const observe = observeFeed({root:scroller, container:results, active:feedActive, feed,
    rowAt:el => rows[Number(el.querySelector("[data-index]")?.dataset.index)]});
  const controls = createFeedControls({feed, toast, onChange(kind, name) {
    if (!inFeed()) return;
    if (kind === "author") {
      feed.release(rows.filter(row => row.author === name));
      rows = rows.filter(row => row.author !== name);
      renderRows(emptyFeed());
      feedFooter();
      if (!rows.length) loadFeed(false);
    } else if (kind === "list") {
      for (const [i, button] of [...results.querySelectorAll("[data-like]")].entries())
        button.setAttribute("aria-pressed", String(feed.liked(rows[i].ref)));
    }
  }});
  $("[data-feed-prefs]").onclick = () => controls.preferences();
  const tasks = new Map();
  const busy = task => ["starting", "queued", "downloading", "importing"].includes(task?.status);
  const canOpenImport = task => !!task?.book?.id && !task.bookId &&
    (task.status === "ready" || busy(task));

  function renderTask() {
    const current = tasks.get(selected?.ref);
    const button = $("[data-download]");
    if (button) {
      const available = button.dataset.available === "true";
      button.disabled = !canOpenImport(current) && (busy(current) || !available);
      if (canOpenImport(current)) button.textContent = "开始阅读";
      else if (busy(current)) button.textContent = current.status === "queued" ? "排队中" : "下载中…";
      else if (available) {
        const resumable = ["paused", "error"].includes(current?.status) && !current.bookId && current.progress?.done > 0;
        button.innerHTML = icon("import") + (resumable ? "继续下载" : "下载导入");
      }
    }
    // Finished updates report back through the library card that started them.
    const visible = [...tasks.values()].filter(task => !task.bookId || busy(task) || task.status === "paused");
    const active = visible.filter(busy);
    taskBar.hidden = taskLink.hidden = !visible.length;
    taskLink.textContent = active.length ? `下载中 · ${active.length}`
      : visible.some(task => ["paused", "error"].includes(task.status)) ? "下载未完成" : "下载完成";
    for (const row of [...taskBar.children]) {
      if (!visible.some(task => task.ref === row.dataset.ref)) row.remove();
    }
    for (const task of visible) {
      let row = [...taskBar.children].find(el => el.dataset.ref === task.ref);
      if (!row) {
        row = document.createElement("div");
        row.className = "source-task-row";
        row.dataset.ref = task.ref;
        taskBar.prepend(row);
      }
      const title = task.title || task.book?.title || task.ref;
      const progress = task.progress;
      const ratio = progress?.total > 0 ? Math.min(1, Math.max(0, progress.done / progress.total)) : 0;
      row.style.setProperty("--download", ratio * 100 + "%");
      const readableChapters = task.book?.readable;
      const readyHint = task.status === "downloading" && readableChapters > 0
        ? ` · 可读 ${readableChapters} 章` : "";
      const label = task.note || (task.status === "ready" ? task.duplicate ? "书库中已有此书" : "已加入书库"
        : task.status === "error" ? task.error : task.status === "importing" ? "正在写入书库…"
        : task.status === "queued" ? "排队中"
        : task.status === "paused" ? `已保存 ${progress.done} / ${progress.total} 章`
        : progress ? `${progress.done} / ${progress.total} 章${readyHint}` : task.bookId ? "正在检查更新…" : "正在下载…");
      const readable = canOpenImport(task);
      if (row.dataset.status !== task.status || row.dataset.id !== (task.id || "") ||
          row.dataset.readable !== String(readable)) {
        row.dataset.readable = String(readable);
        row.dataset.status = task.status;
        row.dataset.id = task.id || "";
        row.innerHTML = `<div class="source-task-info"><strong title="${esc(title)}">${esc(title)}</strong><span role="status"></span></div>
          ${readable ? `<a class="primary-button" data-open-download href="${readLink(task)}">开始阅读</a>` : ""}
          ${task.status === "paused" || (task.status === "error" && !task.bookId) ? `<button class="secondary-button" data-retry>${progress?.done ? "继续下载" : "重试"}</button>` : ""}
          ${busy(task) ? "" : `<button class="icon-button" data-dismiss aria-label="关闭下载状态">${icon("close")}</button>`}`;
        const open = row.querySelector("[data-open-download]");
        if (open) open.onclick = event => { event.preventDefault(); openDownloaded(task); };
        const retry = row.querySelector("[data-retry]");
        if (retry) retry.onclick = () => startDownload({ ref: task.ref, title, parse: task.parse, book: task.bookId });
        const dismiss = row.querySelector("[data-dismiss]");
        if (dismiss) dismiss.onclick = () => {
          tasks.delete(task.ref);
          renderTask();
          if (task.id) post("/api/book-source/dismiss", { id: task.id }).catch(() => {});
        };
      }
      const status = row.querySelector('[role="status"]');
      if (status.textContent !== label) status.textContent = label;
    }
  }
  function readLink(value) {
    const added = value.updatedChapters;
    return `#/read/${encodeURIComponent(value.book.id)}${added ? `/${value.book.chapters.length - added + 1}` : ""}`;
  }
  async function openDownloaded(value) {
    if (!value?.book) return;
    try {
      await refresh();
      location.hash = readLink(value);
    } catch (error) {
      if (tasks.get(value.ref) === value) { value.note = "暂时无法打开，请重试。"; renderTask(); }
    }
  }
  async function monitor(task) {
    tasks.set(task.ref, task);
    renderTask();
    try {
      while (busy(task)) {
        await new Promise(resolve => setTimeout(resolve, task.status === "queued" ? 2000 : 800));
        Object.assign(task, await api("/api/book-source/task?id=" + encodeURIComponent(task.id)));
        renderTask();
      }
      if (task.status === "ready") await refresh().catch(() => {});
    } catch (error) {
      Object.assign(task, { status: "error", error: error.message });
      renderTask();
    }
    return task;
  }
  api("/api/book-source/task").then(data => {
    for (const task of data.tasks ?? (data.task ? [data.task] : [])) {
      if (tasks.has(task.ref)) continue;
      if (busy(task)) monitor(task);
      else if (!task.bookId || task.status === "paused") tasks.set(task.ref, task);
    }
    renderTask();
  }).catch(() => {});
  const status = (message, failed = false) => {
    const heading = $(".source-results-heading");
    heading.querySelector("[data-status]").textContent = message;
    heading.hidden = !message;
    const retry = heading.querySelector("[data-search-retry]");
    retry.hidden = !failed;
    retry.onclick = () => inFeed() ? loadFeed(false, true) : browsing ? discover() : search();
    heading.toggleAttribute("data-error", failed);
    if (sourceWeb) sourceWeb.hidden = !failed || searchForm.elements.provider.value !== "zlibrary";
  };
  function rowMarkup(items, empty) {
    if (browsing && items.length) return items.map(inFeed() ? feedEntry : (row, i) => rankEntry(row, i)).join("");
    if (isArxiv() && items.length) return items.map(paperRow).join("");
    if (isFanqie() && items.length) return items.map(searchEntry).join("");
    return items.length ? items.map((row, index) => `<button class="source-result" data-index="${index}">${sourceCover(row)}<span><strong>${esc(row.title || "未命名")}</strong><small>${esc([row.author, row.publisher, row.year].filter(Boolean).join(" · "))}</small><small>${esc([row.language, row.pages ? row.pages + " 页" : "", row.format?.toUpperCase(), row.size_mb ? row.size_mb + " MB" : ""].filter(Boolean).join(" · "))}</small></span><span>›</span></button>`).join("") : empty ? `<div class="empty-state still-water">${scene("buoy")}${esc(empty)}</div>` : "";
  }
  function renderRows(empty = "未找到书籍", prepared = null) {
    const ranked = browsing && !inFeed() && rows.length > 0;
    results.classList.toggle("novel-feed", inFeed() && rows.length > 0);
    expand.hidden = !ranked;
    const numbered = !browsing && isFanqie() && rows.length > 0;
    results.classList.toggle("novel-chart", ranked || numbered);
    results.classList.toggle("search-chart", numbered);
    if (!ranked) results.style.removeProperty("--rank-rows");
    if (!prepared) {
      results.innerHTML = rowMarkup(rows, empty);
      if (!isFanqie() && !browsing) translation.results(results, rows);
      if (ranked) showRanks();
      return;
    }
    results.replaceChildren(...prepared.childNodes);
    if (ranked) showRanks();
    if (rows.length && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
      results.animate([{ opacity: 0.62 }, { opacity: 1 }], { duration: 200, easing: "ease-out" });
    }
  }
  async function prepareRows(items, empty) {
    const batch = document.createElement("div");
    batch.innerHTML = rowMarkup(items, empty);
    const images = [...batch.querySelectorAll("[data-source-cover]")].slice(0, browsing && isMall() ? 8 : items.length);
    if (!images.length) return batch;
    const covers = images.map(async image => {
      const cover = image.parentElement;
      cover.classList.add("source-cover-pending");
      image.loading = "eager";
      try {
        await image.decode();
        cover.classList.remove("source-cover-pending");
      } catch {
        image.remove();
      }
    });
    let timeout;
    // Keep the original image nodes when swapping so cover URLs aren't fetched twice.
    await Promise.race([Promise.all(covers), new Promise(resolve => { timeout = setTimeout(resolve, 2500); })]);
    clearTimeout(timeout);
    for (const image of batch.querySelectorAll(".source-cover-pending img")) {
      image.classList.add("source-cover-late");
    }
    return batch;
  }
  async function fillFacts(candidates, list=rows, host=results) {
    const pending = new Map(candidates.filter(row => isNovel(row) && (!row.cover || !row.words || !row.rating)).slice(0, 10).map(row => [row.ref, row]));
    const refs = [...pending.keys()];
    if (!refs.length) return;
    try {
      const data = await post("/api/book-source/query", { operation: "facts", provider: "fanqie", refs });
      for (const fact of data.rows) {
        if (host !== results && list !== writer?.rows) return;
        if (host === results) list = rows;
        const index = list.findIndex(row => row.ref === fact.ref);
        const row = list[index];
        if (!row || pending.get(fact.ref) !== row) continue;
        const previousCover = row.cover;
        Object.assign(row, fact);
        const card = host.querySelector(`[data-index="${index}"]`);
        if (!card) continue;
        card.querySelector("[data-novel-facts]").innerHTML = browsing && host === results ? chartFacts(row) : novelFacts(row);
        if (row.cover !== previousCover && !card.querySelector("img")) {
          const cover = card.querySelector(".source-cover");
          cover.classList.remove("source-cover-pending");
          cover.insertAdjacentHTML("beforeend", coverImage(row));
        }
      }
    } catch { /* Optional facts must not block the results. */ }
  }
  const writerHitBox = $("[data-writer-hit]"), writerPage = $("[data-writer-page]");
  const writerList = $("[data-writer-list]"), writerMore = $("[data-writer-more]");
  const writerHref = id => "#/source/writer/" + id;
  const validWriter = id => /^[1-9][0-9]{0,23}$/.test(id);
  const writerState = id => ({id, rows:[], scroll:0});
  let writerHit, writer;

  function byline(info, total) {
    const avatar = info.avatar ? `<img data-source-cover src="/api/book-source/cover?url=${encodeURIComponent(info.avatar)}" alt="">` : "";
    const meta = [total == null ? "作者" : total+" 部作品", info.fans && info.fans+" 粉丝"].filter(Boolean);
    return `<span class="writer-avatar" aria-hidden="true">${esc(Array.from(info.name)[0])}${avatar}</span>
      <span class="writer-copy"><strong>${esc(info.name)}</strong><small>${esc(meta.join(" · "))}</small>
      ${info.description ? `<span>${esc(info.description)}</span>` : ""}</span>`;
  }
  function setWriterHit(info) {
    writerHit = info && validWriter(info.id) ? info : null;
    writerHitBox.hidden = !writerHit;
    writerHitBox.innerHTML = writerHit ? `<a href="${writerHref(info.id)}" class="writer-hit">
      ${byline(info)}<span class="writer-link">查看作品${icon("forward")}</span></a>` : "";
  }
  async function lookupWriter(query, ref, version) {
    try {
      const result = await post("/api/book-source/query", {provider:"fanqie", operation:"writerLookup", query, ref});
      if ((version !== revision && (browsing || !isFanqie() || submittedQuery?.trim() !== query)) || !result.author) return;
      const offset = scroller.scrollTop;
      setWriterHit(result.author);
      if (!rows.length) results.replaceChildren();
      if (offset > 0 && writerHitBox.getBoundingClientRect().bottom < scroller.getBoundingClientRect().top &&
          !page.hidden && !$("[data-catalog]").hidden) scroller.scrollTop = offset + writerHitBox.offsetHeight;
    } catch { /* Missing author information should not hide book results. */ }
  }
  function addWorks(target, data) {
    target.info = data.author || target.info;
    target.total = data.total;
    target.cursor = data.next_cursor;
    const known = new Set(target.rows.map(row=>row.ref));
    const added = [];
    for (const row of data.rows) {
      if (known.has(row.ref)) continue;
      known.add(row.ref);
      added.push({...row, author:target.info.name});
    }
    target.rows.push(...added);
    return added;
  }
  function renderWorks(target) {
    if (writer !== target || writerPage.hidden) return;
    const {info, total, rows:works, loading, error} = target;
    $("[data-writer-heading]").innerHTML = info || target.preview ? byline(info || target.preview, total) : "";
    writerList.innerHTML = works.map((row,i) => searchEntry({...row,author:""}, i)).join("");
    $("[data-writer-status]").textContent = loading ? "正在加载作品…" : error || (works.length ? "" : "暂无公开作品");
    writerMore.hidden = loading || (!target.cursor && !error);
    writerMore.textContent = error ? "重试" : "更多作品";
  }
  async function loadWorks(target) {
    if (target.loading) return;
    target.loading = true;
    target.error = "";
    renderWorks(target);
    try {
      const data = await post("/api/book-source/query", {
        operation:"writerBooks", provider:"fanqie", id:target.id, cursor:target.cursor,
      });
      const added = addWorks(target, data);
      if (target === writer) fillFacts(added, target.rows, writerList);
    } catch (error) { target.error = error.message; }
    finally { target.loading = false; renderWorks(target); }
  }
  function showWriter(id) {
    if (!$("[data-catalog]").hidden) listScroll = scroller.scrollTop;
    $("[data-catalog]").hidden = true;
    $("[data-detail-page]").hidden = true;
    writerPage.hidden = false;
    observe();
    if (writer?.id !== id) writer = writerState(id);
    if (!writer.info && writerHit?.id === id) writer.preview = writerHit;
    $(".writer-back span").textContent = submittedQuery && !submittedQuery.startsWith("http") ? "返回搜索结果" : "返回找书";
    if (writer.info || writer.loading) renderWorks(writer);
    else loadWorks(writer);
    $(".writer-back").focus({preventScroll:true});
    scroller.scrollTop = writer.scroll;
  }
  writerMore.onclick = () => loadWorks(writer);
  writerList.onclick = event => {
    const button = event.target.closest("[data-index]");
    if (!button) return;
    const row = writer.rows[Number(button.dataset.index)];
    location.hash = "#/source/book/" + encodeURIComponent(row.ref) + "/writer/" + writer.id;
  };

  async function discover(offset = 0, rotating = false) {
    if (!rotating) listScroll = scroller.scrollTop = 0;
    setWriterHit(null);
    browsing = true;
    cursor = undefined;
    expanded = false;
    expand.hidden = true;
    for (const button of page.querySelectorAll("[data-board]"))
      button.setAttribute("aria-pressed", String(button.dataset.board === board));
    $("[data-feed-prefs]").hidden = !inFeed();
    $("[data-discovery] .source-rank-controls").hidden = isMall() || inFeed();
    const group = $("[data-rank-group]"), category = $("[data-rank-category]");
    $("[data-discovery]").hidden = false;
    $("[data-source-back]").textContent = inFeed() ? "返回推荐" : "返回榜单";
    $("[data-return-rank]").hidden = true;
    moreButton.hidden = true;
    searchButton.disabled = moreButton.disabled = false;
    if (!rotating) {
      nextRankOffset = undefined;
      rankNext.hidden = true;
      feed.release(rows);
      rows = [];
      renderRows("");
    }
    if (inFeed()) return loadFeed(false, rotating);
    const version = ++revision;
    rankNext.setAttribute("aria-disabled", "true");
    rankNext.setAttribute("aria-busy", "true");
    feedFooter();
    status(rotating ? "" : "正在加载榜单…");
    try {
      const value = isMall() ? "" : category.value;
      const result = await post("/api/book-source/query", { operation: "discover", provider: "fanqie", group: group.value, board, category: value, offset });
      if (version !== revision) return;
      const empty = isMall() ? "暂无上榜作品" : "这个题材暂无上榜作品";
      result.rows.forEach((row, i) => {
        if (!Number.isInteger(row.rank)) row.rank = offset + i + 1;
      });
      const prepared = await prepareRows(result.rows, empty);
      if (version !== revision) return;
      category.replaceChildren(new Option("默认题材", ""), ...result.categories.map(item => new Option(item.name, item.id)));
      const active = value || result.categories.find(item => item.name === result.rows[0]?.category)?.id;
      category.value = [...category.options].some(option => option.value === active) ? active : "";
      refreshDropdown(category);
      rows = result.rows;
      nextRankOffset = result.next_offset;
      rankNext.hidden = !Number.isInteger(nextRankOffset);
      renderRows(empty, prepared);
      if (!isMall()) fillFacts(rows);
      status("");
    } catch (error) {
      if (version === revision) status(error.message, true);
    } finally {
      if (version === revision) {
        rankNext.removeAttribute("aria-disabled");
        rankNext.removeAttribute("aria-busy");
      }
    }
  }
  async function search(more = false) {
    translation.close();
    const version = ++revision, form = searchForm;
    const provider = form.elements.provider.value;
    if (!more) {
      listScroll = scroller.scrollTop = 0;
      submittedQuery = form.elements.query.value;
      setWriterHit(null);
      writer = null;
    }
    if (isFanqie() && !submittedQuery.trim()) return discover();
    if (inFeed()) feed.release(rows);
    browsing = false;
    feedFooter();
    $("[data-return-rank]").lastChild.textContent = feedBoard() ? "返回推荐" : "返回榜单";
    rankNext.removeAttribute("aria-busy");
    rankNext.removeAttribute("aria-disabled");
    if (!more) {
      // A new query supersedes both the old results and their empty state.
      rows = [];
      cursor = undefined;
      moreButton.hidden = true;
      renderRows("");
    }
    $("[data-discovery]").hidden = true;
    $("[data-return-rank]").hidden = !isFanqie();
    $("[data-source-back]").textContent = "返回搜索结果";
    searchButton.disabled = moreButton.disabled = true;
    status("正在搜索…");
    try {
      const result = await post("/api/book-source/query", {
        operation: "search",
        ...(provider === "arxiv" ? {
          provider, query: submittedQuery, field: form.elements.field.value,
          category: form.elements.category.value, sort: form.elements.sort.value,
          ...(more ? { cursor } : {}),
        } : provider === "fanqie" ? { provider, query: submittedQuery, ...(more ? { cursor } : {}) } : more ? { cursor } : {
          query: form.elements.query.value, format: form.elements.format.value,
          author: form.elements.author.value, language: form.elements.language.value,
          exact: form.elements.exact.checked,
        }),
      });
      if (version !== revision) return;
      const empty = isArxiv() ? "未找到论文" : "未找到书籍";
      if (isFanqie() && !more && result.author) {
        setWriterHit(result.author);
        if (result.total != null) {
          writer = writerState(result.author.id);
          addWorks(writer, result);
          result.rows = [];
        }
      }
      const known = new Set(rows.map(row => row.ref));
      rows = more ? [...rows, ...result.rows.filter(row => !known.has(row.ref))] : result.rows;
      cursor = result.next_cursor;
      $("[data-more]").hidden = !cursor;
      renderRows(writerHit && !rows.length ? "" : empty);
      if (isFanqie()) {
        fillFacts(result.rows);
        const term = submittedQuery.trim();
        if (result.author && result.total != null) {
          moreButton.hidden = true;
          cursor = undefined;
          location.hash = writerHref(result.author.id);
          fillFacts(writer.rows, writer.rows, writerList);
        } else if (!writerHit && !/^https?:/.test(term)) {
          const match = rows.find(row=>row.author === term) || library().find(row=>row.author === term);
          if (!more || match) lookupWriter(term, match?.ref, version);
        }
      }
      if (isArxiv()) {
        status(rows.length ? `${submittedQuery.trim() ? "检索结果" : "近期收录"} · ${rows.length} 篇　${result.index || "arXiv"}` : "");
      } else status(rows.length && provider === "zlibrary" ? `${rows.length} 个版本` : "");
    } catch (error) { if (version === revision) status(error.message, true); }
    finally {
      if (version === revision) searchButton.disabled = moreButton.disabled = false;
    }
  }
  // A slow recent-papers feed should never block a newly typed search.
  searchForm.elements.query.oninput = () => {
    if (searchForm.elements.query.value !== submittedQuery) searchButton.disabled = false;
  };
  searchForm.onsubmit = event => { event.preventDefault(); search(); };
  moreButton.onclick = () => search(true);
  $("[data-rank-category]").onchange = () => discover();
  rankNext.onclick = () => {
    if (rankNext.getAttribute("aria-disabled") === "true") return;
    if (!matchMedia("(prefers-reduced-motion: reduce)").matches) {
      rankNext.querySelector("svg").animate(
        [{ transform: "rotate(0deg)" }, { transform: "rotate(360deg)" }],
        { duration: 550, easing: "ease-out" },
      );
    }
    discover(nextRankOffset, true);
  };
  $("[data-rank-group]").onchange = () => { const category = $("[data-rank-category]"); category.value = ""; refreshDropdown(category); discover(); };
  $("[data-return-rank]").onclick = () => { searchForm.elements.query.value = ""; discover(); };
  const savedProvider = localStorage.getItem("book-source-provider");
  searchForm.elements.provider.value = ["arxiv", "zlibrary"].includes(savedProvider) ? savedProvider : "fanqie";
  refreshDropdown(searchForm.elements.provider);
  $(".paper-filters").onchange = () => search();
  function recentBooks(book) {
    const key = provider.value;
    let recent = recentlyViewed.get(key) || [];
    if (book?.title) {
      recent = [{ ref:book.ref, title:book.title }, ...recent.filter(item => item.ref !== book.ref)].slice(0, 6);
      recentlyViewed.set(key, recent);
    }
    const host = rail.querySelector("[data-recent-books]");
    host.innerHTML = recent.length ? `<div class="recent-heading"><h2 class="rail-section-title">最近查看</h2>
      <button type="button" class="icon-button" title="清空最近查看" aria-label="清空最近查看">${icon("close")}</button></div>
      ${recent.map(item => `<a href="#/source/book/${encodeURIComponent(item.ref)}" title="${esc(item.title)}">${esc(item.title)}</a>`).join("")}` : "";
    if (recent.length) host.querySelector("button").onclick = () => {
      recentlyViewed.delete(key);
      recentBooks();
      rail.querySelector("[aria-pressed=true]").focus();
    };
  }
  const smallScreen = matchMedia("(max-width: 760px)");
  function updateHeading() {
    $(".page-heading h1").textContent = smallScreen.matches
      ? (isArxiv() ? "找论文" : "找书") : provider.selectedOptions[0].label;
  }
  smallScreen.addEventListener("change", updateHeading);
  function providerFields() {
    translation.updateQuery();
    const fanqie = isFanqie(), paper = isArxiv();
    page.dataset.provider = searchForm.elements.provider.value;
    $(".discovery-sky").innerHTML = scene(paper ? "observatory" : "headland");
    updateHeading();
    for (const button of rail.querySelectorAll("[data-provider-key]"))
      button.setAttribute("aria-pressed", String(button.dataset.providerKey === provider.value));
    recentBooks();
    searchForm.elements.query.placeholder = paper ? "标题、作者、编号或链接" : fanqie ? "书名、作者或链接" : "书名、作者或 ISBN";
    searchForm.elements.query.setAttribute("aria-label", paper ? "搜索论文" : "搜索书籍");
    $(".source-filters").hidden = fanqie || paper;
    $(".paper-filters").hidden = !paper;
  }
  providerFields();
  rail.addEventListener("click", event => {
    const button = event.target.closest("[data-provider-key]");
    if (!button) return;
    const value = button.dataset.providerKey;
    if (provider.value !== value) {
      provider.value = value;
      refreshDropdown(provider);
      provider.onchange();
    } else if ($("[data-catalog]").hidden) location.hash = "#/source";
    else focusSearch();
  });
  provider.onchange = () => {
    translation.close();
    const from = page.dataset.provider;
    const wasDetail = $("[data-catalog]").hidden;
    if (!wasDetail) listScroll = scroller.scrollTop;
    catalogs.set(from, {
      query:query.value, rows, selected, cursor, submittedQuery, listScroll, browsing, writerHit, writer,
      nextRankOffset, expanded, status:$("[data-status]").textContent,
      ready: (inFeed() && rows.length > 0) ||
        (!moreButton.disabled && !rankNext.hasAttribute("aria-busy") && !$(".source-results-heading").hasAttribute("data-error")),
    });
    localStorage.setItem("book-source-provider", provider.value);
    const saved = catalogs.get(provider.value);
    revision++;
    detailRevision++;
    query.value = saved?.query || "";
    rows = saved?.rows || [];
    selected = saved?.selected;
    writer = saved?.writer;
    setWriterHit(saved?.writerHit);
    writerPage.hidden = true;
    cursor = saved?.cursor;
    submittedQuery = saved?.submittedQuery;
    listScroll = saved?.listScroll || 0;
    expanded = saved?.expanded || false;
    nextRankOffset = saved?.nextRankOffset;
    browsing = saved?.browsing || false;
    rankNext.hidden = !inFeed() && !Number.isInteger(nextRankOffset);
    rankNext.removeAttribute("aria-busy");
    rankNext.removeAttribute("aria-disabled");
    moreButton.hidden = !cursor;
    searchButton.disabled = moreButton.disabled = false;
    providerFields();
    $("[data-discovery]").hidden = !browsing;
    $("[data-return-rank]").hidden = !isFanqie() || browsing;
    $("[data-source-back]").textContent = inFeed() ? "返回推荐" : browsing ? "返回榜单" : "返回搜索结果";
    $("[data-detail-page]").hidden = true;
    $("[data-catalog]").hidden = false;
    const empty = submittedQuery === undefined && !browsing ? "" : browsing ? "暂无上榜作品" : isArxiv() ? "未找到论文" : "未找到书籍";
    renderRows(inFeed() ? emptyFeed() : writerHit ? "" : empty);
    feedFooter();
    status(saved?.ready ? saved.status : "");
    if (wasDetail) location.hash = "#/source";
    if (!saved?.ready) {
      if (browsing || (!saved && isFanqie())) discover();
      else if (isArxiv() || submittedQuery !== undefined) search();
    }
    scroller.scrollTop = listScroll;
    renewFeed();
  };
  function focusSearch() {
    if ($("[data-catalog]").hidden) {
      window.addEventListener("hashchange", () => requestAnimationFrame(focusSearch), {once:true});
      location.hash = "#/source";
    } else {
      listScroll = scroller.scrollTop = 0;
      query.focus({preventScroll:true});
      query.select();
    }
  }
  function leave() {
    feed.flush();
    translation.close();
    if (!$("[data-catalog]").hidden) listScroll = scroller.scrollTop;
    if (!writerPage.hidden && writer) writer.scroll = scroller.scrollTop;
    detailRevision++;
  }
  function reindexFeed(start) {
    for (let i = start; i < rows.length; i++)
      results.children[i].querySelector("[data-index]").dataset.index = i;
  }
  results.onclick = async event => {
    const action = event.target.closest("[data-like], [data-hide], [data-feed-options]");
    if (action && inFeed()) {
      const entry = action.closest(".feed-book");
      const row = rows[Number(entry.querySelector("[data-index]").dataset.index)];
      feed.seen(row);
      if (action.hasAttribute("data-feed-options")) return controls.options(row);
      action.disabled = true;
      try {
        if (action.hasAttribute("data-like")) {
          await feed.record(row, feed.liked(row.ref) ? null : "like");
          action.setAttribute("aria-pressed", String(feed.liked(row.ref)));
          return;
        }
        const undo = await feed.record(row, "hide");
        const index = rows.indexOf(row), current = rows;
        if (!entry.isConnected || index < 0) return;
        rows.splice(index, 1);
        entry.remove();
        reindexFeed(index);
        results.children[Math.min(index, rows.length - 1)]?.querySelector("[data-hide]").focus({preventScroll:true});
        toast("已隐藏这本书", {undo: async () => {
          try { await undo(); } catch (error) { warn(error.message); return; }
          if (current !== rows) return;
          rows.splice(index, 0, row);
          if (rows.length === 1) renderRows();
          else {
            results.insertBefore(entry, results.children[index] || null);
            reindexFeed(index);
          }
          feedFooter();
        }});
        if (!rows.length) {
          renderRows(emptyFeed());
          feedFooter();
          loadFeed(false);
        }
      } catch (error) { warn(error.message); }
      finally { action.disabled = false; }
      return;
    }
    const button = event.target.closest("[data-index]");
    if (!button) return;
    const selection = window.getSelection();
    if (!isFanqie() && !selection?.isCollapsed && button.contains(selection?.anchorNode)) return;
    const row = rows[Number(button.dataset.index)];
    if (inFeed()) feed.seen(row);
    location.hash = "#/source/book/" + encodeURIComponent(row.ref);
  };
  async function showDetail(ref, writerId) {
    translation.close();
    const fromWriter = !!writerId && writer?.id === writerId;
    const list = fromWriter ? writer.rows : rows;
    if (!writerPage.hidden && writer) writer.scroll = scroller.scrollTop;
    writerPage.hidden = true;
    $(".source-back").href = writerId ? writerHref(writerId) : "#/source";
    $("[data-source-back]").textContent = writerId ? "返回作者作品" : inFeed() ? "返回推荐" : browsing ? "返回榜单" : "返回搜索结果";
    const row = list.find(row => row.ref === ref) || { ref };
    if (!$("[data-catalog]").hidden && !page.hidden) listScroll = scroller.scrollTop;
    selected = row;
    const index = list.indexOf(row);
    const siblings = $("[data-siblings]");
    const count = !fromWriter && browsing && isMall() && !expanded ? Math.min(8,list.length) : list.length;
    siblings.hidden = index < 0 || index >= count || count < 2;
    siblings.querySelector("span").textContent = `${index + 1} / ${count}`;
    for (const button of siblings.querySelectorAll("[data-step]")) {
      const target = index + Number(button.dataset.step);
      button.disabled = target < 0 || target >= count;
      button.onclick = () => { location.hash = "#/source/book/" + encodeURIComponent(list[target].ref) + (fromWriter ? "/writer/" + writerId : ""); };
    }
    const version = ++detailRevision;
    $("[data-catalog]").hidden = true;
    observe();
    $("[data-detail-page]").hidden = false;
    $("[data-detail]").innerHTML = '<p role="status">正在加载…</p>';
    $("[data-detail-status]").textContent = "";
    page.closest(".workspace-main").scrollTop = 0;
    try {
      const [detail, supportedFormats] = await Promise.all([
        post("/api/book-source/query", { operation: "details", ref }), formats(),
      ]);
      if (version !== detailRevision || page.hidden || $("[data-detail-page]").hidden) return;
      const format = (detail.format || row.format || "").toLowerCase();
      const book = { ...row, ...detail };
      recentBooks(book);
      if (isNovel(book)) {
        feed.seen(row);
        setTimeout(() => {
          if (version === detailRevision && !document.hidden && !page.hidden)
            feed.record(book, "view").catch(error => warn(error.message));
        }, 2000);
      }
      const authorLabel = isNovel(book) && validWriter(book.writerId) && (!writerId || writerId === book.writerId)
        ? `<a class="writer-name" href="${writerHref(book.writerId)}">${esc(book.author)}</a>`
        : `<span>${esc(book.author)}</span>`;
      const tooLarge = Number(book.size_mb) > 200;
      const canImport = !!supportedFormats?.has(format) && !tooLarge;
      const controls = `<div class="source-acquire"><button data-download data-available="${canImport}" class="primary-button" ${canImport ? "" : "disabled"}>${canImport ? icon("import") + "下载导入" : tooLarge ? "超过 200 MB" : supportedFormats ? "暂不支持此格式" : "暂时无法确认格式"}</button>${!supportedFormats ? '<button data-retry-formats class="secondary-button">重试</button>' : ""}<label ${canImport && !isNovel(book) ? "" : "hidden"}><input type="checkbox" class="ui-switch" role="switch" data-parse ${["pdf", "txt", "djvu"].includes(format) ? "checked" : ""}>文档解析</label></div>`;
      $("[data-detail]").innerHTML = ref.startsWith("arxiv:") ? paperDetail(book, controls) : `<div class="source-detail-hero">${sourceCover(book, true)}<div class="source-detail-title"><h1 tabindex="-1">${esc(book.title || "未命名")}</h1>${book.author || (isNovel(book) && book.rating) ? `<p class="source-author">${book.author ? authorLabel : ""}${isNovel(book) ? ratingBadge(book.rating) : ""}</p>` : ""}${controls}</div></div><div class="source-detail-body">${metadataHTML(book)}</div>`;
      if (!isNovel(book)) translation.detail($("[data-detail]"), book);
      $("[data-download]").onclick = () => canOpenImport(tasks.get(ref)) ? openDownloaded(tasks.get(ref)) : download({ ...book, ref });
      const retry = $("[data-retry-formats]");
      if (retry) retry.onclick = () => showDetail(ref, writerId);
      renderTask();
      $("[data-detail] h1").focus({ preventScroll: true });
    } catch (error) {
      if (version !== detailRevision) return;
      $("[data-detail]").innerHTML = `<p role="status">${esc(error.message)}</p><button class="secondary-button">重试</button>`;
      $("[data-detail] button").onclick = () => showDetail(ref, writerId);
    }
  }
  async function download(row) {
    if (busy(tasks.get(row.ref))) return;
    if (isNovel(row)) feed.reading(row);
    await startDownload({ ref: row.ref, title: row.title, parse: $("[data-parse]").checked });
  }
  async function startDownload(payload) {
    if (busy(tasks.get(payload.ref))) throw new Error("这本书正在下载或更新。");
    const task = { ref: payload.ref, title: payload.title, parse: payload.parse, bookId: payload.book, status: "starting" };
    tasks.set(task.ref, task);
    renderTask();
    try {
      Object.assign(task, await post("/api/book-source/download", payload));
    } catch (error) {
      Object.assign(task, { status: "error", error: error.message });
    }
    return monitor(task);
  }
  return {
    focusSearch, leave, preferences: controls.preferences, reading: feed.reading,
    async update(book) {
      const result = await startDownload({ ref: book.sourceRef, book: book.id });
      if (result?.status === "error") throw new Error(result.error);
      return result?.updatedChapters ? { count: result.updatedChapters, href: readLink(result) } : { count: 0 };
    },
    open(parts = []) {
      if (parts[0] === "book" && parts[1]) {
        try { showDetail(decodeURIComponent(parts[1]), parts[2] === "writer" && validWriter(parts[3]) ? parts[3] : null); }
        catch { location.hash = "#/source"; }
        return;
      }
      translation.close();
      detailRevision++;
      if (parts[0] === "writer" && validWriter(parts[1])) return showWriter(parts[1]);
      const fromWriter = !writerPage.hidden;
      if (fromWriter && writer) writer.scroll = scroller.scrollTop;
      writerPage.hidden = true;
      $("[data-catalog]").hidden = false;
      $("[data-detail-page]").hidden = true;
      if (isArxiv() && submittedQuery === undefined) search();
      if (isFanqie() && !browsing && !submittedQuery) discover();
      else renewFeed();
      observe();
      const button = fromWriter ? writerHitBox.querySelector("a") : [...$("[data-results]").querySelectorAll("[data-index]")].find(button => rows[Number(button.dataset.index)]?.ref === selected?.ref);
      (button || $("[data-search] input")).focus({ preventScroll: true });
      requestAnimationFrame(() => {
        if (page.hidden || $("[data-catalog]").hidden) return;
        scroller.scrollTop = listScroll;
        // After moving between details, the focused result may be outside the old viewport.
        if (button?.offsetHeight) {
          const rect = button.getBoundingClientRect();
          const viewport = scroller.getBoundingClientRect();
          if (rect.bottom < viewport.top + 80 || rect.top > viewport.bottom)
            button.scrollIntoView({ block:"center" });
        }
      });
    },
  };
}
