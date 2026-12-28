// Inputs are local snapshots. Nothing here reads disk, a clock or the network.
import { capacity } from "./fanqie-pool.mjs";

const DAY = 86400000;
const clamp = (x, low, high) => Math.max(low, Math.min(high, x));
const plus = (map, key, amount) => { if (key) map.set(key, (map.get(key) || 0) + amount); };
const words = ("重生 穿越 快穿 穿书 末世 末日 无限流 规则怪谈 克苏鲁 诡异 灵异 破案 推理 刑侦 悬疑 " +
  "修仙 修真 修炼 仙侠 武侠 洪荒 玄幻 凡人流 无敌 系统 模拟器 签到 宗门 御兽 科幻 星际 机甲 " +
  "大明 大唐 三国 大秦 抗战 民国 谍战 架空 历史 基建 种田 美食 经商 荒野 求生 海岛 囤货 " +
  "日常 职场 娱乐圈 青梅竹马 甜宠 豪门 总裁 萌宝 校园 婚后 先婚后爱 团宠 宫斗 宅斗 女强 " +
  "游戏 电竞 网游 篮球 足球 直播 盗墓 西游 诸天 同人 高武 灵气复苏").split(" ");

export function tagsOf(row) {
  const text = (row.title || "") + "\n" + (row.description || "").slice(0, 512);
  const hits = words.filter(w => text.includes(w)).sort((a,b) => b.length-a.length);
  const distinct = hits.filter(w => !hits.some(v => v !== w && v.includes(w)));
  return [...new Set([...(row.tags || []), ...distinct].filter(t => t && t !== row.category))].slice(0, 5);
}

export function randomSource(seed) {
  let x = (seed >>> 0) || 1;
  return () => {
    x ^= x << 13; x ^= x >>> 17; x ^= x << 5;
    return (x >>> 0) / 4294967296;
  };
}

// A decision supersedes the previous one. Explicit feedback survives a later detail view.
// The caller can restore the original immutable array on undo.
export function feedback(signals, book, action, now) {
  const prior = signals.find(s => s.ref === book.ref);
  if (action === "view" && prior) return signals;
  const rest = signals.filter(s => s.ref !== book.ref);
  if (!action) return rest;
  const {ref, title, author, category} = book;
  return [{ref, title, author, category, tags:tagsOf({...book,tags:book.tags || prior?.tags}), action, at:now}, ...rest];
}

export function profile(signals, books, now, rules=[]) {
  const reduced = new Set(rules.filter(r=>r.kind==="category" && r.until>now).map(r=>r.name));
  const blocked = new Set(rules.filter(r=>r.kind==="author").map(r=>r.name));
  const pos = new Map(), neg = new Map(), authors = new Map(), tags = new Map();
  const excluded = new Set(), byId = new Map();
  for (const row of signals) if (!byId.has(row.ref)) byId.set(row.ref, row);
  for (const b of books) {
    excluded.add(b.ref);
    const previous = byId.get(b.ref);
    if (previous?.action === "hide") continue;
    byId.set(b.ref, {...previous, ...b, category:b.category || previous?.category,
      action:"owned", liked:previous?.action === "like", at:b.at || previous?.at});
  }
  let confidence = 0;
  for (const row of byId.values()) {
    const {action, category} = row;
    if (action === "hide" || action === "like") excluded.add(row.ref);
    const age = Math.floor(Math.max(0, now - (row.at ?? now)) / DAY);
    const decay = 2 ** (-age / ({view:7, hide:30, like:60, owned:90}[action]));
    const depth = clamp(Number(row.progress) || 0, 0, 1);
    const strength = {view:.08, hide:-1, like:1,
      owned:Math.max(row.liked ? 1 : 0, .35 + 1.65 * depth)}[action] * decay;
    if (!Number.isFinite(strength)) continue;
    if (strength > 0 && action !== "view") confidence += Math.min(1, strength);
    plus(strength > 0 ? pos : neg, category, Math.abs(strength));
    plus(authors, row.author, strength);
    const terms = tagsOf(row);
    for (const t of terms) plus(tags,t,strength / Math.sqrt(terms.length));
  }
  const topic = c => {
    if (reduced.has(c)) return {weight:.1, deficit:3};
    const p = pos.get(c) || 0, n = neg.get(c) || 0;
    return {weight:clamp((3+p)/(3+1.5*n+.6*n*Math.max(0,n-1)), .10, 2.6), deficit:n-p};
  };
  return {confidence, excluded, topic, authors, tags, blocked};
}

