import assert from "node:assert/strict";
import {test} from "node:test";
import {feedback,prepare,profile,randomSource,tagsOf} from "../../ui/fanqie-engine.mjs";
import {capacity,shouldFetch} from "../../ui/fanqie-pool.mjs";
const day=86400000, now=2e12;
const book=(id,extra={})=>({ref:String(id),author:"作者"+id,category:"分类"+(id%36),
  enteredAt:now,expiresAt:now+day,rating:9,...extra});
const rows=Array.from({length:720},(_,i)=>book(i));
const model=overrides=>prepare({now,rows,...overrides});
const draw=(m,seed=42)=>m.draw({random:randomSource(seed)});
const event=(id,action,extra)=>({...book(id),action,at:now,...extra});

test("撤销还原原时间，同书反馈只算一次，不叠加喜欢与入库",()=>{
  const original=feedback([],book(1),"view",now-day);
  const next=feedback(original,book(1),"hide",now);
  assert.deepEqual(feedback(next,book(1),"view",now+day),next);
  assert.equal(original[0].at,now-day);
  assert.equal(profile(next,[],now).topic("分类1").deficit,1);
  assert.equal(profile(next,[],now+30*day).topic("分类1").deficit,.5);
  assert(profile(next,[],now+999*day).excluded.has("1"));
  const liked=feedback(next,book(1),"like",now);
  assert.equal(profile(liked,[book(1)],now).topic("分类1").deficit,-1);
  assert.equal(profile(liked,[book(1,{progress:1})],now).topic("分类1").deficit,-2);
  assert.equal(profile(feedback(liked,book(1),null,now),[],now).excluded.size,0);
});

test("普通与精品共用硬过滤，8.0、未知评分和脏数据不能进精品",()=>{
  const items=[8,8.1,null,9,8.5,7,10,9,8.2,10,11,"9分"].map((rating,i)=>book(i,{rating}));
  const opts={rows:[...items,items[1],book(90,{expiresAt:now})],
    seen:["3"],books:[book(4)],signals:[event(7,"hide"),event(6,"like")]};
  assert.deepEqual(draw(model({...opts,premium:true})).map(r=>r.ref).sort(),["1","8","9"]);
  assert.equal(draw(model(opts)).length,8);
});

test("连续 30 批不重复，单页作者和类别限制，随机数可回放",()=>{
  const m=model({rows:rows.map((r,i)=>({...r,author:String(i%30)}))});
  assert.deepEqual(draw(m),draw(m));
  const used=new Set(), recent=[],random=randomSource(7001);
  for(let i=0;i<30;i++){
    const page=m.draw({used,recent,random});
    assert.equal(page.length,12);
    assert.equal(new Set(page.map(r=>r.author)).size,12);
    for(const r of page) {
      assert(!used.has(r.ref));used.add(r.ref);
      assert(page.filter(p=>p.category===r.category).length<=2);
    }
    recent.push(...page);
  }
});

test("不同书的连续负反馈进一步降低类别入选率，单次不封类",()=>{
  const counts=[0,1,3,5].map(n=>{
    const signals=Array.from({length:n},(_,i)=>event(3600+36*i,"hide"));
    const m=model({signals});
    const random=randomSource(909);
    let total=0;
    for(let i=0;i<1200;i++)total+=m.draw({random}).filter(r=>r.category==="分类0").length;
    return total;
  });
  console.log("四组各 1200 批，目标类别命中本数",counts);
  assert(counts[0]>counts[1] && counts[1]>counts[2] && counts[2]>counts[3] && counts[3]>0);
});

test("作者和题材能跨类命中，正反馈充足后保留探索",()=>{
  assert.deepEqual(tagsOf({title:"无限流",description:"囤货、无限流"}),["无限流","囤货"]);
  const items=rows.map((r,i)=>({...r,title:i%5===0?"重生记":"晴空"}));
  const signals=Array.from({length:6},(_,i)=>event(1000+i,"like",{title:"重生"}));
  const base=model({rows:items}), tuned=model({rows:items,signals});
  assert.equal(tuned.slots.split("x").length-1,2);
  const counts=[base,tuned].map(m=>{
    const random=randomSource(503);let n=0;
    for(let i=0;i<400;i++)n+=m.draw({random}).filter(b=>b.title==="重生记").length;
    return n;
  });
  console.log("四百批中匹配题材本数",counts);
  assert(counts[1]>counts[0]*1.5);
  const creator=model({signals:[event(888,"like",{author:rows[0].author})]});
  const authorHits=[base,creator].map(m=>{
    const random=randomSource(8765);let n=0;
    for(let i=0;i<600;i++)n+=Number(m.draw({random}).some(b=>b.ref==="0"));
    return n;
  });
  assert(authorHits[1]>authorHits[0]);
});

test("偏好只剩强负类时保留短批，单类与同作者库存不会高估",()=>{
  const signals=Array.from({length:108},(_,i)=>event(i+3600,"hide"));
  const user=profile(signals,[],now);
  assert.equal(draw(model({signals})).length,2);
  assert.equal(capacity(rows,user),10);
  assert.equal(capacity(rows.map(r=>({...r,author:"同一人"})),user),5);
  assert.equal(capacity(rows,profile([],[],now)),60);
  const request={visible:true,online:true,pending:false,nextSync:now+day,now,available:25};
  assert(shouldFetch(request));
  for(const patch of [{visible:false},{online:false},{pending:true},{retryAt:now+day},{available:60}])
    assert(!shouldFetch({...request,...patch}));
});
