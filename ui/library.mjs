import { escapeHTML, icon } from "./shared.mjs";

export function filterBooks(books, filter, query = "") {
  const term = query.trim().toLocaleLowerCase();
  return books.filter(
    (book) =>
      (filter === "all" ||
        (filter === "pinned" ? book.onShelf : book.shelf === filter)) &&
      `${book.title} ${book.author} ${book.format}`
        .toLocaleLowerCase()
        .includes(term),
  );
}

export function resumableBook(books, positions, preferred) {
  const readable = books.filter((book) => {
    const index = positions[book.id]?.index;
    return Number.isInteger(index) && index >= 1;
  });
  return readable.find((book) => book.id === preferred) || readable.sort(
    (left, right) => (positions[right.id].updatedAt || 0) - (positions[left.id].updatedAt || 0),
  )[0];
}

export function cover(book, small = false) {
  const study = book.shelf === "学习";
  const palette = Array.from(book.title || "间").reduce((value, character) => (value * 31 + character.codePointAt(0)) >>> 0, 0) % 4;
  let content;
  if (book.cover) content = `<img src="${escapeHTML(book.cover)}" alt="" loading="lazy">`;
  else if (small) content = study ? "" : icon("pages");
  else content = `<span class="cover-title ${book.title.length > 36 ? "long-title" : ""}">${escapeHTML(book.title)}</span><span class="cover-author">${escapeHTML(book.author)}</span>`;
  return `<div data-palette="${palette}" class="book-cover${study ? " cover-study" : ""}${small ? " small-cover" : ""}" aria-hidden="true">${content}</div>`;
}

// Trim a white mat only when it surrounds a substantial, near-solid rectangle.
export function coverBounds(pixels, size) {
  let left = size, top = size, right = 0, bottom = 0, painted = 0;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4;
      if (pixels[i + 3] < 245 || Math.min(pixels[i], pixels[i + 1], pixels[i + 2]) >= 245) continue;
      left = Math.min(left, x);
      top = Math.min(top, y);
      right = Math.max(right, x + 1);
      bottom = Math.max(bottom, y + 1);
      painted++;
    }
  }
  const width = right - left, height = bottom - top;
  if (Math.min(left, top, size - right, size - bottom) < size * 0.04 ||
      Math.min(width, height) < size * 0.55 || painted < width * height * 0.85) return null;
  // Inset enough to cover the white corners of slightly angled book photos.
  const inset = Math.round(size * 0.04);
  return { x: (left + inset) / size, y: (top + inset) / size, width: (width - 2 * inset) / size, height: (height - 2 * inset) / size };
}

function cropCover(image, doc) {
  const size = 96;
  const canvas = doc.createElement("canvas");
  canvas.width = canvas.height = size;
  const context = canvas.getContext("2d");
  if (!context) return;
  context.drawImage(image, 0, 0, size, size);
  let bounds;
  try { bounds = coverBounds(context.getImageData(0, 0, size, size).data, size); }
  catch { return; }
  if (!bounds) return;
  const ratio = (3 / 4) * image.naturalHeight / image.naturalWidth;
  const width = Math.min(bounds.width, bounds.height * ratio);
  const height = Math.min(bounds.height, bounds.width / ratio);
  const x = bounds.x + (bounds.width - width) / 2;
  const y = bounds.y + (bounds.height - height) / 2;
  Object.assign(image.style, {
    width: `${100 / width}%`,
    height: `${100 / height}%`,
    left: `${-100 * x / width}%`,
    top: `${-100 * y / height}%`,
  });
}

// Filtering hides keyed cards; changing a star never replaces its focused button or image.
export function reconcileCards(grid, books, visible, cards, create, update) {
  const known = new Set(books.map((book) => book.id));
  for (const [id, card] of cards) {
    if (!known.has(id)) {
      card.remove();
      cards.delete(id);
    }
  }
  for (const book of books) {
    let card = cards.get(book.id);
    if (!card) {
      card = create(book);
      cards.set(book.id, card);
      grid.append(card);
    }
    update(card, book);
    card.hidden = !visible.has(book.id);
  }
}

export function nextVisibleCard(cards, previous) {
  const ordered = [...cards],
    index = ordered.indexOf(previous);
  return (
    ordered.slice(index + 1).find((card) => !card.hidden) ||
    ordered
      .slice(0, Math.max(0, index))
      .reverse()
      .find((card) => !card.hidden)
  );
}