function pick(rows, total, random) {
  let point = random() * total;
  for (const row of rows) if ((point -= row.weight) < 0) return row;
  return rows.at(-1);
}

// Shared across trials of a fixed pool and profile. Each call to draw is an independent page.
export function prepare({rows, signals=[], books=[], seen=[], rules=[], now, premium=false}) {
  const user = profile(signals, books, now, rules);
  const skip = new Set([...seen, ...user.excluded]);
  const pool = [];
  for (const r of rows) {
    if (!r.ref || user.blocked.has(r.author) || skip.has(r.ref) || !(r.expiresAt > now)) continue;
    if (premium && !(Number(r.rating)>8 && Number(r.rating)<=10)) continue;
    skip.add(r.ref);
    const terms = tagsOf(r);
    const match = terms.reduce((v,t) => v + (user.tags.get(t)||0),0) / Math.sqrt(terms.length || 1);
    const author = user.authors.get(r.author) || 0;
    const interest = clamp(author * 1.1,-1.6,1.6) + clamp(match*.85,-1.3,1.3);
    const fresh = signals.length + books.length === 0 ? 0 : .25*clamp(1-(now-(r.enteredAt ?? now))/(2*DAY),0,1);
    const bridge = terms.some(t => (user.tags.get(t)||0)>.4) && terms.some(t => !user.tags.has(t));
    pool.push({r, category:r.category||"", topic:user.topic(r.category), interest, bridge, fresh});
  }
  const slots = user.confidence < 1 ? "xxxxxxxxxxxx"
    : user.confidence < 5 ? "mxxmbxmxmbxm" : "mmxbmmmxbmmm";
  function draw({used = new Set(), recent = [], random=Math.random, reasons}) {
    const groups = new Map(), last = new Map();
    for (const r of recent.slice(-24)) plus(last,r.category,1);
    for (const item of pool) {
      if (used.has(item.r.ref)) continue;
      if (!groups.has(item.category)) groups.set(item.category, []);
      groups.get(item.category).push(item);
    }
    const chosen = [], authors = new Set(), counts = new Map(), ids = new Set();
    let low = 0, veryLow = 0;
    for (const slot of slots) {
      let options = [], total = 0;
      for (const mode of slot === "b" ? ["b","x"] : [slot]) {
        for (const [cat, items] of groups) {
          const count = counts.get(cat)||0;
          const {weight,deficit} = items[0].topic;
          if (count >= (cat ? 2 : 1) || (deficit >= .75 && low >= 5) ||
              (deficit >= 2.5 && veryLow >= 2)) continue;
          const choices = [];
          let sum = 0, best = 0;
          for (const item of items) {
            const {r,interest,bridge,fresh} = item;
            if (ids.has(r.ref) || (r.author && authors.has(r.author)) || (mode==="b" && !bridge)) continue;
            const w = Math.exp((mode==="x" ? Math.min(0,interest) : interest) + fresh);
            choices.push({r,weight:w});
            sum += w;
            best = Math.max(best, interest);
          }
          if (!choices.length) continue;
          const supply = Math.sqrt(Math.min(choices.length,16));
          const diversity = (count ? .16 : 1) / (1 + .22*(last.get(cat)||0));
          const w = weight * diversity * (mode==="x" ? 1 : supply * (1+best));
          options.push({weight:w, choices, sum, deficit, cat, mode});
          total += w;
        }
        if (options.length) break;
      }
      if (!options.length) break;
      const group = pick(options,total,random);
      const {r} = pick(group.choices,group.sum,random);
      if (reasons) {
        const term = tagsOf(r).find(t => (user.tags.get(t)||0)>.4);
        const reason = group.mode==="x" ? "换个口味" : (user.authors.get(r.author)||0)>.4 ? "同作者作品"
          : term ? "相似题材 · " + term : user.topic(r.category).weight>1 ? "偏好分类 · "+r.category
          : "换个口味";
        reasons.set(r.ref,reason);
      }
      chosen.push(r);
      ids.add(r.ref);
      if (r.author) authors.add(r.author);
      counts.set(group.cat,(counts.get(group.cat)||0)+1);
      if (group.deficit >= .75) low++;
      if (group.deficit >= 2.5) veryLow++;
    }
    return chosen;
  }
  return {draw, size:pool.length, slots, available:()=>capacity(pool.map(item=>item.r), user)};
}
