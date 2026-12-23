import { escapeHTML as esc, icon } from "./shared.mjs";

// Keep each folder’s landscape stable through renames and reordering.
function landscape(id) {
  const coast = Array.from(String(id)).reduce((sum, c) => sum + c.codePointAt(0), 0) % 4;
  return `<svg class="folder-landscape" data-coast="${coast}" viewBox="0 0 24 24" aria-hidden="true">
    <path fill="var(--hill)" d="M1 6Q1 3 4 3H9L12 6H20Q23 6 23 9V18H1Z"/>
    <path fill="var(--mist)" d="M1 7H21Q23 7 23 9V18Q23 21 20 21H4Q1 21 1 18Z"/>
    <circle cx="16.5" cy="11.5" r="2.7" fill="#fff4d6"/>
    <path fill="var(--hill)" d="M1 16L7 11L14 17L19 14L23 17V18Q23 21 20 21H4Q1 21 1 18Z"/>
  </svg>`;
}

export function inFolder(books, folders, selected) {
  if (!selected) return books;
  const members = new Set(folders.find(folder => folder.id === selected)?.books || []);
  return books.filter(book => members.has(book.id));
}

export function createFolders({ post, changed, toast }) {
  const host = document.getElementById("folder-navigation");
  host.innerHTML = '<div class="folder-list"></div><div class="folder-menu" id="folder-menu" role="group" aria-label="文件夹操作" popover></div>';
  const list = host.firstElementChild, menu = host.lastElementChild;
  const nativePopover = typeof menu.showPopover === "function";
  if (!nativePopover) menu.hidden = true;
  const createButton = () => list.querySelector("[data-folder-action=new]");
  const folderButton = id => list.querySelector(`[data-folder="${CSS.escape(id)}"]`);
  let folders = [], selected = "", editing, invoker, markup;

  function showActions() {
    menu.innerHTML = '<button class="ghost-button" data-menu-action="rename" autofocus>重命名</button><button class="danger-button" data-menu-action="remove">删除文件夹</button>';
  }
  function positionMenu() {
    if (!invoker) return;
    const box = invoker.getBoundingClientRect();
    const { width, height } = menu.getBoundingClientRect();
    const { clientWidth, clientHeight } = document.documentElement;
    menu.style.left = `${Math.max(8, Math.min(box.right - width, clientWidth - width - 8))}px`;
    menu.style.top = `${box.bottom + height + 12 <= clientHeight ? box.bottom + 4 : Math.max(8, box.top - height - 4)}px`;
  }
  function clearInvoker() {
    invoker?.setAttribute("aria-expanded", "false");
    invoker = null;
  }
  function closeMenu(restore = false) {
    if (!invoker) return;
    const button = invoker;
    clearInvoker();
    if (nativePopover) menu.hidePopover();
    else menu.hidden = true;
    if (restore) button.focus({ preventScroll: true });
  }
  if (nativePopover) menu.addEventListener("beforetoggle", event => {
    if (event.newState === "closed") clearInvoker();
  });
  document.addEventListener("pointerdown", event => {
    if (!nativePopover && invoker && !menu.contains(event.target) && !invoker.contains(event.target)) closeMenu();
  });
  window.addEventListener("resize", positionMenu);
  host.addEventListener("scroll", positionMenu, true);
  menu.addEventListener("focusout", event => {
    if (event.relatedTarget && event.relatedTarget !== invoker && !menu.contains(event.relatedTarget)) closeMenu();
  });
  menu.addEventListener("keydown", event => {
    if (event.key === "Escape") {
      event.preventDefault();
      closeMenu(true);
    }
  });

  function endEdit(restore = false) {
    if (!editing) return;
    const { form, button, more } = editing;
    editing = null;
    form.remove();
    button.hidden = false;
    if (more) more.hidden = false;
    if (restore) button.focus({ preventScroll: true });
  }
  function edit(folder) {
    if (editing?.pending) return;
    endEdit();
    const button = folder ? folderButton(folder.id) : createButton();
    if (!button) return;
    const more = button.parentElement.querySelector("[data-folder-menu]");
    button.insertAdjacentHTML("afterend", `<form class="folder-edit">
      ${icon("folder")}<input name="name" type="text" maxlength="60" autocomplete="off" aria-label="文件夹名称" aria-describedby="folder-edit-error" placeholder="文件夹名称">
      <p id="folder-edit-error" role="alert"></p>
    </form>`);
    const form = button.nextElementSibling, input = form.elements.name;
    const errorNote = form.querySelector("[role=alert]");
    const draft = { form, button, more, pending: false };
    editing = draft;
    button.hidden = true;
    if (more) more.hidden = true;
    input.value = folder?.name || "";
    input.focus();
    input.select();
    let composing = false;
    input.addEventListener("compositionstart", () => { composing = true; });
    input.addEventListener("compositionend", () => { composing = false; });
    input.onblur = () => {
      if (editing === draft && !draft.pending) endEdit();
    };
    input.oninput = () => {
      errorNote.textContent = "";
      input.removeAttribute("aria-invalid");
    };
    input.onkeydown = event => {
      if (composing || event.isComposing || event.keyCode === 229) return;
      if (event.key === "Escape" && !draft.pending) {
        event.preventDefault();
        endEdit(true);
      }
    };
    form.onsubmit = async event => {
      event.preventDefault();
      if (composing || draft.pending) return;
      const name = input.value.trim();
      if (!name) {
        input.setAttribute("aria-invalid", "true");
        errorNote.textContent = "请填写文件夹名称。";
        return;
      }
      if (name === folder?.name) {
        endEdit(true);
        return;
      }
      draft.pending = input.readOnly = true;
      form.setAttribute("aria-busy", "true");
      try {
        const result = await post("/api/folders", { operation: folder ? "rename" : "create", id: folder?.id, name });
        const restoreFocus = input === document.activeElement;
        const id = folder?.id || result.folders.at(-1).id;
        endEdit();
        if (!folder) selected = id;
        changed(result.folders);
        if (restoreFocus) folderButton(id)?.focus({ preventScroll: true });
      } catch (error) {
        input.setAttribute("aria-invalid", "true");
        errorNote.textContent = error.message;
      } finally {
        draft.pending = input.readOnly = false;
        form.removeAttribute("aria-busy");
      }
    };
  }
  list.onclick = event => {
    const button = event.target.closest("button");
    if (!button) return;
    if (button.dataset.folder !== undefined) {
      selected = button.dataset.folder;
      changed();
      button.focus({ preventScroll: true });
    } else if (button === createButton()) {
      closeMenu();
      edit(null);
    } else if (button.dataset.folderMenu !== undefined) {
      if (button === invoker) {
        closeMenu(true);
        return;
      }
      closeMenu();
      invoker = button;
      button.setAttribute("aria-expanded", "true");
      showActions();
      if (nativePopover) menu.showPopover({ source: button });
      else menu.hidden = false;
      positionMenu();
      menu.querySelector("button").focus({ preventScroll: true });
    }
  };
  list.ondblclick = event => {
    const id = event.target.closest(".folder-row > [data-folder]")?.dataset.folder;
    if (!id) return;
    closeMenu();
    edit(folders.find(folder => folder.id === id));
  };
  menu.onclick = async event => {
    const button = event.target.closest("[data-menu-action]");
    const folder = folders.find(item => item.id === invoker?.dataset.folderMenu);
    if (!button || !folder) return;
    if (button.dataset.menuAction === "rename") {
      closeMenu();
      edit(folder);
    } else if (button.dataset.menuAction === "remove") {
      menu.innerHTML = '<p>删除文件夹？书籍会保留在书库。</p><div class="folder-menu-actions"><button class="ghost-button" data-menu-action="cancel">取消</button><button class="danger-button" data-menu-action="confirm">删除</button></div>';
      positionMenu();
      menu.querySelector("button").focus({ preventScroll: true });
    } else if (button.dataset.menuAction === "cancel") {
      showActions();
      positionMenu();
      menu.querySelector("[data-menu-action=remove]").focus({ preventScroll: true });
    } else {
      button.disabled = true;
      try {
        const result = await post("/api/folders", { operation: "remove", id: folder.id });
        const restoreFocus = invoker?.dataset.folderMenu === folder.id;
        if (restoreFocus) closeMenu();
        if (selected === folder.id) selected = "";
        changed(result.folders);
        if (restoreFocus) folderButton(selected)?.focus({ preventScroll: true });
      } catch (error) {
        toast(error.message, { kind: "error" });
      } finally {
        button.disabled = false;
      }
    }
  };
  return {
    get selected() { return selected; },
    reset() { selected = ""; },
    render(value, books) {
      folders = value;
      if (selected && !folders.some(folder => folder.id === selected)) selected = "";
      if (editing) return;
      const active = new Set(books.map(book => book.id));
      const next = `<button type="button" data-folder="">${icon("shelf")}全部书籍</button>
        ${folders.map(folder => `<div class="folder-row">
          <button type="button" data-folder="${esc(folder.id)}">${landscape(folder.id)}<strong title="${esc(folder.name)}">${esc(folder.name)}</strong><span class="folder-count">${folder.books.filter(id => active.has(id)).length}</span></button>
          <button type="button" class="folder-more icon-button" data-folder-menu="${esc(folder.id)}" aria-label="${esc(folder.name)}的文件夹操作" aria-controls="folder-menu" aria-expanded="false" tabindex="0">${icon("more")}</button>
        </div>`).join("")}
        <div class="folder-new"><button type="button" data-folder-action="new">${icon("plus")}新建文件夹</button></div>`;
      if (next !== markup) {
        closeMenu();
        list.innerHTML = markup = next;
      }
      for (const button of list.querySelectorAll("[data-folder]")) {
        button.setAttribute("aria-pressed", String(button.dataset.folder === selected));
      }
    },
    options(book) { const member = folders.find(folder => folder.books.includes(book.id))?.id || ""; return `<label class="dialog-field">文件夹<select id="book-folder"><option value="">不放入文件夹</option>${folders.map(folder => `<option value="${esc(folder.id)}" ${member === folder.id ? "selected" : ""}>${esc(folder.name)}</option>`).join("")}</select></label>`; },
    async assign(book, id) { const current = folders.find(folder => folder.books.includes(book.id))?.id || ""; if (current !== id) await post("/api/folders", {operation: "assign", book: book.id, id}); },
  };
}
