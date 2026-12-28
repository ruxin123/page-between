// No data is written, no network is used. Only aggregate results go to stdout.
import fs from "node:fs";
import assert from "node:assert/strict";
import {createFanqieFeed} from "./v1.mjs";
import {feedback, prepare, randomSource} from "../../ui/fanqie-engine.mjs";
const {now,state,books,rows} = JSON.parse(fs.readFileSync(0,"utf8"));
const {signals=[],recent=[],premiumRecent=[],rules=[]} = state;
const trials = Number(process.argv[2] || 100);
const hidden = signals.filter(s=>s.action==="hide");
const excluded = new Set([...books,...hidden].map(b=>b.ref));
const repeated = new Set(hidden.filter(s=>hidden.filter(t=>t.category===s.category).length>=3).map(s=>s.category));
const negative = new Set(hidden.map(s=>s.category));
const both = [...new Set([...recent,...premiumRecent])];
const available = (seen,premium=false) => prepare({rows,rules,signals,books,seen,now,premium}).size;
const total = (list,fn) => list.reduce((s,r)=>s+Number(fn(r)),0);
const round = n=>Number(n.toFixed(2));
const seed = n=>Math.imul(n+1,2654435761)>>>0;
console.log({pool:rows.length,owned:books.length,hidden:hidden.length,categories:negative.size,
  normal:available(recent),premium:available(premiumRecent,true),merged:available(both),trials});
const original = Math.random;
async function simulate(legacy,seen,extra=null) {
  const actions = extra ? feedback(signals,extra,"hide",now) : signals;
  const core = prepare({rows,rules,signals:actions,books,seen,now});
  const totals = [12,120,240,360].map(n=>({n,filled:0,hiddenCategories:0,repeated:0,reached:0,distinct:0,example:0}));
  const times = [];
  let worstBatch=0;
  for(let i=0;i<trials;i++){
    const random = randomSource(seed(i));
    const used = new Set(), shown = [];
    const old = createFanqieFeed({request:async()=>({rows,refreshAt:now+100000}), library:()=>books,save:()=>{},now:()=>now});
    old.restore({...state,recent:seen,signals:actions});
    for(let j=0;j<30;j++){
      const start = performance.now();
      let batch;
      if (legacy) {
        Math.random = random;
        try { batch=(await old.next(()=>true)).rows; } finally { Math.random = original; }
      } else batch=core.draw({used,recent:shown,random});
      times.push(performance.now()-start);
      worstBatch=Math.max(worstBatch,total(batch,r=>negative.has(r.category)));
      for(const r of batch){
        assert(!excluded.has(r.ref) && !used.has(r.ref) && !seen.includes(r.ref));
        used.add(r.ref);
        shown.push(r);
      }
      if(batch.length<12) break;
    }
    for(const t of totals){
      const first = shown.slice(0,t.n);
      t.filled+=first.length;
      t.reached+=Number(first.length===t.n);
      t.hiddenCategories+=total(first,r=>negative.has(r.category));
      t.repeated+=total(first,r=>repeated.has(r.category));
      t.distinct+=new Set(first.map(r=>r.category).filter(Boolean)).size;
      t.example+=total(first,r=>r.category==="玄幻脑洞");
    }
  }
  console.log(legacy?"v1":"v2",seen===both?"shared":"normal",extra?"one extra hide":"unchanged",
    "max in page",worstBatch,"P95 ms",round(times.sort((a,b)=>a-b)[Math.floor(.95*times.length)]));
  console.table(totals.map(({n,...values})=>({n,...Object.fromEntries(Object.entries(values).map(([k,v])=>[k,round(v/trials)]))})));
}
const examples = rows.filter(r=>recent.includes(r.ref) && !excluded.has(r.ref) && !signals.some(s=>s.ref===r.ref) && r.category);
const example=examples.find(r=>r.category==="玄幻脑洞");
for(const legacy of [true,false]) {
  await simulate(legacy,recent);
  if(example) await simulate(legacy,recent,example);
}
await simulate(false,both);

// Independent single-click counterfactuals. Hold the pool fixed and choose an already shown book.
// The ten-page baseline is shared across categories for a given random seed.
const eligible = new Set(rows.filter(r=>!excluded.has(r.ref)&&!recent.includes(r.ref)).map(r=>r.category));
const cats = [...new Set(examples.map(r=>r.category))].filter(c=>eligible.has(c)&&!negative.has(c));
const before = prepare({rows,rules,signals,books,seen:recent,now});
const frequencies = (model, trial)=>{
  const random=randomSource(seed(trial)),used=new Set(), shown=[], counts=new Map();
  for(let n=0;n<10;n++){
    const page=model.draw({used,recent:shown,random});
    for(const r of page){
      used.add(r.ref); shown.push(r);
      counts.set(r.category, (counts.get(r.category)||0)+1);
    }
  }
  return counts;
};
const baseline = Array.from({length:trials},(_,i)=>frequencies(before,i));
let start=0,end=0,zero=0;
if (!cats.length) {
  console.log("没有满足单次隐藏实验条件的分类。");
  process.exit(0);
}
for(const c of cats){
  const options=examples.filter(r=>r.category===c).map(row=>prepare({
    rows,rules,signals:feedback(signals,row,"hide",now),books,seen:recent,now}));
  let a=0,b=0;
  for(let i=0;i<trials;i++){
    a+=baseline[i].get(c)||0;
    b+=frequencies(options[i%options.length],i).get(c)||0;
  }
  start+=a; end+=b; zero+=Number(b===0);
  console.log(c,round(a/trials),round(b/trials));
}
console.log({categories:cats.length,zero,meanBefore:round(start/(trials*cats.length)),
  meanAfter:round(end/(trials*cats.length)),relativeChangePct:round(100*(end/start-1))});

// Optional slow comparison using the archived v1 module.
if (process.argv.includes("--compare")) {
  async function originalTen(actions, i) {
    const feed=createFanqieFeed({request:async()=>({rows,refreshAt:now+100000}),
      library:()=>books,save:()=>{},now:()=>now});
    feed.restore({...state,signals:actions});
    const counts=new Map();
    Math.random=randomSource(seed(i));
    try {
      for(let page=0;page<10;page++) {
        const batch=await feed.next(()=>true);
        for(const r of batch.rows) counts.set(r.category,(counts.get(r.category)||0)+1);
        if(batch.rows.length<12) break;
      }
    } finally { Math.random=original; }
    return counts;
  }
  const base=[];
  for(let i=0;i<trials;i++) base.push(await originalTen(signals,i));
  let a=0,b=0,zero=0;
  for(const cat of cats){
    const options=examples.filter(r=>r.category===cat);
    let after=0;
    for(let i=0;i<trials;i++){
      a+=base[i].get(cat)||0;
      const actions=feedback(signals,options[i%options.length],"hide",now);
      after+=(await originalTen(actions,i)).get(cat)||0;
    }
    if(!after) zero++;
    b+=after;
  }
  console.log("v1, same experiment",{categories:cats.length,zero,
    meanBefore:round(a/(trials*cats.length)),meanAfter:round(b/(trials*cats.length))});
}
