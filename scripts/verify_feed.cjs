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
  let mode = "offline", delay, batch = 0;
  const available = [];
  const run = Date.now();
  let clock = run;
  await page.clock.install({time:clock});
  await page.route("**/api/book-source/query", async route => {
    const q = route.request().postDataJSON();
    if (q.operation === "facts") return route.fulfill({json:{rows:[]}});
    if (q.operation === "details") return route.fulfill({json:{ref:q.ref,format:"epub"}});
    assert(["catalog", "discover"].includes(q.operation));
    requests.push(q);
    if (q.cacheOnly) return route.fulfill({json:{rows:available,refreshAt:clock-1}});
    if (mode === "offline") return route.fulfill({status:502,json:{error:"书源暂不可用"}});
    if (mode === "empty") return route.fulfill({json:{rows:[],categories:[],next_offset:null}});
    if (mode === "delay") await delay;
    if (q.operation === "catalog") {
      assert(!q.board);
      if (!available.length || q.more) {
        const prefix = "星河" + ++batch;
        for (let i=0;i<(q.premium?24:12);i++) available.push({
          ref:`fanqie:${run}-${prefix}-${i}`, title:`${prefix} · ${i+1}`, author:prefix+"作者"+i,
          category:categories[i]?.name || "分类"+i, rating:["8.1","8.0",null,"9.3"][i%4],
          enteredAt:clock, expiresAt:clock+86400000,
        });
      }
      return route.fulfill({json:{rows:available,refreshAt:clock+21600000}});
    }
    const seed = !q.category && !q.offset;
    const prefix = seed ? "星河" : [q.category, q.board, q.group, q.offset].join("-");
    const rows = Array.from({length:seed ? 12 : 10}, (_,i) => ({
      ref:"fanqie:"+prefix+i, title:prefix+" · "+(i+1), rank:q.offset+i+1, author:"作者"+i,
      category:seed ? categories[i%2].name : categories.find(c=>c.id===q.category)?.name || "历史",
    }));
    return route.fulfill({json:{rows,categories,next_offset:["1","2"].includes(q.board) ? q.offset+10 : null}});
  });
  const saved = () => page.request.post(base+"/api/book-source/feed",{data:{op:"snapshot"}}).then(r=>r.json());
  const waitCount = n => page.waitForFunction(n=>document.querySelectorAll(".feed-book").length===n,n);
  try {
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
    await page.waitForTimeout(1100);
    const visible = (await saved()).history.filter(row=>row.ref.includes(String(run)));
    assert(visible.length > 0 && visible.length < 12, JSON.stringify(visible));
    await cards.first().locator("[data-feed-options]").click();
    await find(".feed-preferences[open] [data-choice]").first().waitFor();
    await capture("options");
    await page.keyboard.press("Escape");
    const like = cards.first();
    const liked = await like.locator("strong").innerText();
    await like.locator("[data-like]").click();
    const hide = cards.nth(1);
    const hidden = await hide.locator("strong").innerText();
    await hide.locator("[data-hide]").click();
    await waitCount(11);
    await find(".toast button").filter({hasText:"撤销"}).click();
    await waitCount(12);
    assert.deepEqual(await titles(),first);
    await hide.locator("[data-hide]").click();
    await waitCount(11);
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
    const topic = available.find(r=>r.title===liked).category;
    assert(requests.slice(start).some(q=>q.topics.includes(topic)));
    assert.deepEqual((await titles()).slice(0,11),remaining);
    assert((await titles()).every(t=>t!==hidden));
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
    const seen = new Set((await saved()).history.map(row=>row.ref));
    assert(requests.every(q=>q.operation==="catalog"));
    await find('[data-board="premium"]').click();
    await cards.nth(11).waitFor();
    const checkRating = async () => {
      const ratings = await cards.evaluateAll(items=>items.map(item=>item.querySelector(".source-rating")?.textContent.trim()));
      assert(ratings.length && ratings.every(s=>["★ 8.1","★ 9.3"].includes(s)), JSON.stringify(ratings));
    };
    await checkRating();
    await bottom();
    await cards.nth(15).waitFor();
    await checkRating();
    assert(requests.every(q=>q.operation==="catalog"));
    await capture("premium");
    await page.reload();
    await cards.first().waitFor();
    assert((await titles()).every(title=>!available.some(row=>row.title===title && seen.has(row.ref))));
    const profile = await saved();
    assert(profile.signals.some(row=>row.title===liked && row.action==="like"));
    assert(profile.signals.some(row=>row.title===hidden && row.action==="hide"));
    assert(!(await titles()).includes(hidden));
    await find("[data-feed-prefs]").click();
    await find(".feed-decision").filter({hasText:liked}).first().waitFor();
    await find('[data-tab="hide"]').click();
    await find(".feed-decision").filter({hasText:hidden}).first().waitFor();
    await capture("prefs");
    await page.keyboard.press("Escape");
    let release;
    delay = new Promise(resolve => { release = resolve; });
    mode = "delay";
    for (let i=0;i<10;i++) {
      await bottom();
      await page.waitForTimeout(150);
      if (await find('[data-rank-next][aria-busy="true"]').count()) break;
    }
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
    const before = await titles();
    const sixHours = 21660000;
    const initial = requests.length;
    clock += sixHours;
    available.length = 0;
    await page.clock.fastForward(sixHours);
    await cards.first().waitFor();
    await page.waitForTimeout(200);
    assert.deepEqual(await titles(),before);
    assert(requests.length > initial);
    await cards.first().locator("[data-feed-options]").click();
    await find("[data-choice='0']").click();
    await find("[data-feed-prefs]").click();
    await find('[data-tab="rules"]').click();
    await find(".feed-decision [data-remove]").first().click();
    await find(".feed-decisions .feed-explanation").waitFor();
    await page.keyboard.press("Escape");
    const savedTitle = await cards.first().locator("strong").innerText();
    await cards.first().locator("[data-feed-options]").click();
    await find("[data-choice='1']").click();
    await page.waitForFunction(t=>![...document.querySelectorAll(".feed-book strong")].some(el=>el.textContent===t),savedTitle);
    assert((await saved()).rules.some(r=>r.kind==="author"));
    await find("[data-feed-prefs]").click();
    await find('[data-tab="rules"]').click();
    await find(".feed-decision [data-remove]").first().click();
    await find(".feed-decisions .feed-explanation").waitFor();
    await page.keyboard.press("Escape");
    const second = await titles();
    await page.goto(base+"/#/library");
    await cards.first().waitFor({state:"hidden"});
    const background = requests.length;
    clock += 60*86400000;
    available.length = 0;
    await page.clock.fastForward(60*86400000);
    assert.equal(requests.length,background);
    await page.goto(base+"/#/source");
    await cards.first().waitFor();
    await page.waitForFunction(old => {
      const title = document.querySelector(".feed-book strong")?.textContent;
      return title && !old.includes(title);
    },second);
    assert((await titles()).every(title=>!second.includes(title)));
    assert.deepEqual(errors,[]);
    console.log(engine,"personalized paging, undo, retries, deduplication, navigation, premium scores, six-hour refresh, 60-day return and five charts passed");
  } finally { await browser.close(); }
})().catch(error => {console.error(error);process.exitCode=1;});
