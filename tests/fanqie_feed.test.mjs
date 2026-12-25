import assert from "node:assert/strict";
import { createFanqieFeed } from "../ui/fanqie-feed.mjs";

const books = [
  { ref: "a", author: "甲", title: "初雪", progress: 0.1 },
  { ref: "b", author: "乙", title: "深海", progress: 0.9 },
];
const catalog = [
  ...books, { ref: "c", author: "甲", title: "流星" }, { ref: "d", author: "乙", title: "远山" },
  { ref: "e", author: "丙", title: "白帆" },
];
const makeFeed = (request, save = () => {}) => createFanqieFeed({ request, library: () => books, save });
const page = async () => ({ rows: catalog, next_offset: 0 });
const current = () => true;
const feed = makeFeed(page);
const first = await feed.next(current);
assert.deepEqual(first.rows.map(r => r.ref), ["d", "c", "e"]);
assert.equal(first.more, false);
assert.deepEqual((await feed.next(current)).rows, []);

let state;
const feedback = makeFeed(page, data => { state = data; });
feedback.record(catalog[2], "like");
feedback.record(catalog[2], "view");
assert(feedback.liked("c"));
feedback.record(catalog[3], "hide");
const restarted = makeFeed(page);
restarted.restore(state);
assert.deepEqual((await restarted.next(current)).rows.map(r => r.ref), ["c", "e"]);

// A superseded screen may warm the pool, but cannot consume a batch.
let count = 0;
const pending = makeFeed(async query => {
  count++;
  if (query.board === "recommend") throw new Error("unavailable");
  return page();
});
const [stale, live] = await Promise.all([pending.next(() => false), pending.next(current)]);
assert.equal(stale, undefined);
assert.equal(count, 3);
assert.deepEqual(live.rows.map(row => row.ref), ["d", "c", "e"]);
console.log("番茄推荐的阅读偏好、过滤、反馈恢复、并发去重与单榜失败回退通过。");
