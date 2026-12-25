export const escapeHTML = (value) =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
const paths = {
  discussion: "M9 19H8L4 22v-6a8 8 0 0 1-2-5.5C2 6 6 3 12 3s10 3 10 8-4 8-10 8H9ZM8 11h.1M12 11h.1M16 11h.1",
  sun: "M16 12a4 4 0 1 1-8 0 4 4 0 1 1 8 0ZM12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.4 1.4M17.6 17.6 19 19M5 19l1.4-1.4M17.6 6.4 19 5",
  moon: "M20.7 14A9 9 0 0 1 10 3.3 9 9 0 1 0 20.7 14Z",
  edit: "M16 3l5 5M3 21l5-1L21 7l-5-5L3 15z",
  refresh: "M20 8a8 8 0 1 0 1 7M20 3v5h-5",
  down: "M6 9l6 6 6-6",
  translate:
    "M3 5h12M9 3v2M5 8c1 4 4 7 8 9M13 5c0 6-4 10-9 12M14 21l4-11 4 11M15.5 17h5",
  swap: "M3 7h16l-4-4M21 17H5l4 4",
  check: "M5 12l4 4L19 6",
  warning: "M12 3L2 21h20zM12 9v5M12 18h.1",
  library: "M3 4v16M7 4v16M11 6v14M15 5l5 15M3 8h4M3 17h4M16 9l3-1",
  compass: "M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0ZM16.5 7.5 14 14l-6.5 2.5L10 10Z",
  grid: "M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z",
  list: "M3 5h3M10 5h11M3 12h3M10 12h11M3 19h3M10 19h11",
  arrow: "M4 12h16M14 6l6 6-6 6",
  folder: "M3 6a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z",
  shelf: "M4 4v16h16V4M4 13h16M8 5v8M12 7v6M16 5v8",
  import: "M12 3v12M7 10l5 5 5-5M4 16v5h16v-5",
  plus: "M12 5v14M5 12h14",
  heart: "M12 21 3.5 12.2C-1.5 6.4 6 0 12 6.3 18 0 25.5 6.4 20.5 12.2Z",
  dismiss: "M3 12a9 9 0 1 0 18 0 9 9 0 1 0-18 0M8 12h8",
  minus: "M5 12h14",
  search: "M21 21l-5-5M10 17a7 7 0 1 0 0-14 7 7 0 0 0 0 14",
  settings: "M4 7h16M4 17h16M8 4v6M16 14v6",
  back: "M15 5l-7 7 7 7",
  forward: "M9 5l7 7-7 7",
  toc: "M8 5h12M8 12h12M8 19h12M3 5h.1M3 12h.1M3 19h.1",
  bookmark: "M6 3h12v18l-6-4-6 4z",
  history: "M3 4v5h5M3.5 9a9 9 0 1 1 1 9M12 7v5l3 2",
  palm: "M7 2h10v20H7zM10 18h4",
  focus: "M8 3H3v5M16 3h5v5M3 16v5h5M21 16v5h-5",
  more: "M5 12h.1M12 12h.1M19 12h.1",
  close: "M6 6l12 12M18 6L6 18",
  trash: "M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5m4-5v5",
  copy: "M8 8h12v13H8zM16 8V3H3v13h5",
  image: "M3 4h18v16H3zM3 16l5-5 4 4 3-3 6 5M17 8h.1",
  ask: "M4 4h16v12H9l-5 4zM8 8h8M8 12h5",
  timer: "M9 2h6M12 8v5l3 2M12 22a8 8 0 1 0 0-16 8 8 0 0 0 0 16",
  star: "M12 3l2.8 5.8 6.4.9-4.6 4.5 1.1 6.4L12 17.6l-5.7 3 1.1-6.4L2.8 9.7l6.4-.9z",
  pages: "M3 4h7l2 2 2-2h7v16h-7l-2 2-2-2H3zM12 6v16",
  scroll: "M7 3h10v18H7zM10 7h4M10 11h4M10 15h4",
  pin: "M8 3h8l-1 7 4 4H5l4-4zM12 14v8",
};
export const icon = (name) =>
  `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="${paths[name] || paths.library}"></path></svg>`;

const dropdowns = new WeakMap();
let dropdownId = 0;

export function refreshDropdown(select) {
  dropdowns.get(select)?.();
}

export function focusDropdown(select) {
  (select?.nextElementSibling?.matches(".dropdown-trigger") ? select.nextElementSibling : select)?.focus();
}

