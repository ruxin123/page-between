import * as pdfjs from "/assets/vendor/pdf.mjs";
import {
  clamp,
  chapterProgress,
  palmTypography,
  shouldFollowPosition,
  textChapterIndex,
  sliceText,
} from "/core.mjs";
import { escapeHTML, icon, installDropdowns, focusDropdown } from "/ui/shared.mjs";
import { mountLake, scene } from "/ui/lake.mjs";
import { createLibraryView, filterBooks, resumableBook } from "/ui/library.mjs";
import { typographyPresets, selectedTypography, readingPreferences } from "/ui/reading-preferences.mjs";
import { createFolders, inFolder } from "/ui/folders.mjs";
import { createBookSource } from "/ui/book-source.mjs";
import { createBookSourceSettings } from "/ui/book-source-settings.mjs";
import { createToasts } from "/ui/feedback.mjs";
import { createFanqieComments } from "/ui/fanqie-comments.mjs";
import { createMargins } from "/ui/margins.mjs";
import { createTranslation } from "/ui/translation.mjs";
import { createTutor } from "/ui/tutor.mjs";
import { createWorkspace } from "/ui/workspace.mjs";
import { createServiceSettings } from "/ui/settings.mjs";
import { createDocumentParsing, formatPages } from "/ui/mineru.mjs";
import { copyPng } from "/ui/clipboard.mjs";
import {
  renderOcrLayer,
  ocrTextUnits,
  paintOcrSelection,
} from "/ui/ocr-layer.mjs";
import {
  alignTextLayer,
  canonicalSelection,
  pdfSelectionPages,
  pdfSelectionRects,
  canonicalPosition,
  prepareNativeHighlights,
  paintNativeSelection,
} from "/ui/pdf-selection.mjs";
import { createBookSearch, decorateReferences } from "/ui/knowledge.mjs";
import { createBookExport } from "/ui/export.mjs";
import { createDataSettings } from "/ui/data.mjs";
import { createChapterEditor } from "/ui/chapters.mjs";
import { taskEntries } from "/ui/jobs.mjs";
import {
  flatToc,
  fragmentTarget,
  epubTocAtAnchor,
  pdfTocAtPosition,
} from "/ui/navigation.mjs";
import { PageLayout, characterRect } from "/page-layout.mjs?v=2.54";
import { renderPdfBitmap } from "/ui/pdf-render.mjs";
import { PdfPreviewCache } from "/ui/pdf-preview.mjs";
import { createReaderZoom } from "/ui/zoom.mjs";
import { createComparison, transientStatePatch } from "/ui/comparison.mjs";

pdfjs.GlobalWorkerOptions.workerSrc = "/assets/vendor/pdf.worker.mjs";
const $ = (id) => document.getElementById(id);
mountLake(document);
installDropdowns(document.body);
document
  .querySelectorAll("[data-icon]")
  .forEach((element) => (element.innerHTML = icon(element.dataset.icon)));
const fontFamilies = {
  "han-serif": "ReaderHanSerif",
  wenkai: "ReaderWenKai",
  "han-sans": "ReaderHanSans",
  literata: "ReaderLiterata",
  "source-serif": "ReaderSourceSerif",
  georgia: "Georgia",
  system: "-apple-system",
};
const query = new URLSearchParams(window.location.search);
const palm = query.get("mode") === "palm";
const reference = query.get("mode") === "reference";
const native = !reference && !!window.webkit?.messageHandlers?.readerNative;
const desktop = !reference && (native || !!window.webkit?.messageHandlers?.appNative);
const writer = crypto.randomUUID();
const defaults = {
  theme: "paper",
  zhFont: "han-serif",
  enFont: "literata",
  fontSize: 21,
  lineHeight: 1.95,
  textWidth: 680,
  pdfZoom: 100,
  pdfZoomMode: "legacy",
  pdfTint: false,
  pdfInvert: false,
  paragraphSpace: 1.15,
  headingSpace: 2,
  tocOpen: true,
  readerArt: true,
  pinnedTool1: "auto",
  pinnedTool2: "none",
  palmScale: 1,
  textMode: "pages",
  palmMode: "pages",
  palmKeys: "arrows",
  pdfMode: "scroll",
};
let globalPrefs = { ...defaults },
  bookPrefs = {},
  prefs = { ...defaults },
  books = [],
  folders = [],
  jobs = [],
  positions = {},
  bookmarks = [],
  current,
  location,
  route = "library",
  shelfFilter = "all";
let appearanceSample;
let renderRevision = 0,
  preferenceRevision = 0,
  renderTask,
  textLayerTask,
  epubObserver,
  currentSelection,
  selectionAction,
  selectionEpoch = 0,
  lastAnchor,
  pendingAnchor;
let saveTimer,
  pendingScrollSave = false,
  ocrTimer,
  timerDeadline = 0,
  timerRemaining = 1500,
  timerRunning = false;
let stateRevision = 0,
  libraryRevision = 0,
  lastInput = 0,
  history = [],
  importFiles = [],
  editingBook,
  readerReady = false;
let stateQueue = Promise.resolve(),
  stateWrites = 0,
  restoringPosition = false,
  restoreTimer;
function restorePosition(action) {
  restoringPosition = true;
  clearTimeout(restoreTimer);
  action();
  restoreTimer = setTimeout(() => {
    restoringPosition = false;
  }, 220);
}
let pagination,
  flipBusy = false,
  pendingFlip = 0,
  retainedAnchor = null;
const pdfs = new Map(),
  ocrCache = new Map();
document.body.dataset.readerBuild = "2.60";
document.body.dataset.mode = reference ? "reference" : palm ? "palm" : "standard";
document.body.dataset.native = String(native);

async function api(path, options = {}) {
  const response = await fetch(path, options);
  const data = await response.json();
  if (!response.ok) {
    const error = new Error(data.error || "操作没有完成，请重试。");
    error.data = data;
    throw error;
  }
  return data;
}
function post(path, value, options = {}) {
  return api(path, {
    ...options,
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(value),
  });
}
const toast = createToasts($("toasts"));
let comparisonTimer;
const comparison = reference || palm ? null : createComparison({
  getSeed: () => current && readerReady ? { book: current.id, position: makePosition(), prefs: { ...prefs } } : null,
  layout: mutate => {
    const position = readerReady ? makePosition() : location;
    const book = current?.id;
    if (!comparison.open) {
      margins.close(false, false);
      setTocOpen(false, false);
      setReaderSettingsOpen(false);
    }
    // Browser scroll anchoring fires during the width change, before the redraw.
    if (route === "reader" && position) {
      location = structuredClone(position);
      readerReady = false;
      $("reading-viewport").setAttribute("aria-busy", "true");
    }
    restorePosition(mutate);
    clearTimeout(comparisonTimer);
    comparisonTimer = setTimeout(() => { if (route === "reader" && current?.id === book && position) renderCurrent(position); }, 90);
  },
  closed: reflow => {
    if (reflow) { setTocOpen(canDockToc() && prefs.tocOpen, false); $("reading-viewport").focus({preventScroll:true}); }
    else clearTimeout(comparisonTimer);
  },
});
const readerZoom = createReaderZoom({
  roots: [$("reader-zoom"), $("palm-zoom")],
  getState: () => ({
    value: currentZoom(),
    pdf: current?.type === "pdf",
    min: current?.type === "pdf" ? 25 : 50,
    max: current?.type === "pdf" ? 400 : 200,
    enabled: route === "reader" && readerReady,
    hidden: ["comic", "pre-paginated"].includes(current?.layout),
  }),
  change: (value) =>
    changePreference(
      typeof value === "string"
        ? "pdfZoomMode"
        : current?.type === "pdf"
          ? "pdfZoom"
          : palm
            ? "palmScale"
            : "fontSize",
      typeof value === "string"
        ? value
        : current?.type === "pdf"
          ? value
          : palm
            ? value / 100
            : (21 * value) / 100,
    ),
  toast,
});
function currentZoom() {
  if (current?.type !== "pdf")
    return palm ? prefs.palmScale * 100 : (prefs.fontSize / 21) * 100;
  return Number(pdfPageElement(location?.index)?.dataset.zoom) || prefs.pdfZoom;
}
const dataSettings = createDataSettings({ api, post, toast });
const bookExport = createBookExport({
  post,
  getBook: (id) => books.find((book) => book.id === id),
  toast,
});
const chapterEditor = createChapterEditor({
  post,
  toast,
  getBook: (id) => books.find((book) => book.id === id),
  beforeChange: async (id) => {
    const position =
      current?.id === id && readerReady ? makePosition() : positions[id];
    await savePosition(true);
    return position;
  },
  changed: async (id, position) => {
    await refreshLibrary();
    if (route === "reader" && current?.id === id)
      await renderCurrent(position || initialLocation(current));
    else if (route === "library") renderLibrary();
  },
});
const bookSearch = createBookSearch({
  post,
  getContext: () =>
    current && readerReady
      ? { book: current.id, title: current.title, shelf: current.shelf, position: makePosition() }
      : null,
  openSource: (book, position) => {
    if (current?.id === book) navigate(position.index, position);
  },
});
const workspace = createWorkspace(document);
const serviceSettings = createServiceSettings({ document, api, post, toast });
const documentParsing = createDocumentParsing({
  document,
  api,
  post,
  toast,
  getBook: (id) => books.find((book) => book.id === id),
  getPosition: (id) =>
    current?.id === id && readerReady ? makePosition() : positions[id],
  refresh: async () => {
    const previous = current;
    const position = current && readerReady ? makePosition() : null;
    await refreshLibrary();
    if (
      route === "reader" &&
      current?.type === "pdf" &&
      current.id === previous?.id
    ) {
      if (previous.parseEnabled !== current.parseEnabled)
        await renderCurrent(position || location);
      else if (previous.enhancementRevision !== current.enhancementRevision)
        refreshPdfEnhancements();
    }
    renderJobs();
    if (route === "library") renderLibrary();
    else arrangeReaderTools();
  },
});
const comments = createFanqieComments({ post });
const margins = createMargins({
  api, post, toast,
  openSource: (book, position) => window.readerOpenTutorSource(book, position),
  isCurrent: id => route === "reader" && current?.id === id,
  canDock: () => innerWidth >= 1240 && !palm && !reference && !comparison?.open && !$("reader").classList.contains("focused"),
  layout: mutate => {
    const position = readerReady ? makePosition() : location;
    restorePosition(mutate);
    if (position && current && route === "reader") renderCurrent(position);
  },
});
const libraryView = createLibraryView(document);
const folderView = createFolders({
  post,
  toast,
  changed(nextFolders) {
    if (nextFolders) {
      folders = nextFolders;
      bookSourceSettings.updateFolders(folders);
    }
    renderLibrary();
  },
});
function postState(patch) {
  if (reference) {
    patch = transientStatePatch(patch);
    if (!Object.keys(patch).length) return Promise.resolve({revision: stateRevision, bookmarks});
  }
  stateWrites++;
  stateQueue = stateQueue
    .catch(() => {})
    .then(() => post("/api/state", { ...patch, writer }))
    .then((data) => {
      stateRevision = Math.max(stateRevision, data.revision || 0);
      return data;
    })
    .finally(() => {
      stateWrites--;
    });
  return stateQueue;
}
function count(book) {
  return book.type === "pdf" ? book.pages : book.chapters.length;
}
function chapterTitle(book = current, index = location?.index) {
  if (!book) return "";
  if (
    book.type === "epub" &&
    book === current &&
    index === location?.index &&
    readerReady
  )
    return (
      activeTocItem()?.title || book.chapters[index - 1]?.title || book.title
    );
  if (book.type !== "pdf")
    return book.chapters[clamp(index, 1, count(book)) - 1]?.title || book.title;
  return (
    (book === current && index === location?.index
      ? activeTocItem()
      : pdfTocAtPosition(book.toc || [], index)
    )?.title || "原书页面"
  );
}
function activeTocItem() {
  if (!current || !location) return null;
  if (current.type === "pdf") {
    const y = readerReady
      ? pdfLocalTop() /
        Math.max(1, pdfPageElement(location.index)?.offsetHeight || 1)
      : location.pdfY || 0;
    return pdfTocAtPosition(current.toc || [], location.index, y);
  }
  if (current.type !== "epub")
    return (
      flatToc(current.toc || [])
        .filter((item) => item.index && item.index <= location.index)
        .sort((a, b) => a.index - b.index)
        .at(-1) || null
    );
  const doc =
    readerReady &&
    !location.resource &&
    $("epub-frame").dataset.chapter ===
      current.chapters[location.index - 1]?.url
      ? frameDocument()
      : null;
  const anchor = retainedAnchor || lastAnchor;
  const element =
    doc &&
    anchor &&
    (Number.isSafeInteger(anchor.sourceNode)
      ? doc.querySelector(`[data-source-node="${anchor.sourceNode}"]`)
      : readingElements()[anchor.index]);
  let fragment = location.fragment;
  if (doc && fragment) {
    const target = fragmentTarget(doc, fragment);
    const rectangle =
      target && (characterRect(target) || target.getClientRects()[0]);
    const frame = $("epub-frame").getBoundingClientRect(),
      view = $("reading-viewport").getBoundingClientRect();
    if (
      !rectangle ||
      rectangle.left + frame.left < view.left ||
      rectangle.left + frame.left > view.right ||
      rectangle.top + frame.top < view.top ||
      rectangle.top + frame.top > view.bottom
    )
      fragment = "";
  }
  return epubTocAtAnchor(current.toc || [], location.index, {
    doc,
    element,
    offset: anchor?.charOffset || 0,
    fragment,
  });
}

function updateTocActive(active = activeTocItem()) {
  const index = flatToc(current?.toc || []).indexOf(active);
  const list = $("toc-list"),
    previous = list.querySelector('[aria-current="true"]');
  if (previous?.dataset.tocEntry === String(index)) return;
  previous?.classList.remove("active");
  previous?.removeAttribute("aria-current");
  const button = list.querySelector(`[data-toc-entry="${index}"]`);
  if (!button) return;
  button.classList.add("active");
  button.setAttribute("aria-current", "true");
  for (
    let parent = button.parentElement;
    parent && parent !== list;
    parent = parent.parentElement
  )
    if (parent.tagName === "DETAILS") parent.open = true;
}
function initialLocation(book) {
  const saved = positions[book.id] || {};
  let index = clamp(saved.index || 1, 1, count(book));
  if (book.type === "txt" && Number.isFinite(saved.sourceOffset)) {
    index = textChapterIndex(book.chapters, saved.sourceOffset);
  }
  return {
    ...saved,
    index,
    top: Math.max(0, Number(saved.top) || 0),
    fragment: saved.fragment || "",
  };
}
function progressFor(book) {
  return clamp(positions[book.id]?.progress || 0, 0, 1);
}
let lastFolder = "";
function renderLibrary() {
  folderView.render(folders, books);
  if (lastFolder !== folderView.selected) {
    lastFolder = folderView.selected;
    $("library-search").value = "";
    shelfFilter = "all";
    if (route === "library") document.querySelector(".workspace-main").scrollTop = 0;
  }
  const visibleBooks = inFolder(books, folders, folderView.selected);
  const last = resumableBook(
    filterBooks(visibleBooks, shelfFilter, $("library-search").value),
    positions,
    current?.id,
  );
  libraryView.render({
    books: visibleBooks,
    folder: folders.find(f => f.id === folderView.selected)?.name,
    filter: shelfFilter,
    query: $("library-search").value,
    last: visibleBooks.some(book => book.id === last?.id) ? last : null,
    positions,
    progress: progressFor,
    detail: (book) => chapterTitle(book, positions[book.id]?.index || 1),
  });
}
let jobFilter = "all";
function renderJobs() {
  const entries = taskEntries(books, jobs);
  const groups = { all:entries, active:[], attention:[], ready:[] };
  for (const job of entries) {
    const group = job.status === "running" ? "active" : job.status === "ready" ? "ready" : "attention";
    groups[group].push(job);
  }
  const running = groups.active.length;
  const attention = groups.attention.length;
  $("running-count").textContent = running || attention || "";
  $("running-count").hidden = !(running || attention);
  $("task-label").textContent = running
    ? "后台处理中"
    : attention
      ? "待处理"
      : "导入与处理";
  $("jobs-open").dataset.state = running
    ? "running"
    : attention
      ? "error"
      : "ready";
  $("jobs-open").setAttribute(
    "aria-label",
    running
      ? `${running} 项任务处理中`
      : attention
        ? `${attention} 项任务待处理`
        : "导入与处理任务",
  );
  if (!groups[jobFilter].length) jobFilter = "all";
  $("job-filters").hidden = !groups.active.length && !groups.attention.length;
  for (const button of $("job-filters").children) {
    const key = button.dataset.jobs;
    button.hidden = !groups[key].length;
    button.setAttribute("aria-pressed", String(jobFilter === key));
    button.dataset.count = groups[key].length;
  }
  const shown = jobFilter === "all" ? [...groups.attention, ...groups.active, ...groups.ready] : groups[jobFilter];
  const markup = shown
      .map(
        (job) =>
          `<article class="job-row"><span class="job-label ${escapeHTML(job.status)}">${job.status === "running" ? "处理中" : job.status === "error" ? "待处理" : job.status === "paused" ? "已暂停" : "可阅读"}</span><div class="job-copy"><strong>${escapeHTML(job.title)}</strong>${job.status === "ready" || !job.phase ? "" : `<p>${escapeHTML(job.phase)}</p>`}</div><div class="job-actions">${job.kind === "mineru" && job.status === "running" ? `<button class="secondary-button" data-pause-job="${escapeHTML(job.book)}">暂停</button>` : job.kind === "mineru" && ["paused", "error"].includes(job.status) ? `<button class="secondary-button" data-cloud="${escapeHTML(job.book)}" data-pages="${escapeHTML(formatPages(job.pages))}">继续任务</button>` : job.status === "error" && job.kind !== "selection" ? `<button class="secondary-button" data-retry="${escapeHTML(job.book)}">重新解析</button><button class="secondary-button" data-options="${escapeHTML(job.book)}">书籍设置</button>` : ""}${books.find((book) => book.id === job.book)?.type === "pdf" ? `<button class="secondary-button" data-process="${escapeHTML(job.book)}">文档处理</button>` : ""}<button class="secondary-button" data-read="${escapeHTML(job.book)}">阅读</button></div></article>`,
      )
      .join("") ||
    `<div class="empty-state still-water">${scene("anchorage")}暂无处理任务</div>`;
  if (markup !== lastJobMarkup) {
    lastJobMarkup = markup;
    $("import-jobs").innerHTML = markup;
  }
}
let lastJobMarkup;
$("job-filters").onclick = event => {
  const button = event.target.closest("[data-jobs]");
  if (!button) return;
  jobFilter = button.dataset.jobs;
  renderJobs();
  $("jobs-dialog").querySelector(".dialog-body").scrollTop = 0;
};
function openJobs() {
  jobFilter = "all";
  renderJobs();
  $("jobs-dialog").showModal();
}

