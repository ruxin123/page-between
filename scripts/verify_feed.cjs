// Run against a disposable demo profile. Mock only the external catalog, not local persistence.
const assert = require("node:assert/strict");
const { chromium, webkit } = require("playwright");
(async () => {
  const [base, engine = "webkit"] = process.argv.slice(2);
  assert.equal((await (await fetch(base + "/api/formats")).json()).demo, true);
  const browser = await { chromium, webkit }[engine].launch();
  const page = await browser.newPage({ viewport:{width:1280,height:800}, reducedMotion:"reduce" });
  page.setDefaultTimeout(6500);
  const errors = [], requests = [];
  page.on("pageerror", error => errors.push(error.message));
  const find = selector => page.locator(selector);
  const cards = find(".feed-book");
  const main = find(".workspace-main");
  const titles = () => cards.locator("strong").allTextContents();
  const bottom = () => main.evaluate(el => el.scrollTop = el.scrollHeight);
  const capture = async name => {
    if (process.env.CAPTURE) await page.screenshot({path:`qa/feed-${name}.png`});
  };
  const categories = [{id:"8",name:"科幻末世"},{id:"9",name:"悬疑脑洞"}];
  let mode = "offline", delay;
  await page.route("**/api/book-source/query", async route => {
    const q = route.request().postDataJSON();
    if (q.operation === "facts") return route.fulfill({json:{rows:[]}});
    if (q.operation === "details") return route.fulfill({json:{ref:q.ref,format:"epub"}});
    assert.equal(q.operation, "discover");
    requests.push(q);
    if (mode === "offline") return route.fulfill({status:502,json:{error:"书源暂不可用"}});
    if (mode === "empty") return route.fulfill({json:{rows:[],categories:[],next_offset:null}});
    if (mode === "delay") await delay;
    const seed = !q.category && !q.offset;
    const prefix = seed ? "星河" : [q.category, q.board, q.group, q.offset].join("-");
    const rows = Array.from({length:seed ? 12 : 10}, (_,i) => ({
      ref:"fanqie:"+prefix+i, title:prefix+" · "+(i+1), rank:q.offset+i+1, author:"作者"+i,
      category:seed ? categories[i%2].name : categories.find(c=>c.id===q.category)?.name || "历史",
    }));
    return route.fulfill({json:{rows,categories,next_offset:["1","2"].includes(q.board) ? q.offset+10 : null}});
  });
  const saved = () => fetch(base+"/api/state").then(r => r.json()).then(s => s.fanqieFeed);
  try {
    await page.request.post(base+"/api/state",{data:{fanqieFeed:{}}});
    await page.goto(base+"/#/source");
    await find("[data-search-retry]").waitFor();
    await capture("offline");
    mode = "empty";
    await find("[data-search-retry]").click();
    await find("[data-results] .empty-state").waitFor();
    await capture("empty");
    mode = "normal";
    await page.reload();
    await cards.nth(11).waitFor();
    assert.equal(await cards.count(),12);
    assert.equal(await find(".rank-number").count(),0);
    const first = await titles();
    const like = cards.filter({hasText:"科幻末世"}).first();
    const liked = await like.locator("strong").innerText();
    await like.locator("[data-like]").click();
    const hide = cards.filter({hasText:"悬疑脑洞"}).first();
    const hidden = await hide.locator("strong").innerText();
    await hide.locator("[data-hide]").click();
    assert.equal(await cards.count(),11);
    await find(".toast button").filter({hasText:"撤销"}).click();
    assert.deepEqual(await titles(),first);
    await hide.locator("[data-hide]").click();
    const remaining = await titles();
    mode = "offline";
    await bottom();
    await find("[data-feed-end] button").filter({hasText:"重试"}).waitFor();
    assert.deepEqual(await titles(),remaining);
    await capture("retry");
    mode = "normal";
    const start = requests.length;
    await find("[data-feed-end] button").click();
    await cards.nth(20).waitFor();
    assert(requests.slice(start).some(q=>q.category==="8"));
    assert.deepEqual((await titles()).slice(0,11),remaining);
    assert.match(await cards.nth(11).innerText(), /科幻末世/);
    await bottom();
    await cards.nth(31).waitFor();
    const list = await titles();
    assert.equal(new Set(list).size,list.length);
    assert(!list.includes(hidden));
    const target = cards.nth(20).locator(".source-result");
    await target.scrollIntoViewIfNeeded();
    const y = await main.evaluate(el=>el.scrollTop);
    await target.click();
    await find("[data-detail] h1").waitFor();
    await find(".source-back").click();
    await page.waitForFunction(y=>Math.abs(document.querySelector(".workspace-main").scrollTop-y)<3,y);
    await find('[data-provider-key="zlibrary"]').click();
    await find('[data-provider-key="fanqie"]').click();
    assert.deepEqual(await titles(),list);
    await find("[data-rank-next]").click();
    await page.waitForFunction(s=>!s.includes(document.querySelector(".feed-book strong")?.textContent), list);
    assert((await titles()).every(title=>!list.includes(title)));
    const seen = new Set([...first, ...list, ...await titles()]);
    await page.reload();
    await cards.first().waitFor();
    assert((await titles()).every(title=>!seen.has(title)));
    const profile = await saved();
    assert(profile.signals.some(row=>row.title===liked && row.action==="like"));
    assert(profile.signals.some(row=>row.title===hidden && row.action==="hide"));
    assert(!(await titles()).includes(hidden));
    let release;
    delay = new Promise(resolve => { release = resolve; });
    mode = "delay";
    await bottom();
    await find('[data-rank-next][aria-busy="true"]').waitFor();
    mode = "normal";
    await find('[data-board="1"]').click();
    await find(".novel-chart").waitFor();
    release();
    for (const board of ["1","2","recommend","finished","peak"]) {
      await find(`[data-board="${board}"]`).click();
      await find(".novel-chart").waitFor();
      assert.deepEqual((await find(".rank-number").allTextContents()).slice(0,3),["01","02","03"]);
      assert.equal(await cards.count(),0);
      if (["1","2"].includes(board)) {
        await find("[data-rank-next]").click();
        await find('[data-rank="11"]').waitFor();
        assert.equal(await find(".rank-number").first().evaluate(el=>getComputedStyle(el).clipPath),"none");
      }
    }
    await page.setViewportSize({width:375,height:740});
    await find('[data-board="feed"]').click();
    await cards.first().waitFor();
    assert(await main.evaluate(el=>el.scrollWidth<=el.clientWidth));
    await capture("compact");
    assert.deepEqual(errors,[]);
    console.log(engine,"personalized paging, undo, retries, deduplication, navigation, persistence and five charts passed");
  } finally { await browser.close(); }
})().catch(error => {console.error(error);process.exitCode=1;});
