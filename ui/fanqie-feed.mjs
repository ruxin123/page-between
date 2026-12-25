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

const day = 86400000;
const qualified = row => Number(row.rating) > 8 && Number(row.rating) <= 10;

export function createFanqieFeed({ request, library, save, now = Date.now }) {
  let signals = [], pool = [], loading, refreshAt = 0;
  const history = { feed: [], premium: [] };
  const seen = { feed: new Set(), premium: new Set() };
  const signal = ref => signals.find(item => item.ref === ref);
  const persist = () => save({ signals, recent: history.feed, premiumRecent: history.premium });

  function record(row, action) {
    const { ref, title, author, category } = row;
    const previous = signal(ref);
    if (action === "view" && previous) return;
    signals = signals.filter(item => item.ref !== ref);
    if (action) signals.unshift({ ref, title, author, category, action });
    signals = signals.slice(0, 100);
    persist();
    if (action === "hide") return () => record(previous || row, previous?.action);
  }

  function available(mode, books) {
    const excluded = new Set(books.map(book => book.ref));
    for (const item of signals) if (item.action === "hide") excluded.add(item.ref);
    const time = now();
    return pool.filter(row => !seen[mode].has(row.ref) && !excluded.has(row.ref)
      && row.expiresAt > time && (mode !== "premium" || qualified(row)));
  }

  function fetchPool(mode, more) {
    if (loading) return loading;
    const books = library(), profile = interests(signals, books);
    const topics = [...new Set([...signals, ...books].map(row => row.category))]
      .filter(name => name && profile.topic(name) > 0)
      .sort((a, b) => profile.topic(b) - profile.topic(a)).slice(0, 5);
    loading = request({ topics, more, premium: mode === "premium" }).then(data => {
      // Both feeds use the entire current snapshot, including qualified titles
      // already shown in the general feed. An expired record cannot be renewed here.
      pool = [...new Map(data.rows.map(row => [row.ref, row])).values()];
      refreshAt = data.refreshAt;
    }).finally(() => { loading = null; });
    return loading;
  }

  return {
    restore(state) {
      signals = Array.isArray(state?.signals) ? state.signals.filter(row => weights[row?.action]).slice(0, 100) : [];
      for (const mode of ["feed", "premium"]) {
        const refs = mode === "premium" ? state?.premiumRecent : state?.recent;
        history[mode] = Array.isArray(refs) ? refs.slice(0, historyLimit) : [];
        seen[mode] = new Set(history[mode]);
      }
    },
    liked: ref => signal(ref)?.action === "like",
    due: () => now() >= refreshAt,
    record,
    async next(isCurrent, mode = "feed") {
      const stale = now() >= refreshAt;
      if (stale) await fetchPool(mode, false);
      if (!isCurrent()) return;
      let eligible = available(mode, library());
      // Show the first eligible results promptly. Continue fetching when the
      // scroll reaches them, without ever filling a short list with low scores.
      if (!eligible.length && (!stale || pool.length)) {
        await fetchPool(mode, true);
        if (!isCurrent()) return;
        eligible = available(mode, library());
      }
      const profile = interests(signals, library());
      const time = now();
      const candidates = eligible.map(row => {
        const freshness = 2 / (1 + Math.max(0, time - row.enteredAt) / day);
        return { row, score: profile.score(row) + freshness + Math.random() };
      });
      const rows = [];
      while (candidates.length && rows.length < batchSize) {
        candidates.sort((a, b) => b.score - a.score);
        const { row } = candidates.shift();
        rows.push(row);
        seen[mode].add(row.ref);
        for (const other of candidates) {
          if (row.author && other.row.author === row.author) other.score -= 18;
          if (row.category && other.row.category === row.category) other.score -= 2.5;
        }
      }
      if (rows.length) {
        history[mode] = [...rows.map(row => row.ref), ...history[mode]].slice(0, historyLimit);
        persist();
      }
      return { rows };
    },
  };
}