function settingsMarkup(global) {
  const prefs = global ? globalPrefs : validatePreferences(readingPreferences(globalPrefs, bookPrefs, current, true));
  const pdf = !global && current?.type === "pdf";
  const themes = [
    ["paper", "清纸", "#fffefa"],
    ["sage", "雾松", "#e4eddc"],
    ["blue", "暮蓝", "#e4ecf6"],
    ["night", "夜墨", "var(--night-paper)"],
  ];
  const select = (label, key, options) =>
    `<label class="setting-row">${label}<select data-pref="${key}">${options.map(([value, title]) => `<option value="${value}" ${prefs[key] === value ? "selected" : ""}>${title}</option>`).join("")}</select></label>`;
  const range = (label, key, min, max, step, output, value = prefs[key]) =>
    `<label class="setting-range"><span>${label}<output data-output="${key}">${output}</output></span><input data-pref="${key}" type="range" min="${min}" max="${max}" step="${step}" value="${value}"></label>`;
  return `<section data-tools class="settings-section"><h2>浏览方式</h2>${select(
    pdf ? "PDF 阅读" : !global && palm ? "掌上窗口" : "文字阅读",
    pdf ? "pdfMode" : !global && palm ? "palmMode" : "textMode",
    pdf
      ? [
          ["scroll", "连续滚动"],
          ["pages", "单页翻阅"],
        ]
      : [
          ["pages", "动画翻页"],
          ["scroll", "连续滚动"],
        ],
  )}${
    global
      ? select("PDF 阅读", "pdfMode", [
          ["scroll", "连续滚动"],
          ["pages", "单页翻阅"],
        ]) +
        select("掌上窗口", "palmMode", [
          ["pages", "动画翻页"],
          ["scroll", "连续滚动"],
        ])
      : ""
  }</section><section class="settings-section"><h2>阅读主题</h2><div class="theme-choices">${themes.map(([theme, title, color]) => `<button data-theme="${theme}" aria-pressed="${prefs.theme === theme}"><span class="theme-scene" style="--sheet:${color}">${scene(theme)}</span>${title}</button>`).join("")}</div>
    ${palm || reference ? "" : `<label class="setting-check art-option">阅读装饰<input data-pref="readerArt" type="checkbox" class="ui-switch" role="switch" ${prefs.readerArt ? "checked" : ""}></label>`}
  </section>${
    pdf
      ? `<section class="settings-section"><h2>原书版面</h2>${range("页面缩放", "pdfZoom", 25, 400, 5, `${Math.round(currentZoom())}%`, currentZoom())}<button class="secondary-button" data-fit style="margin-top:16px">适合页面宽度</button><label class="setting-check">柔化页面<input data-pref="pdfTint" type="checkbox" class="ui-switch" role="switch" ${prefs.pdfTint ? "checked" : ""}></label><label class="setting-check">黑白页面反色<input data-pref="pdfInvert" type="checkbox" class="ui-switch" role="switch" ${prefs.pdfInvert ? "checked" : ""}></label></section>`
      : `<section class="settings-section"><h2>排版</h2><div class="density-choices">${Object.entries(typographyPresets).map(([id, preset]) => `<button class="secondary-button" data-typography="${id}" aria-pressed="${selectedTypography(prefs) === id}">${preset.title}</button>`).join("")}</div>${select(
          "中文字体",
          "zhFont",
          [
            ["han-serif", "思源宋体"],
            ["wenkai", "霞鹜文楷"],
            ["han-sans", "思源黑体"],
            ["system", "系统字体"],
          ],
        )}${select("英文字体", "enFont", [
          ["literata", "Literata"],
          ["source-serif", "Source Serif 4"],
          ["georgia", "Georgia"],
          ["system", "系统字体"],
        ])}${!global && palm ? range("字号偏好", "palmScale", 0.5, 2, 0.05, `${Math.round(prefs.palmScale * 100)}%`) : range("字号", "fontSize", 10.5, 42, 0.5, `${Number(prefs.fontSize.toFixed(1))} px`)}${range("行距", "lineHeight", 1.5, 2.4, 0.05, prefs.lineHeight.toFixed(2))}${global || !palm ? range("正文宽度", "textWidth", 480, 860, 20, `${prefs.textWidth} px`) : ""}</section>`
  }${(global && desktop) || (!global && palm && native) ? `<section data-tools class="settings-section"><h2>掌上阅读</h2>${palm && native ? '<div class="window-sizes"><button class="secondary-button" data-window-size="compact">小巧</button><button class="secondary-button" data-window-size="standard">标准</button></div>' : ""}${
    global && desktop
      ? select("后台翻页", "palmKeys", [
          ["arrows", "⌃⌥⌘ ← / →"],
          ["letters", "⌃⌥⌘ P / N"],
          ["off", "关闭后台快捷键"],
        ])
      : ""
  }</section>` : ""}${global ? `<section data-tools class="settings-section"><h2>常用工具</h2>${["pinnedTool1", "pinnedTool2"].map((key, index) => select(index ? "第二个入口" : "第一个入口", key, [["auto", "按书籍类别"], ["none", "不固定"], ["palm", "掌上阅读"], ["process", "文档处理"], ["focus", "专注阅读"], ["comparison", "对照阅读"]])).join("")}</section>` : reference ? "" : `<div class="settings-section"><button class="secondary-button" data-inherit ${!current || !Object.keys(bookPrefs[current.id] || {}).length ? "disabled" : ""}>恢复全局默认</button></div>`}`;
}
function renderSettings() {
  const global = $("global-settings");
  global.innerHTML = settingsMarkup(true);
  $("reading-tools").replaceChildren(...global.querySelectorAll("[data-tools]"));
  $("quick-settings").innerHTML = settingsMarkup(false);
  $("sample-current").disabled = !appearanceSample?.text;
  markBookOverrides();
}
function markBookOverrides() {
  const overrides = bookPrefs[current?.id] || {};
  for (const control of $("quick-settings").querySelectorAll("[data-pref]")) {
    control.closest("label")?.toggleAttribute("data-overridden", Object.hasOwn(overrides, control.dataset.pref));
  }
}
function actualSize() {
  return palm
    ? palmTypography(innerWidth, innerHeight, prefs.fontSize).size *
        prefs.palmScale
    : prefs.fontSize;
}
let daytimeTheme = "paper";
$("night-switch").addEventListener("click", () => {
  changePreference("theme", prefs.theme === "night" ? daytimeTheme : "night");
});
function applyPreferences() {
  document.body.dataset.theme = prefs.theme;
  $("reader").classList.toggle("without-art", !prefs.readerArt);
  const night = prefs.theme === "night";
  if (!night) daytimeTheme = prefs.theme;
  const toggle = $("night-switch");
  toggle.title = night ? "切换到日间主题" : "切换到夜间主题";
  toggle.setAttribute("aria-label", toggle.title);
  toggle.innerHTML = icon(night ? "sun" : "moon");
  const style = document.documentElement.style;
  style.setProperty(
    "--zh-font",
    fontFamilies[prefs.zhFont] || fontFamilies["han-serif"],
  );
  style.setProperty(
    "--en-font",
    fontFamilies[prefs.enFont] || fontFamilies.literata,
  );
  style.setProperty("--reading-size", `${actualSize()}px`);
  style.setProperty("--reading-line", prefs.lineHeight);
  style.setProperty("--paragraph-space", `${prefs.paragraphSpace}em`);
  style.setProperty("--heading-space", `${prefs.headingSpace}em`);
  style.setProperty("--reading-width", `${prefs.textWidth}px`);
  $("pdf-paper").classList.toggle("tinted", prefs.pdfTint);
  $("pdf-paper").classList.toggle("inverted", prefs.pdfInvert);
  arrangeReaderTools();
  $("reader").classList.toggle("compact-text", prefs.lineHeight <= 1.8);
  readerZoom.update();
  document
    .querySelectorAll(".adaptive-size-note")
    .forEach(
      (note) =>
        (note.textContent = `随窗口调整，当前 ${actualSize().toFixed(1)} px。`),
    );
}
function readingElements() {
  if (current?.type === "epub") {
    const doc = $("epub-frame").contentDocument;
    return doc?.body
      ? [
          ...doc.body.querySelectorAll("p,h1,h2,h3,h4,blockquote,figure,table"),
        ].filter(
          (element) =>
            !element.closest("nav") &&
            element.getBoundingClientRect().height > 0,
        )
      : [];
  }
  return [...$("chapter-body").children];
}
function globalRect(element) {
  const rectangle = element.getBoundingClientRect();
  if (element.ownerDocument === document) return rectangle;
  const frame = $("epub-frame").getBoundingClientRect();
  return {
    top: rectangle.top + frame.top,
    bottom: rectangle.bottom + frame.top,
    left: rectangle.left + frame.left,
    right: rectangle.right + frame.left,
    width: rectangle.width,
    height: rectangle.height,
  };
}
function captureAnchor() {
  if (!current || current.type === "pdf" || !readerReady) return null;
  const elements = readingElements(),
    view = $("reading-viewport").getBoundingClientRect();
  const frame =
    current.type === "epub"
      ? $("epub-frame").getBoundingClientRect()
      : { top: 0, left: 0 };
  const doc = current.type === "epub" ? frameDocument() : document;
  for (let index = 0; index < elements.length; index++) {
    const element = elements[index],
      walker = doc.createTreeWalker(element, 4);
    let offset = 0;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const range = doc.createRange();
      range.selectNodeContents(node);
      for (const [lineIndex, rect] of [...range.getClientRects()].entries()) {
        const top = rect.top + frame.top,
          left = rect.left + frame.left;
        if (
          rect.height < 1 ||
          rect.width < 1 ||
          top < view.top + 3 ||
          top >= view.bottom - 3 ||
          left < view.left ||
          left >= view.right
        )
          continue;
        // Range geometry also works underneath open settings and import dialogs.
        const prefix = doc.createRange();
        prefix.setStart(node, 0);
        let lo = 0,
          hi = node.length;
        while (lo < hi) {
          const mid = Math.floor((lo + hi) / 2);
          prefix.setEnd(node, mid);
          if (prefix.getClientRects().length > lineIndex) hi = mid;
          else lo = mid + 1;
        }
        const char = Math.max(0, lo - 1);
        return {
          index,
          sourceNode: element.dataset.sourceNode
            ? Number(element.dataset.sourceNode)
            : undefined,
          quote: sliceText(element.textContent.trim(), 0, 60),
          charOffset: offset + char,
          pixels: top - view.top,
        };
      }
      offset += node.length;
    }
    const rect = globalRect(element);
    if (
      !element.textContent.trim() &&
      rect.bottom > view.top &&
      rect.top < view.bottom &&
      rect.left < view.right &&
      rect.right > view.left
    )
      return { index, quote: "", charOffset: 0, pixels: rect.top - view.top };
  }
  return null;
}

function restoreAnchor(anchor) {
  if (!anchor || !readerReady) return;
  const elements = readingElements();
  let element = elements[anchor.index];
  const sourceElement =
    current.type === "epub" && Number.isSafeInteger(anchor.sourceNode)
      ? frameDocument()?.querySelector(
          `[data-source-node="${anchor.sourceNode}"]`,
        )
      : null;
  if (sourceElement) element = sourceElement;
  if (
    !sourceElement &&
    anchor.quote &&
    (!element || !element.textContent.trim().startsWith(anchor.quote))
  )
    element =
      elements.find((element) =>
        element.textContent.trim().startsWith(anchor.quote),
      ) || element;
  if (!element) return;
  anchor.index = elements.indexOf(element);
  retainedAnchor = anchor;
  if (pagination) {
    pagination.reveal(element, anchor.charOffset || 0);
    return;
  }
  let rect = globalRect(element),
    remaining = anchor.charOffset || 0;
  if (remaining) {
    const line = characterRect(element, remaining);
    if (line) {
      const shift =
        element.ownerDocument === document
          ? 0
          : $("epub-frame").getBoundingClientRect().top;
      rect = { ...rect, top: line.top + shift };
    }
  }
  const top = $("reading-viewport").getBoundingClientRect().top;
  $("reading-viewport").scrollTop +=
    rect.top -
    top -
    (anchor.inside
      ? anchor.offset * rect.height
      : Math.max(0, anchor.pixels || 0));
}

function persistReadingPreferences(changes) {
  if (route === "reader" && current && !Object.keys(changes).some(key => key.startsWith("pinnedTool"))) {
    bookPrefs[current.id] = { ...bookPrefs[current.id], ...changes };
    const reset = $("quick-settings").querySelector("[data-inherit]");
    if (reset) reset.disabled = false;
    markBookOverrides();
    return postState({ bookPrefs: { [current.id]: changes } });
  }
  Object.assign(globalPrefs, changes);
  return postState({ prefs: changes });
}

function arrangeReaderTools() {
  if (!$("reader-more-tools")) return;
  const more = $("reader-more-tools");
  const compact = ($("reader").clientWidth || innerWidth) <= 640;
  const source = $("source-pdf-open");
  if (!compact && source.parentElement === more) $("knowledge-open").before(source);
  $("pin-current-page").hidden = current?.type !== "pdf";
  const tools = { palm: $("palm-open"), process: $("reader-process"), focus: $("focus-button"), comparison: $("comparison-open") };
  const needsPreparation = current?.type === "pdf" &&
    (["running", "error", "paused"].includes(current.localPreparation?.status) ||
      jobs.some(job => job.book === current.id && ["running", "error", "paused"].includes(job.status)));
  const automatic = needsPreparation ? "process" : current?.shelf === "学习" ? "comparison" : "palm";
  const pinned = new Set(compact ? [] : [prefs.pinnedTool1, prefs.pinnedTool2].map(tool => tool === "auto" ? automatic : tool));
  tools.comparison.classList.toggle("compact-tool", pinned.has("comparison"));
  // A resize can happen between pointerdown and click. Keep focused tools mounted.
  const ordered = [[$("reader-pinned-tools"), Object.keys(tools).filter(name => pinned.has(name)).map(name => tools[name])],
    [more, [$("reading-mode"), ...["focus","palm","process","comparison"].filter(name => !pinned.has(name)).map(name => tools[name]),
      $("timer-start"), $("pin-current-page"), ...(compact ? [source] : []), $("book-options")]]];
  for (const [host, items] of ordered)
    items.forEach((button, index) => {
      if (host.children[index] !== button) host.insertBefore(button, host.children[index] || null);
    });
}

async function changePreference(key, value) {
  const changes = typeof key === "object" ? key : { [key]: value };
  if (typeof key === "object") key = "typography";
  if (key === "pdfZoom") changes.pdfZoomMode = "custom";
  lastInput = Date.now();
  if (key === "readerArt") {
    // A chrome-only change should never rebuild columns or move the anchor.
    prefs.readerArt = value;
    $("reader").classList.toggle("without-art", !value);
    await persistReadingPreferences(changes).catch(error => toast(error.message));
    return;
  }
  if (key === "palmKeys") {
    if (!["arrows", "letters", "off"].includes(value)) return;
    try {
      await postState({ prefs: { palmKeys: value } });
      prefs.palmKeys = globalPrefs.palmKeys = value;
      reportNative();
    } catch (error) {
      toast(error.message, { kind: "error" });
    }
    renderSettings();
    return;
  }
  const epoch = ++preferenceRevision,
    revision = renderRevision;
  pendingAnchor ??= lastAnchor || captureAnchor();
  const anchor = pendingAnchor;
  retainedAnchor = anchor;
  Object.assign(prefs, changes);
  applyPreferences();
  const settings = route === "reader" ? $("quick-settings") : $("settings-view");
  settings.querySelectorAll(`[data-pref="${key}"]`).forEach((control) => {
    if (control.type === "checkbox") control.checked = !!value;
    else if (document.activeElement !== control) control.value = value;
  });
  persistReadingPreferences(changes).catch(error => toast(error.message));
  settings.querySelectorAll("[data-typography]").forEach(button =>
    button.setAttribute("aria-pressed", String(selectedTypography(prefs) === button.dataset.typography)));
  if (key === "typography") renderSettings();
  if (["pdfZoom", "pdfZoomMode", "pdfMode"].includes(key)) {
    if (current?.type === "pdf" && route === "reader") {
      if (key !== "pdfMode") pdfZoomAdjusted = true;
      const position = makePosition(),
        view = $("reading-viewport"),
        before = $("pdf-paper").getBoundingClientRect(),
        center =
          key === "pdfZoom" && readerReady && before.width
            ? clamp(
                (view.getBoundingClientRect().left +
                  view.clientWidth / 2 -
                  before.left) /
                  before.width,
                0,
                1,
              )
            : null;
      if (key === "pdfZoomMode" && value === "page")
        Object.assign(position, { pdfY: 0, top: 0 });
      await renderCurrent(position);
      if (center !== null) {
        const after = $("pdf-paper").getBoundingClientRect();
        view.scrollLeft +=
          after.left +
          after.width * center -
          view.getBoundingClientRect().left -
          view.clientWidth / 2;
      }
    }
    pendingAnchor = null;
    renderSettings();
    if (readerReady) await savePosition(true);
    return;
  }
  if (current?.type === "epub" && readerReady) await styleEpub();
  await Promise.all(
    [prefs.zhFont, prefs.enFont].map((key) =>
      document.fonts.load(`20px ${fontFamilies[key]}`).catch(() => {}),
    ),
  );
  if (epoch !== preferenceRevision || revision !== renderRevision) return;
  if (route === "reader" && current?.type !== "pdf") configureTextLayout();
  restorePosition(() => restoreAnchor(anchor));
  pendingAnchor = null;
  lastAnchor = retainedAnchor || captureAnchor();
  updateProgress();
  reportNative();
  if (key.endsWith("Mode")) renderSettings();
  document
    .querySelectorAll("[data-theme]")
    .forEach((button) =>
      button.setAttribute(
        "aria-pressed",
        String(button.dataset.theme === prefs.theme),
      ),
    );
  document
    .querySelectorAll(`[data-output="${key}"]`)
    .forEach(
      (output) =>
        (output.textContent =
          key === "fontSize"
            ? `${value} px`
            : key === "textWidth"
              ? `${value} px`
              : key === "lineHeight"
                ? Number(value).toFixed(2)
                : `${Math.round(value * (key === "palmScale" ? 100 : 1))}%`),
    );
}

function reportNative() {
  if (native && readerReady)
    window.webkit.messageHandlers.readerNative.postMessage({
      action: "reader-state",
      reader: {
        build: "2.58",
        book: current.id,
        index: location.index,
        fontSize: actualSize(),
        anchor: retainedAnchor || captureAnchor(),
        top: $("reading-viewport").scrollTop,
        mode: readingMode(),
        keys: prefs.palmKeys,
        page: pagination?.page + 1,
        pages: pagination?.count,
      },
    });
}
function snapshot() {
  return { book: current.id, position: makePosition() };
}
function makePosition() {
  if (!current || !location) return {};
  const anchor = retainedAnchor || captureAnchor();
  let sourceOffset = location.sourceOffset;
  if (current.type === "txt" && anchor) {
    const element = $("chapter-body").children[anchor.index];
    sourceOffset =
      Number(element?.dataset.sourceOffset || 0) + (anchor.charOffset || 0);
  }
  return {
    ...location,
    blockOrder: undefined,
    blockOffset: undefined,
    transferReadium: undefined,
    top:
      current.type === "pdf" ? pdfLocalTop() : $("reading-viewport").scrollTop,
    pdfY:
      current.type === "pdf"
        ? clamp(
            pdfLocalTop() /
              Math.max(1, pdfPageElement(location.index)?.offsetHeight || 1),
            0,
            1,
          )
        : undefined,
    page: pagination?.page || 0,
    anchor: anchor ? { ...anchor } : null,
    sourceOffset,
    chapterFraction: clamp(pagination ? pagination.page / Math.max(1, pagination.count - 1) : $("reading-viewport").scrollTop / Math.max(1, $("reading-viewport").scrollHeight - $("reading-viewport").clientHeight), 0, 1),
    progress: currentProgress(),
    updatedAt: Date.now(),
  };
}
function savePosition(force = false) {
  if (
    !current ||
    !readerReady ||
    route !== "reader" ||
    (restoringPosition && !force)
  )
    return stateQueue;
  const position = makePosition();
  location = { ...position };
  positions[current.id] = position;
  reportNative();
  return postState({
    positions: { [current.id]: position },
    lastBook: current.id,
  });
}
window.readerFlush = () => savePosition(true);
function currentProgress() {
  if (!current || !location) return 0;
  const view = $("reading-viewport"),
    fraction = pagination
      ? pagination.page / Math.max(1, pagination.count - 1)
      : view.scrollHeight <= view.clientHeight + 1
        ? 0
        : view.scrollTop / (view.scrollHeight - view.clientHeight);
  if (current.sourcePending) {
    return (location.index - 1 + clamp(fraction, 0, 1)) / current.sourcePending;
  }
  return current.type === "pdf"
    ? (location.index -
        1 +
        Math.max(0, pdfLocalTop()) /
          Math.max(1, pdfPageElement(location.index)?.offsetHeight || 1)) /
        current.pages
    : chapterProgress(current.chapters, location.index - 1, fraction);
}

function updateProgress(scrollAnchor) {
  readerZoom.update();
  if (current?.type === "pdf") {
    const value = Math.round(currentZoom());
    document.querySelectorAll('[data-output="pdfZoom"]').forEach(output => output.textContent = `${value}%`);
    document.querySelectorAll('input[data-pref="pdfZoom"]').forEach(input => { if (document.activeElement !== input) input.value = value; });
  }
  if (!current || !location) return;
  const progress = currentProgress();
  const active = activeTocItem(),
    title = active?.title || chapterTitle();
  updateTocActive(active);
  $("position-label").dataset.progress = Math.round(progress * 100) + "%";
  $("progress-fill").style.width = `${progress * 100}%`;
  const items = pagination ? null : epubJumpItems();
  const ordinal = items ? items.indexOf(active) + 1 : location.index;
  $("page-label").textContent = pagination
    ? `${pagination.page + 1} / ${pagination.count} 页`
    : ordinal ? `${ordinal} / ${items?.length || count(current)}` : "目录跳转";
  $("page-label").dataset.chapter = location.index;
  $("palm-position").textContent = pagination
    ? `${pagination.page + 1} / ${pagination.count} · ${Math.round(progress * 100)}%`
    : `${title} · ${Math.round(progress * 100)}%`;
  $("position-label").textContent =
    current.type === "pdf"
      ? `${current.pageOffset !== null && location.index > current.pageOffset ? "书页 " + (location.index - current.pageOffset) : "PDF 第 " + location.index + " 页"} · ${title}`
      : title;
  $("position-label").setAttribute("aria-label", `定位到${$("position-label").textContent}，已读${$("position-label").dataset.progress}`);
  const view = $("reading-viewport"),
    first = pagination ? pagination.page === 0 : view.scrollTop < 1,
    last = pagination
      ? pagination.page === pagination.count - 1
      : view.scrollTop + view.clientHeight >= view.scrollHeight - 2;
  $("previous-button").disabled = $("palm-previous").disabled =
    flipBusy || (location.index === 1 && first);
  $("next-button").disabled = $("palm-next").disabled =
    flipBusy || (location.index === count(current) && last);
  const mode = readingMode();
  $("reading-mode").innerHTML = icon(mode === "pages" ? "pages" : "scroll");
  $("reading-mode").setAttribute(
    "aria-label",
    mode === "pages" ? "当前翻页阅读，切换为滚动" : "当前连续滚动，切换为翻页",
  );
  $("reading-mode").dataset.action = mode === "pages" ? "切换为连续滚动" : "切换为翻页阅读";
  $("reading-mode").title = $("reading-mode").dataset.action;
  if (readerReady) {
    const here = {
      ...location,
      top: current.type === "pdf" ? pdfLocalTop() : view.scrollTop,
      anchor: scrollAnchor === undefined ? (retainedAnchor || captureAnchor()) : scrollAnchor,
    };
    $("bookmark-button").setAttribute(
      "aria-pressed",
      String(
        bookmarks.some(
          (mark) => mark.book === current.id && samePlace(mark.position, here),
        ),
      ),
    );
  }
}

function renderToc() {
  if (!current) return;
  const text = $("toc-search").value.trim().toLocaleLowerCase();
  const entries = new Map(
    flatToc(current.toc || []).map((item, index) => [item, index]),
  );
  const active = activeTocItem();
  function node(item, inherited = false) {
    const matches = inherited || item.title.toLocaleLowerCase().includes(text);
    const children = (item.children || [])
      .map((child) => node(child, matches))
      .join("");
    if (text && !matches && !children) return "";
    const currentItem = active === item;
    const row = `<button class="toc-item${currentItem ? " active" : ""}" data-toc-entry="${entries.get(item)}" data-index="${item.index || ""}" data-fragment="${escapeHTML(item.fragment || "")}" ${!item.index ? "disabled" : ""} ${currentItem ? 'aria-current="true"' : ""}><span>${escapeHTML(item.title)}</span>${item.printed ? `<small>${escapeHTML(item.printed)}</small>` : ""}</button>`;
    if (!item.children?.length) return row;
    const open = !!text || flatToc([item]).includes(active);
    return `<details ${open ? "open" : ""}><summary><span>${escapeHTML(item.title)}</span>${item.printed ? `<small>${escapeHTML(item.printed)}</small>` : ""}</summary>${item.index ? `<button class="toc-item${currentItem ? " active" : ""}" data-toc-entry="${entries.get(item)}" data-index="${item.index}" data-fragment="${escapeHTML(item.fragment || "")}" ${currentItem ? 'aria-current="true"' : ""}><span>${current.type === "pdf" ? "本章起始页" : "从这里阅读"}</span></button>` : ""}${children}</details>`;
  }
  $("toc-list").innerHTML =
    (current.toc || []).map((item) => node(item)).join("") ||
    `<div class="empty-state">${current.processing === "pending" ? "正在建立原书目录，可先按页阅读。" : text ? "没有找到这个章节。" : "暂无可用目录。"}</div>`;
  $("toc-source").textContent =
    current.tocSource === "ocr-contents" && current.pageOffset === null
      ? "请在书籍设置中校正页码"
      : "";
  $("toc-edit").hidden = current.type !== "txt";
  renderBookmarks();
}
function samePlace(a, b) {
  if (
    current.type === "txt" &&
    Number.isFinite(a.sourceOffset) &&
    Number.isFinite(b.sourceOffset)
  )
    return Math.abs(a.sourceOffset - b.sourceOffset) < 20;
  if (a.index !== b.index) return false;
  if (current.type === "pdf" || !a.anchor || !b.anchor)
    return Math.abs((a.top || 0) - (b.top || 0)) < 80;
  return (
    (a.anchor.sourceNode ?? a.anchor.index) ===
      (b.anchor.sourceNode ?? b.anchor.index) &&
    Math.abs((a.anchor.charOffset || 0) - (b.anchor.charOffset || 0)) < 20
  );
}
const bookmarkWrites = new Set();
function updateBookmarkBusy() {
  const busy = bookmarkWrites.has(current?.id);
  $("bookmark-button").disabled = !readerReady || busy;
  $("bookmark-button").setAttribute("aria-busy", String(busy));
  for (const button of $("bookmarks-list").querySelectorAll(
    "[data-remove-mark]",
  ))
    button.disabled = busy;
}
async function writeBookmarks(book, action) {
  if (bookmarkWrites.has(book)) throw new Error("正在保存书签，请稍候。");
  bookmarkWrites.add(book);
  updateBookmarkBusy();
  try {
    await action();
  } finally {
    bookmarkWrites.delete(book);
    renderBookmarks();
    updateBookmarkBusy();
  }
}
function renderBookmarks() {
  if (!current) return;
  const marks = bookmarks.filter((mark) => mark.book === current.id);
  const signature = JSON.stringify(marks);
  if ($("bookmarks-list").dataset.signature !== signature) {
    $("bookmarks-list").dataset.signature = signature;
    $("bookmarks-list").innerHTML =
    marks
      .map(
        (mark) =>
          `<div class="bookmark-row"><button class="bookmark-open" data-mark="${escapeHTML(mark.id)}">${escapeHTML(mark.label)}<small>${escapeHTML(mark.detail)}</small></button><button class="icon-button" data-remove-mark="${escapeHTML(mark.id)}" aria-label="删除书签">${icon("close")}</button></div>`,
      )
      .join("") || `<div class="empty-state still-water">${scene("slip")}暂无书签</div>`;
  }
  const position = makePosition();
  $("bookmark-button").setAttribute(
    "aria-pressed",
    String(marks.some((mark) => samePlace(mark.position, position))),
  );
  updateBookmarkBusy();
}
async function toggleBookmark() {
  if (!readerReady || bookmarkWrites.has(current?.id)) return;
  const position = makePosition();
  const mark = bookmarks.find(
    (mark) => mark.book === current.id && samePlace(mark.position, position),
  );
  if (mark) {
    await removeBookmark(mark.id);
  } else {
    const added = {
      id: crypto.randomUUID(),
      book: current.id,
      position,
      label: chapterTitle(),
      detail:
        current.type === "pdf"
          ? `PDF 第 ${location.index} 页`
          : pagination
            ? `本章第 ${pagination.page + 1} 页 · ${Math.round(position.progress * 100)}%`
            : `${Math.round(position.progress * 100)}%`,
    };
    try {
      await writeBookmarks(added.book, async () => {
        const response = await postState({ bookmarkChanges: { add: [added] } });
        bookmarks = response.bookmarks;
      });
    } catch (error) {
      toast(error.message, { kind: "error" });
    }
  }
  renderBookmarks();
}
async function removeBookmark(id) {
  const mark = bookmarks.find((item) => item.id === id);
  if (!mark || bookmarkWrites.has(mark.book)) return;
  try {
    await writeBookmarks(mark.book, async () => {
      const response = await postState({ bookmarkChanges: { remove: [id] } });
      bookmarks = response.bookmarks;
    });
    toast("书签已移除。", {
      undo: async () => {
        await writeBookmarks(mark.book, async () => {
          const response = await postState({
            bookmarkChanges: { add: [mark] },
          });
          bookmarks = response.bookmarks;
        });
      },
    });
  } catch (error) {
    toast(error.message, { kind: "error" });
  }
}

