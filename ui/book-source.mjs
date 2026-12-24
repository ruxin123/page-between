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

const boards = [["recommend", "推荐榜"], ["finished", "完本榜"], ["peak", "巅峰榜"], ["1", "新书榜"], ["2", "阅读榜"]];
const rankEntry = (row, index) => `<button class="source-result ranked-book" data-index="${index}">
  <span class="rank-number" aria-label="第 ${row.rank} 名">${String(row.rank).padStart(2, "0")}</span>
  ${sourceCover(row)}
  <span class="rank-copy"><strong>${esc(row.title)}</strong>
    <small>${esc([row.author, row.category].filter(Boolean).join(" · "))}</small>
    <small data-novel-facts>${ratingBadge(row.rating)}${esc(row.audience || wordsLabel(row.words))}</small>
  </span>
</button>`;

const choice = (attributes, options) => `<div class="source-choice"><select ${attributes}>${options}</select></div>`;

function metadataText(value) {
  if (Array.isArray(value)) return value.map(metadataText).filter(Boolean).join("、");
  if (value && typeof value === "object") return metadataText(value.name ?? value.title ?? value.value ?? value.rating ?? value.score);
  return value == null ? "" : String(value);
}
export function metadataHTML(detail) {
  const fields = [["出版社", detail.publisher], ["年份", detail.year], ["语言", detail.language], ["页数", detail.pages], ["章节", detail.chapter_count], ["字数", wordsLabel(detail.words)], ["状态", serialLabel(detail.serial)], ["文件", [detail.format?.toUpperCase(), detail.size_mb ? detail.size_mb + " MB" : ""].filter(Boolean).join(" · ")], ["ISBN", detail.isbn], ["系列", detail.series], ["版次", detail.edition], ["译者", detail.translator], ["分类", detail.categories || detail.category], ["评分", isNovel(detail) ? "" : detail.rating]];
  const facts = fields.map(([name, value]) => [name, metadataText(value)]).filter(([, value]) => value);
  return `<dl class="source-metadata">${facts.map(([name, value]) => `<div><dt>${name}</dt><dd>${esc(value)}</dd></div>`).join("")}</dl>${detail.description ? `<section class="source-description"><h2>简介</h2><p>${esc(detail.description)}</p></section>${detail.description_truncated ? '<span class="source-excerpt">简介节选</span>' : ""}` : ""}`;
}

