import { escapeHTML as esc, icon } from "./shared.mjs";

const setting = "fanqie-paragraph-comments";
const normalize = value => (value || "").replace(/\s+/gu, "");
const number = count => count >= 10000 ? `${+(count / 10000).toFixed(1)}万` : String(count);
const date = seconds => seconds ? new Date(seconds * 1000).toLocaleDateString("zh-CN") : "";
const images = row => (row.images || []).map(src =>
  `<img loading="lazy" alt="评论配图" src="/api/book-source/cover?url=${esc(encodeURIComponent(src))}">`).join("");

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
      <button class="secondary-button" data-next hidden>更多评论</button>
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
  const summaries = new Map();

  $(".icon-button").onclick = () => dialog.close();
  dialog.onclick = event => {
    if (event.target !== dialog) return;
    const bounds = dialog.getBoundingClientRect();
    if (event.clientX < bounds.left || event.clientY < bounds.top) dialog.close();
  };
  dialog.onclose = () => {
    version++;
    list.replaceChildren();
    toolbar.setAttribute("aria-expanded", "false");
    refresh?.();
  };
  dialog.addEventListener("error", event => {
    if (event.target.matches?.("img")) event.target.replaceWith(document.createTextNode("配图暂不可用"));
  }, true);
  toggle.onchange = () => {
    localStorage.setItem(setting, toggle.checked ? "on" : "off");
    refresh?.();
  };
  toolbar.onclick = $("[data-chapter]").onclick = () => open(null);

  function request(paragraph, offset, summary) {
    return post("/api/book-source/query", {
      operation: "comments", provider: "fanqie", ref: source.ref, chapter: source.chapter,
      paragraph, offset, summary,
    });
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
    const seen = new Set();
    async function load(offset) {
      next.hidden = true;
      const status = $("[role=status]");
      status.textContent = "正在加载评论…";
      try {
        const result = await request(paragraph, offset, false);
        if (version !== current || !dialog.open) return;
        if (quote && normalize(result.quote) !== normalize(quote))
          throw Error("该段原文有变动，暂时无法匹配评论。");
        $("h2").textContent = label + " · " + result.count.toLocaleString("zh-CN");
        for (const row of result.rows) {
          if (seen.has(row.id)) continue;
          seen.add(row.id);
          list.insertAdjacentHTML("beforeend", message(row));
        }
        status.textContent = seen.size ? "" : result.count ? "暂时没有可显示的评论" : "还没有评论";
        next.textContent = "更多评论";
        next.hidden = !result.next;
        next.onclick = () => load(result.next);
      } catch (error) {
        if (version !== current || !dialog.open) return;
        status.textContent = error.message;
        next.hidden = false;
        next.textContent = "重试";
        next.onclick = () => load(offset);
      }
    }
    load(0);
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
    const current = source = { ref:book.sourceRef, chapter:id, title:chapter.title };
    toolbar.hidden = false;
    const frame = document.getElementById("epub-frame");
    const flow = doc.getElementById("reader-flow");
    const paragraphs = [...flow.querySelectorAll("p")];
    const layer = doc.createElement("div");
    layer.className = "discussion-marks";
    doc.body.append(layer);
    // Keep badges outside the text flow. Selection, bookmarks and pagination use the original DOM.
    const badges = new Map(), pending = new Set(), failures = new Set();
    const key = i => `${current.ref}/${id}/${i}`;
    let timer, busy = 0, visible = new Map();

    function paint() {
      for (const [i, button] of badges) {
        if (!visible.has(i)) { button.remove(); badges.delete(i); }
      }
      for (const [i, rect] of visible) {
        const info = summaries.get(key(i));
        if (!info?.count || !info.quote || normalize(info.quote) !== normalize(paragraphs[i].textContent)) continue;
        let button = badges.get(i);
        if (!button) {
          button = doc.createElement("button");
          button.type = "button";
          button.className = "discussion-bubble";
          button.setAttribute("aria-label", `第 ${i + 1} 段，${info.count} 条段评`);
          button.title = `查看 ${info.count} 条段评`;
          button.onclick = () => open(i, paragraphs[i].textContent.trim());
          layer.append(button);
          badges.set(i, button);
        }
        const room = frame.clientWidth - rect.right;
        const compact = room < 48;
        button.dataset.count = compact && info.count > 99 ? "99+" : number(info.count);
        button.classList.toggle("compact", compact);
        button.style.left = Math.min(rect.right + (compact ? 2 : 7), frame.clientWidth - button.offsetWidth - 1) + "px";
        button.style.top = (rect.top + rect.bottom) / 2 + "px";
      }
    }

    function pump() {
      if (source !== current || dialog.open || !toggle.checked) return;
      for (const i of visible.keys()) {
        if (busy >= 2) return;
        if (pending.has(i) || failures.has(i) || summaries.has(key(i))) continue;
        busy++;
        pending.add(i);
        request(i, 0, true).then(result => {
          if (source !== current) return;
          summaries.set(key(i), { ...result, expires: Date.now() + 300000 });
          if (summaries.size > 600) summaries.delete(summaries.keys().next().value);
          paint();
        }).catch(() => failures.add(i)).finally(() => {
          busy--;
          pending.delete(i);
          pump();
        });
      }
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
          if (summaries.get(key(i))?.expires < Date.now()) {
            summaries.delete(key(i));
            badges.get(i)?.remove();
            badges.delete(i);
          }
          visible.set(i, rect);
        }
      }
      paint();
      pump();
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
    refresh = () => { failures.clear(); scan(); };
    window.addEventListener("online", refresh);
    detach = () => {
      clearTimeout(timer);
      turns.disconnect();
      resize.disconnect();
      viewport.removeEventListener("scroll", schedule);
      window.removeEventListener("online", refresh);
      layer.remove();
    };
    schedule();
  }

  return { mount, clear };
}
