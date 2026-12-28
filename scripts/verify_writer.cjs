// Isolated demo profile with deterministic book and author pages.
const assert = require("node:assert/strict");
const { chromium, webkit } = require("playwright");
(async () => {
  const [base, engine="webkit"] = process.argv.slice(2);
  assert.equal((await (await fetch(base+"/api/formats")).json()).demo,true);
  const browser=await {chromium,webkit}[engine].launch();
  const page=await browser.newPage({viewport:{width:1250,height:780}, reducedMotion:"reduce"});
  const errors=[];
  page.on("pageerror",err=>errors.push(err.message));
  page.setDefaultTimeout(6000);
  const find=selector=>page.locator(selector);
  const author={name:"青山", id:"123456789123456789", fans:"2.6万", description:"写山川，也写故人。"};
  const item=(i,writer)=>({ref:"fanqie:"+i,title:"山中故事"+i,author:writer?"青山":"他人",
    category:"悬疑",format:"epub",serial:true,rating:"9.1",words:51000});
  const works=Array.from({length:13},(_,i)=>item(i,true));
  const books=Array.from({length:15},(_,i)=>item(i+25,false));
  books[0].title=author.name;
  let fail=true, late;
  await page.route("**/api/book-source/query",async route=>{
    const q=route.request().postDataJSON();
    const done=json=>route.fulfill({json});
    if (["catalog","facts"].includes(q.operation)) return done({rows:[]});
    if (q.operation==="search") return done({rows:q.query==="空"?[]:q.cursor?books.slice(9):books.slice(0,10),next_cursor:q.cursor?null:"10"});
    if (q.operation==="writerLookup") {
      if (q.query==="慢") await new Promise(resolve=>{late=resolve;});
      return done({author:["青山","慢"].includes(q.query)?author:null});
    }
    if (q.operation==="writerBooks") {
      assert.equal(q.id,author.id);
      if (!q.cursor) return done({author,rows:works.slice(0,10),total:13,next_cursor:"1"});
      if (fail) {
        fail=false;
        return route.fulfill({status:502,json:{error:"暂时无法读取作者作品，请重试。"}});
      }
      return done({rows:works.slice(9),total:13,next_cursor:null});
    }
    if (q.operation==="details") return done({...works.find(r=>r.ref===q.ref),writerId:author.id});
    throw new Error(q.operation);
  });
  const query=async term=>{
    await find(".source-query input").fill(term);
    await find("[data-search] button[type=submit]").click();
  };
  const numbers=async (selector,n)=>{
    const labels=find(selector+" .rank-number");
    await labels.nth(n-1).waitFor();
    assert.deepEqual((await labels.allTextContents()).map(Number),Array.from({length:n},(_,i)=>i+1));
  };
  try {
    await page.goto(base+"/#/source");
    await query("青山");
    await find(".writer-hit").waitFor();
    assert.equal(await find("[data-results] .ranked-book").first().locator("small").first().innerText(),"他人 · 悬疑");
    await numbers("[data-results]",10);
    await find("[data-more]").click();
    await numbers("[data-results]",15);
    await find(".writer-hit").click();
    await numbers("[data-writer-list]",10);
    await find("[data-writer-more]").click();
    await find("[data-writer-more]").filter({hasText:"重试"}).click();
    await numbers("[data-writer-list]",13);
    await page.setViewportSize({width:375,height:750});
    const last=find("[data-writer-list] [data-index='12']");
    await last.scrollIntoViewIfNeeded();
    const scroll=()=>find(".workspace-main").evaluate(el=>el.scrollTop);
    const y=await scroll();
    assert(y>0);
    assert(await find(".workspace-main").evaluate(el=>el.scrollWidth<=el.clientWidth));
    await last.click();
    await find("[data-detail] h1").filter({hasText:"山中故事12"}).waitFor();
    await find("[data-step='-1']").click();
    await find("[data-detail] h1").filter({hasText:"山中故事11"}).waitFor();
    await find(".source-back").click();
    await numbers("[data-writer-list]",13);
    assert(Math.abs(await scroll()-y)<4);
    await find(".writer-back").click();
    await numbers("[data-results]",15);
    await query("慢");
    await page.waitForRequest(r=>r.url().endsWith("/query")&&r.postDataJSON().operation==="writerLookup",{timeout:1200}).catch(()=>{});
    await query("空");
    await find("[data-results] .empty-state").waitFor();
    late();
    await page.waitForTimeout(150);
    assert.equal(await find(".writer-hit").count(),0);
    assert.deepEqual(errors,[]);
    console.log(engine,"author card, ordered results, paging, retry, navigation, stale responses and compact layout passed");
  } finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