function enhanceDropdown(select) {
  if (dropdowns.has(select) || select.multiple || select.size > 1) return;
  const doc = select.ownerDocument;
  const label = select.labels?.[0];
  const labelCopy = label?.cloneNode(true);
  labelCopy?.querySelector("select")?.remove();
  const name = select.getAttribute("aria-label") || labelCopy?.textContent.trim() || "选择";
  const shell = doc.createElement("span");
  shell.className = "dropdown";
  const focused = doc.activeElement === select;
  select.before(shell);
  shell.append(select);
  if (typeof shell.showPopover !== "function") {
    shell.insertAdjacentHTML("beforeend", icon("down"));
    dropdowns.set(select, () => {});
    return;
  }
  const id = `dropdown-${++dropdownId}`;
  shell.insertAdjacentHTML("beforeend",
    `<button id="${id}-trigger" type="button" class="dropdown-trigger" tabindex="0" popovertarget="${id}" aria-expanded="false"><span></span>${icon("down")}</button><span id="${id}" class="dropdown-panel" popover role="group" aria-label="${escapeHTML(name)}"></span>`,
  );
  const trigger = select.nextElementSibling;
  const panel = trigger.nextElementSibling;
  select.hidden = true;
  if (label) label.htmlFor = trigger.id;
  const isOpen = () => panel.matches(":popover-open");
  const refresh = () => {
    const value = select.selectedOptions[0]?.label || "选择";
    trigger.firstElementChild.textContent = value;
    trigger.setAttribute("aria-label", `${name}：${value}`);
    trigger.toggleAttribute("data-filter-active", select.selectedIndex > 0);
    trigger.disabled = select.disabled || !select.options.length;
    trigger.title = select.title;
    if (isOpen()) panel.hidePopover();
  };
  const position = () => {
    const box = trigger.getBoundingClientRect();
    const { clientWidth, clientHeight } = doc.documentElement;
    const width = Math.min(Math.max(box.width, 160), clientWidth - 24);
    const above = box.top - 12;
    const below = clientHeight - box.bottom - 12;
    const up = below < Math.min(220, above);
    Object.assign(panel.style, {
      width: `${width}px`, left: `${Math.max(12, Math.min(box.left, clientWidth - width - 12))}px`,
      maxHeight: `${Math.max(0, Math.min(300, up ? above : below))}px`,
      top: up ? "auto" : `${box.bottom + 6}px`, bottom: up ? `${clientHeight - box.top + 6}px` : "auto",
    });
  };
  panel.addEventListener("beforetoggle", (event) => {
    const opening = event.newState === "open";
    trigger.setAttribute("aria-expanded", String(opening));
    if (!opening) return;
    panel.innerHTML = [...select.options].map((option, index) => option.hidden ? "" :
      `<button type="button" tabindex="-1" data-option="${index}" aria-pressed="${option.selected}" ${option.selected && !option.disabled ? "autofocus" : ""} ${option.disabled ? "disabled" : ""}><span>${escapeHTML(option.label)}</span>${option.selected ? icon("check") : ""}</button>`).join("");
    position();
  });
  panel.addEventListener("toggle", (event) => {
    if (event.newState === "open" && !panel.contains(doc.activeElement))
      panel.querySelector("button:not(:disabled)")?.focus();
  });
  panel.addEventListener("click", (event) => {
    const option = event.target.closest("[data-option]");
    if (!option || option.disabled) return;
    panel.hidePopover();
    trigger.focus({ preventScroll: true });
    const index = Number(option.dataset.option);
    if (index === select.selectedIndex) return;
    select.selectedIndex = index;
    select.dispatchEvent(new Event("input", { bubbles: true }));
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  shell.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && isOpen()) {
      event.preventDefault();
      event.stopPropagation();
      panel.hidePopover();
      trigger.focus({ preventScroll: true });
      return;
    }
    const direction = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (!direction && event.key !== "Home" && event.key !== "End") return;
    if (trigger.disabled) return;
    event.preventDefault();
    event.stopPropagation();
    if (!isOpen()) {
      panel.showPopover();
      if (direction) return;
    }
    const options = [...panel.querySelectorAll("button:not(:disabled)")];
    if (!options.length) return;
    const current = options.indexOf(doc.activeElement);
    const index = event.key === "Home" ? 0 : event.key === "End" ? options.length - 1
      : (current + direction + options.length) % options.length;
    options[index].focus();
  });
  panel.addEventListener("focusout", (event) => {
    if (event.relatedTarget !== trigger && !panel.contains(event.relatedTarget) && isOpen()) panel.hidePopover();
  });
  select.addEventListener("change", refresh);
  new MutationObserver(refresh).observe(select, {
    childList: true, subtree: true, characterData: true, attributes: true,
    attributeFilter: ["disabled", "hidden", "label", "selected", "title", "value"],
  });
  dropdowns.set(select, refresh);
  refresh();
  if (focused) trigger.focus({ preventScroll: true });
}

// Dynamic forms continue to own their selects. The browser control retains form values and change events.
export function installDropdowns(root) {
  const visit = (node) => {
    if (node.nodeType !== 1) return;
    if (node.matches("select")) enhanceDropdown(node);
    else node.querySelectorAll("select").forEach(enhanceDropdown);
  };
  visit(root);
  new MutationObserver(records => {
    for (const record of records) for (const node of record.addedNodes) {
      if (root.contains(node)) visit(node);
    }
  }).observe(root, { childList: true, subtree: true });
  const closeOnMove = (event) => {
    const panel = root.querySelector(".dropdown-panel:popover-open");
    if (panel && (event.type !== "scroll" || !panel.contains(event.target))) panel.hidePopover();
  };
  if (typeof root.showPopover === "function") {
    root.ownerDocument.addEventListener("scroll", closeOnMove, true);
    root.ownerDocument.defaultView.addEventListener("resize", closeOnMove);
  }
}
