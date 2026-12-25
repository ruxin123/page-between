const batchSize = 12;
const historyLimit = batchSize * 100;
const weights = { view: 1, like: 6, hide: -6 };

function interests(signals, library) {
  const authors = new Map(), topics = new Map(), phrases = new Map();
  const add = (map, key, weight) => {
    if (key) map.set(key, (map.get(key) || 0) + weight);
  };
  const pairs = text => [...new Set([...String(text || "").matchAll(/(?=([\p{L}\d]{2}))/gu)].map(m => m[1]))];
  function learn(row, weight) {
    add(authors, row.author, weight);
    add(topics, row.category, weight);
    for (const pair of pairs(row.title)) add(phrases, pair, weight);
  }
  for (const book of library) {
    const category = book.category || signals.find(item => item.ref === book.ref)?.category;
    learn({ ...book, category }, 2 + 5 * (book.progress || 0));
  }
  signals.forEach((row, i) => learn(row, weights[row.action] / (1 + i / 24)));
  // Older imports may have only a title and author. Match topic words in those titles too.
  function topic(name) {
    if (!name) return 0;
    return (topics.get(name) || 0) + pairs(name).reduce((n, p) => n + (phrases.get(p) || 0) / 3, 0);
  }
  function score(row) {
    const words = pairs(row.title).reduce((n, pair) => n + (phrases.get(pair) || 0), 0);
    return 2 * (authors.get(row.author) || 0) + Math.min(9, topic(row.category)) + Math.max(-6, Math.min(6, words / 2));
  }
  return { topic, score };
}

export function createFanqieFeed({ request, library, save }) {
  let signals = [], recent = [], loading;
  const seen = new Set(), pool = new Map(), sources = new Map();
  // Continue each topic independently after a restart. The channel index always starts at page one.
  const offsets = {};
  function add(board, group = "1", category = "", name = "") {
    const key = [board, group, category].join("/");
    if (sources.has(key)) return;
    const offset = offsets[key];
    sources.set(key, { key, board, group, category, name,
      offset: Number.isInteger(offset) && offset > 0 && offset <= 990 && offset % 10 === 0 ? offset : 0 });
  }
  add("recommend");
  add("2", "1");
  add("2", "0");
  const initial = [...sources.values()];
  add("peak");
  add("finished");

  async function fetchPage(source) {
    const { board, group, category, offset } = source;
    const data = await request({ board, group, category, offset });
    for (const item of data.categories || []) {
      for (const key of ["1", "2"]) add(key, group, String(item.id), item.name);
    }
    for (const row of data.rows) {
      if (row.ref && !seen.has(row.ref) && !pool.has(row.ref))
        pool.set(row.ref, { ...row, category: row.category || source.name });
    }
    // The chart's "换一批" wraps to offset zero. The feed must stop there.
    source.offset = data.next_offset > offset ? data.next_offset : null;
    if (category) offsets[source.key] = source.offset;
  }

  function pickPages(available, profile, fresh) {
    // Get the topic lists for both channels on the first visit.
    if (initial.every(source => source.offset === 0)) return initial;
    // A liked topic should not monopolize fetching while its last page is still in the pool.
    const waiting = new Map();
    for (const row of pool.values()) {
      if (row.category && !hidden(row.ref)) waiting.set(row.category, (waiting.get(row.category) || 0) + 1);
    }
    const priority = available.map(source => ({
      source, score: Math.min(weights.like, profile.topic(source.name)) - (waiting.get(source.name) || 0)
        + Math.random() - source.offset / 100,
    }));
    priority.sort((a, b) => b.score - a.score);
    const preferred = priority[0].source;
    const explore = available.filter(s => s !== preferred && s.name !== preferred.name && profile.topic(s.name) >= 0);
    if (!explore.length || fresh >= batchSize * 2) return [preferred];
    return [preferred, explore[Math.floor(Math.random() * explore.length)]];
  }

  async function replenish() {
    const books = library(), profile = interests(signals, books);
    const owned = new Set(books.map(book => book.ref));
    const eligible = ref => !owned.has(ref) && !hidden(ref);
    const freshCount = () => [...pool.keys()].filter(eligible).length;
    let fresh = freshCount();
    for (let attempt = 0; attempt < 3; attempt++) {
      const available = [...sources.values()].filter(s => s.offset !== null);
      if (!available.length) break;
      const pages = pickPages(available, profile, fresh);
      const responses = await Promise.allSettled(pages.map(fetchPage));
      const failure = responses.find(r => r.status === "rejected");
      if (failure && ![...pool.keys()].some(eligible)) throw failure.reason;
      fresh = freshCount();
      const personalizeFirstBatch = pages === initial && (signals.length || books.length);
      if (failure || (fresh >= batchSize && !personalizeFirstBatch)) break;
    }
  }

  const signal = ref => signals.find(item => item.ref === ref);
  const hidden = ref => signal(ref)?.action === "hide";
  function record(row, action) {
    const { ref, title, author, category } = row;
    const previous = signal(ref);
    if (action === "view" && previous) return;
    signals = signals.filter(item => item.ref !== ref);
    if (action) signals.unshift({ ref, title, author, category, action });
    signals = signals.slice(0, 100);
    save({ signals, recent, offsets: { ...offsets } });
    if (action === "hide") return () => record(previous || row, previous?.action);
  }
  return {
    restore(state) {
      signals = Array.isArray(state?.signals) ? state.signals.filter(row => weights[row?.action]).slice(0, 100) : [];
      recent = Array.isArray(state?.recent) ? state.recent.slice(0, historyLimit) : [];
      for (const ref of recent) seen.add(ref);
      if (state?.offsets) Object.assign(offsets, state.offsets);
    },
    liked: ref => signal(ref)?.action === "like",
    record,
    async next(isCurrent) {
      if (!loading) loading = replenish().finally(() => { loading = null; });
      await loading;
      if (!isCurrent()) return;
      const books = library(), profile = interests(signals, books);
      for (const book of books) pool.delete(book.ref);
      const candidates = [];
      for (const row of pool.values()) {
        if (hidden(row.ref)) continue;
        const quality = 2 / Math.sqrt(row.rank || 1) + Math.random();
        const score = profile.score(row) + quality;
        candidates.push({ row, score });
      }
      // Re-score only unseen books. Never reorder the rows under the reader's pointer.
      const rows = [];
      while (candidates.length && rows.length < batchSize) {
        candidates.sort((a, b) => b.score - a.score);
        const { row } = candidates.shift();
        rows.push(row);
        pool.delete(row.ref);
        seen.add(row.ref);
        for (const other of candidates) {
          if (row.author && other.row.author === row.author) other.score -= 18;
          if (row.category && other.row.category === row.category) other.score -= 2.5;
        }
      }
      if (rows.length) {
        recent = [...rows.map(row => row.ref), ...recent].slice(0, historyLimit);
        save({ signals, recent, offsets: { ...offsets } });
      }
      return { rows, more: !!candidates.length || [...sources.values()].some(s => s.offset !== null) };
    },
  };
}