const pinning = new Set();
async function setPinned(id, pinned, offerUndo = true) {
  if (pinning.has(id)) throw new Error("这本书正在保存，请稍后重试。");
  pinning.add(id);
  const button = document.querySelector(`[data-star="${CSS.escape(id)}"]`);
  button?.setAttribute("aria-busy", "true");
  const previous = !!books.find((book) => book.id === id)?.onShelf;
  try {
    const response = await post("/api/books/" + id, { onShelf: pinned });
    const book = books.find((item) => item.id === id);
    if (book) book.onShelf = response.book.onShelf;
    renderLibrary();
    if (offerUndo)
      toast(pinned ? "已加入常读。" : "已移出常读。", {
        focusTarget: button,
        undo: async () => {
          if (!!books.find((item) => item.id === id)?.onShelf !== pinned)
            throw new Error("常读状态已再次更改，已保留最新选择。");
          await setPinned(id, previous, false);
        },
      });
  } finally {
    pinning.delete(id);
    button?.removeAttribute("aria-busy");
  }
}

function dismissSelection() {
  currentSelection = null;
  $("selection-toolbar").hidden = true;
  $("selection-more-menu").hidePopover();
  document
    .querySelectorAll(".pdf-object.selected")
    .forEach((element) => element.classList.remove("selected"));
  const doc = $("epub-frame").contentDocument;
  doc
    ?.querySelectorAll("[data-reader-selected]")
    .forEach((element) => element.removeAttribute("data-reader-selected"));
}
function clearSelection() {
  selectionEpoch++;
  selectionAction = null;
  dismissSelection();
  window.getSelection()?.removeAllRanges();
  try {
    $("epub-frame").contentWindow?.getSelection()?.removeAllRanges();
  } catch {}
}
function rememberSelectionAction() {
  if (!currentSelection) return;
  const doc =
    currentSelection.document ||
    (current.type === "epub" ? frameDocument() : document);
  const selected = doc.getSelection();
  selectionAction = {
    book: current.id,
    epoch: selectionEpoch,
    selection: { ...currentSelection },
    document: doc,
    range:
      currentSelection.kind === "text" && selected?.rangeCount
        ? selected.getRangeAt(0).cloneRange()
        : null,
    element:
      current.type === "pdf"
        ? document.querySelector(".pdf-object.selected")
        : doc.querySelector("[data-reader-selected]"),
  };
}
function restoreSelectionAction(saved = selectionAction, consume = true) {
  if (
    !saved ||
    saved.epoch !== selectionEpoch ||
    route !== "reader" ||
    !readerReady ||
    saved.book !== current?.id
  )
    return false;
  const doc = current.type === "epub" ? frameDocument() : document;
  if (doc !== saved.document) return false;
  if (
    document.activeElement?.closest(".question-panel,.translation-panel")
      ?.hidden
  )
    $("reading-viewport").focus({ preventScroll: true });
  let rectangle;
  if (saved.element?.isConnected) {
    if (current.type === "pdf") saved.element.classList.add("selected");
    else saved.element.setAttribute("data-reader-selected", "true");
    rectangle = saved.element.getBoundingClientRect();
  } else if (saved.range) {
    const root =
      current.type === "epub"
        ? doc.body
        : current.type === "pdf"
          ? $("pdf-paper")
          : $("chapter-body");
    if (!root?.contains(saved.range.commonAncestorContainer)) return false;
    const selected = doc.getSelection();
    selected.removeAllRanges();
    selected.addRange(saved.range.cloneRange());
    rectangle = [...saved.range.getClientRects()]
      .filter((rect) => rect.width && rect.height)
      .at(-1);
  }
  if (!rectangle) return false;
  if (consume) selectionAction = null;
  currentSelection = { ...saved.selection };
  if (doc !== document) {
    const frame = $("epub-frame").getBoundingClientRect();
    rectangle = {
      left: rectangle.left + frame.left,
      top: rectangle.top + frame.top,
      bottom: rectangle.bottom + frame.top,
      width: rectangle.width,
      height: rectangle.height,
    };
  }
  showToolbar(rectangle);
  return true;
}
function watchSelection(doc) {
  let dragging = false,
    pdfDragAnchor = null,
    preservePdfAnchor = false,
    highlightFrame,
    timer,
    pendingAction,
    pointerStart,
    pointerMoved = false;
  const schedule = (event) => {
    if (
      event?.target?.closest?.(
        ".selection-toolbar,#selection-more-menu,.question-panel,.translation-panel,.reader-settings",
      )
    )
      return;
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (
        selectionAction &&
        (!$("question-panel").hidden || !$("translation-panel").hidden)
      )
        return;
      if (route === "reader" && !dragging) captureSelection(doc);
    }, 80);
  };
  doc.addEventListener("pointerdown", (event) => {
    if (
      event.target.closest?.(
        ".selection-toolbar,#selection-more-menu,.question-panel,.translation-panel,.reader-settings",
      )
    )
      return;
    dragging = true;
    pendingAction = selectionAction;
    selectionAction = null;
    pointerStart = [event.clientX, event.clientY];
    pointerMoved = false;
    pdfDragAnchor = null;
    preservePdfAnchor = !event.shiftKey;
    if (!event.target.closest?.(".pdf-object")) dismissSelection();
  });
  doc.addEventListener("mousedown", (event) => {
    if (event.detail > 1) preservePdfAnchor = false;
  });
  doc.addEventListener("pointerup", (event) => {
    dragging = false;
    pdfDragAnchor = null;
    if (pendingAction && !pointerMoved && doc.getSelection()?.isCollapsed)
      restoreSelectionAction(pendingAction);
    pendingAction = null;
    schedule(event);
  });
  doc.addEventListener("pointermove", (event) => {
    if (
      dragging &&
      pointerStart &&
      Math.hypot(
        event.clientX - pointerStart[0],
        event.clientY - pointerStart[1],
      ) > 4
    )
      pointerMoved = true;
  });
  doc.addEventListener("pointercancel", () => {
    dragging = false;
    pdfDragAnchor = null;
    pendingAction = null;
  });
  doc.addEventListener("selectionchange", () => {
    const selection = doc.getSelection();
    if (
      dragging &&
      preservePdfAnchor &&
      doc === document &&
      current?.type === "pdf"
    ) {
      if (
        !pdfDragAnchor &&
        selection?.anchorNode?.parentElement?.closest(".textLayer")
      )
        pdfDragAnchor = {
          node: selection.anchorNode,
          offset: selection.anchorOffset,
        };
      else if (
        pdfDragAnchor?.node.isConnected &&
        selection?.focusNode &&
        (selection.anchorNode !== pdfDragAnchor.node ||
          selection.anchorOffset !== pdfDragAnchor.offset)
      ) {
        // WebKit can re-anchor at the next absolute page while dragging through a scroll.
        selection.setBaseAndExtent(
          pdfDragAnchor.node,
          pdfDragAnchor.offset,
          selection.focusNode,
          selection.focusOffset,
        );
      }
    }
    if (doc === document && !highlightFrame)
      highlightFrame = requestAnimationFrame(() => {
        highlightFrame = null;
        paintOcrSelection($("pdf-paper"), doc.getSelection());
        paintNativeSelection($("pdf-paper"), doc.getSelection());
      });
    if (
      (!selection?.rangeCount || selection.isCollapsed) &&
      currentSelection?.document === doc
    )
      dismissSelection();
    else if (!dragging) schedule();
  });
  // Mouseup also covers native text selection and accessibility-driven selection.
  doc.addEventListener("mouseup", schedule);
}
function selectionDetails(position) {
  const actual = { ...position };
  let label =
    current.type === "pdf"
      ? "PDF 第 " +
        actual.index +
        (actual.endIndex > actual.index ? "–" + actual.endIndex : "") +
        " 页"
      : current.chapters[actual.index - 1]?.title || current.title;
  if (current.type === "epub") {
    if (actual.resource) label = "原书附加内容";
    else if (
      $("epub-frame").dataset.chapter ===
      current.chapters[actual.index - 1]?.url
    ) {
      const doc = frameDocument(),
        anchor = actual.anchor;
      const element =
        anchor &&
        (Number.isSafeInteger(anchor.sourceNode)
          ? doc.querySelector(`[data-source-node="${anchor.sourceNode}"]`)
          : readingElements()[anchor.index]);
      const section = epubTocAtAnchor(current.toc || [], actual.index, {
        doc,
        element,
        offset: anchor?.charOffset || 0,
      });
      if (section) {
        actual.fragment = section.fragment || "";
        label = section.title;
      }
    }
  }
  return { position: actual, source: `《${current.title}》 · ${label}` };
}
function showToolbar(rectangle) {
  const bar = $("selection-toolbar");
  bar.hidden = false;
  bar.dataset.content = /^[A-Za-z][A-Za-z\'-]{0,48}$/.test(currentSelection.text?.trim() || "") ? "word" : currentSelection.kind;
  $("copy-selection").hidden = currentSelection.kind === "image";
  $("translate-selection").hidden =
    currentSelection.kind === "image" ||
    currentSelection.kind === "equation" ||
    !currentSelection.text?.trim();
  $("copy-image").hidden = !currentSelection.image;
  $("pin-selection").hidden = current.shelf !== "学习";
  $("lookup-selection").hidden = reference || !(window.webkit?.messageHandlers?.appNative || window.webkit?.messageHandlers?.readerNative) || currentSelection.kind !== "text" || !currentSelection.text?.trim() || currentSelection.text.trim().length > 100;
  $("chapter-start").hidden =
    current.type !== "txt" ||
    !current.parseEnabled ||
    !Number.isFinite(currentSelection.position?.sourceOffset);
  const order = bar.dataset.content === "word"
    ? ["translate-selection", "copy-selection", "ask-selection"]
    : currentSelection.kind !== "text"
      ? ["ask-selection", "save-selection", "copy-selection", "copy-image"]
      : current.shelf === "学习"
        ? ["ask-selection", "search-selection", "save-selection"]
        : ["translate-selection", "ask-selection", "save-selection"];
  const actions = ["copy-selection", "copy-image", "ask-selection", "translate-selection", "search-selection", "save-selection"];
  const primary = order.filter(id => !$(id).hidden).slice(0, 3);
  const more = $("selection-more-toggle");
  const menu = $("selection-more-menu");
  for (const id of actions) if (!primary.includes(id)) menu.insertBefore($(id), $("save-selection-note"));
  for (const id of primary) bar.insertBefore($(id), more);
  more.hidden = ![...menu.children].some(button => !button.hidden);
  $("copy-label").textContent =
    currentSelection.format === "latex"
      ? "复制 LaTeX"
      : currentSelection.format === "mathml"
        ? "复制 MathML"
        : currentSelection.kind === "table"
          ? "复制表格"
          : "复制";
  bar.style.left = `${Math.max(7, Math.min(innerWidth - bar.offsetWidth - 7, rectangle.left + rectangle.width / 2 - bar.offsetWidth / 2))}px`;
  const viewport = $("reading-viewport").getBoundingClientRect();
  const top = Math.max(8, viewport.top), bottom = Math.min(innerHeight - 8, viewport.bottom);
  const above = rectangle.top - bar.offsetHeight - 8;
  const below = rectangle.bottom + 8;
  bar.style.top = `${Math.max(top, Math.min(bottom - bar.offsetHeight, above >= top ? above : below))}px`;
}
function refreshSelectionToolbar() {
  if (currentSelection) revealReaderTools();
  const selected = document.querySelector(".pdf-object.selected");
  if (currentSelection && selected) {
    const rectangle = selected.getBoundingClientRect(),
      viewport = $("reading-viewport").getBoundingClientRect();
    if (rectangle.bottom > viewport.top && rectangle.top < viewport.bottom) {
      showToolbar(rectangle);
      return;
    }
  }
  $("selection-toolbar").hidden = true;
}
function captureSelection(doc = document) {
  const selection = doc.defaultView.getSelection();
  if (!selection?.rangeCount || selection.isCollapsed) return;
  const range = selection.getRangeAt(0);
  const root =
    current?.type === "epub"
      ? $("epub-frame").contentDocument?.body
      : current?.type === "pdf"
        ? $("pdf-paper")
        : $("chapter-body");
  if (!root?.contains(range.commonAncestorContainer)) return;
  const savedRange = selectionAction?.range;
  if (
    selectionAction &&
    (!savedRange ||
      savedRange.startContainer !== range.startContainer ||
      savedRange.startOffset !== range.startOffset ||
      savedRange.endContainer !== range.endContainer ||
      savedRange.endOffset !== range.endOffset)
  )
    selectionAction = null;
  const text =
    current.type === "pdf"
      ? canonicalSelection(range, root)
      : selection.toString().trim();
  if (!text) return;
  const selectedPages =
    current.type === "pdf" ? pdfSelectionPages(range, root) : [];
  const pdfPage =
    selectedPages[0]?.dataset.page ||
    range.startContainer.parentElement?.closest(".pdf-page")?.dataset.page;
  const position = {
    ...makePosition(),
    index: Number(pdfPage) || location.index,
  };
  if (pdfPage) {
    const endPage = Number(selectedPages.at(-1)?.dataset.page);
    if (endPage > position.index) position.endIndex = endPage;
    const page = pdfPageElement(Number(pdfPage));
    Object.assign(position, canonicalPosition(range, page));
    const rectangle = page.getBoundingClientRect(),
      selected = range.getClientRects()[0];
    if (selected && rectangle.height)
      position.pdfY = clamp(
        (selected.top - rectangle.top) / rectangle.height,
        0,
        1,
      );
  } else {
    const elements = readingElements(),
      element = elements
        .filter((element) => element.contains(range.startContainer))
        .at(-1);
    if (element) {
      const before = doc.createRange();
      before.selectNodeContents(element);
      before.setEnd(range.startContainer, range.startOffset);
      position.anchor = {
        index: elements.indexOf(element),
        sourceNode: element.dataset.sourceNode
          ? Number(element.dataset.sourceNode)
          : undefined,
        quote: sliceText(element.textContent.trim(), 0, 60),
        charOffset: before.toString().length,
        pixels: 0,
      };
      if (current.type === "txt")
        position.sourceOffset =
          Number(element.dataset.sourceOffset) + position.anchor.charOffset;
    }
  }
  currentSelection = {
    document: doc,
    text,
    kind: "text",
    ...(current.type === "pdf" ? { rects: pdfSelectionRects(range, root) } : {}),
    ...selectionDetails(position),
  };
  const rects = [...range.getClientRects()].filter(
    (rect) => rect.width && rect.height,
  );
  if (!rects.length) return;
  const rectangle = rects.at(-1);
  if (doc !== document) {
    const frame = $("epub-frame").getBoundingClientRect();
    showToolbar({
      left: rectangle.left + frame.left,
      top: rectangle.top + frame.top,
      bottom: rectangle.bottom + frame.top,
      width: rectangle.width,
      height: rectangle.height,
    });
  } else showToolbar(rectangle);
}
async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    toast("已复制。", { kind: "success" });
  } catch {
    toast("请选中文字后按 ⌘C 复制。", { kind: "warning" });
  }
}
async function copyImage() {
  if (!currentSelection?.image) return;
  try {
    await copyPng(currentSelection.image);
    toast("原图已复制。", { kind: "success" });
  } catch {
    toast("图片暂时无法复制，可在原书中查看完整图像。", { kind: "warning" });
  }
}

function pdfObjectImage(root, bbox) {
  const source = root.parentElement?.querySelector("canvas");
  if (!source?.width) return null;
  const [x0, y0, x1, y1] = bbox;
  const width = Math.max(1, Math.ceil((x1 - x0) * source.width)),
    height = Math.max(1, Math.ceil((y1 - y0) * source.height));
  const scale = Math.min(1, 2048 / Math.max(width, height));
  const image = document.createElement("canvas");
  image.width = Math.ceil(width * scale);
  image.height = Math.ceil(height * scale);
  image
    .getContext("2d")
    .drawImage(
      source,
      x0 * source.width,
      y0 * source.height,
      width,
      height,
      0,
      0,
      image.width,
      image.height,
    );
  return image.toDataURL("image/png");
}
function renderObjects(blocks, viewport, root, page) {
  root.parentElement._readerBlocks = blocks;
  root.replaceChildren();
  for (const block of blocks.filter((block) =>
    ["equation", "image", "table"].includes(block.type),
  )) {
    const [x0, y0, x1, y1] = block.bbox,
      button = document.createElement("button");
    button.className = "pdf-object";
    button.setAttribute(
      "aria-label",
      block.type === "equation"
        ? "选择完整公式"
        : block.type === "table"
          ? "选择完整表格"
          : "选择完整插图",
    );
    Object.assign(button.style, {
      left: `${x0 * viewport.width}px`,
      top: `${y0 * viewport.height}px`,
      width: `${(x1 - x0) * viewport.width}px`,
      height: `${(y1 - y0) * viewport.height}px`,
    });
    button.onclick = () => {
      clearSelection();
      button.classList.add("selected");
      currentSelection = {
        kind: block.type,
        text: block.text || "[完整图表]",
        rects: [{ page, bbox: [...block.bbox] }],
        image: pdfObjectImage(root, block.bbox) || block.image,
        format: block.type === "equation" ? "latex" : null,
        position: {
          ...makePosition(),
          index: page,
          blockOrder: blocks.indexOf(block),
          blockOffset: 0,
          top: y0 * viewport.height,
          pdfY: y0,
        },
        source: `《${current.title}》 · PDF 第 ${page} 页`,
      };
      showToolbar(button.getBoundingClientRect());
    };
    root.append(button);
  }
}
function renderOCR(data, viewport, root) {
  renderOcrLayer(root, data, viewport, current.language);
}
async function prepareOcr(book, page, viewport, revision, root) {
  if (!book.parseEnabled) {
    if (page === location.index) {
      $("ocr-status").hidden = false;
      $("ocr-status").innerHTML =
        '扫描页没有文字层。<button id="enable-page-ocr">开启文档解析</button>';
      $("enable-page-ocr").onclick = async () => {
        const response = await post("/api/books/" + book.id, {
          parseEnabled: true,
        });
        Object.assign(current, response.book);
        renderCurrent(makePosition());
      };
    }
    return;
  }
  if (root.dataset.ocr === "loading") {
    showPdfOcrStatus(root);
    return;
  }
  root.dataset.ocr = "loading";
  const key = book.id + ":" + page;
  if (page === location.index) {
    $("ocr-status").textContent = "正在准备本页可选文字…";
    $("ocr-status").hidden = false;
  }
  try {
    if (!ocrCache.has(key))
      ocrCache.set(
        key,
        api(`/api/ocr?book=${book.id}&page=${page}&client=${writer}`).catch(
          (error) => {
            ocrCache.delete(key);
            throw error;
          },
        ),
      );
    const data = await ocrCache.get(key);
    if (
      revision !== renderRevision ||
      !current.parseEnabled ||
      !root.isConnected ||
      root._viewport !== viewport
    )
      return;
    let blocks = data.blocks;
    if (
      current.enrichmentUrl &&
      (book.enhancementRevision !== current.enhancementRevision || !blocks)
    ) {
      blocks = (await api(`/api/enrichment?book=${book.id}&page=${page}`))
        .blocks;
      if (
        revision !== renderRevision ||
        !root.isConnected ||
        root._viewport !== viewport
      )
        return;
    }
    renderOCR(data, viewport, root.querySelector(".textLayer"));
    await alignTextLayer(
      root.querySelector(".textLayer"),
      blocks,
      post,
      book.id,
      page,
    );
    if (
      revision !== renderRevision ||
      !root.isConnected ||
      root._viewport !== viewport
    )
      return;
    if (blocks)
      renderObjects(
        blocks,
        viewport,
        root.querySelector(".object-layer"),
        page,
      );
    root.dataset.ocr = "ready";
    if (page === location.index) {
      clearTimeout(ocrTimer);
      if (data.lines.length) {
        $("ocr-status").hidden = true;
        return;
      }
      $("ocr-status").textContent = "本页未识别出文字。";
      ocrTimer = setTimeout(() => {
        if (
          revision === renderRevision &&
          page === location.index &&
          root.dataset.ocr === "ready"
        )
          $("ocr-status").hidden = true;
      }, 1800);
    }
  } catch (error) {
    if (
      revision !== renderRevision ||
      !root.isConnected ||
      root._viewport !== viewport
    )
      return;
    root.dataset.ocr = "error";
    root._ocrError = error.message;
    if (revision === renderRevision && page === location.index) {
      showPdfOcrStatus(root);
    }
  }
}
function showPdfOcrStatus(root) {
  if (!root || Number(root.dataset.page) !== location?.index) return;
  if (root.dataset.ocr === "loading") {
    clearTimeout(ocrTimer);
    $("ocr-status").textContent = `正在准备第 ${location.index} 页可选文字…`;
    $("ocr-status").hidden = false;
  } else if (root.dataset.ocr === "error") {
    const retry = document.createElement("button");
    retry.textContent = "重试本页";
    retry.onclick = () => {
      delete root.dataset.ocr;
      ensurePdfPages();
    };
    $("ocr-status").replaceChildren(
      document.createTextNode(root._ocrError + " "),
      retry,
    );
    $("ocr-status").hidden = false;
  } else if (["ready", "native"].includes(root.dataset.ocr))
    $("ocr-status").hidden = true;
}
let pdfWarmStamp = null,
  pdfWarmQueue = Promise.resolve(),
  pdfEnhancementTimer;
