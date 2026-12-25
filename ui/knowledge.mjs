import { escapeHTML } from "./shared.mjs";

export function referenceMatches(text) {
  const pattern =
    /(?<![A-Za-z])(?:Theorem|Lemma|Proposition|Corollary|Definition|Example|Exercise|Equation|定理|引理|命题|推论|定义|例题|习题|公式|方程)\s*(?:[（(]\s*)?[A-Za-z]?\d+(?:[.\-]\d+)*[a-z]?(?!\d|[.\-]\d)[)）]?/gi;
  return [...text.matchAll(pattern)];
}

export function decorateReferences(root) {
  const doc = root.ownerDocument,
    walker = doc.createTreeWalker(root, 4),
    nodes = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode())
    if (!node.parentElement.closest("a,button,math,script,style,nav,code,pre"))
      nodes.push(node);
  for (const node of nodes) {
    const matches = referenceMatches(node.textContent);
    if (!matches.length) continue;
    const fragment = doc.createDocumentFragment();
    let start = 0;
    for (const match of matches) {
      fragment.append(
        doc.createTextNode(node.textContent.slice(start, match.index)),
      );
      const link = doc.createElement("a");
      link.className = "reader-reference";
      link.href = "#book-reference";
      link.dataset.bookReference = match[0];
      link.textContent = match[0];
      link.title = "查找并预览本书来源";
      fragment.append(link);
      start = match.index + match[0].length;
    }
    fragment.append(doc.createTextNode(node.textContent.slice(start)));
    node.replaceWith(fragment);
  }
}