export function createBookSource({ api, post, refresh }) {
  const page = document.getElementById("book-source-view");
  const native = window.webkit?.messageHandlers?.appNative;
  page.innerHTML = `<div data-catalog>
    <form data-search class="source-search">
      <div class="discovery-banner">
        <div class="discovery-sky" aria-hidden="true"></div>
        <header class="page-heading"><div><h1>找书</h1></div><a class="secondary-button" href="#/settings/source">书源设置</a></header>
        <div class="search-field source-combo">
          ${choice('name="provider" aria-label="书源"', '<option value="zlibrary">Z-Library</option><option value="fanqie">番茄小说</option><option value="arxiv">arXiv 论文</option>')}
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
        <button type="button" data-rank-next class="source-refresh" hidden>${icon("refresh")}<span>换一批</span></button>
      </div>
      <div class="filter-chips source-rank-controls" role="group" aria-label="推荐筛选">
        ${choice('data-rank-group aria-label="频道"', '<option value="1">男生频道</option><option value="0">女生频道</option>')}
        ${choice('data-rank-category aria-label="题材"', '<option value="">全部题材</option>')}
      </div>
    </div><button type="button" data-return-rank class="secondary-button" hidden>${icon("back")}返回推荐</button>
    <div class="source-results-heading" hidden><p data-status role="status" aria-live="polite"></p>${native ? '<button type="button" data-source-web class="secondary-button" hidden>打开书源网页</button>' : ''}</div><div class="source-browser"><div data-results></div></div><button data-more hidden class="secondary-button">更多结果</button></div><article data-detail-page class="source-detail-page" hidden><a class="source-back" href="#/source">${icon("back")}<span data-source-back>返回搜索结果</span></a><div data-detail></div><p data-detail-status role="status" aria-live="polite"></p></article>`;
  const $ = (selector) => page.querySelector(selector);
  page.addEventListener("error", event => {
    if (event.target.matches?.("[data-source-cover]")) event.target.remove();
  }, true);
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
  const searchButton = searchForm.querySelector('button[type="submit"]');
  const moreButton = $("[data-more]");
  const rankNext = $("[data-rank-next]");
  const results = $("[data-results]");
  const expand = $("[data-rank-expand]");
  let nextRankOffset, board = "recommend", expanded = false;
  const isMall = () => !["1", "2"].includes(board);
  function showRanks() {
    expand.hidden = rows.length <= 8 || !isMall();
    expand.setAttribute("aria-expanded", String(expanded));
    expand.innerHTML = (expanded ? "收起榜单" : "完整榜单") + icon(expanded ? "down" : "forward");
    results.style.setProperty("--rank-rows", Math.ceil((expanded ? rows.length : Math.min(rows.length, 8)) / 2));
    [...results.children].forEach((item, i) => { item.hidden = !expanded && i >= 8; });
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
      if (tasks.get(value.ref) === value) { value.note = "书库刷新未完成，请再次点击开始阅读。"; renderTask(); }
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
    heading.toggleAttribute("data-error", failed);
    if (sourceWeb) sourceWeb.hidden = !failed || searchForm.elements.provider.value !== "zlibrary";
  };
  function rowMarkup(items, empty) {
    if (browsing && isMall() && items.length) return items.map(rankEntry).join("");
    if (isArxiv() && items.length) return items.map(paperRow).join("");
    return items.length ? items.map((row, index) => isNovel(row)
      ? `<button class="source-result source-novel" data-index="${index}">${sourceCover(row)}<span class="source-novel-copy"><strong>${Number.isInteger(row.rank) ? `<span class="source-place" aria-label="第 ${row.rank} 名">${String(row.rank).padStart(2, "0")}</span>` : ""}${esc(row.title)}</strong><small>${esc([row.author, row.category].filter(Boolean).join(" · "))}</small><small data-novel-facts>${novelFacts(row)}</small></span></button>`
      : `<button class="source-result" data-index="${index}">${sourceCover(row)}<span><strong>${esc(row.title || "未命名")}</strong><small>${esc([row.author, row.publisher, row.year].filter(Boolean).join(" · "))}</small><small>${esc([row.language, row.pages ? row.pages + " 页" : "", row.format?.toUpperCase(), row.size_mb ? row.size_mb + " MB" : ""].filter(Boolean).join(" · "))}</small></span><span>›</span></button>`).join("") : empty ? `<div class="empty-state still-water">${scene("buoy")}${esc(empty)}</div>` : "";
  }
  function renderRows(empty = "未找到书籍", prepared = null) {
    const ranked = browsing && isMall() && rows.length > 0;
    results.classList.toggle("novel-chart", ranked);
    results.classList.toggle("source-novel-grid", !ranked && isFanqie() && rows.length > 0);
    if (!prepared) {
      results.innerHTML = rowMarkup(rows, empty);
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
  async function fillFacts(candidates) {
    const pending = new Map(candidates.filter(row => isNovel(row) && (!row.cover || !row.words || !row.rating)).slice(0, 10).map(row => [row.ref, row]));
    const refs = [...pending.keys()];
    if (!refs.length) return;
    try {
      const data = await post("/api/book-source/query", { operation: "facts", provider: "fanqie", refs });
      for (const fact of data.rows) {
        const index = rows.findIndex(row => row.ref === fact.ref);
        const row = rows[index];
        if (!row || pending.get(fact.ref) !== row) continue;
        const previousCover = row.cover;
        Object.assign(row, fact);
        const card = $(`[data-results] [data-index="${index}"]`);
        if (!card) continue;
        card.querySelector("[data-novel-facts]").innerHTML = novelFacts(row);
        if (row.cover !== previousCover && !card.querySelector("img")) {
          const cover = card.querySelector(".source-cover");
          cover.classList.remove("source-cover-pending");
          cover.insertAdjacentHTML("beforeend", coverImage(row));
        }
      }
    } catch { /* Optional facts must not block the results. */ }
  }
  async function discover(offset = 0, rotating = false) {
    browsing = true;
    const version = ++revision;
    expanded = false;
    expand.hidden = true;
    for (const button of page.querySelectorAll("[data-board]"))
      button.setAttribute("aria-pressed", String(button.dataset.board === board));
    $("[data-discovery] .source-rank-controls").hidden = isMall();
    const group = $("[data-rank-group]"), category = $("[data-rank-category]");
    $("[data-discovery]").hidden = false;
    $("[data-source-back]").textContent = "返回推荐";
    $("[data-return-rank]").hidden = true;
    moreButton.hidden = true;
    searchButton.disabled = false;
    rankNext.setAttribute("aria-disabled", "true");
    rankNext.setAttribute("aria-busy", "true");
    if (!rotating) {
      nextRankOffset = undefined;
      rankNext.hidden = true;
      rows = [];
      renderRows("");
    }
    status(rotating ? "" : "正在加载推荐…");
    try {
      const value = isMall() ? "" : category.value;
      const result = await post("/api/book-source/query", { operation: "discover", provider: "fanqie", group: group.value, board, category: value, offset });
      if (version !== revision) return;
      const empty = isMall() ? "暂无上榜作品" : "这个题材暂无上榜作品";
      const prepared = await prepareRows(result.rows, empty);
      if (version !== revision) return;
      category.replaceChildren(new Option("全部题材", ""), ...result.categories.map(item => new Option(item.name, item.id)));
      category.value = [...category.options].some(option => option.value === value) ? value : "";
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
    const version = ++revision, form = searchForm;
    const provider = form.elements.provider.value;
    if (!more) submittedQuery = form.elements.query.value;
    if (isFanqie() && !submittedQuery.trim()) return discover();
    browsing = false;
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
      const prepared = !more && provider === "fanqie" ? await prepareRows(result.rows, empty) : null;
      if (version !== revision) return;
      const known = new Set(rows.map(row => row.ref));
      rows = more ? [...rows, ...result.rows.filter(row => !known.has(row.ref))] : result.rows;
      cursor = result.next_cursor;
      $("[data-more]").hidden = !cursor;
      renderRows(empty, prepared);
      if (isFanqie()) fillFacts(result.rows);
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
    if (isArxiv() && searchForm.elements.query.value !== submittedQuery) searchButton.disabled = false;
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
  function providerFields() {
    const fanqie = isFanqie(), paper = isArxiv();
    page.dataset.provider = searchForm.elements.provider.value;
    $(".discovery-sky").innerHTML = scene(paper ? "observatory" : "headland");
    $(".page-heading h1").textContent = paper ? "找论文" : "找书";
    searchForm.elements.query.placeholder = paper ? "标题、作者、编号或链接" : fanqie ? "书名、作者或链接" : "书名、作者或 ISBN";
    searchForm.elements.query.setAttribute("aria-label", paper ? "搜索论文" : "搜索书籍");
    $(".source-filters").hidden = fanqie || paper;
    $(".paper-filters").hidden = !paper;
  }
  providerFields();
  searchForm.elements.provider.onchange = () => {
    localStorage.setItem("book-source-provider", searchForm.elements.provider.value);
    searchForm.elements.query.value = "";
    submittedQuery = undefined;
    listScroll = 0;
    providerFields();
    revision++;
    cursor = undefined;
    rows = [];
    browsing = false;
    moreButton.hidden = true;
    searchButton.disabled = moreButton.disabled = false;
    renderRows("");
    status("");
    $("[data-discovery]").hidden = $("[data-return-rank]").hidden = true;
    if (isFanqie()) discover();
    if (isArxiv()) search();
  };
  results.onclick = event => {
    const button = event.target.closest("[data-index]");
    if (!button) return;
    const row = rows[Number(button.dataset.index)];
    listScroll = page.closest(".workspace-main").scrollTop;
    location.hash = "#/source/book/" + encodeURIComponent(row.ref);
  };
  async function showDetail(ref) {
    const row = rows.find(row => row.ref === ref) || { ref };
    selected = row;
    const version = ++detailRevision;
    $("[data-catalog]").hidden = true;
    $("[data-detail-page]").hidden = false;
    $("[data-detail]").innerHTML = '<p role="status">正在读取版本…</p>';
    $("[data-detail-status]").textContent = "";
    page.closest(".workspace-main").scrollTop = 0;
    try {
      const [detail, supportedFormats] = await Promise.all([
        post("/api/book-source/query", { operation: "details", ref }), formats(),
      ]);
      if (version !== detailRevision || page.hidden || $("[data-detail-page]").hidden) return;
      const format = (detail.format || row.format || "").toLowerCase();
      const book = { ...row, ...detail };
      const tooLarge = Number(book.size_mb) > 200;
      const canImport = !!supportedFormats?.has(format) && !tooLarge;
      const controls = `<div class="source-acquire"><button data-download data-available="${canImport}" class="primary-button" ${canImport ? "" : "disabled"}>${canImport ? icon("import") + "下载导入" : tooLarge ? "超过 200 MB" : supportedFormats ? "暂不支持此格式" : "暂时无法确认格式"}</button>${!supportedFormats ? '<button data-retry-formats class="secondary-button">重试</button>' : ""}<label ${canImport && !isNovel(book) ? "" : "hidden"}><input type="checkbox" class="ui-switch" role="switch" data-parse ${["pdf", "txt", "djvu"].includes(format) ? "checked" : ""}>文档解析</label></div>`;
      $("[data-detail]").innerHTML = ref.startsWith("arxiv:") ? paperDetail(book, controls) : `<div class="source-detail-hero">${sourceCover(book, true)}<div class="source-detail-title"><h1 tabindex="-1">${esc(book.title || "未命名")}</h1>${book.author || (isNovel(book) && book.rating) ? `<p class="source-author">${book.author ? `<span>${esc(book.author)}</span>` : ""}${isNovel(book) ? ratingBadge(book.rating) : ""}</p>` : ""}${controls}</div></div><div class="source-detail-body">${metadataHTML(book)}</div>`;
      $("[data-download]").onclick = () => canOpenImport(tasks.get(ref)) ? openDownloaded(tasks.get(ref)) : download({ ...book, ref });
      const retry = $("[data-retry-formats]");
      if (retry) retry.onclick = () => showDetail(ref);
      renderTask();
      $("[data-detail] h1").focus({ preventScroll: true });
    } catch (error) {
      if (version === detailRevision) $("[data-detail]").textContent = error.message;
    }
  }
  async function download(row) {
    if (busy(tasks.get(row.ref))) return;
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
    async update(book) {
      const result = await startDownload({ ref: book.sourceRef, book: book.id });
      if (result?.status === "error") throw new Error(result.error);
      return result?.updatedChapters ? { count: result.updatedChapters, href: readLink(result) } : { count: 0 };
    },
    open(parts = []) {
      if (parts[0] === "book" && parts[1]) {
        try { showDetail(decodeURIComponent(parts[1])); }
        catch { location.hash = "#/source"; }
        return;
      }
      detailRevision++;
      $("[data-catalog]").hidden = false;
      $("[data-detail-page]").hidden = true;
      if (isArxiv() && submittedQuery === undefined) search();
      if (isFanqie() && !browsing && !submittedQuery) discover();
      const button = [...$("[data-results]").querySelectorAll("[data-index]")].find(button => rows[Number(button.dataset.index)]?.ref === selected?.ref);
      (button || $("[data-search] input")).focus({ preventScroll: true });
      requestAnimationFrame(() => { page.closest(".workspace-main").scrollTop = listScroll; });
    },
  };
}