function warmPdfPages() {
  if (!current?.parseEnabled) return leavePdfPreparation();
  const stamp = current.id + ":" + location.index;
  if (stamp === pdfWarmStamp) return;
  pdfWarmStamp = stamp;
  const value = {
    action: "nearby",
    book: current.id,
    page: location.index,
    client: writer,
  };
  pdfWarmQueue = pdfWarmQueue
    .catch(() => {})
    .then(() => post("/api/pdf/prepare", value))
    .catch(() => {
      if (pdfWarmStamp === stamp) pdfWarmStamp = null;
    });
}
function leavePdfPreparation() {
  if (pdfWarmStamp === null) return;
  pdfWarmStamp = null;
  pdfWarmQueue = pdfWarmQueue
    .catch(() => {})
    .then(() => post("/api/pdf/prepare", { action: "leave", client: writer }))
    .catch(() => {});
}
async function refreshPdfObjects(book, root, revision) {
  if (
    !book.parseEnabled ||
    !book.enrichmentUrl ||
    !root?._viewport ||
    !root._textReady
  )
    return;
  const viewport = root._viewport;
  const data = await api(
    `/api/enrichment?book=${book.id}&page=${root.dataset.page}`,
  );
  if (
    revision !== renderRevision ||
    current?.id !== book.id ||
    !root.isConnected ||
    root._viewport !== viewport
  )
    return;
  renderObjects(
    data.blocks,
    root._viewport,
    root.querySelector(".object-layer"),
    Number(root.dataset.page),
  );
  if (["native", "ready"].includes(root.dataset.ocr))
    await alignTextLayer(
      root.querySelector(".textLayer"),
      data.blocks,
      post,
      book.id,
      Number(root.dataset.page),
    );
}
function refreshPdfEnhancements() {
  clearTimeout(pdfEnhancementTimer);
  for (const key of ocrCache.keys())
    if (key.startsWith(current.id + ":")) ocrCache.delete(key);
  const book = current,
    revision = renderRevision;
  let deferred = false;
  for (const root of $("pdf-paper").children) {
    if (root.dataset.rendered !== "ready" || !root._textReady) continue;
    if (currentSelection?.position?.index === Number(root.dataset.page)) {
      deferred = true;
      continue;
    }
    refreshPdfObjects(book, root, revision).catch(() => {});
  }
  if (deferred)
    pdfEnhancementTimer = setTimeout(() => {
      if (
        revision === renderRevision &&
        route === "reader" &&
        current?.id === book.id
      )
        refreshPdfEnhancements();
    }, 500);
}
let pdfDocument,
  pdfRevision = 0,
  pdfZoomAdjusted = false,
  pdfUse = 0,
  pdfDirection = 1,
  pdfRenderQueue = Promise.resolve();
const pdfTasks = new Map();
const pdfQueued = new Set();
const pdfPageDimensions = new WeakMap();
const pdfPreviews = new PdfPreviewCache();
function releasePdfPage(root) {
  clearTimeout(root._textTimer);
  delete root._textTimer;
  delete root._startText;
  delete root._textPreparing;
  root.onpointerenter = root.onpointerdown = null;
  root.querySelectorAll("canvas").forEach((canvas) => {
    canvas.width = 0;
    canvas.height = 0;
  });
  root.replaceChildren();
  root._pageProxy?.cleanup();
  delete root._pageProxy;
  delete root._viewport;
  delete root._readerBlocks;
  delete root._textReady;
  delete root._lastUsed;
  delete root.dataset.rendered;
  delete root.dataset.ocr;
  root.setAttribute("aria-hidden", "true");
}
function pdfPageElement(index) {
  return $("pdf-paper").querySelector(`[data-page="${index}"]`);
}
function pdfPageTop(index) {
  const element = pdfPageElement(index),
    view = $("reading-viewport");
  return element
    ? element.getBoundingClientRect().top -
        view.getBoundingClientRect().top +
        view.scrollTop
    : 0;
}
function pdfLocalTop() {
  return $("reading-viewport").scrollTop - pdfPageTop(location?.index || 1);
}
function scrollPdfTo(position) {
  const height = pdfPageElement(position.index)?.offsetHeight || 1;
  const top = Number.isFinite(position.pdfY)
    ? position.pdfY * height
    : position.top || 0;
  if (position.index === current.pages || prefs.pdfMode === "pages") {
    const stack = $("pdf-paper");
    stack.style.paddingBottom = `${Math.max(parseFloat(stack.style.paddingBottom) || 0, $("reading-viewport").clientHeight - (height - top))}px`;
  }
  $("reading-viewport").scrollTop =
    pdfPageTop(position.index) + Math.min(top, Math.max(0, height - 20));
}
async function paintPdfPage(index, revision) {
  const root = pdfPageElement(index);
  if (
    !root ||
    ![undefined, "lost"].includes(root.dataset.rendered) ||
    revision !== renderRevision
  )
    return;
  root.dataset.rendered = "loading";
  pdfPreviews.show(index, root);
  root.removeAttribute("aria-hidden");
  root.setAttribute("aria-busy", "true");
  const pdf = pdfDocument;
  let task, canvas;
  const active = () =>
    revision === renderRevision && root.isConnected && pdf === pdfDocument;
  try {
    const page = await pdf.getPage(index);
    if (!active()) return;
    root._pageProxy = page;
    const viewport = page.getViewport({
        scale:
          parseFloat(root.style.width) / page.getViewport({ scale: 1 }).width,
      }),
      // Bound each backing store to 8 MP, including enlarged pages on Retina displays.
      density = Math.min(
        devicePixelRatio || 1,
        2,
        Math.sqrt(8_000_000 / (viewport.width * viewport.height)),
      );
    root.style.height = `${viewport.height}px`;
    canvas = document.createElement("canvas");
    canvas.className = "pdf-bitmap";
    canvas.setAttribute("aria-label", `PDF 第 ${index} 页`);
    canvas.width = Math.floor(viewport.width * density);
    canvas.height = Math.floor(viewport.height * density);
    canvas.style.width = `${viewport.width}px`;
    canvas.style.height = `${viewport.height}px`;
    const context = canvas.getContext("2d", { alpha: false });
    if (!context) throw new Error("页面画布暂时不可用。");
    task = renderPdfBitmap(page, {
      canvasContext: context,
      viewport,
      transform: density === 1 ? null : [density, 0, 0, density, 0, 0],
    });
    pdfTasks.set(index, task);
    await task.promise;
    if (!active()) return;
    if (context.isContextLost?.()) throw new Error("页面画布需要重新准备。");
    // Publish the finished bitmap; a retry keeps the existing selection layer intact.
    canvas.addEventListener("contextlost", (event) => {
      event.preventDefault();
      if (!active() || root.querySelector(".pdf-bitmap") !== canvas) return;
      root.dataset.rendered = "lost";
      ensurePdfPages();
    });
    const previous = root.querySelector(".pdf-bitmap");
    if (previous) {
      previous.replaceWith(canvas);
      previous.width = previous.height = 0;
    } else root.prepend(canvas);
    const preview = root.querySelector(".pdf-preview");
    if (preview) {
      preview.remove();
      preview.width = preview.height = 0;
    }
    pdfPreviews.remember(index, canvas);
    root.querySelector(".pdf-page-error")?.remove();
    let text = root.querySelector(".textLayer");
    if (text) {
      root.dataset.rendered = "ready";
      return;
    }
    text = document.createElement("div");
    root._viewport = viewport;
    text.className = "textLayer";
    const objects = document.createElement("div");
    objects.className = "object-layer";
    root.append(text, objects);
    // Selection metadata is independent of the successfully drawn page image.
    root.dataset.rendered = "ready";
    // Text extraction/alignment must not hold up the next page's bitmap.
    root._startText = () =>
      preparePdfText(page, text, root, viewport, index, revision);
    root.onpointerenter = root.onpointerdown = () =>
      schedulePdfText(root, true);
    if (shouldPreparePdfText(index)) schedulePdfText(root);
  } catch (error) {
    if (!active()) return;
    if (error.name === "RenderingCancelledException") {
      if (root.querySelector(".pdf-bitmap")) root.dataset.rendered = "lost";
      else {
        const preview = root.querySelector(".pdf-preview");
        if (preview) {
          preview.remove();
          preview.width = preview.height = 0;
        }
        delete root.dataset.rendered;
        root._pageProxy?.cleanup();
        delete root._pageProxy;
      }
      return;
    }
    root.dataset.rendered = "error";
    root.querySelector(".pdf-page-error")?.remove();
    const message = document.createElement("div");
    message.className = "pdf-page-error";
    const detail = document.createElement("p");
    detail.textContent = `第 ${index} 页暂时无法显示。${error.message || ""}`;
    const retry = document.createElement("button");
    retry.className = "secondary-button";
    retry.textContent = "重新加载此页";
    retry.onclick = () => {
      root.dataset.rendered = "lost";
      paintPdfPage(index, revision).then(ensurePdfPages);
    };
    message.append(detail, retry);
    root.append(message);
  } finally {
    if (pdfTasks.get(index) === task) pdfTasks.delete(index);
    if (canvas && canvas !== root.querySelector(".pdf-bitmap"))
      canvas.width = canvas.height = 0;
    if (active()) root.setAttribute("aria-busy", "false");
  }
}
function visiblePdfPages() {
  const view = $("reading-viewport").getBoundingClientRect(),
    pages = new Set();
  // Use the reading viewport, not the entire window (toolbars and sidebars are outside it).
  for (const page of wantedPdfPages()) {
    const root = pdfPageElement(page);
    if (!root) continue;
    const rectangle = root.getBoundingClientRect();
    if (
      rectangle.bottom > view.top &&
      rectangle.top < view.bottom &&
      rectangle.right > view.left &&
      rectangle.left < view.right
    )
      pages.add(page);
  }
  return pages;
}
function shouldPreparePdfText(index, visible) {
  return index === location.index ||
    (prefs.pdfMode === "scroll" && index === location.index + pdfDirection) ||
    (visible ?? visiblePdfPages()).has(index);
}
function schedulePdfText(root, immediate = false) {
  const index = Number(root.dataset.page);
  if (root._textReady) {
    if (!root.dataset.ocr && root._viewport && (current.parseEnabled || index === location.index))
      prepareOcr(current, index, root._viewport, renderRevision, root);
    return;
  }
  if (!root._startText || root._textPreparing || (!immediate && root._textTimer)) return;
  clearTimeout(root._textTimer);
  const start = () => {
    root._textTimer = null;
    if (
      !root.isConnected ||
      (!immediate && !shouldPreparePdfText(index))
    )
      return;
    root._textPreparing = true;
    root._startText?.();
  };
  if (immediate) start();
  else root._textTimer = setTimeout(start, 180);
}
async function preparePdfText(page, text, root, viewport, index, revision) {
  const active = () =>
    revision === renderRevision &&
    root.isConnected &&
    root._viewport === viewport &&
    root.querySelector(".textLayer") === text;
  if (!active()) return;
  try {
    const content = await page.getTextContent();
    if (!active()) return;
    if (content.items.some((item) => item.str?.trim())) {
      text.style.setProperty("--scale-factor", viewport.scale);
      text.style.setProperty(
        "--total-scale-factor",
        viewport.scale * (viewport.userUnit || 1),
      );
      const layer = new pdfjs.TextLayer({
        textContentSource: content,
        container: text,
        viewport,
      });
      await layer.render();
      if (!active()) return;
      prepareNativeHighlights(text, layer.textDivs, content, viewport);
      root.dataset.ocr = "native";
    }
    root._textReady = true;
    refreshPdfObjects(current, root, revision).catch(() => {});
    if (shouldPreparePdfText(index)) schedulePdfText(root);
  } catch (error) {
    if (!active()) return;
    root._textReady = true;
    toast("页面已显示，文字层暂时无法准备：" + error.message);
  }
}
function wantedPdfPages() {
  const index = location.index;
  const wanted = new Set([index, index + pdfDirection, index - pdfDirection]);
  if (prefs.pdfMode === "scroll") {
    const view = $("reading-viewport"),
      end = view.scrollTop + view.clientHeight;
    for (let page = index - 1; page >= 1; page--) {
      const root = pdfPageElement(page);
      if (!root || pdfPageTop(page) + root.offsetHeight <= view.scrollTop)
        break;
      wanted.add(page);
    }
    for (
      let page = index;
      page <= current.pages && pdfPageTop(page) < end;
      page++
    )
      wanted.add(page);
  }
  return wanted;
}
function ensurePdfPages() {
  if (!pdfDocument || pdfRevision !== renderRevision) return;
  const revision = renderRevision,
    index = location.index;
  const wanted = wantedPdfPages();
  const visible = visiblePdfPages();
  // A fast jump takes priority over an obsolete, already running prefetch.
  for (const [page, task] of pdfTasks) if (!wanted.has(page)) task.cancel();
  for (const page of new Set([...visible, ...wanted]))
    if (page >= 1 && page <= current.pages) {
      const root = pdfPageElement(page);
      if (root && shouldPreparePdfText(page, visible)) schedulePdfText(root);
      if (root) root._lastUsed = ++pdfUse;
      const canvas = root?.querySelector("canvas");
      if (
        root?.dataset.rendered === "ready" &&
        (!canvas ||
          !canvas.width ||
          !canvas.height ||
          canvas.getContext("2d")?.isContextLost?.())
      )
        root.dataset.rendered = "lost";
      if (
        root &&
        [undefined, "lost"].includes(root.dataset.rendered) &&
        !pdfQueued.has(root)
      ) {
        pdfQueued.add(root);
        pdfRenderQueue = pdfRenderQueue
          .catch(() => {})
          .then(() => {
            pdfQueued.delete(root);
            // Skip obsolete prefetches after a fast scroll or chapter jump.
            if (revision === renderRevision && wantedPdfPages().has(page))
              return paintPdfPage(page, revision);
          })
          .then(() => {
            if (revision === renderRevision) ensurePdfPages();
          })
          .catch((error) => {
            if (
              error.name !== "RenderingCancelledException" &&
              revision === renderRevision
            )
              toast("PDF 页面暂时无法显示：" + error.message);
          });
      }
    }
  const active = pdfPageElement(index);
  showPdfOcrStatus(active);
  warmPdfPages();
  // Retain recent page images instead of throwing them away on every turn.
  // Limit retained backing stores to 24 MP / 8 pages (visible pages win).
  const cached = [...$("pdf-paper").children].filter((root) =>
    ["ready", "lost"].includes(root.dataset.rendered),
  );
  const area = (root) => {
    const canvas = root.querySelector("canvas");
    return (canvas?.width || 0) * (canvas?.height || 0);
  };
  let pixels = cached.reduce((sum, root) => sum + area(root), 0),
    count = cached.length;
  for (const element of cached.sort((a, b) => a._lastUsed - b._lastUsed)) {
    if (pixels <= 24_000_000 && count <= 8) break;
    if (
      wanted.has(Number(element.dataset.page)) ||
      getSelection()?.containsNode(element, true)
    )
      continue;
    pixels -= area(element);
    count--;
    releasePdfPage(element);
  }
}
function pdfPageAt(at) {
  let lo = 1,
    hi = current.pages;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (pdfPageTop(mid) <= at) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}
function updatePdfScroll() {
  if (!pdfDocument || prefs.pdfMode !== "scroll") return;
  const view = $("reading-viewport");
  // scrollTop rounds while PDF page geometry can remain fractional.
  const first = pdfPageAt(view.scrollTop + 1);
  // The progress probe must fit inside short pages instead of skipping them.
  const probe = Math.min(
    160,
    view.clientHeight * 0.25,
    (pdfPageElement(first)?.offsetHeight || 1) * 0.25,
    Math.max(
      0,
      pdfPageTop(first) +
        (pdfPageElement(first)?.offsetHeight || 1) -
        view.scrollTop -
        1,
    ),
  );
  const lo = pdfPageAt(view.scrollTop + probe);
  if (lo !== location.index) {
    pdfDirection = lo > location.index ? 1 : -1;
    location.index = lo;
    $("ocr-status").hidden = true;
  }
  ensurePdfPages();
}
async function renderPdf(position, revision) {
  const book = current;
  pdfTasks.forEach((task) => task.cancel());
  pdfTasks.clear();
  pdfQueued.clear();
  pdfRenderQueue = Promise.resolve();
  pdfDirection = 1;
  pdfDocument = null;
  if (!pdfs.has(book.id))
    pdfs.set(
      book.id,
      pdfjs
        .getDocument({
          url: book.url,
          standardFontDataUrl: new URL(
            "/assets/vendor/standard_fonts/",
            window.location,
          ).href,
          cMapUrl: new URL("/assets/vendor/cmaps/", window.location).href,
          cMapPacked: true,
          wasmUrl: new URL("/assets/vendor/wasm/", window.location).href,
          isEvalSupported: false,
        })
        .promise.catch((error) => {
          pdfs.delete(book.id);
          throw error;
        }),
    );
  const pdf = await pdfs.get(book.id);
  if (revision !== renderRevision) return;
  pdfPreviews.use(pdf);
  const page = await pdf.getPage(position.index);
  if (revision !== renderRevision) return;
  if (!pdfPageDimensions.has(pdf)) {
    // Read geometry without rendering: estimated heights move mixed-size jump targets.
    const dimensions = (async () => {
      const sizes = [];
      for (let start = 1; start <= pdf.numPages; start += 32) {
        const batch = await Promise.all(
          Array.from(
            { length: Math.min(32, pdf.numPages - start + 1) },
            async (_, offset) => {
              try {
                const entry = await pdf.getPage(start + offset);
                const size = entry.getViewport({ scale: 1 });
                return { width: size.width, height: size.height };
              } catch {
                return null; // A damaged page retains its own retry path.
              }
            },
          ),
        );
        sizes.push(...batch);
      }
      return sizes;
    })();
    pdfPageDimensions.set(pdf, dimensions);
  }
  const dimensions = await pdfPageDimensions.get(pdf);
  const ratios = dimensions.map((size) =>
    size ? size.height / size.width : null,
  );
  if (revision !== renderRevision) return;
  pdfDocument = pdf;
  pdfRevision = revision;
  const natural = page.getViewport({ scale: 1 }),
    widest = dimensions.reduce(
      (max, size) => Math.max(max, size?.width || 0),
      natural.width,
    ),
    tallest = dimensions.reduce(
      (max, size) => Math.max(max, size?.height || 0),
      natural.height,
    ),
    view = $("reading-viewport"),
    padding = getComputedStyle(view),
    availableWidth = Math.max(
      1,
      view.clientWidth -
        parseFloat(padding.paddingLeft) -
        parseFloat(padding.paddingRight),
    ),
    availableHeight = Math.max(
      1,
      view.clientHeight -
        parseFloat(padding.paddingTop) -
        parseFloat(padding.paddingBottom),
    );
  const scale =
    prefs.pdfZoomMode === "custom"
      ? prefs.pdfZoom / 75
      : prefs.pdfZoomMode === "page"
        ? Math.min(availableWidth / widest, availableHeight / tallest)
        : null;
  const savedWidth = scale === null
    ? (Math.min(960, availableWidth) * prefs.pdfZoom) / 100
    : widest * scale;
  // A saved percentage can overflow in this window; a new zoom choice is deliberate.
  const fitWidth = prefs.pdfZoomMode === "width" ||
    (!pdfZoomAdjusted && savedWidth > availableWidth + 0.5);
  const stackWidth = fitWidth ? availableWidth : savedWidth;
  const naturalWidth = (index) => dimensions[index - 1]?.width || natural.width;
  const widthForPage = (index) =>
    fitWidth || scale === null ? stackWidth : naturalWidth(index) * scale;
  const fallbackRatio = natural.height / natural.width,
    stack = $("pdf-paper");
  for (const root of stack.children) releasePdfPage(root);
  stack.replaceChildren();
  stack.style.width = `${stackWidth}px`;
  stack.style.height = "auto";
  stack.dataset.book = book.id;
  stack.classList.toggle("continuous", prefs.pdfMode === "scroll");
  stack.style.paddingBottom =
    prefs.pdfMode === "scroll"
      ? `${Math.max(0, view.clientHeight - widthForPage(book.pages) * (ratios.at(-1) || fallbackRatio))}px`
      : "0px";
  const indices =
    prefs.pdfMode === "scroll"
      ? Array.from({ length: book.pages }, (_, index) => index + 1)
      : [position.index];
  for (const index of indices) {
    const root = document.createElement("div");
    root.className = "pdf-page";
    root.setAttribute("aria-hidden", "true");
    root.dataset.page = index;
    const width = widthForPage(index);
    root.dataset.zoom = (width * 75) / naturalWidth(index);
    root.style.height = `${width * (ratios[index - 1] || fallbackRatio)}px`;
    root.style.width = `${width}px`;
    stack.append(root);
  }
  restorePosition(() => scrollPdfTo(position));
  let showingPreview = false;
  for (const index of visiblePdfPages())
    showingPreview =
      pdfPreviews.show(index, pdfPageElement(index)) || showingPreview;
  if (showingPreview) $("reader-loading").hidden = true;
  await paintPdfPage(position.index, revision);
  if (revision !== renderRevision) return;
  $("reader-loading").hidden = true;
  readerReady = true;
  restorePosition(() => scrollPdfTo(position));
  ensurePdfPages();
  updateProgress();
}

function bookResourceRoot(book = current) {
  return (
    new URL(book.chapters[0].url, window.location).pathname.split(
      "/content/",
    )[0] + "/content/"
  );
}
function readingMode() {
  return current?.type === "pdf"
    ? prefs.pdfMode
    : palm
      ? prefs.palmMode
      : prefs.textMode;
}
function configureTextLayout() {
  pagination?.destroy();
  pagination = null;
  const view = $("reading-viewport"),
    paged = readingMode() === "pages";
  view.classList.toggle("paged", paged);
  view.scrollTop = 0;
  const host = current.type === "epub" ? frameDocument()?.body : $("text-host");
  const flow =
    current.type === "epub"
      ? frameDocument()?.getElementById("reader-flow")
      : $("text-paper");
  if (!host || !flow) return;
  const width =
    current.type === "epub" ? $("epub-frame").clientWidth : host.clientWidth;
  const padding = palm ? [18, 10] : innerWidth < 760 ? [30, 25] : [40, 50];
  if (paged) {
    const height =
      view.clientHeight -
      parseFloat(getComputedStyle(view).paddingTop) -
      parseFloat(getComputedStyle(view).paddingBottom);
    if (current.type === "epub")
      $("epub-frame").style.height = `${Math.floor(height)}px`;
    host.style.position = "relative";
    pagination = new PageLayout(host, flow, width, height, padding);
  } else if (current.type === "epub") {
    flow.removeAttribute("style");
    measureEpub();
  }
}
function revealPosition(position) {
  if (position.anchor) {
    restoreAnchor(position.anchor);
    return;
  }
  if (position.fragment) {
    const doc = current.type === "epub" ? frameDocument() : document,
      target = fragmentTarget(doc, position.fragment);
    if (target) {
      if (pagination) pagination.reveal(target);
      else
        $("reading-viewport").scrollTop +=
          globalRect(target).top -
          $("reading-viewport").getBoundingClientRect().top;
      return;
    }
  }
  if (pagination) {
    pagination.set(position.end ? pagination.count - 1 : Number.isFinite(position.chapterFraction) ? Math.round(position.chapterFraction * (pagination.count - 1)) : position.page || 0);
    restoreAnchor(position.anchor);
  } else {
    $("reading-viewport").scrollTop = position.end
      ? Number.MAX_SAFE_INTEGER
      : Number.isFinite(position.chapterFraction) ? position.chapterFraction * Math.max(0, $("reading-viewport").scrollHeight - $("reading-viewport").clientHeight) : position.top || 0;
    restoreAnchor(position.anchor);
  }
}
function onPageInput(event) {
  if (
    readingMode() !== "pages" ||
    !readerReady ||
    event.ctrlKey ||
    event.metaKey ||
    event.target.closest?.("input,textarea,select,table")
  )
    return;
  if (event.type === "wheel") {
    if (Math.abs(event.deltaY) + Math.abs(event.deltaX) < 8) return;
    event.preventDefault();
    const now = Date.now();
    if (now - lastWheel < 420) return;
    lastWheel = now;
    flip(
      Math.abs(event.deltaX) > Math.abs(event.deltaY)
        ? Math.sign(event.deltaX)
        : Math.sign(event.deltaY),
    );
  }
}
let lastWheel = 0,
  touchStart, lastSwipe = 0, chromeTapTimer;
