// Routes share one scroll container. Remember the view that sent the reader to settings.
export function createWorkspace(doc) {
  const $ = id => doc.getElementById(id);
  const main = doc.querySelector(".workspace-main");
  const narrow = matchMedia("(max-width: 760px)");
  const links = [...$("settings-links").querySelectorAll("[data-section]")];
  const picker = $("settings-picker");
  const back = $("settings-back");
  const positions = new Map();
  let previous, origin, frame;

  function menu(open) {
    $("settings-links").hidden = narrow.matches && !open;
    picker.setAttribute("aria-expanded", String(narrow.matches && open));
  }
  narrow.addEventListener("change", () => menu(false));
  picker.onclick = () => {
    menu($("settings-links").hidden);
    if (!$("settings-links").hidden)
      $("settings-links").querySelector("[aria-current]")?.focus();
  };
  $("settings-links").onclick = event => {
    if (narrow.matches && event.target.closest("a")) {
      menu(false);
      picker.focus({ preventScroll:true });
    }
  };
  $("settings-links").onkeydown = event => {
    const index = links.indexOf(doc.activeElement);
    const target = {
      ArrowDown: (index + 1) % links.length, ArrowUp: (index + links.length - 1) % links.length,
      Home: 0, End: links.length - 1,
    }[event.key];
    if (target === undefined) return;
    event.preventDefault();
    links[target].focus();
  };
  doc.addEventListener("pointerdown", event => {
    if (picker.getAttribute("aria-expanded") === "true" && !$("settings-rail").contains(event.target))
      menu(false);
  });
  $("settings-rail").addEventListener("focusout", event => {
    if (event.relatedTarget && !$("settings-rail").contains(event.relatedTarget)) menu(false);
  });
  doc.addEventListener("keydown", event => {
    if (event.defaultPrevented || event.isComposing || doc.querySelector("dialog[open], .dropdown-trigger[aria-expanded=true]")) return;
    if (event.key === "Escape" && previous?.name === "settings") {
      if (picker.getAttribute("aria-expanded") === "true") {
        menu(false);
        picker.focus();
      } else if (!event.target.closest("input, textarea, select, [contenteditable]")) {
        back.click();
      } else return;
      event.preventDefault();
      event.stopPropagation();
    }
  }, true);

  function selectSettings(section) {
    const active = links.find(link => link.dataset.section === section) || links[0];
    for (const link of links) {
      if (link === active) link.setAttribute("aria-current", "page");
      else link.removeAttribute("aria-current");
      $("settings-" + link.dataset.section).hidden = link !== active;
    }
    menu(false);
    picker.querySelector("span").textContent = $("settings-title").textContent = active.textContent;
    $("settings-load-status").hidden = !["translation", "mineru", "ai"].includes(active.dataset.section);
    back.href = origin?.hash || "#/library";
    back.querySelector("span").textContent = origin?.name === "reader" ? "返回阅读"
      : origin?.name === "source" ? "返回找书" : "返回书库";
    return active.dataset.section;
  }

  function scrollChrome() {
    const top = main.scrollTop;
    $("to-top").hidden = top < Math.max(300, main.clientHeight * .65);
    main.classList.toggle("scrolled", top > 2);
    const tools = doc.querySelector(".library-tools");
    const stuck = previous?.name === "library" && top > 1 &&
      tools.getBoundingClientRect().top <= main.getBoundingClientRect().top + 1;
    tools.classList.toggle("stuck", stuck);
    const search = doc.querySelector(".source-search");
    const pinned = previous?.name === "source" && top > 1 && search.offsetHeight > 0 &&
      getComputedStyle(search).position === "sticky" &&
      search.querySelector(".source-combo").getBoundingClientRect().top <= main.getBoundingClientRect().top + 11;
    search.classList.toggle("pinned", pinned);
  }
  function requestChrome() {
    if (!frame) frame = requestAnimationFrame(() => { frame = 0; scrollChrome(); });
  }
  main.addEventListener("scroll", requestChrome, { passive:true });
  new ResizeObserver(requestChrome).observe(main);
  $("to-top").onclick = () => {
    main.focus({ preventScroll:true });
    main.scrollTo({top:0, behavior:matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth"});
  };
  function enter(name, section, book) {
    if (previous && ["library","settings"].includes(previous.name)) positions.set(previous.hash, main.scrollTop);
    if (name === "settings" && previous?.name !== "settings") {
      origin = previous && { ...previous, focus:doc.activeElement };
      if (origin?.name === "reader" && book) origin.hash = "#/read/" + book;
    }
    const hash = window.location.hash || "#/library";
    const returning = previous?.name === "settings" && origin?.hash === hash;
    const active = previous = { name, hash };
    $("main-rail").hidden = name === "settings";
    $("settings-rail").hidden = name !== "settings";
    $("source-navigation").hidden = name !== "source";
    if (name === "settings") section = selectSettings(section);
    if (name !== "reader") {
      // Restore as soon as the view is rendered, before the next keystroke can move focus.
      // Source manages its own scroll anchor when the catalog is ready.
      queueMicrotask(() => {
        if (active !== previous) return;
        if (name !== "source") main.scrollTop = positions.get(hash) || 0;
        if (returning && origin.focus?.isConnected) origin.focus.focus({preventScroll:true});
        else if (name === "settings" && !$("settings-rail").contains(doc.activeElement))
          $("settings-title").focus({ preventScroll:true });
        requestChrome();
      });
    }
    return section;
  }
  return { enter };
}
