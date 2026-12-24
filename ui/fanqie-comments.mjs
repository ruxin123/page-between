import { escapeHTML as esc, icon } from "./shared.mjs";

const setting = "fanqie-paragraph-comments";
const normalize = value => (value || "").replace(/\s+/gu, "");
const number = count => count >= 10000 ? `${+(count / 10000).toFixed(1)}万` : String(count);
const date = seconds => seconds ? new Date(seconds * 1000).toLocaleDateString("zh-CN") : "";
const images = row => (row.images || []).filter(src => src.startsWith("data:image/jpeg;base64,")).map(src =>
  `<img loading="lazy" alt="评论配图" src="${esc(src)}">`).join("");

function message(row) {
  const first = Array.from(row.name)[0] || "读";
  return `<article class="discussion-row">
    <span aria-hidden="true" class="discussion-initial">${esc(first)}</span>
    <div><header><strong>${esc(row.name)}</strong>${row.author ? "<b>作者</b>" : ""}<time>${esc(date(row.time))}</time></header>
      <p>${esc(row.text)}</p><div class="discussion-images">${images(row)}</div>
      <div class="discussion-stats">${row.likes ? `${number(row.likes)} 赞` : ""}${row.replyCount ? `<span>${number(row.replyCount)} 回复</span>` : ""}</div>
      ${row.replies?.length ? `<div class="discussion-replies">${row.replies.map(reply =>
        `<p><strong>${esc(reply.name)}</strong>　${esc(reply.text)}</p><div class="discussion-images">${images(reply)}</div>`
      ).join("")}</div>` : ""}
    </div>
  </article>`;
}