function attachPageGestures(target) {
  if (target.nodeType === Node.DOCUMENT_NODE)
    target.addEventListener("pointerdown", () => { $("reader-more").open = false; }, true);
  target.addEventListener("touchcancel", () => { touchStart = null; }, {passive:true});
  target.addEventListener("click", event => {
    clearTimeout(chromeTapTimer);
    if ((!palm && innerWidth >= 760) || event.detail !== 1 || Date.now() - lastSwipe < 500 || event.target.closest?.("a,button,input,textarea,select,[data-pdf-object]")) return;
    chromeTapTimer = setTimeout(() => {
      const selection = (target.ownerDocument || target).getSelection?.();
      if ((!selection || selection.isCollapsed) && !currentSelection && readerReady) setFocus(!$("reader").classList.contains("focused"));
    }, 240);
  });
  target.addEventListener("wheel", onPageInput, { passive: false });
  target.addEventListener("wheel", zoomWheel, { passive: false });
  target.addEventListener(
    "touchstart",
    (event) => {
      touchStart =
        event.touches.length === 1
          ? [event.touches[0].clientX, event.touches[0].clientY, Date.now()]
          : null;
    },
    { passive: true },
  );
  target.addEventListener(
    "touchend",
    (event) => {
      const start = touchStart;
      touchStart = null;
      const selection = (target.ownerDocument || target).getSelection?.();
      if (
        !start || Date.now() - start[2] > 650 ||
        readingMode() !== "pages" ||
        !event.changedTouches[0] ||
        (selection && !selection.isCollapsed)
      )
        return;
      const dx = event.changedTouches[0].clientX - start[0],
        dy = event.changedTouches[0].clientY - start[1];
      if (Math.abs(dx) > 55 && Math.abs(dx) > Math.abs(dy) * 1.4) {
        lastSwipe = Date.now();
        flip(dx < 0 ? 1 : -1);
      }
      touchStart = null;
    },
    { passive: true },
  );
}
let lastZoomWheel = 0;
function zoomWheel(event) {
  if (
    route !== "reader" ||
    !(event.ctrlKey || event.metaKey) ||
    event.altKey ||
    !event.deltaY
  )
    return;
  event.preventDefault();
  if (!readerReady || Date.now() - lastZoomWheel < 100) return;
  lastZoomWheel = Date.now();
  lastInput = Date.now();
  readerZoom.step(event.deltaY < 0 ? 1 : -1);
}
function frameDocument() {
  return $("epub-frame").contentDocument;
}
function measureEpub() {
  if (current?.type !== "epub" || readingMode() === "pages") return;
  const doc = frameDocument();
  if (!doc?.body) return;
  const height = Math.ceil(doc.body.getBoundingClientRect().height + 4);
  if (height > 0 && Math.abs($("epub-frame").offsetHeight - height) > 2)
    $("epub-frame").style.height = `${height}px`;
}

async function styleEpub() {
  const doc = frameDocument();
  if (!doc?.body) return;
  let style = doc.getElementById("page-between-style");
  if (!style) {
    style = doc.createElementNS("http://www.w3.org/1999/xhtml", "style");
    style.id = "page-between-style";
    doc.head.append(style);
  }
  const colors = getComputedStyle(document.body),
    padding = palm
      ? "18px 10px 24px"
      : innerWidth < 760
        ? "30px 25px"
        : "46px 50px";
  for (const key of [
    "--ink",
    "--paper",
    "--accent",
    "--selection",
    "--turn-shadow",
    "--turn-shade",
    "--turn-highlight",
  ])
    doc.documentElement.style.setProperty(key, colors.getPropertyValue(key));
  const fixed = current.layout === "pre-paginated";
  style.textContent = `.reader-flow{font:inherit;color:inherit;}.reader-flow :is(img,svg,table,figure){break-inside:avoid;}.reader-flow :is(h1,h2,h3,h4){break-after:avoid;}html{height:auto!important;min-height:0!important;margin:0!important;padding:0!important;overflow:hidden!important;background:${colors.getPropertyValue("--paper")}!important;color:${colors.getPropertyValue("--ink")}!important;font-size:${actualSize()}px!important;}body{height:auto!important;min-height:0!important;margin:0!important;padding:${padding}!important;box-sizing:border-box!important;font-family:${fontFamilies[prefs.enFont]},${fontFamilies[prefs.zhFont]},serif!important;font-size:${actualSize()}px!important;line-height:${prefs.lineHeight}!important;overflow-wrap:break-word!important;color:${colors.getPropertyValue("--ink")}!important;background:${colors.getPropertyValue("--paper")}!important;}img{max-width:100%!important;}svg[viewBox][height="100%"]{height:auto!important;max-width:100%!important;}p{font-family:inherit!important;line-height:${prefs.lineHeight}!important;margin-bottom:${prefs.paragraphSpace}em!important;}table{max-width:100%;}a{color:${colors.getPropertyValue("--accent")};} [data-reader-selected]{outline:2px solid ${colors.getPropertyValue("--accent")};outline-offset:3px;}::selection{background:${colors.getPropertyValue("--text-selection")}!important;color:${colors.getPropertyValue("--ink")}!important;}${prefs.theme === "night" ? "body :is(p,span,div,h1,h2,h3,h4,li,blockquote){color:inherit!important;background-color:transparent!important;}" : ""}${palm ? "h1{font-size:1.25em!important;}h2{font-size:1.15em!important;}h3{font-size:1.08em!important;}" : ""}${fixed ? "body{padding:0!important;}" : ""}${readingMode() === "pages" ? `html,body{width:100%!important;height:100%!important;padding:0!important;}#reader-flow{font:inherit;}.reader-flow :is(img,svg){max-height:${Math.max(80, $("reading-viewport").clientHeight - (palm ? 90 : 160))}px!important;object-fit:contain;}` : ""}`;
  await Promise.race([
    Promise.all(
      [prefs.zhFont, prefs.enFont].map((key) =>
        doc.fonts.load(`20px ${fontFamilies[key]}`).catch(() => {}),
      ),
    ),
    new Promise((resolve) => setTimeout(resolve, 1800)),
  ]);
}
async function renderEpub(position, revision) {
  const frame = $("epub-frame");
  let chapter = current.chapters[position.index - 1];
  if (position.resource) {
    const url = new URL(position.resource, window.location);
    if (
      url.origin === window.location.origin &&
      url.pathname.startsWith(bookResourceRoot()) &&
      /\.x?html?$/i.test(url.pathname)
    )
      chapter = { ...chapter, url: url.pathname };
    else delete position.resource;
  }
  if (frame.dataset.chapter !== chapter.url || !frame.contentDocument?.body) {
    frame.style.height = "1px";
    const response = await fetch(chapter.url);
    if (!response.ok) throw new Error("章节文件无法读取。");
    const source = await response.text();
    if (revision !== renderRevision) return;
    const parsed = new DOMParser().parseFromString(source, "text/html");
    for (const image of parsed.querySelectorAll("img[src]")) {
      const source = image.getAttribute("src");
      const recovered = source.replace(/^(?:\.{1,2}\/)+(data:image\/)/i, "$1");
      if (recovered !== source) image.setAttribute("src", recovered);
    }
    // WebKit needs allow-scripts for trusted parent listeners; book code stays removed and forbidden by CSP.
    parsed
      .querySelectorAll("script,iframe,object,embed,base")
      .forEach((element) => element.remove());
    for (const element of parsed.querySelectorAll("*"))
      for (const attribute of [...element.attributes])
        if (
          /^on/i.test(attribute.name) ||
          /^(srcdoc|autofocus|contenteditable)$/i.test(attribute.name) ||
          (/^(href|xlink:href|src|action|formaction)$/i.test(attribute.name) &&
            /^\s*javascript:/i.test(attribute.value))
        )
          element.removeAttribute(attribute.name);
    const base = parsed.createElement("base");
    base.href = new URL(chapter.url, window.location).href;
    const policy = parsed.createElement("meta");
    policy.httpEquiv = "Content-Security-Policy";
    policy.content =
      "default-src 'self' data: blob:;script-src 'none';connect-src 'none';object-src 'none';frame-src 'none';style-src 'self' 'unsafe-inline';font-src 'self' data:;img-src 'self' data: blob:;form-action 'none';base-uri 'self'";
    parsed
      .querySelectorAll(
        'meta[http-equiv="Content-Security-Policy" i],meta[http-equiv="refresh" i]',
      )
      .forEach((element) => element.remove());
    policy.content = policy.content.replaceAll(
      "'self'",
      window.location.origin,
    );
    const fontLink = parsed.createElement("link");
    fontLink.rel = "stylesheet";
    fontLink.href = new URL("/epub-reader.css", window.location).href;
    parsed.head.prepend(policy, base);
    parsed.head.append(fontLink);
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(
        () => reject(new Error("原书章节载入超时，请重试。")),
        25000,
      );
      frame.onload = () => {
        clearTimeout(timeout);
        resolve();
      };
      frame.srcdoc = "<!doctype html>" + parsed.documentElement.outerHTML;
    });
    if (revision !== renderRevision) return;
    frame.dataset.chapter = chapter.url;
    const doc = frameDocument();
    if (revision !== renderRevision) return;
    doc.documentElement.lang = current.language || "zh";
    [...doc.body.querySelectorAll("p,h1,h2,h3,h4,blockquote,figure,table")]
      .filter((element) => !element.closest("nav"))
      .forEach((element, index) => {
        element.dataset.sourceNode = index;
      });
    const flow = doc.createElement("div");
    flow.id = "reader-flow";
    flow.append(...doc.body.childNodes);
    doc.body.append(flow);
    decorateReferences(flow);
    attachPageGestures(doc);
    watchSelection(doc);
    doc.addEventListener("keydown", handleKeydown);
    doc.addEventListener("copy", onCopy);
    doc.addEventListener("click", onEpubClick);
  }
  await styleEpub();
  if (revision !== renderRevision) return;
  const doc = frameDocument();
  await Promise.all(
    [...doc.images].map((image) =>
      image.complete
        ? Promise.resolve()
        : new Promise((resolve) => {
            image.addEventListener("load", resolve, { once: true });
            image.addEventListener("error", resolve, { once: true });
          }),
    ),
  );
  if (revision !== renderRevision) return;
  configureTextLayout();
  epubObserver?.disconnect();
  if (readingMode() === "scroll") {
    epubObserver = new ResizeObserver(() => {
      measureEpub();
      updateProgress();
    });
    epubObserver.observe(doc.body);
  }
  $("reader-loading").hidden = true;
  readerReady = true;
  restorePosition(() => revealPosition(position));
  lastAnchor = retainedAnchor || captureAnchor();
  updateProgress();
  if (!palm && !reference) comments.mount(current, chapter, doc);
}
function onEpubClick(event) {
  const reference = event.target.closest("[data-book-reference]");
  if (reference) {
    event.preventDefault();
    bookSearch.open(reference.dataset.bookReference);
    return;
  }
  const anchor = event.target.closest?.("a"),
    href = anchor
      ? (anchor.getAttribute("href") ?? anchor.getAttribute("xlink:href"))
      : null;
  if (href !== null) {
    event.preventDefault();
    let target;
    try {
      target = new URL(href, frameDocument().baseURI);
    } catch {
      return;
    }
    if (target.origin !== window.location.origin) return;
    const index = current.chapters.findIndex(
      (chapter) =>
        new URL(chapter.url, window.location).pathname === target.pathname,
    );
    if (index >= 0)
      navigate(index + 1, {
        fragment: decodeURIComponent(target.hash.slice(1)),
      });
    else if (
      target.pathname.startsWith(bookResourceRoot()) &&
      /\.x?html?$/i.test(target.pathname)
    )
      navigate(location.index, {
        resource: target.pathname,
        fragment: decodeURIComponent(target.hash.slice(1)),
      });
    return;
  }
  const element = event.target.closest?.("img,svg,table,math");
  if (!element) return;
  const rect = globalRect(element);
  if (rect.width < 35 || rect.height < 28) return;
  clearSelection();
  element.setAttribute("data-reader-selected", "true");
  let image,
    text = "",
    kind = "image",
    format;
  const tag = element.localName;
  if (tag === "table") {
    kind = "table";
    text = [...element.querySelectorAll("tr")]
      .map((row) =>
        [...row.querySelectorAll("th,td")]
          .map((cell) => cell.textContent.trim())
          .join("\t"),
      )
      .join("\n");
  } else if (tag === "math") {
    kind = "equation";
    const latex = element.querySelector('annotation[encoding*="tex"]');
    text = latex?.textContent || element.outerHTML;
    format = latex ? "latex" : "mathml";
  } else if (tag === "img") {
    image = element.src;
    if (element.alt?.startsWith("LaTeX: ")) {
      kind = "equation";
      text = element.alt.slice(7);
      format = "latex";
    }
  } else {
    const embedded = element.querySelector("image");
    image = embedded
      ? new URL(
          embedded.getAttribute("href") || embedded.getAttribute("xlink:href"),
          frameDocument().baseURI,
        ).href
      : "data:image/svg+xml;charset=utf-8," +
        encodeURIComponent(new XMLSerializer().serializeToString(element));
  }
  const elements = readingElements();
  const owner = elements
    .filter((item) => item === element || item.contains(element))
    .at(-1);
  const position = makePosition();
  if (owner) {
    const before = element.ownerDocument.createRange();
    before.selectNodeContents(owner);
    if (owner !== element) before.setEndBefore(element);
    else before.collapse(true);
    position.anchor = {
      index: elements.indexOf(owner),
      sourceNode: owner.dataset.sourceNode
        ? Number(owner.dataset.sourceNode)
        : undefined,
      quote: sliceText(owner.textContent.trim(), 0, 60),
      charOffset: before.toString().length,
      pixels: 0,
    };
  }
  currentSelection = {
    kind,
    image,
    text: text || "[完整图像]",
    format,
    ...selectionDetails(position),
  };
  showToolbar(rect);
}
async function renderText(position, revision) {
  const book = current;
  if (!book.loaded) {
    const data = await api(book.contentUrl);
    if (revision !== renderRevision) return;
    book.chapters.forEach((chapter, index) =>
      Object.assign(chapter, data[index]),
    );
    book.loaded = true;
  }
  await Promise.all(
    [prefs.zhFont, prefs.enFont].map((key) =>
      document.fonts.load(`20px ${fontFamilies[key]}`).catch(() => {}),
    ),
  );
  if (revision !== renderRevision) return;
  const chapter = book.chapters[position.index - 1];
  $("chapter-title").textContent = chapter.title;
  $("text-paper").lang = book.language;
  let offset = 0;
  $("chapter-body").replaceChildren(
    ...chapter.body
      .split(/\n\s*\n|\n/)
      .filter((text) => text.trim())
      .map((text, index) => {
        const p = document.createElement("p");
        p.textContent = text.trim();
        offset = chapter.body.indexOf(text, offset);
        p.dataset.sourceOffset =
          (chapter.sourceOffset || 0) +
          offset +
          text.length -
          text.trimStart().length;
        p.dataset.paragraph = index;
        offset += text.length;
        return p;
      }),
  );
  decorateReferences($("chapter-body"));
  if (Number.isFinite(position.sourceOffset)) {
    const paragraphs = [...$("chapter-body").children],
      index = paragraphs.findLastIndex(
        (element) =>
          Number(element.dataset.sourceOffset) <= position.sourceOffset,
      );
    if (index >= 0) {
      const element = paragraphs[index];
      position.anchor = {
        index,
        quote: sliceText(element.textContent.trim(), 0, 60),
        charOffset: clamp(
          position.sourceOffset - Number(element.dataset.sourceOffset),
          0,
          element.textContent.length,
        ),
        pixels: position.anchor?.pixels || 0,
      };
      retainedAnchor = position.anchor;
    }
  }
  $("next-chapter").hidden =
    position.index === book.chapters.length || readingMode() === "pages";
  configureTextLayout();
  $("reader-loading").hidden = true;
  readerReady = true;
  restorePosition(() => revealPosition(position));
  lastAnchor = retainedAnchor || captureAnchor();
  updateProgress();
}
async function renderCurrent(position) {
  comments.clear();
  if (current?.type === "txt" && Number.isFinite(position.sourceOffset)) {
    position = {
      ...position,
      index: textChapterIndex(current.chapters, position.sourceOffset),
    };
    location = position;
  }
  clearTimeout(saveTimer);
  pendingScrollSave = false;
  pagination?.destroy();
  pagination = null;
  const revision = ++renderRevision;
  readerReady = false;
  readerZoom.update();
  $("reading-viewport").setAttribute("aria-busy", "true");
  $("bookmark-button").disabled = true;
  $("knowledge-open").disabled = true;
  retainedAnchor = position.anchor || null;
  pendingAnchor = null;
  lastAnchor = null;
  clearSelection();
  if ($("question-panel").dataset.book !== current.id)
    $("question-panel").hidden = true;
  $("ocr-status").hidden = true;
  epubObserver?.disconnect();
  $("text-host").hidden = current.type !== "txt";
  $("text-paper").hidden = current.type !== "txt";
  $("reading-viewport").classList.toggle(
    "paged",
    current.type !== "pdf" && readingMode() === "pages",
  );
  $("epub-frame").hidden = current.type !== "epub";
  $("pdf-paper").hidden = current.type !== "pdf";
  $("reading-viewport").classList.toggle(
    "pdf-viewport",
    current.type === "pdf",
  );
  $("reader-process").hidden = current.type !== "pdf";
  $("reader-loading").hidden = false;
  $("reader-loading").dataset.state = "loading";
  $("reader-loading").textContent =
    current.type === "pdf"
      ? "正在绘制原书页面…"
      : current.type === "epub"
        ? "正在加载原书章节与字体…"
        : "正在整理章节排版…";
  $("book-title").textContent = current.title;
  $("source-pdf-open").hidden =
    !current.sourcePdfHash ||
    !books.some(
      (book) =>
        book.type === "pdf" && book.sourceHash === current.sourcePdfHash,
    );
  $("palm-book-title").textContent = current.title;
  document.title = current.title + " · 页间";
  $("palm-open").hidden =
    current.type === "pdf" ||
    ["comic", "pre-paginated"].includes(current.layout);
  $("reader-back").disabled = !history.length;
  $("previous-button").setAttribute(
    "aria-label",
    current.type === "pdf" ? "上一页" : "上一屏",
  );
  $("next-button").setAttribute(
    "aria-label",
    current.type === "pdf" ? "下一页" : "下一屏",
  );
  renderToc();
  renderSettings();
  applyPreferences();
  try {
    if (current.type === "pdf") await renderPdf(position, revision);
    else {
      leavePdfPreparation();
      pdfTasks.forEach((task) => task.cancel());
      pdfTasks.clear();
      pdfQueued.clear();
      for (const root of $("pdf-paper").children) releasePdfPage(root);
      pdfDocument = null;
      pdfPreviews.clear();
      renderTask?.cancel();
      textLayerTask?.cancel();
      if (current.type === "epub") await renderEpub(position, revision);
      else await renderText(position, revision);
    }
    if (revision === renderRevision && readerReady) {
      lastAnchor = retainedAnchor || captureAnchor();
      updateProgress();
      reportNative();
      if (palm) $("reading-viewport").focus({ preventScroll: true });
    }
  } catch (error) {
    if (
      revision !== renderRevision ||
      error.name === "RenderingCancelledException"
    )
      return;
    $("reader-loading").textContent =
      `${chapterTitle(current, position.index)}暂时无法打开。${error.message || "请重新选择章节。"}`;
    $("reader-loading").dataset.state = "error";
    const retry = document.createElement("button");
    retry.className = "secondary-button";
    retry.textContent = "重新打开";
    retry.onclick = () => renderCurrent(location);
    $("reader-loading").append(retry);
    console.error(error);
  } finally {
    if (revision === renderRevision) {
      $("reading-viewport").setAttribute("aria-busy", "false");
      updateBookmarkBusy();
      $("knowledge-open").disabled = !readerReady;
    }
  }
}
async function navigate(index, options = {}, record = true) {
  if (!current) return;
  const book = current.id;
  lastInput = Date.now();
  if (record && readerReady) history.push(snapshot());
  location = {
    ...options,
    index: clamp(index, 1, count(current)),
    top: options.top || 0,
    updatedAt: lastInput,
  };
  if (
    current.type === "pdf" &&
    readerReady &&
    prefs.pdfMode === "scroll" &&
    $("pdf-paper").dataset.book === current.id
  ) {
    restorePosition(() => scrollPdfTo(location));
    ensurePdfPages();
    updateProgress();
    $("reader-back").disabled = !history.length;
  } else {
    const rendering = renderCurrent(location),
      revision = renderRevision;
    await rendering;
    if (current?.id !== book || renderRevision !== revision) return;
  }
  // Restoring a target suppresses scroll saves, so commit navigation explicitly.
  if (readerReady) savePosition(true).catch((error) => toast(error.message));
  if ($("reader-aside").matches(":modal")) {
    setTocOpen(false);
    $("reading-viewport").focus({ preventScroll: true });
  }
}

let quietTimer;
function revealReaderTools() {
  clearTimeout(quietTimer);
  $("reader").classList.remove("quiet-chrome");
}
function quietAfterPage() {
  revealReaderTools();
  if (palm || current?.shelf === "学习" || current?.type === "pdf") return;
  quietTimer = setTimeout(() => {
    if (!currentSelection && $("reader-aside").hidden && $("reader-settings").hidden && !$("reader-more").open)
      $("reader").classList.add("quiet-chrome");
  }, 1800);
}
document.addEventListener("pointermove", event => { if (event.clientY < 88) revealReaderTools(); }, { passive: true });
$("reader-bar").addEventListener("focusin", revealReaderTools);