export function createLibraryView(doc) {
  const $ = (id) => doc.getElementById(id);
  const cards = new Map();
  $("library-view").addEventListener("load", ({ target }) => {
    if (target.matches?.(".book-cover img") && target.naturalWidth) cropCover(target, doc);
  }, true);
  let continueSignature;
  function createCard() {
    const card = doc.createElement("article");
    card.className = "library-book";
    card.innerHTML = `<button class="cover-open"></button><button class="book-more icon-button">${icon("more")}</button><div class="book-card-foot"><div class="book-card-copy"><h3></h3><p></p><div class="book-tags"><span class="book-format"></span><span class="book-tag-separator" aria-hidden="true">·</span><span class="book-status"></span><span class="book-read-progress"></span></div><button class="book-process" hidden>文档处理</button><div class="book-source-actions"><button type="button" data-update-novel hidden>更新章节</button><a data-new-chapters hidden>阅读新章</a></div></div><button class="shelf-star">${icon("star")}</button></div>`;
    return card;
  }
  function updateCard(card, book) {
    const open = card.querySelector(".cover-open");
    const signature = JSON.stringify([
      book.cover,
      book.title,
      book.author,
      book.shelf,
      book.format,
    ]);
    if (card.dataset.coverSignature !== signature) {
      open.innerHTML = cover(book);
      card.dataset.coverSignature = signature;
    }
    open.dataset.read = book.id;
    open.setAttribute("aria-label", `阅读 ${book.title}`);
    const options = card.querySelector(".book-more");
    options.dataset.options = book.id;
    options.setAttribute("aria-label", `${book.title}的设置`);
    const update = card.querySelector("[data-update-novel]");
    update.dataset.updateNovel = book.id;
    update.hidden = !book.sourceRef?.startsWith("fanqie:") || book.sourceSerial === false;
    const processing = card.querySelector(".book-process");
    processing.hidden = book.type !== "pdf" || book.localPreparation?.status !== "running";
    processing.dataset.process = book.id;
    processing.setAttribute("aria-label", `处理 PDF 文档 ${book.title}`);
    processing.textContent =
      book.localPreparation?.status === "running"
        ? `划词准备 ${book.localPreparation.completed} / ${book.pages}`
        : "文档处理";
    const title = card.querySelector("h3");
    title.textContent = book.title;
    title.title = book.title;
    card.querySelector("p").textContent = book.author;
    card.querySelector(".book-format").textContent = book.format;
    card.querySelector(".book-status").textContent =
      book.processing === "pending"
        ? book.type === "pdf"
          ? book.processingKind === "mineru"
            ? "解析中"
            : "准备目录…"
          : "处理中…"
        : book.processing === "error"
          ? "待重试"
          : "";
    card.querySelector(".book-tag-separator").hidden = !card.querySelector(".book-status").textContent;
    card.dataset.processing = book.processing || "ready";
    const star = card.querySelector(".shelf-star");
    star.dataset.star = book.id;
    star.setAttribute(
      "aria-label",
      `${book.onShelf ? "移出" : "加入"}常读 ${book.title}`,
    );
    star.setAttribute("aria-pressed", String(!!book.onShelf));
  }
  return {
    render({ books, filter, query, last, progress, detail }) {
      const focusedCard = [...cards.values()].find((card) =>
        card.contains(doc.activeElement),
      );
      const selected = filterBooks(books, filter, query);
      $("library-summary").textContent = query.trim()
        ? `${selected.length} 本`
        : "";
      reconcileCards(
        $("library-grid"),
        books,
        new Set(selected.map((b) => b.id)),
        cards,
        createCard,
        (card, book) => { updateCard(card, book); const fraction = progress(book); card.querySelector(".book-read-progress").textContent = fraction > 0 ? `${Math.round(fraction * 100)}%` : ""; },
      );
      $("library-empty").hidden = selected.length > 0;
      $("empty-title").textContent = !books.length
        ? "暂无书籍"
        : filter === "pinned" && !query
          ? "暂无常读书籍"
          : "未找到书籍";
      $("empty-action").textContent = books.length
        ? "查看全部书籍"
        : "导入书籍";
      $("empty-action").dataset.emptyAction = books.length ? "clear" : "import";
      if (focusedCard?.hidden)
        (
          nextVisibleCard(cards.values(), focusedCard)?.querySelector(
            ".shelf-star",
          ) ||
          (!selected.length
            ? $("empty-action")
            : doc.querySelector(`[data-filter="${filter}"]`))
        )?.focus({ preventScroll: true });
      $("continue-reading").hidden = !!query.trim() || !selected.some(book => book.id === last?.id);
      if (last) {
        const fraction = progress(last),
          description = detail(last);
        const signature = JSON.stringify([
          last.id,
          last.cover,
          last.title,
          last.author,
          last.shelf,
          last.layout,
          description,
          fraction,
        ]);
        if (signature !== continueSignature) {
          const canPalm =
            last.type !== "pdf" &&
            !["comic", "pre-paginated"].includes(last.layout);
          const percent = Math.round(fraction * 100);
          $("continue-reading").innerHTML = `<article class="continue-card">
            ${cover(last, true)}
            <div class="continue-copy">
              <h2>${escapeHTML(last.title)}</h2>
              <p>${escapeHTML(description)}<span aria-hidden="true"> · ${percent}%</span></p>
              <progress class="continue-progress" aria-label="阅读进度" max="100" value="${percent}"></progress>
            </div>
            <div class="continue-actions">
              <button class="primary-button" data-read="${escapeHTML(last.id)}">继续阅读 ${icon("forward")}</button>
              ${canPalm ? `<button class="secondary-button palm-action" data-palm="${escapeHTML(last.id)}">${icon("palm")}掌上阅读</button>` : ""}
            </div>
          </article>`;
          continueSignature = signature;
        }
      }
      doc
        .querySelectorAll("[data-filter]")
        .forEach((button) =>
          button.setAttribute(
            "aria-pressed",
            String(button.dataset.filter === filter),
          ),
        );
    },
  };
}
