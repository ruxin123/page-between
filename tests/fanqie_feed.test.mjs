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
let time = Date.now();
const day = 86400000, current = () => true;
const snapshot = rows => ({ rows:rows.map(row=>({enteredAt:time, expiresAt:time+7*day, ...row})), refreshAt:time+day/4 });
const makeFeed = (request, save = () => {}) => createFanqieFeed({ request, library: () => books, save, now:()=>time });
const page = async () => snapshot([...catalog, ...catalog]);
const feed = makeFeed(page);
const first = await feed.next(current);
assert.deepEqual(first.rows.map(r => r.ref), ["d", "c", "e"]);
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

let count = 0;
const pending = makeFeed(async () => { count++; return page(); });
const [stale, live] = await Promise.all([pending.next(() => false), pending.next(current)]);
assert.equal(stale, undefined);
assert.equal(count, 1);
assert.deepEqual(live.rows.map(row => row.ref), ["d", "c", "e"]);

const recent = Array.from({ length: 360 }, (_, i) => "read-" + i);
const paged = makeFeed(async () => snapshot([...recent,"new"].map(ref => ({ ref }))), data => { state = data; });
paged.restore({ recent, offsets: { "1/1/8": 30 } });
assert.deepEqual((await paged.next(current)).rows.map(row => row.ref), ["new"]);
assert.equal(state.recent.length, 361);
assert.equal(state.recent[0], "new");

const ratings = ["8",8,"8.0","8.00","7.99",null,undefined,"","0.0","8.1分","11","8.01",8.1,"9.9","10.0"];
let requests = 0;
const population = ratings.map((rating, i) => ({ref:"r"+i, rating}));
const normal = makeFeed(async () => {
  requests++;
  return snapshot([...population, {ref:"expired", rating:"9", expiresAt:time}]);
}, value=>{state=value;});
await normal.next(current);
const premium = await normal.next(current, "premium");
assert.equal(requests, 1);
assert.deepEqual(premium.rows.map(r=>r.rating).sort(), ["8.01",8.1,"9.9","10.0"].sort());
const resumed = makeFeed(async () => snapshot(population));
resumed.restore(state);
assert.deepEqual((await resumed.next(current,"premium")).rows, []);

const fresh = makeFeed(async () => time === start ? snapshot(population) : snapshot([{ref:"new",rating:9}]));
const start = time;
await fresh.next(current);
time += day/4;
assert(fresh.due());
time += 60*day;
assert.deepEqual((await fresh.next(current,"premium")).rows.map(r=>r.ref),["new"]);
console.log("番茄推荐的阅读偏好、跨会话去重、时间轮换、共享候选与严格评分筛选通过。");