async function flip(direction) {
  quietAfterPage();
  lastInput = Date.now();
  if (flipBusy) {
    pendingFlip = direction;
    return;
  }
  if (!readerReady) return;
  retainedAnchor = null;
  location.fragment = "";
  clearSelection();
  const view = $("reading-viewport");
  const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (pagination) {
    const next = pagination.page + direction;
    if (next >= 0 && next < pagination.count) {
      pagination.set(next, true);
      lastAnchor = retainedAnchor || captureAnchor();
      updateProgress();
      reportNative();
      clearTimeout(saveTimer);
      saveTimer = setTimeout(() => {
        lastAnchor = retainedAnchor || captureAnchor();
        savePosition().catch(() => {});
      }, 400);
      return;
    }
  } else if (current.type !== "pdf") {
    const canScroll = direction > 0
      ? view.scrollTop + view.clientHeight < view.scrollHeight - 4
      : view.scrollTop > 4;
    if (canScroll) {
      view.scrollBy({ top: direction * view.clientHeight * 0.86, behavior: reduceMotion ? "auto" : "smooth" });
      return;
    }
  }
  if (location.resource) {
    goBack();
    return;
  }
  if (
    location.index + direction < 1 ||
    location.index + direction > count(current)
  )
    return;
  const animated = readingMode() === "pages" && !reduceMotion;
  const book = current,
    revision = renderRevision;
  flipBusy = true;
  updateProgress();
  try {
    if (animated)
      await view
        .animate(
          [
            { opacity: 1, transform: "translateX(0)" },
            { opacity: 0.65, transform: `translateX(${-direction * 6}px)` },
          ],
          { duration: 180, easing: "ease-in-out" },
        )
        .finished.catch(() => {});
    if (route !== "reader" || current !== book || renderRevision !== revision)
      return;
    await navigate(
      location.index + direction,
      { end: direction < 0, top: direction < 0 ? Number.MAX_SAFE_INTEGER : 0 },
      false,
    );
    if (animated && route === "reader" && current === book)
      await view
        .animate(
          [
            { opacity: 0.65, transform: `translateX(${direction * 6}px)` },
            { opacity: 1, transform: "translateX(0)" },
          ],
          { duration: 300, easing: "cubic-bezier(.3,0,.15,1)" },
        )
        .finished.catch(() => {});
    saveTimer = setTimeout(() => savePosition().catch(() => {}), 230);
  } finally {
    flipBusy = false;
    updateProgress();
    const queued = pendingFlip;
    pendingFlip = 0;
    if (queued && route === "reader" && current === book && readerReady)
      queueMicrotask(() => flip(queued));
  }
}

function goBack() {
  const previous = history.pop();
  if (previous) {
    savePosition(true);
    const book = books.find((book) => book.id === previous.book);
    if (!book) return;
    if (current?.id !== book.id) {
      readerReady = false;
      pdfZoomAdjusted = false;
    }
    current = book;
    prefs = validatePreferences(readingPreferences(globalPrefs, bookPrefs, book, true));
    applyPreferences();
    if (!palm) window.history.replaceState(null, "", "#/read/" + current.id);
    navigate(previous.position.index, previous.position, false);
  }
}
const tocWide = matchMedia("(min-width: 1100px)");

function canDockToc() {
  return tocWide.matches && !palm && !reference && !comparison?.open && !$("reader").classList.contains("focused");
}

function setTocOpen(open, reflow = true) {
  const aside = $("reader-aside"), reader = $("reader");
  const docked = open && canDockToc();
  const changed = reader.classList.contains("toc-docked") !== docked;
  const position = changed && readerReady && reflow ? makePosition() : null;
  const focus = document.activeElement;
  const hadFocus = aside.contains(focus);
  if (open) setReaderSettingsOpen(false);
  if (aside.open && (!open || changed)) aside.close();
  aside.hidden = !open;
  aside.classList.toggle("is-docked", docked);
  reader.classList.toggle("toc-docked", docked);
  $("toc-toggle").setAttribute("aria-expanded", String(open));
  if (open && !aside.open) {
    aside.setAttribute("closedby", docked ? "none" : "any");
    if (docked) {
      aside.show();
      if (focus !== document.body) focus.focus({ preventScroll: true });
      if (!hadFocus && aside.contains(document.activeElement))
        $("reading-viewport").focus({ preventScroll: true });
    } else {
      aside.showModal();
      (document.querySelector(".toc-search").hidden ? $("toc-close") : $("toc-search")).focus();
    }
  } else if (!open && hadFocus) $("toc-toggle").focus({ preventScroll: true });
  if (position && route === "reader") return renderCurrent(position);
}
async function readBook(id, sourcePosition) {
  const book = books.find((book) => book.id === id);
  if (!book) return;
  if (current?.id !== book.id) {
    comparison?.close(false);
    margins.close(false, false);
  }
  savePosition();
  current = book;
  pdfZoomAdjusted = false;
  revealReaderTools();
  prefs = validatePreferences(readingPreferences(globalPrefs, bookPrefs, book, true));
  applyPreferences();
  location = sourcePosition
    ? { ...sourcePosition, index: clamp(sourcePosition.index, 1, count(book)) }
    : initialLocation(book);
  history = [];
  $("toc-search").value = "";
  setTocOpen(canDockToc() && prefs.tocOpen, false);
  $("toc-tab").click();
  setReaderSettingsOpen(false);
  return renderCurrent(location);
}
function showRoute(sourcePosition) {
  const requested = window.location.hash.slice(2).split("/");
  if (!palm && ["shelf", "imports"].includes(requested[0])) {
    if (requested[0] === "shelf") shelfFilter = "pinned";
    window.history.replaceState(null, "", "#/library");
  }
  const next = palm || reference
    ? "reader"
    : requested[0] === "read"
      ? "reader"
      : ["library", "settings", "source"].includes(requested[0])
        ? requested[0]
        : "library";
  if (route === "reader" && next !== "reader") {
    $("reader-more").open = false;
    comments.clear();
    closePageDialog();
    setTocOpen(false, false);
    comparison?.close(false);
    margins.close(false, false);
    if (current?.type !== "pdf" && readerReady) appearanceSample = { title: chapterTitle(), text: readingElements().map(element => element.textContent.trim()).filter(Boolean).join("\n\n").slice(0, 640) };
    leavePdfPreparation();
    savePosition(true);
    readerReady = false;
    $("question-panel").hidden = true;
    setReaderSettingsOpen(false);
    clearSelection();
  }
  if (route === "source" && next !== "source") bookSource.leave();
  const section = workspace.enter(next, requested[1], current?.id);
  route = next;
  prefs = validatePreferences(readingPreferences(globalPrefs, bookPrefs, current, next === "reader"));
  applyPreferences();
  document.body.dataset.view = next;
  $("workspace").hidden = next === "reader";
  $("reader").hidden = next !== "reader";
  for (const [id, name] of [
    ["library-view", "library"],
    ["book-source-view", "source"],
    ["settings-view", "settings"],
  ])
    $(id).hidden = name !== next;
  document
    .querySelectorAll("[data-nav]")
    .forEach((a) =>
      a.setAttribute("aria-current", a.dataset.nav === next ? "page" : "false"),
    );
  if (next === "reader") {
    const id = palm || reference
      ? query.get("book") || current?.id || books[0]?.id
      : requested[1];
    const chapter = !palm && !reference && /^\d{1,5}$/.test(requested[2] || "") ? Number(requested[2]) : 0;
    return readBook(
      id || books[0]?.id,
      sourcePosition?.index ? sourcePosition : chapter ? { index: chapter, top: 0 } : undefined,
    );
  } else {
    document.title =
      { settings: "设置", source: "找书", library: "书库" }[next] + " · 页间";
    if (next === "source") bookSource.open(requested.slice(1));
    if (next === "library") renderLibrary();
    if (requested[0] === "imports") openJobs();
    if (next === "settings") {
      renderSettings();
      document.title = $("settings-title").textContent + " · 设置 · 页间";
      serviceSettings.show(section);
      if (section === "data") dataSettings.show();
      if (section === "source") bookSourceSettings.show();
    }
  }
}

async function openPalm(id) {
  try {
    const book = books.find((book) => book.id === id);
    if (
      !book ||
      book.type === "pdf" ||
      ["comic", "pre-paginated"].includes(book.layout)
    ) {
      toast("掌上阅读适合可重排的文字书，请先选择小说或 EPUB。", {
        kind: "warning",
      });
      return;
    }
    await savePosition(true);
    if (window.webkit?.messageHandlers?.appNative) {
      window.webkit.messageHandlers.appNative.postMessage({
        action: "palm",
        book: id,
        keys: prefs.palmKeys,
      });
    } else await post("/api/palm", { book: id });
  } catch (error) {
    toast(error.message, { kind: "error" });
  }
}
let importBusy = false,
  importRetry = false,
  importComplete = false,
  importedBooks = [];
function updateImportControls() {
  $("import-dialog").toggleAttribute("data-batch", importFiles.length > 1);
  $("import-library").hidden = !importedBooks.length || importBusy;
  $("import-submit").disabled =
    importBusy || (!importComplete && !importFiles.length);
  $("file-input").disabled = importBusy;
  $("import-files").inert = importBusy;
  $("import-files").hidden = importComplete;
  $("import-submit").closest(".dialog-footer").hidden = !importFiles.length;
  $("drop-zone").setAttribute("aria-disabled", String(importBusy));
  $("import-submit").textContent = importBusy
    ? "导入中…"
    : importComplete
      ? importedBooks.length > 1 ? "阅读第一本" : "开始阅读"
      : importRetry
        ? `重试 ${importFiles.length} 个失败文件`
        : importFiles.length
          ? `导入 ${importFiles.length} 本书`
          : "导入";
}
function openImport() {
  $("jobs-dialog").close();
  if (importBusy) {
    $("import-dialog").showModal();
    return;
  }
  importFiles = [];
  importRetry = false;
  importComplete = false;
  importedBooks = [];
  $("import-files").innerHTML = "";
  $("import-result").textContent = "";
  $("import-submit").disabled = true;
  updateImportControls();
  $("import-dialog").showModal();
}
function addFiles(files) {
  if (importBusy) return toast("请等当前导入完成后再添加文件。");
  if (importRetry) $("import-result").textContent = "";
  importRetry = false;
  if (importComplete) {
    importFiles = [];
    importComplete = false;
    importedBooks = [];
    $("import-result").textContent = "";
  }
  for (const file of files) {
    const extension = "." + file.name.split(".").at(-1).toLowerCase();
    if (!formatInfo.some((info) => info.extension === extension)) {
      toast("暂不支持 " + file.name, { kind: "warning" });
      continue;
    }
    importFiles.push({
      file,
      parse: formatInfo.find((info) => info.extension === extension)
        .parseDefault,
      shelf: extension === ".pdf" ? "学习" : "小说",
    });
  }
  renderImportFiles();
}
function renderImportFiles() {
  $("import-files").innerHTML = importFiles
    .map(
      (item, index) =>
        `<div class="import-file"><div class="import-file-name"><strong>${escapeHTML(item.file.name)}</strong><small>${(item.file.size / 1024 / 1024).toFixed(1)} MB</small><select aria-label="${escapeHTML(item.file.name)}的书籍类别" data-file-shelf="${index}"><option ${item.shelf === "小说" ? "selected" : ""}>小说</option><option ${item.shelf === "学习" ? "selected" : ""}>学习</option></select></div><label class="parse-toggle"><span>文档解析</span><input type="checkbox" class="ui-switch" role="switch" data-file-parse="${index}" ${item.parse ? "checked" : ""}></label></div>`,
    )
    .join("");
  updateImportControls();
}
async function submitImport() {
  if (importBusy) return;
  if (importComplete) {
    $("import-dialog").close();
    window.location.hash = "#/read/" + importedBooks[0];
    return;
  }
  if (!importFiles.length) return;
  const batch = importFiles.map((item) => ({ ...item }));
  importBusy = true;
  updateImportControls();
  const results = [],
    failed = [];
  try {
    for (const [index, item] of batch.entries()) {
      try {
        $("import-result").textContent =
          batch.length > 1 ? `${index + 1} / ${batch.length} · ${item.file.name}` : "";
        const parameters = new URLSearchParams({
          name: item.file.name,
          parse: item.parse ? "1" : "0",
          shelf: item.shelf,
        });
        const response = await api("/api/import?" + parameters, {
          method: "POST",
          headers: { "Content-Type": "application/octet-stream" },
          body: item.file,
        });
        if (!response.duplicate && folders.some(folder => folder.id === folderView.selected))
          await folderView.assign(response.book, folderView.selected);
        results.push(
          `${response.duplicate ? "已在书库中" : "已导入"}：${response.book.title}`,
        );
        if (!importedBooks.includes(response.book.id)) importedBooks.push(response.book.id);
      } catch (error) {
        failed.push(item);
        results.push(`${item.file.name}：${error.message}`);
      }
    }
    $("import-result").textContent = results.join("\n");
    importComplete = failed.length === 0;
    importRetry = !importComplete;
    if (importRetry) importFiles = failed;
    renderImportFiles();
    await refreshLibrary();
    renderLibrary();
  } catch (error) {
    $("import-result").textContent =
      results.join("\n") + "\n书库刷新未完成：" + error.message;
  } finally {
    importBusy = false;
    updateImportControls();
  }
}
function openBookOptions(id) {
  if (bookSaving) return toast("正在保存书籍设置，请稍候。");
  folderView.render(folders, books);
  editingBook = books.find((book) => book.id === id);
  if (!editingBook) return;
  const book = editingBook;
  $("book-details").textContent =
    `${book.format} · ${book.type === "pdf" ? book.pages + " 页" : book.chapters.length + " 章"}`;
  $("book-form").innerHTML = `
    <label class="dialog-field">书名<input id="book-name" type="text" value="${escapeHTML(book.title)}" maxlength="240" autofocus></label>
    <div class="book-field-pair">
      <label class="dialog-field">书籍类别<select id="book-shelf"><option ${book.shelf === "小说" ? "selected" : ""}>小说</option><option ${book.shelf === "学习" ? "selected" : ""}>学习</option></select></label>
      ${folderView.options(book)}
    </div>
    ${book.type === "pdf" ? `<label class="dialog-field">PDF 页码偏移<input id="book-offset" type="number" value="${book.pageOffset ?? ""}" placeholder="自动" title="PDF 页序减去印刷页码。例如印刷第 3 页在 PDF 第 5 页，填写 2。"></label>` : ""}
    <label class="parse-toggle">文档解析<input id="book-parse" type="checkbox" class="ui-switch" role="switch" ${book.parseEnabled ? "checked" : ""}></label>`;
  $("book-save-note").textContent = "";
  $("book-cloud").hidden = book.type !== "pdf";
  $("book-chapters").hidden = book.type !== "txt";
  $("book-dialog").showModal();
}
let bookSaving = false;
$("book-remove").onclick = () => {
  if (bookSaving || !editingBook) return;
  $("book-remove-title").textContent = editingBook.title;
  $("book-remove-error").textContent = "";
  $("book-remove-dialog").showModal();
};
$("book-remove-cancel").onclick = () => $("book-remove-dialog").close();
async function restoreBook(id) {
  await post("/api/books/" + id + "/restore", {});
  await refreshLibrary();
  renderLibrary();
}
$("book-remove-confirm").onclick = async () => {
  if (bookSaving || !editingBook) return;
  const source = editingBook;
  bookSaving = true;
  $("book-remove-confirm").disabled = true;
  try {
    await savePosition(true);
    await post("/api/books/" + source.id + "/remove", {});
    $("book-remove-dialog").close();
    $("book-dialog").close();
    if (current?.id === source.id) window.location.hash = "#/library";
    await refreshLibrary();
    renderLibrary();
    toast("书籍已移至最近删除。", { undo: () => restoreBook(source.id) });
  } catch (error) {
    $("book-remove-error").textContent = error.message;
  } finally {
    bookSaving = false;
    $("book-remove-confirm").disabled = false;
  }
};
async function renderRemovedBooks() {
  const data = await api("/api/books/removed");
  $("removed-books-list").innerHTML = data.books.length
    ? data.books
        .map(
          (book) =>
            `<div class="removed-book-row"><span>${escapeHTML(book.title)}<small>${escapeHTML(book.format || "")}</small></span><button class="secondary-button" data-restore-book="${escapeHTML(book.id)}">恢复</button></div>`,
        )
        .join("")
    : '<p class="setting-note">没有已删除的书籍</p>';
}
$("removed-books-open").onclick = async () => {
  $("removed-books-dialog").showModal();
  $("removed-books-status").textContent = "";
  try {
    await renderRemovedBooks();
  } catch (error) {
    $("removed-books-status").textContent = error.message;
  }
};
$("removed-books-list").onclick = async (event) => {
  const button = event.target.closest("[data-restore-book]");
  if (!button) return;
  button.disabled = true;
  try {
    await restoreBook(button.dataset.restoreBook);
    await renderRemovedBooks();
  } catch (error) {
    $("removed-books-status").textContent = error.message;
    button.disabled = false;
  }
};
async function saveBookOptions() {
  if (bookSaving || !editingBook) return false;
  const source = editingBook;
  const patch = {
    title: $("book-name").value.trim() || source.title,
    shelf: $("book-shelf").value,
  };
  patch.parseEnabled = $("book-parse").checked;
  if ($("book-offset"))
    patch.pageOffset = $("book-offset").value.trim() === "" ? null : Number($("book-offset").value);
  bookSaving = true;
  $("book-form").inert = true;
  $("book-save").disabled = $("book-cloud").disabled = true;
  try {
    await savePosition(true);
    await post("/api/books/" + source.id, patch);
    await folderView.assign(source, $("book-folder").value);
    if (editingBook === source) $("book-dialog").close();
    const resume =
      current?.id === source.id && readerReady ? makePosition() : null;
    await refreshLibrary();
    if (route === "reader" && current?.id === source.id) {
      location = resume || initialLocation(current);
      renderCurrent(location);
    } else renderLibrary();
    return true;
  } catch (error) {
    if (editingBook === source) {
      const note = $("book-save-note");
      note.textContent = error.message;
      note.scrollIntoView({ block: "nearest" });
    }
    if (!$("book-dialog").open) toast("书籍设置保存失败：" + error.message);
    return false;
  } finally {
    bookSaving = false;
    $("book-form").inert = false;
    $("book-save").disabled = $("book-cloud").disabled = false;
  }
}

let formatInfo = [];
async function refreshLibrary() {
  const data = await api("/api/library");
  const previous = current;
  const previousToc = previous?.toc;
  const growing = !!previous?.sourcePending;
  books = data.books;
  folders = data.folders || [];
  jobs = data.jobs;
  if (previous) {
    const replacement = books.find((book) => book.id === previous.id);
    if (replacement) {
      if (
        previous.loaded &&
        previous.contentUrl === replacement.contentUrl &&
        previous.parseEnabled === replacement.parseEnabled &&
        previous.chapters?.length === replacement.chapters?.length
      ) {
        replacement.chapters = previous.chapters;
        replacement.loaded = true;
      }
      if (growing) {
        // Preserve an in-flight page turn and the loaded EPUB frame.
        Object.assign(previous, replacement);
        books[books.indexOf(replacement)] = previous;
      } else current = replacement;
    } else {
      leavePdfPreparation();
      clearSelection();
      current = null;
      readerReady = false;
      if (palm && native)
        window.webkit.messageHandlers.readerNative.postMessage({
          action: "close",
        });
      else if (!palm && route === "reader") window.location.hash = "#/library";
    }
  }
  renderJobs();
  if (
    route === "reader" &&
    current &&
    (previous?.id !== current.id ||
      JSON.stringify(previousToc || []) !==
        JSON.stringify(current.toc || []) ||
      ["tocSource", "pageOffset", "processing"].some(
        (key) => previous?.[key] !== current[key],
      ))
  ) {
    renderToc();
    if (growing && readerReady) updateProgress();
  }
  return data;
}
function validatePreferences(input) {
  const output = { ...defaults, ...input };
  if (typeof output.readerArt !== "boolean") output.readerArt = defaults.readerArt;
  for (const key of ["textMode", "palmMode", "pdfMode"])
    if (!["pages", "scroll"].includes(output[key])) output[key] = defaults[key];
  if (!["arrows", "letters", "off"].includes(output.palmKeys))
    output.palmKeys = defaults.palmKeys;
  if (!["legacy", "custom", "width", "page"].includes(output.pdfZoomMode))
    output.pdfZoomMode = "legacy";
  if (!["paper", "sage", "blue", "night"].includes(output.theme))
    output.theme = "paper";
  if (!["han-serif", "han-sans", "wenkai", "system"].includes(output.zhFont))
    output.zhFont = "han-serif";
  if (
    !["literata", "source-serif", "georgia", "system"].includes(output.enFont)
  )
    output.enFont = "literata";
  for (const [key, min, max] of [
    ["fontSize", 10.5, 42],
    ["lineHeight", 1.5, 2.4],
    ["textWidth", 480, 860],
    ["pdfZoom", 25, 400],
    ["palmScale", 0.5, 2],
    ["paragraphSpace", .4, 2],
    ["headingSpace", 1, 3],
  ])
    output[key] = clamp(output[key], min, max);
  for (const key of ["pinnedTool1", "pinnedTool2"])
    if (!["auto", "none", "palm", "process", "focus", "comparison"].includes(output[key])) output[key] = defaults[key];
  return output;
}

function handleKeydown(event) {
  revealReaderTools();
  lastInput = Date.now();
  if (event.isComposing || (route === "reader" && $("reader").inert)) return;
  if (event.target.closest?.("#page-dialog")) return;
  const editing =
    event.target.matches?.("input,textarea,select") ||
    event.target.isContentEditable;
  if (event.key === "Escape") {
    if (document.querySelector("dialog[open]:not(.is-docked)")) return;
    if (event.target.closest?.(".reader-more[open]")) { closeReaderMore(); return; }
    if (margins.active) { margins.close(); return; }
    if (route === "library") {
      const menu = document.querySelector(".library-management[open]");
      if (menu) {
        menu.open = false;
        menu.querySelector("summary").focus({preventScroll:true});
        return;
      }
      $("library-search").value = "";
      shelfFilter = "all";
      renderLibrary();
      return;
    }
    if (route !== "reader") return;
    setTocOpen(false);
    setReaderSettingsOpen(false);
    $("question-panel").hidden = true;
    translator.close();
    clearSelection();
    if ($("reader").classList.contains("focused")) setFocus(false);
    return;
  }
  if (document.querySelector("dialog[open]:not(.is-docked)")) return;
  if (
    (event.metaKey || event.ctrlKey) &&
    !event.altKey &&
    event.key.toLowerCase() === "k"
  ) {
    event.preventDefault();
    if (route === "reader") {
      setTocOpen(true);
      $("toc-tab").click();
      $("toc-search").focus();
    } else if (route === "source") bookSource.focusSearch();
    else if (route === "library") $("shelf-find").click();
    else {
      window.addEventListener("hashchange", () => $("library-search").focus(), {
        once: true,
      });
      window.location.hash = "#/library";
    }
    return;
  }
  if (route !== "reader" || editing) return;
  if (event.target.closest?.(".reader-aside,.reader-more,.question-panel,.translation-panel,.margins-dialog,.pinned-reference")) return;
  if (
    (event.metaKey || event.ctrlKey) &&
    !event.shiftKey &&
    !event.altKey &&
    event.key.toLowerCase() === "c" &&
    currentSelection &&
    (event.target.ownerDocument || document).getSelection()?.isCollapsed
  ) {
    event.preventDefault();
    if (currentSelection.kind === "image") copyImage();
    else copyText(currentSelection.text);
    return;
  }
  if (
    (event.metaKey || event.ctrlKey) &&
    event.shiftKey &&
    !event.altKey &&
    ["t", "a", "c"].includes(event.key.toLowerCase())
  ) {
    const doc = event.target.ownerDocument || document;
    if (!doc.getSelection()?.isCollapsed) captureSelection(doc);
    if (!currentSelection) return;
    event.preventDefault();
    const key = event.key.toLowerCase();
    if (key === "t") translateSelection();
    else if (key === "a") askSelection();
    else if (currentSelection.image) copyImage();
    else copyText(currentSelection.text);
    return;
  }
  if (
    (event.metaKey || event.ctrlKey) &&
    !event.altKey &&
    ["+", "=", "-", "0"].includes(event.key)
  ) {
    event.preventDefault();
    if (event.key === "0") readerZoom.reset();
    else readerZoom.step(event.key === "-" ? -1 : 1);
    return;
  }
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "f") {
    event.preventDefault();
    bookSearch.open();
    return;
  }
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "g") {
    event.preventDefault();
    openPageDialog();
    return;
  }
  if ((event.metaKey || event.ctrlKey) && ["[", "]"].includes(event.key)) {
    event.preventDefault();
    const index = location.index + (event.key === "]" ? 1 : -1);
    if (readerReady && index >= 1 && index <= count(current)) navigate(index);
    return;
  }
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "b") {
    event.preventDefault();
    toggleBookmark();
    return;
  }
  if (event.metaKey || event.ctrlKey || event.altKey) return;
  // Space must activate the focused control before it can serve as a page shortcut.
  if (
    event.key === " " &&
    event.target.closest?.('button,a,[role="button"],summary')
  )
    return;
  const selection = event.target.ownerDocument.defaultView.getSelection();
  if (selection && !selection.isCollapsed) return;
  if (["PageDown", "ArrowRight", " "].includes(event.key)) {
    event.preventDefault();
    flip(1);
  } else if (["PageUp", "ArrowLeft"].includes(event.key)) {
    event.preventDefault();
    flip(-1);
  } else if (event.key.toLowerCase() === "f" && !palm)
    setFocus(!$("reader").classList.contains("focused"));
}
function onCopy(event) {
  const selection = event.target.ownerDocument?.defaultView?.getSelection();
  const inPanel =
    event.target.closest?.(".question-panel,.translation-panel,.margins-dialog,.pinned-reference") ||
    selection?.anchorNode?.parentElement?.closest(
      ".question-panel,.translation-panel,.margins-dialog,.pinned-reference",
    );
  if (!inPanel && selection?.rangeCount && !selection.isCollapsed)
    captureSelection(event.target.ownerDocument || document);
  if (
    currentSelection &&
    !inPanel &&
    !event.target.closest?.("input,textarea")
  ) {
    event.clipboardData.setData("text/plain", currentSelection.text);
    event.preventDefault();
  }
}
function setFocus(value) {
  const anchor = retainedAnchor || lastAnchor || captureAnchor();
  $("reader").classList.toggle("focused", value);
  setTocOpen(!value && canDockToc() && prefs.tocOpen, false);
  $("focus-button").setAttribute("aria-pressed", String(value));
  $("focus-exit").hidden = !value;
  if (current?.type === "pdf") renderCurrent(location);
  else
    requestAnimationFrame(() => {
      configureTextLayout();
      restorePosition(() => restoreAnchor(anchor));
      updateProgress();
    });
}