export function createFanqieComments({ post }) {
  const toolbar = document.getElementById("chapter-comments");
  const viewport = document.getElementById("reading-viewport");
  const dialog = document.createElement("dialog");
  dialog.className = "modal-shell dialog-drawer discussion";
  dialog.setAttribute("aria-label", "番茄评论");
  dialog.innerHTML = `<header class="dialog-heading">
      <div><h2></h2><small></small></div>
      <button class="icon-button" aria-label="关闭评论" autofocus>${icon("close")}</button>
    </header>
    <div class="dialog-body">
      <blockquote></blockquote><div data-thread></div>
      <p role="status" aria-live="polite"></p>
      <button class="secondary-button" data-next hidden>重试</button>
    </div>
    <footer class="dialog-footer">
      <label><input type="checkbox" role="switch" class="ui-switch">显示段评</label>
      <button class="secondary-button" data-chapter>查看章评</button>
    </footer>`;
  document.body.append(dialog);
  const $ = selector => dialog.querySelector(selector);
  const toggle = $("input"), next = $("[data-next]"), list = $("[data-thread]");
  toggle.checked = localStorage.getItem(setting) !== "off";
  let source, detach, version = 0, refresh;
  let retryTimer;

  $(".icon-button").onclick = () => dialog.close();
  dialog.onclick = event => {
    if (event.target !== dialog) return;
    const bounds = dialog.getBoundingClientRect();
    if (event.clientX < bounds.left || event.clientY < bounds.top) dialog.close();
  };
  dialog.onclose = () => {
    clearTimeout(retryTimer);
    version++;
    list.replaceChildren();
    toolbar.setAttribute("aria-expanded", "false");
  };
  dialog.addEventListener("error", event => {
    if (event.target.matches?.("img")) event.target.replaceWith(document.createTextNode("配图暂不可用"));
  }, true);
  toggle.onchange = () => {
    localStorage.setItem(setting, toggle.checked ? "on" : "off");
    refresh?.();
  };
  toolbar.onclick = $("[data-chapter]").onclick = () => open(null);

  function request(paragraph) {
    return post("/api/book-source/comments", { book:source.book, chapter:source.chapter, paragraph });
  }

  function open(paragraph, quote = "") {
    if (!source) return;
    const current = ++version;
    const label = paragraph === null ? "章评" : "段评";
    $("h2").textContent = label;
    $("small").textContent = source.title;
    $("blockquote").textContent = quote;
    $("blockquote").hidden = !quote;
    $("[data-chapter]").hidden = paragraph === null;
    list.replaceChildren();
    $(".dialog-body").scrollTop = 0;
    if (!dialog.open) dialog.showModal();
    toolbar.setAttribute("aria-expanded", "true");
    clearTimeout(retryTimer);
    const status = $("[role=status]");
    status.textContent = "正在读取评论…";
    async function load() {
      next.hidden = true;
      try {
        const result = await request(paragraph);
        if (version !== current || !dialog.open) return;
        if (!result.rows) {
          status.textContent = result.pending ? "正在下载本章评论…" : "本章评论尚未下载，可在「设置 → 书源与下载」补下。";
          if (result.pending) retryTimer = setTimeout(load, 3000);
          return;
        }
        if (quote && normalize(result.quote) !== normalize(quote))
          throw Error("该段原文有变动，暂时无法匹配评论。");
        const count = result.rows.length;
        $("h2").textContent = count ? label + " · " + count + " 条" : label;
        list.innerHTML = result.rows.map(message).join("");
        status.textContent = !count ? "还没有评论"
          : result.saved > count ? `已保存 ${result.saved} 条，当前显示前 ${count} 条`
          : result.count > count ? `下载时共 ${result.count.toLocaleString("zh-CN")} 条，已保存前 ${count} 条` : "";
      } catch (error) {
        if (version !== current || !dialog.open) return;
        status.textContent = error.message;
        next.hidden = false;
        next.onclick = load;
      }
    }
    load();
  }

  function clear() {
    detach?.();
    detach = refresh = source = null;
    toolbar.hidden = true;
    if (dialog.open) dialog.close();
  }

  function mount(book, chapter, doc) {
    clear();
    const id = chapter.url.match(/\/EPUB\/c(\d{15,24})\.xhtml$/)?.[1];
    if (!id || !/^fanqie:\d{15,24}$/.test(book.sourceRef)) return;
    const current = source = { book:book.id, chapter:id, title:chapter.title };
    toolbar.hidden = false;
    const frame = document.getElementById("epub-frame");
    const flow = doc.getElementById("reader-flow");
    const paragraphs = [...flow.querySelectorAll("p")];
    const layer = doc.createElement("div");
    layer.className = "discussion-marks";
    doc.body.append(layer);
    // Keep badges outside the text flow. Selection, bookmarks and pagination use the original DOM.
    const badges = new Map();
    let timer, poll, visible = new Map(), marks = {}, showCount = true;

    function paint() {
      for (const [i, button] of badges) {
        if (!visible.has(i)) { button.remove(); badges.delete(i); }
      }
      for (const [i, rect] of visible) {
        const info = marks[i];
        if (!info?.count || !info.quote || normalize(info.quote) !== normalize(paragraphs[i].textContent)) continue;
        let button = badges.get(i);
        if (!button) {
          button = doc.createElement("button");
          button.type = "button";
          button.className = "discussion-bubble";
          button.setAttribute("aria-label", `第 ${i + 1} 段，${info.count} 条段评`);
          button.title = `查看段评（下载时共 ${info.count} 条）`;
          button.onclick = () => open(i, paragraphs[i].textContent.trim());
          layer.append(button);
          badges.set(i, button);
        }
        const room = frame.clientWidth - rect.right;
        const compact = room < 48;
        button.dataset.count = !showCount ? "···" : compact && info.count > 99 ? "99+" : number(info.count);
        button.classList.toggle("compact", compact);
        button.style.left = Math.min(rect.right + (compact ? 2 : 7), frame.clientWidth - button.offsetWidth - 1) + "px";
        button.style.top = (rect.top + rect.bottom) / 2 + "px";
      }
    }

    async function loadMarks() {
      clearTimeout(poll);
      if (!toggle.checked || source !== current) return;
      try {
        const result = await request();
        if (source !== current || !toggle.checked) return;
        marks = result.marks;
        showCount = result.showCount;
        paint();
        if (result.pending) poll = setTimeout(loadMarks, 3000);
      } catch { /* The chapter is still readable if local comments are unavailable. */ }
    }

    function scan() {
      if (source !== current) return;
      visible = new Map();
      if (toggle.checked) {
        const bounds = viewport.getBoundingClientRect(), frameBox = frame.getBoundingClientRect();
        const range = doc.createRange();
        for (const [i, p] of paragraphs.entries()) {
          const box = p.getBoundingClientRect();
          if (box.bottom + frameBox.top < bounds.top || box.top + frameBox.top > bounds.bottom ||
              box.right < 0 || box.left > frameBox.width) continue;
          range.selectNodeContents(p);
          const lines = range.getClientRects(), rect = lines[lines.length - 1];
          if (!rect || rect.right < 0 || rect.right > frameBox.width ||
              rect.bottom + frameBox.top < bounds.top || rect.top + frameBox.top > bounds.bottom) continue;
          visible.set(i, rect);
        }
      }
      paint();
    }
    function schedule() {
      if (source !== current) return;
      clearTimeout(timer);
      timer = setTimeout(scan, 100);
    }
    const turns = new MutationObserver(() => {
      visible.clear();
      paint();
      const animations = flow.getAnimations();
      if (animations.length) Promise.allSettled(animations.map(a => a.finished)).then(schedule);
      else schedule();
    });
    turns.observe(doc.body, { attributes:true, attributeFilter:["data-page"] });
    const resize = new ResizeObserver(schedule);
    resize.observe(frame);
    viewport.addEventListener("scroll", schedule, { passive:true });
    refresh = () => { scan(); loadMarks(); };
    detach = () => {
      clearTimeout(timer);
      turns.disconnect();
      resize.disconnect();
      viewport.removeEventListener("scroll", schedule);
      clearTimeout(poll);
      layer.remove();
    };
    schedule();
    loadMarks();
  }

  return { mount, clear };
}