export function createBookSearch({ post, getContext, openSource }) {
  const $ = (id) => document.getElementById(id);
  const dialog = $("knowledge-dialog"),
    input = $("knowledge-query"),
    scope = $("knowledge-previous"),
    status = $("knowledge-status"),
    results = $("knowledge-results"),
    recap = $("knowledge-recap"),
    recapButton = $("knowledge-recap-button");
  let context, active, recapQuestions = [];

  function current(run) {
    return dialog.open && active === run && context.book === getContext()?.book;
  }
  function updateButton() {
    recapButton.disabled = !input.value.trim() || !!active?.recapPending;
  }

  function renderResults(run, entries, pending = false) {
    const open = new Set(
      [...results.querySelectorAll('[aria-expanded="true"]')].map((button) =>
        run.entries[Number(button.dataset.knowledgePreview)]?.id,
      ),
    );
    run.entries = entries;
    const prefix = `《${context.title}》 · `;
    results.innerHTML = entries.length
      ? entries.map((entry, index) => {
        const expanded = open.has(entry.id);
        const citation = entry.citation || "";
        const location = citation.startsWith(prefix) ? citation.slice(prefix.length) : citation;
        const label = entry.label && !entry.text.startsWith(entry.label) ? entry.label : "";
        const showLocation = location && location !== entry.text.trim() && location !== label;
        return `<article class="knowledge-result">
          <button type="button" data-knowledge-preview="${index}" aria-expanded="${expanded}" title="${escapeHTML(citation)}">
            ${label ? `<strong>${escapeHTML(label)}</strong>` : ""}
            <span>${escapeHTML(entry.text)}</span>
            ${showLocation ? `<small>${escapeHTML(location)}</small>` : ""}
          </button>
          <div class="knowledge-preview"${expanded ? "" : " hidden"}><button type="button" class="secondary-button" data-knowledge-jump="${index}">前往原文</button></div>
        </article>`;
      }).join("")
      : run.query && !pending ? '<div class="empty-state">未找到相关内容</div>' : "";
  }

  async function semantic(run) {
    if (run.query.length < 2 || referenceMatches(run.query).some(match => match[0] === run.query)
      || (run.query.length <= 12 && !/[?？]/.test(run.query) &&
        run.entries.some(entry => entry.text.normalize("NFKC").toLowerCase().includes(run.query.normalize("NFKC").toLowerCase()))))
      return;
    try {
      let result;
      do {
        result = await post("/api/index/related", run.request, { signal: run.abort.signal });
        if (!current(run) || !result.available) return;
        status.textContent = [run.coverage, result.pending ? "正在补充相近段落…" : result.limited ? "部分内容支持语义查找" : ""].filter(Boolean).join(" · ");
        if (!result.pending || !run.entries.length)
          renderResults(run, result.results, result.pending);
        if (result.pending) await new Promise(resolve => setTimeout(resolve, 300));
      } while (result.pending && current(run));
    } catch {
      if (current(run)) status.textContent = run.coverage;
    }
  }

  async function load(run) {
    try {
      const data = await post("/api/index/search", run.request, { signal: run.abort.signal });
      if (!current(run)) return;
      const { covered, total, unit, partial } = data.status;
      run.coverage = partial ? `仅覆盖 ${covered} / ${total} ${unit}` : "";
      status.textContent = run.coverage;
      renderResults(run, data.results);
      void semantic(run);
    } catch (error) {
      if (current(run)) status.textContent = error.message;
    } finally {
      if (current(run)) results.removeAttribute("aria-busy");
    }
  }

  function start() {
    active?.abort.abort();
    recapQuestions = [];
    const query = input.value.trim(), previousOnly = scope.checked;
    const run = {
      query, previousOnly, entries: [], citations: [], coverage: "",
      abort: new AbortController(),
      request: { book: context.book, query, position: context.position, previousOnly },
    };
    active = run;
    recap.hidden = true;
    recap.replaceChildren();
    recap.removeAttribute("aria-busy");
    results.replaceChildren();
    results.setAttribute("aria-busy", "true");
    status.textContent = "搜索中…";
    updateButton();
    void load(run);
    return run;
  }

  async function generate() {
    if (!input.value.trim() || active?.recapPending) return;
    const prior = recapQuestions;
    const run = active?.query === input.value.trim() && active.previousOnly === scope.checked
      ? active : start();
    run.recapPending = true;
    updateButton();
    recap.hidden = false;
    recap.setAttribute("aria-busy", "true");
    recap.textContent = "正在回顾…";
    try {
      const response = await post("/api/index/recap", {
        ...run.request,
        previousQuery: prior.filter(question => question !== run.query).join("\n").slice(-6000),
      }, { signal: run.abort.signal });
      if (!current(run)) return;
      run.citations = response.sources;
      recap.replaceChildren();
      if (response.items.length) {
        const list = document.createElement(response.timeline ? "ol" : "div");
        list.className = "knowledge-recap-list";
        for (const item of response.items) {
          const row = document.createElement(response.timeline ? "li" : "article");
          const body = document.createElement("div");
          body.className = "ai-answer";
          body.innerHTML = item.html;
          row.append(body);
          for (const number of item.sources) {
            const citation = document.createElement("button");
            citation.type = "button";
            citation.className = "ai-reference";
            citation.dataset.knowledgeCitation = String(number - 1);
            citation.textContent = `[${number}] ${run.citations[number - 1].citation}`;
            row.append(citation);
          }
          list.append(row);
        }
        recap.append(list);
        recapQuestions = [...prior.filter(question => question !== run.query), run.query].slice(-4);
      } else {
        recap.textContent = "暂未找到足够原文依据。";
      }
      for (const line of response.missing) {
        const note = document.createElement("p");
        note.className = "setting-note";
        note.textContent = line;
        recap.append(note);
      }
    } catch (error) {
      if (current(run)) recap.textContent = error.message;
    } finally {
      run.recapPending = false;
      if (current(run)) {
        recap.removeAttribute("aria-busy");
        updateButton();
      }
    }
  }

  function open(query = "", position) {
    context = getContext();
    if (!context) return;
    if (position) context = { ...context, position };
    scope.checked = context.shelf === "小说";
    if (!dialog.open) dialog.showModal();
    input.value = query;
    input.focus();
    start();
  }

  function jump(source) {
    const book = context.book;
    dialog.close();
    openSource(book, source.position);
  }

  $("knowledge-form").onsubmit = (event) => {
    event.preventDefault();
    start();
  };
  input.oninput = updateButton;
  scope.onchange = start;
  recapButton.onclick = generate;
  $("knowledge-close").onclick = () => dialog.close();
  dialog.onclose = () => {
    active?.abort.abort();
    active = null;
    recapQuestions = [];
  };
  results.onclick = (event) => {
    if (!active || !current(active)) return;
    const preview = event.target.closest("[data-knowledge-preview]");
    const link = event.target.closest("[data-knowledge-jump]");
    if (preview) {
      const body = preview.nextElementSibling;
      body.hidden = !body.hidden;
      preview.setAttribute("aria-expanded", String(!body.hidden));
    }
    if (link) {
      const source = active.entries[Number(link.dataset.knowledgeJump)];
      if (source) jump(source);
    }
  };
  recap.onclick = (event) => {
    if (!active || !current(active)) return;
    const citation = event.target.closest("[data-knowledge-citation]");
    if (!citation) return;
    const source = active.citations[Number(citation.dataset.knowledgeCitation)];
    if (source) jump(source);
  };
  return { open };
}