document.addEventListener("click", async (event) => {
  const update = event.target.closest("[data-update-novel]");
  if (update) {
    const book = books.find(item => item.id === update.dataset.updateNovel);
    if (!book?.sourceRef || update.disabled) return;
    update.disabled = true;
    update.textContent = "正在更新…";
    try {
      const result = await bookSource.update(book);
      if (result.count) {
        const link = update.parentElement.querySelector("[data-new-chapters]");
        link.href = result.href;
        link.hidden = false;
      }
      toast(result.count ? `已更新 ${result.count} 章` : "已是最新", { kind: "success" });
      update.textContent = "更新章节";
    } catch (error) {
      toast(error.message, { kind: "error" });
      update.textContent = "重试更新";
    } finally { update.disabled = false; }
    return;
  }
  const typography = event.target.closest("[data-typography]");
  if (typography) {
    const { title, ...changes } = typographyPresets[typography.dataset.typography];
    await changePreference(changes);
    return;
  }
  const processing = event.target.closest("[data-process]");
  if (processing) {
    documentParsing.open(processing.dataset.process);
    return;
  }
  const reference = event.target.closest("[data-book-reference]");
  if (reference) {
    event.preventDefault();
    bookSearch.open(reference.dataset.bookReference);
    return;
  }
  const retry = event.target.closest(".job-row [data-retry]");
  if (retry) {
    retry.disabled = true;
    try {
      await post("/api/books/" + retry.dataset.retry, {
        parseEnabled: true,
        reparse: true,
      });
      await refreshLibrary();
      if (route === "library") renderLibrary();
      toast("已重新开始解析。", { kind: "success" });
    } catch (error) {
      toast(error.message, { kind: "error" });
    } finally {
      retry.disabled = false;
    }
    return;
  }
  const pauseJob = event.target.closest("[data-pause-job]");
  if (pauseJob) {
    documentParsing.pause(pauseJob.dataset.pauseJob);
    return;
  }
  const cloudJob = event.target.closest("[data-cloud]");
  if (cloudJob) {
    const job = jobs.find((job) => job.book === cloudJob.dataset.cloud);
    documentParsing.open(cloudJob.dataset.cloud, job?.pages);
    return;
  }
  const read = event.target.closest("[data-read]");
  if (read) {
    $("jobs-dialog").close();
    window.location.hash = "#/read/" + read.dataset.read;
    return;
  }
  const mini = event.target.closest("[data-palm]");
  if (mini) {
    openPalm(mini.dataset.palm);
    return;
  }
  const options = event.target.closest("[data-options]");
  if (options) {
    openBookOptions(options.dataset.options);
    return;
  }
  const star = event.target.closest("[data-star]");
  if (star) {
    const book = books.find((book) => book.id === star.dataset.star);
    if (!book || pinning.has(book.id)) return;
    try {
      await setPinned(book.id, !book.onShelf);
    } catch (error) {
      toast(error.message, { kind: "error" });
    }
    return;
  }
  const inherit = event.target.closest("[data-inherit]");
  if (inherit && current && route === "reader" && !reference) {
    const book = current, settings = $("quick-settings");
    settings.inert = true;
    try {
      await postState({ bookPrefs: { [book.id]: null } });
      delete bookPrefs[book.id];
      if (current?.id === book.id && route === "reader") {
        const position = makePosition();
        pdfZoomAdjusted = false;
        prefs = validatePreferences(readingPreferences(globalPrefs, bookPrefs, book, true));
        applyPreferences();
        setTocOpen(canDockToc() && prefs.tocOpen, false);
        renderSettings();
        await renderCurrent(position);
        settings.inert = false;
        focusDropdown(settings.querySelector("select"));
      }
    } catch (error) {
      toast(error.message, { kind: "error" });
    } finally { settings.inert = false; }
    return;
  }
  const size = event.target.closest("[data-window-size]");
  if (size && native) {
    window.webkit.messageHandlers.readerNative.postMessage({
      action: "resize",
      compact: size.dataset.windowSize === "compact",
    });
    return;
  }
  const theme = event.target.closest("button[data-theme]");
  if (theme) {
    changePreference("theme", theme.dataset.theme);
    return;
  }
  if (event.target.closest("[data-fit]"))
    changePreference("pdfZoomMode", "width");
});
document.addEventListener("input", (event) => {
  const key = event.target.dataset.pref;
  if (
    !key ||
    event.target.tagName === "SELECT" ||
    event.target.type === "checkbox"
  )
    return;
  changePreference(key, Number(event.target.value));
});
document.addEventListener("change", (event) => {
  const key = event.target.dataset.pref;
  if (key)
    changePreference(
      key,
      event.target.type === "checkbox"
        ? event.target.checked
        : event.target.tagName === "SELECT"
          ? event.target.value
          : Number(event.target.value),
    );
  if (!importBusy && event.target.dataset.fileParse !== undefined)
    importFiles[Number(event.target.dataset.fileParse)].parse =
      event.target.checked;
  if (!importBusy && event.target.dataset.fileShelf !== undefined)
    importFiles[Number(event.target.dataset.fileShelf)].shelf =
      event.target.value;
});
const sampleContent = { title: document.querySelector(".type-sample h2").textContent, paragraphs: [...document.querySelectorAll(".type-sample p")].map(node => node.textContent) };
$("sample-source").onchange = event => {
  const actual = event.target.value === "current" && appearanceSample?.text;
  document.querySelector(".type-sample h2").textContent = actual ? appearanceSample.title : sampleContent.title;
  document.querySelectorAll(".type-sample p").forEach((node, index) => {
    node.hidden = !!actual && index > 0;
    node.textContent = actual ? appearanceSample.text : sampleContent.paragraphs[index];
  });
};
$("shelf-find").onclick = () => {
  document.querySelector(".workspace-main").scrollTop = 0;
  $("library-search").focus({preventScroll:true});
};
$("library-search").addEventListener("input", () => {
  document.querySelector(".workspace-main").scrollTop = 0;
  renderLibrary();
});
$("shelf-filters").addEventListener("click", (event) => {
  const button = event.target.closest("[data-filter]");
  if (button) {
    const scroller = document.querySelector(".workspace-main");
    shelfFilter = button.dataset.filter;
    renderLibrary();
    scroller.scrollTop = 0;
  }
});
$("empty-action").onclick = () => {
  if ($("empty-action").dataset.emptyAction === "import") openImport();
  else {
    $("library-search").value = "";
    shelfFilter = "all";
    renderLibrary();
    $("library-search").focus();
  }
};
$("jobs-open").onclick = openJobs;
["import-open", "imports-add"].forEach((id) => ($(id).onclick = openImport));
$("file-input").addEventListener("change", (event) => {
  addFiles(event.target.files);
  event.target.value = "";
});
$("drop-zone").addEventListener("dragover", (event) => {
  event.preventDefault();
  $("drop-zone").classList.add("dragging");
});
$("drop-zone").addEventListener("dragleave", () =>
  $("drop-zone").classList.remove("dragging"),
);
$("drop-zone").addEventListener("drop", (event) => {
  event.preventDefault();
  $("drop-zone").classList.remove("dragging");
  addFiles(event.dataTransfer.files);
});
$("import-submit").onclick = submitImport;
$("import-library").onclick = () => {
  $("import-dialog").close();
  window.location.hash = "#/library";
};
$("book-save").onclick = () => saveBookOptions();
$("book-cloud").onclick = async () => {
  const id = editingBook.id;
  if (await saveBookOptions()) documentParsing.open(id);
};
$("reader-process").onclick = () => {
  if (current?.type === "pdf") documentParsing.open(current.id);
};
$("reader-home").onclick = () => {
  savePosition(true);
  window.location.hash = "#/library";
};
$("comparison-open").hidden = reference || palm;
$("comparison-open").onclick = () => { $("reader-more").open = false; comparison?.show(); };
$("reader-back").onclick = goBack;
function toggleToc(open) {
  const remember = canDockToc();
  setTocOpen(open);
  if (remember) {
    prefs.tocOpen = open;
    persistReadingPreferences({ tocOpen: open }).catch(error => toast(error.message));
  }
}
$("toc-toggle").onclick = () => toggleToc(!$("reader-aside").open);
$("position-label").onclick = () => {
  if (!$("reader-aside").open) toggleToc(true);
  $("toc-tab").click();
  $("toc-search").value = "";
  $("toc-search").dispatchEvent(new Event("input"));
  const active = $("toc-list").querySelector(".active");
  active?.scrollIntoView({block:"center"});
  (active || $("toc-search")).focus({preventScroll:true});
};
$("toc-close").onclick = () => toggleToc(false);
$("reader-aside").addEventListener("cancel", event => {
  event.preventDefault();
  setTocOpen(false);
});
if (!("closedBy" in HTMLDialogElement.prototype)) $("reader-aside").addEventListener("click", event => {
  if (event.target !== event.currentTarget || !event.target.matches(":modal")) return;
  const bounds = event.target.getBoundingClientRect();
  if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom)
    setTocOpen(false);
});
$("toc-search").addEventListener("input", renderToc);
$("toc-list").addEventListener("click", (event) => {
  const button = event.target.closest("[data-index]");
  if (button?.dataset.index) {
    const item = flatToc(current.toc || [])[Number(button.dataset.tocEntry)];
    navigate(Number(button.dataset.index), {
      fragment: button.dataset.fragment,
      ...(current.type === "pdf" && Number.isFinite(item?.pdfY)
        ? { pdfY: item.pdfY }
        : {}),
    });
  }
});
["toc", "bookmark"].forEach(
  (tab) =>
    ($(tab + "-tab").onclick = () => {
      $("toc-tab").setAttribute("aria-selected", String(tab === "toc"));
      $("bookmark-tab").setAttribute(
        "aria-selected",
        String(tab === "bookmark"),
      );
      $("toc-list").hidden = tab !== "toc";
      $("bookmarks-list").hidden = tab !== "bookmark";
      document.querySelector(".toc-search").hidden = tab !== "toc";
    }),
);
$("bookmarks-list").addEventListener("click", async (event) => {
  const remove = event.target.closest("[data-remove-mark]");
  if (remove) {
    await removeBookmark(remove.dataset.removeMark);
    return;
  }
  const button = event.target.closest("[data-mark]");
  const mark =
    button && bookmarks.find((mark) => mark.id === button.dataset.mark);
  if (mark) navigate(mark.position.index, mark.position);
});
$("bookmark-button").onclick = toggleBookmark;
$("palm-open").onclick = () => openPalm(current.id);
$("book-options").onclick = () => openBookOptions(current.id);
$("book-chapters").onclick = () => {
  const id = editingBook?.id;
  $("book-dialog").close();
  chapterEditor.open(id, current?.id === id ? makePosition() : positions[id]);
};
$("toc-edit").onclick = () => chapterEditor.open(current.id, makePosition());
$("book-export").onclick = () => {
  const id = editingBook?.id;
  $("book-dialog").close();
  bookExport.open(id);
};
$("source-pdf-open").onclick = () => {
  const source = books.find(
    (book) => book.type === "pdf" && book.sourceHash === current.sourcePdfHash,
  );
  if (!source) return;
  const page =
    current.chapters[location.index - 1]?.sourcePdfPage ||
    current.sourcePdfPages?.[0] ||
    1;
  history.push(snapshot());
  savePosition(true);
  current = source;
  prefs = validatePreferences(readingPreferences(globalPrefs, bookPrefs, source, true));
  pdfZoomAdjusted = false;
  readerReady = false;
  if (!palm) window.history.replaceState(null, "", "#/read/" + source.id);
  navigate(page, { pdfY: 0 }, false);
};
$("focus-button").onclick = () =>
  setFocus(!$("reader").classList.contains("focused"));
$("focus-exit").onclick = () => setFocus(false);
function setReaderSettingsOpen(open) {
  const restoreFocus = !open && !$("reader-settings").hidden;
  $("reader-settings").hidden = !open;
  $("reader-settings-open").setAttribute("aria-expanded", String(open));
  if (open) {
    margins.close(false, false);
    if (!canDockToc()) setTocOpen(false);
    renderSettings();
    $("reader-settings-close").focus();
  } else if (restoreFocus) $("reader-settings-open").focus();
}
$("reader-settings-open").onclick = () => setReaderSettingsOpen($("reader-settings").hidden);
$("reader-settings-close").onclick = () => setReaderSettingsOpen(false);
$("palm-settings").onclick = () => setReaderSettingsOpen($("reader-settings").hidden);
// EPUB reading order may include a cover or several sections in one file.
let jumpToc, jumpItems;
function epubJumpItems() {
  if (current?.type !== "epub" || !current.toc?.length) return null;
  if (jumpToc !== current.toc) {
    jumpToc = current.toc;
    jumpItems = flatToc(jumpToc).filter(item => item.index);
  }
  return jumpItems.length ? jumpItems : null;
}
function previewJump() {
  const chapter = $("page-dialog").dataset.jump === "chapter";
  const input = $("page-jump-input");
  const number = input.valueAsNumber;
  $("jump-preview").textContent = chapter && current.type !== "pdf" && input.validity.valid
    ? epubJumpItems()?.[number - 1]?.title || chapterTitle(current, number) : "";
  if (input.validity.valid) $("jump-range").value = number;
}
function setJumpMode(mode) {
  const chapter = mode === "chapter", pdf = current.type === "pdf";
  const items = epubJumpItems();
  const total = chapter ? items?.length || count(current) : pagination.count;
  $("jump-modes").querySelector('[data-jump="chapter"]').textContent = items ? "目录序号" : "全书章节";
  $("page-dialog").dataset.jump = mode;
  $("jump-modes").hidden = !pagination || pdf;
  for (const button of $("jump-modes").children)
    button.setAttribute("aria-pressed", String(button.dataset.jump === mode));
  $("page-jump-label").hidden = !$("jump-modes").hidden;
  $("page-jump-label").textContent = pdf ? "PDF 文件页序" : items ? "目录序号" : "章节序号";
  const input = $("page-jump-input");
  input.setAttribute("aria-label", chapter && !pdf ? "目标章节" : "目标页码");
  input.max = $("jump-range").max = total;
  input.value = !chapter ? pagination.page + 1
    : items ? Math.max(1, items.indexOf(activeTocItem()) + 1) : location.index;
  $("jump-range").hidden = total < 2;
  $("page-jump-total").textContent = `共 ${total} ${pdf || !chapter ? "页" : items ? "项" : "章"}`;
  previewJump();
}
$("jump-modes").onclick = event => {
  if (event.target.dataset.jump) setJumpMode(event.target.dataset.jump);
};
$("page-jump-input").oninput = previewJump;
$("jump-range").oninput = () => {
  $("page-jump-input").value = $("jump-range").value;
  previewJump();
};
function openPageDialog() {
  if (!readerReady) return;
  setJumpMode(pagination ? "page" : "chapter");
  const dialog = $("page-dialog");
  if (typeof dialog.showPopover === "function") dialog.showPopover();
  else dialog.showModal();
  $("page-jump-input").select();
}
function closePageDialog() {
  const dialog = $("page-dialog");
  if (typeof dialog.hidePopover === "function" && dialog.matches(":popover-open")) dialog.hidePopover();
  if (dialog.open) dialog.close();
}
$("page-label").onclick = () => {
  $("page-label").focus({ preventScroll: true });
  openPageDialog();
};
$("page-jump-close").onclick = closePageDialog;
$("page-jump-form").onsubmit = (event) => {
  event.preventDefault();
  const page = Number($("page-jump-input").value);
  closePageDialog();
  if (pagination && $("page-dialog").dataset.jump === "page") {
    history.push(snapshot());
    retainedAnchor = null;
    location.fragment = "";
    pagination.set(page - 1, true);
    lastAnchor = captureAnchor();
    updateProgress();
    saveTimer = setTimeout(() => savePosition().catch(() => {}), 400);
    $("reader-back").disabled = false;
  } else {
    const item = epubJumpItems()?.[page - 1];
    if (item) navigate(item.index, { fragment:item.fragment || "" });
    else navigate(page);
  }
};
$("previous-button").onclick = $("palm-previous").onclick = () => flip(-1);
$("next-button").onclick = $("palm-next").onclick = () => flip(1);
$("next-chapter").onclick = () => navigate(location.index + 1, {}, false);
$("palm-pin").hidden = !native;
$("palm-pin").onclick = () =>
  window.webkit.messageHandlers.readerNative.postMessage({ action: "pin" });
$("palm-close").onclick = async () => {
  await savePosition();
  if (native)
    window.webkit.messageHandlers.readerNative.postMessage({ action: "close" });
  else window.close();
};
$("palm-bar").hidden = !palm;
$("palm-footer").hidden = !palm;
watchSelection(document);
$("selection-toolbar").onmousedown = (event) => event.preventDefault();
$("selection-more-menu").onmousedown = event => event.preventDefault();
$("selection-more-menu").addEventListener("toggle", event => {
  if (event.newState !== "open") return;
  const box = $("selection-more-toggle").getBoundingClientRect();
  const menu = event.currentTarget;
  menu.style.left = Math.max(8, Math.min(innerWidth - menu.offsetWidth - 8, box.right - menu.offsetWidth)) + "px";
  menu.style.top = (box.top >= menu.offsetHeight + 16 ? box.top - menu.offsetHeight - 8 : Math.min(box.bottom + 8, innerHeight - menu.offsetHeight - 8)) + "px";
});
$("selection-more-menu").addEventListener("click", event => {
  if (event.target.closest("button")) $("selection-more-menu").hidePopover();
});
$("save-selection-note").onclick = () => {
  if (!currentSelection) return;
  const context = tutorContext(currentSelection);
  if (context) margins.save(context, current);
};
$("copy-selection").onclick = () =>
  currentSelection && copyText(currentSelection.text);
