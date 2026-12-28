import assert from "node:assert/strict";
import { createFanqieFeed } from "../ui/fanqie-feed.mjs";
import { profile, prepare } from "../ui/fanqie-engine.mjs";

const day = 86400000, current = () => true;
let time = Date.now();
const books = [{ref:"a",author:"甲",progress:.1},{ref:"b",author:"乙",progress:.9}];
const catalog = [...books,"c","d","e"].map((r,i)=>typeof r === "string" ?
  {ref:r,category:"分类"+i,author:"作者"+i,rating:9} : r);
const snapshot = rows => ({ rows:rows.map(row=>({enteredAt:time,expiresAt:time+7*day,...row})), refreshAt:time+day/4 });
const page = async () => snapshot([...catalog,...catalog]);
const state = () => ({signals:[],history:[],reading:[],rules:[]});
function makeFeed(request=page, data=state(), active=current) {
  async function store({op,rows,row,remove}) {
    if (op==="snapshot") return structuredClone(data);
    if (op==="reserve") return {unavailable:[]};
    if (op==="seen") data.history.unshift(...rows);
    if (op==="signals" || op==="rules") {
      data[op]=data[op].filter(s=>op==="signals"? s.ref!==row.ref : s.name!==row.name);
      if (!remove) data[op].unshift(row);
    }
    return {};
  }
  return createFanqieFeed({request,store,library:()=>books,active,now:()=>time,warn:assert.fail});
}
const ids = batch => batch.rows.map(r=>r.ref).sort();
const session=state(), feed=makeFeed(page,session);
const first=await feed.next(current);
assert.deepEqual(ids(first),["c","d","e"]);
assert.deepEqual(ids(await feed.next(current)),[]);
assert.equal(session.history.length,0);
feed.seen(catalog[2]);
await feed.release(first.rows);
assert.equal(session.history.length,1);
assert.deepEqual(ids(await feed.next(current,"premium")),["d","e"]);
await feed.record(catalog[3],"like");
await feed.record(catalog[3],"view");
assert(feed.liked("d"));
const likedAt=session.signals[0].at;
time+=day;
const undo=await feed.record(catalog[3],"hide");
await undo();
assert.equal(session.signals[0].at,likedAt);
await feed.record(catalog[4],"hide");
const restarted=makeFeed(page,session);
assert.deepEqual(ids(await restarted.next(current)),[]);
assert(restarted.liked("d"));

let requests=0;
const pending=makeFeed(async()=>{requests++;return page();});
const [stale,live]=await Promise.all([pending.next(()=>false),pending.next(current)]);
assert.equal(stale,undefined);
assert.equal(requests,1);
assert.deepEqual(ids(live),["c","d","e"]);
const recent=Array.from({length:360},(_,i)=>({ref:"read-"+i,until:time+day}));
const paged=makeFeed(async()=>snapshot([...recent,{ref:"new"}]),{...state(),history:recent});
assert.deepEqual(ids(await paged.next(current)),["new"]);

const ratings=["8",8,"8.0","8.00","7.99",null,undefined,"","0.0","8.1分","11","8.01",8.1,"9.9","10.0"];
const population=ratings.map((rating,i)=>({ref:"r"+i,rating,category:"cat"+i}));
const premium=makeFeed(async()=>snapshot([...population,{ref:"expired",rating:"9",expiresAt:time}]));
assert.deepEqual((await premium.next(current,"premium")).rows.map(r=>r.rating).sort(),["8.01",8.1,"9.9","10.0"].sort());
assert((await premium.next(current)).rows.every(row=>Number(row.rating)<=8 || !(Number(row.rating)<=10)));
const start=time;
const fresh=makeFeed(async()=>time===start?snapshot(population):snapshot([{ref:"new",rating:9}]));
await fresh.next(current);
time+=day/4;
assert(fresh.due());
time+=60*day;
assert.deepEqual(ids(await fresh.next(current,"premium")),["new"]);

const history=state(), actions=makeFeed(page,history);
await actions.rule("category","分类2");
await actions.rule("author","作者3");
assert.equal(profile([],[],time,history.rules).topic("分类2").weight,.1);
assert.equal(profile([],[],time+31*day,history.rules).topic("分类2").weight,1);
assert.deepEqual(ids(await actions.next(current)),["c","e"]);
await actions.rule("author","作者3",true);
assert.deepEqual(ids(await actions.next(current)),["d"]);
assert.equal(prepare({rows:[],signals:[],now:time}).slots,"xxxxxxxxxxxx");

const calls=[];
const idle=makeFeed(async q=>{calls.push(q);return snapshot([]);},state(),()=>false);
await idle.next(current);
await idle.replenish();
assert.deepEqual(calls.map(q=>q.cacheOnly),[true]);
console.log("番茄推荐的可见曝光、偏好撤销、共享去重、有效期、题材与作者规则通过。");