$("copy-image").onclick = copyImage;
$("lookup-selection").onclick = () => {
  const text = currentSelection?.text?.trim();
  if (!text || text.length > 100) return;
  const box = $("selection-toolbar").getBoundingClientRect();
  $("selection-more-menu").hidePopover();
  (window.webkit?.messageHandlers?.appNative || window.webkit?.messageHandlers?.readerNative)?.postMessage({ action: "lookup", text, x: box.left, y: box.top });
};
$("save-selection").onclick = () => {
  const context = tutorContext(currentSelection);
  if (context && currentSelection) margins.save(context);
};
$("pin-selection").onclick = () => {
  $("selection-more-menu").hidePopover();
  const context = tutorContext(currentSelection);
  if (context && currentSelection) margins.pin(context);
};
$("pin-current-page").onclick = () => {
  if (!readerReady || current?.type !== "pdf") return;
  const canvas = pdfPageElement(location.index)?.querySelector("canvas");
  if (!canvas || !canvas.width) return;
  const copy = document.createElement("canvas");
  const ratio = Math.min(1, 1600 / Math.max(canvas.width, canvas.height));
  copy.width = Math.round(canvas.width * ratio);
  copy.height = Math.round(canvas.height * ratio);
  copy.getContext("2d").drawImage(canvas, 0, 0, copy.width, copy.height);
  margins.pin({ book: current.id, source: { quote: `PDF 第 ${location.index} 页`, position: { index: location.index, pdfY: 0 }, image: copy.toDataURL("image/png") } });
  $("reader-more").open = false;
};
$("chapter-start").onclick = () => {
  if (!currentSelection || current?.type !== "txt") return;
  const selected = currentSelection;
  chapterEditor.open(current.id, selected.position, {
    offset: selected.position.sourceOffset,
    title: selected.text.length <= 40 ? selected.text : "新章节",
    text: selected.text.slice(0, 180),
  });
  clearSelection();
};
$("knowledge-open").onclick = () => bookSearch.open();
$("search-selection").onclick = () => {
  if (currentSelection?.text)
    bookSearch.open(sliceText(currentSelection.text, 0, 6000), currentSelection.position);
};
function tutorContext(selection = null) {
  if (!current || !readerReady) return null;
  if (selection?.text?.length > 6000) {
    toast("选段超过 6000 字符，请缩小范围；复制仍保留完整内容。", {
      kind: "warning",
    });
    return null;
  }
  const details = selectionDetails(selection?.position || makePosition());
  const position = details.position;
  let units = [],
    separator = "\n\n",
    unitIndex = 0,
    offset = 0;
  let quote = selection?.text;
  if (current.type === "pdf") {
    const page = pdfPageElement(position.index);
    if (page?._readerBlocks?.length) {
      const entries = page._readerBlocks
        .map((block, order) => ({ text: block.text || "", order }))
        .filter((entry) => entry.text);
      units = entries.map((entry) => entry.text);
      if (selection && position.blockOrder >= 0) {
        unitIndex = entries.findIndex(
          (entry) => entry.order >= position.blockOrder,
        );
        if (unitIndex < 0) unitIndex = entries.length;
        if (entries[unitIndex]?.order === position.blockOrder)
          offset = position.blockOffset || 0;
      }
    } else {
      const layer = page?.querySelector(".textLayer");
      const useOcrUnits = layer?.dataset.ocrEngine === "tesseract-eng" || layer?.hasAttribute("data-numbered-ocr-rows");
      separator = useOcrUnits ? "" : " ";
      units =
        useOcrUnits
          ? ocrTextUnits(layer)
          : [...(layer?.querySelectorAll("span") || [])]
              .filter(
                (node) =>
                  node.firstChild?.nodeType === 3 && node.textContent.trim(),
              )
              .map((node) => node.textContent);
      if (selection) {
        unitIndex = position._textOrdinal || 0;
        offset = position._textOffset || 0;
      }
    }
    quote ||= sliceText(units.join(separator), 0, 6000);
  } else {
    const elements = readingElements();
    const anchor =
      position.anchor || retainedAnchor || lastAnchor || captureAnchor();
    const target = Number.isSafeInteger(anchor?.sourceNode)
      ? elements.find(
          (element) => Number(element.dataset.sourceNode) === anchor.sourceNode,
        )
      : elements[anchor?.index || 0];
    const leaves = elements.filter(
      (element) =>
        !element.querySelector("p,h1,h2,h3,h4,blockquote,figure,table"),
    );
    unitIndex = Math.max(
      0,
      leaves.findIndex(
        (element) => element === target || target?.contains(element),
      ),
    );
    units = leaves.map((element) => element.textContent.trim());
    const raw = leaves[unitIndex]?.textContent || "";
    const charOffset =
      leaves[unitIndex] === target
        ? Math.max(
            0,
            (anchor?.charOffset || 0) - raw.length + raw.trimStart().length,
          )
        : 0;
    offset =
      selection || (units[unitIndex]?.length || 0) > 6000 ? charOffset : 0;
    quote ||= sliceText(units[unitIndex] || "", offset, offset + 1800);
  }
  quote ||= "";
  unitIndex = Math.min(units.length, unitIndex);
  const context = units.join(separator);
  const cursor = Math.min(
    context.length,
    units
      .slice(0, unitIndex)
      .reduce((sum, unit) => sum + unit.length + separator.length, 0) + offset,
  );
  const start = Math.max(0, cursor - 4000);
  return {
    book: current.id,
    study: current.shelf === "学习",
    source: {
      quote: sliceText(quote, 0, 6000),
      context: sliceText(context, start, start + 18000),
      contextBefore: sliceText(context, start, cursor),
      position,
      citation: details.source,
      image: selection?.image,
      kind: selection?.kind || "text",
      ...(selection?.rects ? { rects: selection.rects } : {}),
    },
  };
}
const tutor = createTutor({
  api,
  post,
  toast,
  getContext: tutorContext,
  closeWindow: () => restoreSelectionAction(),
  openWindow:
    !reference && (window.webkit?.messageHandlers?.appNative || window.readerDetachedTutor)
      ? (request) =>
          (
            window.webkit.messageHandlers.appNative ||
            window.webkit.messageHandlers.readerNative
          ).postMessage({ action: "tutor", ...request })
      : undefined,
  openSource: (book, position) => {
    if (current?.id === book) navigate(position.index, position);
  },
});
window.readerOpenTutorSource = async (book, position) => {
  if (
    !books.some((item) => item.id === book) ||
    !Number.isInteger(position?.index)
  )
    return;
  if (route === "reader" && current?.id === book)
    return navigate(position.index, position);
  await savePosition(true);
  lastInput = Date.now();
  window.history.replaceState(null, "", "#/read/" + book);
  await showRoute({ ...position, updatedAt: lastInput });
  if (readerReady) await savePosition(true);
};
window.readerOpenSourceLink = async raw => {
  try {
    if (typeof raw !== "string" || raw.length > 16000) throw new Error();
    const url = new URL(raw);
    if (url.protocol !== "yejian:" || url.host !== "source" || url.pathname || url.username || url.password) throw new Error();
    const id = url.searchParams.get("book"), hash = url.searchParams.get("sha256");
    const validHash = /^[0-9a-f]{64}$/.test(hash || "");
    const book = books.find(item => item.id === id && (!validHash || item.sourceHash === hash))
      || (validHash ? books.find(item => item.sourceHash === hash) : null);
    if (!book) { toast("书库里找不到原书。", { kind: "warning" }); return; }
    const input = JSON.parse(url.searchParams.get("position"));
    if (!Number.isSafeInteger(input?.index) || input.index < 1 || input.index > count(book)) throw new Error();
    const position = { index: input.index };
    if (typeof input.top === "number" && input.top >= 0 && input.top <= 10000000) position.top = input.top;
    if (book.type === "pdf" && typeof input.pdfY === "number" && input.pdfY >= 0 && input.pdfY <= 1) position.pdfY = input.pdfY;
    if (book.type === "txt" && Number.isSafeInteger(input.sourceOffset) && input.sourceOffset >= 0) position.sourceOffset = input.sourceOffset;
    if (book.type === "epub" && typeof input.fragment === "string" && input.fragment.length <= 1000) position.fragment = input.fragment;
    if (book.type === "epub" && typeof input.resource === "string" && input.resource.length <= 3000) {
      const resource = new URL(input.resource, window.location.href);
      if (resource.origin === window.location.origin && resource.pathname.startsWith(bookResourceRoot(book)) && /\.x?html?$/i.test(resource.pathname))
        position.resource = resource.pathname;
    }
    if (book.type !== "pdf" && Number.isSafeInteger(input.anchor?.index) && input.anchor.index >= 0) {
      position.anchor = { index: input.anchor.index, quote: typeof input.anchor.quote === "string" ? input.anchor.quote.slice(0, 120) : "",
        charOffset: Number.isSafeInteger(input.anchor.charOffset) ? Math.max(0, input.anchor.charOffset) : 0,
        pixels: typeof input.anchor.pixels === "number" ? clamp(input.anchor.pixels, -10000, 10000) : 0 };
      if (Number.isSafeInteger(input.anchor.sourceNode) && input.anchor.sourceNode >= 0) position.anchor.sourceNode = input.anchor.sourceNode;
    }
    await window.readerOpenTutorSource(book.id, position);
  } catch { toast("原文链接无法打开。", { kind: "error" }); }
};
function askSelection() {
  if (!currentSelection) return;
  const context = tutorContext(currentSelection);
  if (context) {
    rememberSelectionAction();
    tutor.openContext(context);
  }
  $("selection-toolbar").hidden = true;
}
$("ask-selection").onclick = askSelection;
const translator = createTranslation({
  api,
  post,
  toast,
  closeWindow: () => restoreSelectionAction(),
  openWindow:
    !reference && (window.webkit?.messageHandlers?.appNative ||
    window.readerDetachedTranslation)
      ? (request) =>
          (
            window.webkit.messageHandlers.appNative ||
            window.webkit.messageHandlers.readerNative
          ).postMessage({ action: "translate", ...request })
      : undefined,
  openSource: (book, position) => window.readerOpenTutorSource(book, position),
  ask: (context) => tutor.openContext(context),
  settings:
    native && palm
      ? () =>
          window.webkit.messageHandlers.readerNative.postMessage({
            action: "settings",
            section: "translation",
          })
      : undefined,
});
function translateSelection() {
  if (
    !currentSelection?.text?.trim() ||
    ["image", "equation"].includes(currentSelection.kind)
  ) {
    toast("请先选中需要翻译的文字。");
    return;
  }
  const context = tutorContext(currentSelection);
  if (!context) return;
  rememberSelectionAction();
  delete context.source.image;
  const bar = $("selection-toolbar").getBoundingClientRect();
  translator.open(context, { left: bar.left, bottom: bar.bottom });
  $("selection-toolbar").hidden = true;
}
$("translate-selection").onclick = translateSelection;
$("reading-records").onclick = () => {
  if (!current) return;
  if (margins.active) margins.close();
  else {
    setReaderSettingsOpen(false);
    margins.open(current);
  }
};
if (palm && native)
  document.querySelector(".ai-settings-link").onclick = (event) => {
    event.preventDefault();
    window.webkit.messageHandlers.readerNative.postMessage({
      action: "settings",
    });
  };
window.addEventListener("app-import", openImport);
const bookSource = createBookSource({
  api, post, toast, refresh: () => poll(true),
  library: () => books.filter(book => book.sourceRef?.startsWith("fanqie:"))
    .map(book => ({ ...book, ref: book.sourceRef, progress: positions[book.id]?.progress })),
});
const bookSourceSettings = createBookSourceSettings({ api, post, toast, preferences: bookSource.preferences });

// Count distinct chapters after sustained foreground reading, never the furthest jump.
let dwellKey, dwellTimer;
function trackChapter() {
  const ref = current?.sourceRef, index = location?.index;
  const key = route === "reader" && readerReady && !reference && !restoringPosition &&
    !document.hidden && ref?.startsWith("fanqie:") && index ? `${ref}/${index}` : null;
  if (key === dwellKey) return;
  clearTimeout(dwellTimer);
  dwellKey = key;
  if (key) dwellTimer = setTimeout(() => {
    trackChapter();
    if (key === dwellKey) bookSource.reading({ref}, index, current.sourcePending || count(current));
  }, 10000);
}
document.addEventListener("visibilitychange", trackChapter);
setInterval(trackChapter, 1000);
window.addEventListener("app-library-refresh", () => poll(true));
window.addEventListener("app-palm", () => openPalm(current?.id));
window.addEventListener("native-file-saved", () =>
  toast("文件已保存。", { kind: "success" }),
);
document.addEventListener("keydown", handleKeydown);
document.addEventListener("copy", onCopy);
function closeReaderMore() {
  const more = $("reader-more");
  more.open = false;
  more.querySelector("summary").focus({ preventScroll: true });
}
$("reader-more").addEventListener("keydown", event => {
  if (!["ArrowDown","ArrowUp","Home","End"].includes(event.key)) return;
  const menu = $("reader-more");
  menu.open = true;
  const items = [...$("reader-more-tools").querySelectorAll("button:enabled")].filter(b => b.getClientRects().length);
  if (!items.length) return;
  event.preventDefault();
  const index = items.indexOf(document.activeElement);
  const last = event.key === "End" || (event.key === "ArrowUp" && index < 0);
  const target = event.key === "Home" ? 0 : last ? items.length - 1 :
    (index + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
  items[target].focus();
});
document.addEventListener("pointerdown", event => {
  for (const popup of document.querySelectorAll(".library-management[open],.reader-more[open]"))
    if (!popup.contains(event.target)) popup.open = false;
}, true);
for (const popup of document.querySelectorAll(".library-management,.reader-more")) {
  popup.addEventListener("focusout", event => {
    if (event.relatedTarget && !popup.contains(event.relatedTarget)) popup.open = false;
  });
}
$("reader-more-tools").addEventListener("click", event => {
  if ($("reader-more").open && event.target.closest("button")) closeReaderMore();
}, { capture: true });
attachPageGestures($("reading-viewport"));
$("reading-mode").onclick = () =>
  changePreference(
    current.type === "pdf" ? "pdfMode" : palm ? "palmMode" : "textMode",
    readingMode() === "pages" ? "scroll" : "pages",
  );
const readingViewport = $("reading-viewport");
const supportsScrollEnd = "onscrollend" in readingViewport;
function saveAfterScroll() {
  if (!pendingScrollSave) return;
  pendingScrollSave = false;
  savePosition().catch(() => {});
}
if (supportsScrollEnd) readingViewport.addEventListener("scrollend", saveAfterScroll);
readingViewport.addEventListener(
  "scroll",
  () => {
    if (!readerReady || pagination) return;
    if (!restoringPosition) {
      retainedAnchor = null;
      location.fragment = "";
    }
    if (current?.type === "pdf" && prefs.pdfMode === "scroll")
      updatePdfScroll();
    lastAnchor = retainedAnchor || captureAnchor();
    updateProgress(lastAnchor);
    refreshSelectionToolbar();
    pendingScrollSave = !restoringPosition;
    clearTimeout(saveTimer);
    if (pendingScrollSave && !supportsScrollEnd)
      saveTimer = setTimeout(saveAfterScroll, 250);
  },
  { passive: true },
);
window.addEventListener("palm-resume", async () => {
  const state = await api("/api/state");
  positions = state.positions || positions;
  globalPrefs = validatePreferences(state.prefs || {});
  bookPrefs = state.bookPrefs || {};
  prefs = validatePreferences(readingPreferences(globalPrefs, bookPrefs, current, true));
  applyPreferences();
  renderSettings();
  location = initialLocation(current);
  renderCurrent(location);
});
window.addEventListener("palm-flip", (event) => flip(Number(event.detail)));
window.addEventListener("palm-pin", (event) => {
  $("palm-pin").setAttribute("aria-pressed", String(event.detail));
  $("palm-pin").setAttribute(
    "aria-label",
    event.detail ? "取消置顶" : "窗口置顶",
  );
});
tocWide.addEventListener("change", ({ matches }) => {
  if (route === "reader" && !comparison?.open && !palm && !reference && !$("reader").classList.contains("focused"))
    setTocOpen(matches && (prefs.tocOpen || $("reader-aside").open), false);
});
let resizeTimer;
window.addEventListener("resize", () => {
  // A chapter change during the resize debounce invalidates the old paragraph anchor.
  const revision = renderRevision;
  const anchor = retainedAnchor || lastAnchor || captureAnchor();
  margins.adapt();
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(async () => {
    if (revision !== renderRevision) return;
    applyPreferences();
    if (route !== "reader" || !current) return;
    if (current.type === "pdf") {
      renderCurrent(makePosition());
      return;
    }
    if (current.type === "epub") await styleEpub();
    if (revision !== renderRevision || route !== "reader") return;
    configureTextLayout();
    restorePosition(() => restoreAnchor(anchor));
    lastAnchor = retainedAnchor || captureAnchor();
    updateProgress();
    reportNative();
  }, 80);
});
window.addEventListener("hashchange", showRoute);
let referenceInitialized = false;
window.addEventListener("message", async event => {
  if (!reference || referenceInitialized || event.origin !== window.location.origin || event.source !== window.parent || event.data?.type !== "page-between-reference-init") return;
  const seed = event.data.seed;
  if (seed?.book !== query.get("book") || !books.some(book => book.id === seed.book) || !Number.isSafeInteger(seed.position?.index)) return;
  referenceInitialized = true;
  bookPrefs[seed.book] = {...validatePreferences(seed.prefs || {}), tocOpen:false};
  await readBook(seed.book, seed.position);
  window.parent.postMessage({type:"page-between-reference-opened"}, window.location.origin);
});
window.addEventListener("reader-selection-resume", () =>
  restoreSelectionAction(selectionAction, false),
);
window.addEventListener("focus", () => {
  if (route === "reader" && current?.type === "pdf") ensurePdfPages();
  if (
    $("question-panel").hidden &&
    $("translation-panel").hidden &&
    !document.querySelector("dialog[open]")
  )
    restoreSelectionAction(selectionAction, false);
});
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && route === "reader" && current?.type === "pdf")
    ensurePdfPages();
});
window.addEventListener("pagehide", () => {
  if (pdfWarmStamp !== null)
    navigator.sendBeacon(
      "/api/pdf/prepare",
      JSON.stringify({ action: "leave", client: writer }),
    );
  // This unload path bypasses postState; reference panes must stay transient here too.
  if (!reference && current && readerReady) {
    const position = makePosition();
    navigator.sendBeacon(
      "/api/state",
      JSON.stringify({
        writer,
        positions: { [current.id]: position },
        lastBook: current.id,
      }),
    );
  }
});
$("timer-start").onclick = () => { $("timer-button").click(); $("reader-more").open = false; };
$("timer-button").onclick = () => {
  if (timerRunning) {
    timerRemaining = Math.max(
      0,
      Math.ceil((timerDeadline - Date.now()) / 1000),
    );
    timerRunning = false;
  } else {
    if (!timerRemaining) timerRemaining = 1500;
    timerDeadline = Date.now() + timerRemaining * 1000;
    timerRunning = true;
  }
  updateTimer();
};
function updateTimer() {
  if (timerRunning) {
    timerRemaining = Math.max(
      0,
      Math.ceil((timerDeadline - Date.now()) / 1000),
    );
    if (!timerRemaining) {
      timerRunning = false;
      toast("25 分钟到了，歇一会儿再读。");
    }
  }
  $("timer-label").textContent =
    timerRunning || timerRemaining < 1500
      ? `${String(Math.floor(timerRemaining / 60)).padStart(2, "0")}:${String(timerRemaining % 60).padStart(2, "0")}${timerRunning ? "" : " · 已暂停"}`
      : "专注一会儿";
  const active = timerRunning || timerRemaining > 0 && timerRemaining < 1500;
  $("timer-button").hidden = !active;
  $("timer-start").hidden = active;
  $("timer-button").classList.toggle("running", timerRunning);
  $("timer-button").classList.toggle("timer-idle", !timerRunning && timerRemaining === 1500);
}

let pendingPoll = null, readingStateTag = null;

function poll(resume = false) {
  if (pendingPoll) return resume ? pendingPoll.then(() => poll(true)) : pendingPoll;
  pendingPoll = refreshRemoteState(resume).finally(() => { pendingPoll = null; });
  return pendingPoll;
}

async function refreshRemoteState(resume) {
  try {
    const version = await api("/api/library-version");
    if (version.revision !== libraryRevision) {
      const previousFlag = current?.parseEnabled,
        previousEnhancement = current?.enhancementRevision,
        previousStructure = current?.structureRevision,
        previousCount = current?.chapters?.length;
      await refreshLibrary();
      libraryRevision = version.revision;
      if (route === "library") renderLibrary();
      if (
        route === "reader" &&
        current &&
        (previousFlag !== current.parseEnabled ||
          previousEnhancement !== current.enhancementRevision ||
          previousStructure !== current.structureRevision ||
          (current.type === "txt" && previousCount !== current.chapters.length))
      ) {
        if (current.type === "pdf") {
          for (const key of ocrCache.keys())
            if (key.startsWith(current.id + ":")) ocrCache.delete(key);
          if (previousFlag !== current.parseEnabled)
            await renderCurrent(makePosition());
          else refreshPdfEnhancements();
        } else {
          if (current.type === "txt") current.loaded = false;
          location = initialLocation(current);
          renderCurrent(location);
        }
      }
    }
    const headers = readingStateTag && !resume ? { "If-None-Match": readingStateTag } : {};
    const response = await fetch("/api/state", { headers, cache: "no-store" });
    if (!response.ok) return;
    const tag = response.headers.get("ETag");
    if (!resume && tag && tag === readingStateTag) return;
    const state = await response.json();
    if (reference) {
      bookmarks = state.bookmarks || bookmarks;
      renderBookmarks();
      readingStateTag = tag;
      return;
    }
    if (stateWrites || state.revision < stateRevision) return;
    const remote = current && state.positions?.[current.id];
    const followingBook = current?.id;
    const follow = shouldFollowPosition({
      revision: state.revision,
      seen: stateRevision,
      remote,
      local: location,
      allowed:
        route === "reader" &&
        readerReady &&
        !currentSelection &&
        !document.activeElement?.matches("input,textarea,select") &&
        (resume || Date.now() - lastInput > 1000),
    });
    globalPrefs = validatePreferences(state.prefs || {});
    bookPrefs = state.bookPrefs || {};
    const nextPrefs = validatePreferences(readingPreferences(globalPrefs, bookPrefs, current, route === "reader"));
    const preferencesChanged =
      JSON.stringify(prefs) !== JSON.stringify(nextPrefs);
    const marksChanged =
      JSON.stringify(bookmarks) !== JSON.stringify(state.bookmarks || []);
    const positionsChanged =
      JSON.stringify(positions) !== JSON.stringify(state.positions || {});
    if (
      state.revision === stateRevision &&
      !follow &&
      !preferencesChanged &&
      !marksChanged &&
      !positionsChanged
    ) {
      readingStateTag = tag;
      return;
    }
    stateRevision = state.revision;
    positions = state.positions || positions;
    bookmarks = state.bookmarks || bookmarks;
    if (preferencesChanged) {
      const previousPrefs = prefs;
      prefs = nextPrefs;
      const onlyKeysChanged = Object.keys(prefs).every(
        (key) => key === "palmKeys" || prefs[key] === previousPrefs[key],
      );
      const anchor = lastAnchor || captureAnchor();
      applyPreferences();
      renderSettings();
      if (route === "reader" && current) {
        if (!onlyKeysChanged && current.type === "pdf") {
          if (
            previousPrefs.pdfMode !== prefs.pdfMode ||
            previousPrefs.pdfZoom !== prefs.pdfZoom ||
            previousPrefs.pdfZoomMode !== prefs.pdfZoomMode
          )
            await renderCurrent(makePosition());
        } else if (!onlyKeysChanged) {
          if (current.type === "epub") await styleEpub();
          configureTextLayout();
          restorePosition(() => restoreAnchor(anchor));
          updateProgress();
        }
        reportNative();
      }
    }
    if (route === "library" && (preferencesChanged || positionsChanged))
      renderLibrary();
    if (marksChanged) renderBookmarks();
    if (
      follow &&
      current?.id === followingBook &&
      route === "reader" &&
      remote.updatedAt > (location?.updatedAt || 0)
    ) {
      location = initialLocation(current);
      if (location.index !== Number($("page-label").dataset.chapter))
        renderCurrent(location);
      else {
        retainedAnchor = location.anchor || null;
        restorePosition(() => {
          if (current.type === "pdf") scrollPdfTo(location);
          else revealPosition(location);
        });
        lastAnchor = retainedAnchor || captureAnchor();
        updateProgress();
      }
    }
    readingStateTag = tag;
  } catch {}
}

try {
  const [collection, formats, rawState] = await Promise.all([
    api("/api/library"),
    api("/api/formats"),
    api("/api/state"),
  ]);
  books = collection.books;
  folders = collection.folders || [];
  jobs = collection.jobs;
  formatInfo = formats.formats;
  $("file-input").accept = formatInfo.map((info) => info.extension).join(",");
  $("formats-note").textContent =
    "可导入：" +
    formatInfo
      .map((info) => info.extension.slice(1).toUpperCase())
      .join(" · ") +
    "";
  const state = rawState;
  globalPrefs = validatePreferences(state.prefs || {});
  bookPrefs = state.bookPrefs || {};
  prefs = globalPrefs;
  positions = state.positions || {};
  bookmarks = (state.bookmarks || []).filter(
    (mark) => mark.position && books.some((book) => book.id === mark.book),
  );
  stateRevision = state.revision || 0;
  current = books.find((book) => book.id === state.lastBook) || books[0];
  location = current ? initialLocation(current) : null;
  applyPreferences();
  renderSettings();
  renderJobs();
  $("startup").hidden = true;
  if (reference) {
    route = "reader";
    document.body.dataset.view = "reader";
    $("workspace").hidden = true;
    $("reader").hidden = false;
  } else await showRoute();
  if (reference) window.parent.postMessage({type:"page-between-reference-ready"}, window.location.origin);
  else window.webkit?.messageHandlers?.appNative?.postMessage({ action: "ready" });
  setInterval(updateTimer, 1000);
  setInterval(poll, 1800);
  window.addEventListener("focus", () => poll(true));
  window.addEventListener("blur", () => savePosition(true).catch(() => {}));
} catch (error) {
  $("startup").textContent = window.webkit?.messageHandlers?.appNative
    ? "无法打开书库，请重新打开页间。 " + error.message
    : "新版需要本地阅读服务。请双击 start.command 启动，再刷新页面。 " +
      error.message;
  console.error(error);
}
