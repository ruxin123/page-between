// Exercise workspace history, long lists and compact reader controls against a demo profile.
const assert = require("node:assert/strict");
const { chromium, webkit } = require("playwright");

(async () => {
  const [base, engine = "webkit"] = process.argv.slice(2);
  assert.equal((await (await fetch(base + "/api/formats")).json()).demo, true);
  const browser = await { webkit, chromium }[engine].launch();
  const page = await browser.newPage({ viewport:{width:1280,height:800}, reducedMotion:"reduce" });
  const errors = [], queries = [];
  const find = selector => page.locator(selector);
  const click = selector => find(selector).click();
  const wait = selector => find(selector).first().waitFor();
  const main = find(".workspace-main");
  const ready = () => wait('#reading-viewport[aria-busy="false"]');
  const offset = () => main.evaluate(el => el.scrollTop);
  const settle = () => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
  const shot = async name => {
    await settle();
    if (process.env.CAPTURE) await page.screenshot({path:`qa/workspace-${name}.png`});
  };
  const size = async (width,height) => {
    await page.setViewportSize({width,height});
    await settle();
  };
  const layout = async () => {
    const issues = await page.evaluate(() => {
      const selectors = ["html",".workspace-main",".app-view","#reader-bar","#reader-more-tools","#settings-links",
        ".reader-footer",".comment-settings",".service-form",".discovery-banner",".dialog-body",".library-tools"];
      return [...document.querySelectorAll(selectors.join(","))].filter(el => el.clientWidth && el.scrollWidth > el.clientWidth+2)
        .map(el => [el.id || el.className || el.tagName,el.clientWidth,el.scrollWidth]);
    });
    assert.deepEqual(issues,[],page.url()+" "+JSON.stringify(issues));
  };
  page.setDefaultTimeout(6500);
  page.on("pageerror",e=>errors.push(e.message));
  await page.route("**/api/state", async route => {
    if (route.request().method() !== "GET") return route.fulfill({json:{}});
    const state = await (await route.fetch()).json();
    return route.fulfill({json:{...state,prefs:{theme:"paper",textMode:"pages",tocOpen:true},bookPrefs:{},
      positions:{"demo-a":{progress:.27,index:2,updatedAt:1}},bookmarks:[]}});
  });
  await page.route("**/api/library", async route => {
    const data = await (await route.fetch()).json();
    const sample = data.books.find(b=>b.id==="demo-a");
    const extras = Array.from({length:50},(_,i)=>({
      ...sample,id:"test-"+i,title:"山川笔记 · 第 "+(i+1)+" 卷",onShelf:false,author:"林川",
      processing:i===0 ? "error" : i===1 ? "pending" : "ready",parseEnabled:true,
    }));
    data.books.push(...extras);
    data.folders.unshift({id:"long",name:"未读的旅行随笔和自然观察精选集",books:extras.map(b=>b.id)});
    return route.fulfill({json:data});
  });
  const rows = Array.from({length:30},(_,i)=>({title:"湖岸笔记 "+(i+1),ref:"fanqie:"+(7100000000000000000n+BigInt(i)),
    rank:i+1,enteredAt:Date.now(),expiresAt:Date.now()+86400000,category:"文学",author:"林川",rating:"9.2",format:"epub",audience:"2万人在读"}));
  await page.route("**/api/book-source/query",async route => {
    const q = route.request().postDataJSON();
    queries.push(q);
    const result = q.operation === "details" ? {...rows.find(r=>r.ref===q.ref),description:"江上往来，远山如黛。".repeat(75)}
      : q.operation === "facts" ? {rows:[]} : {rows,categories:[],refreshAt:Date.now()+21600000};
    return route.fulfill({json:result});
  });
  try {
    await page.goto(base+"/#/library");
    await wait("#continue-reading .primary-button");
    await click("#jobs-open");
    await click('[data-jobs="attention"]');
    assert.equal(await find(".job-row").count(),1);
    await click('[data-jobs="active"]');
    assert.equal(await find(".job-row").count(),1);
    await click('[data-jobs="all"]');
    await shot("tasks");
    await page.keyboard.press("Escape");
    await main.evaluate(el => el.scrollTop=1130);
    await wait(".library-tools.stuck");
    await shot("long");
    await click('[data-nav="settings"]');
    await wait("#settings-reading");
    assert(await find("#main-rail").isHidden());
    assert.equal(await find("#settings-links a").count(),7);
    assert.equal(await offset(),0);
    await click("#tab-tools");
    await wait("#settings-tools");
    await find("#tab-tools").focus();
    await page.keyboard.press("ArrowDown");
    assert.equal(await page.evaluate(()=>document.activeElement.id),"tab-source");
    await page.keyboard.press("Enter");
    await wait(".destinations");
    await click("#settings-back");
    await wait(".library-tools.stuck");
    assert(Math.abs(await offset()-1130)<3);
    await click("#to-top");
    await settle();
    assert.equal(await offset(),0);
    await click('[data-folder="long"]');
    assert.equal(await find("#library-summary").innerText(),"50 本");
    await page.keyboard.press("Control+k");
    assert(await find("#library-search").evaluate(el=>el===document.activeElement));
    await find("#library-search").fill("没有此书");
    await wait("#library-empty");
    await click('[data-folder=""]');
    assert.equal(await find("#library-search").inputValue(),"");
    await click("#book-source-open");
    await wait(".feed-book");
    await click('[data-board="recommend"]');
    await click("[data-rank-expand]");
    const discoveries = queries.filter(q => q.operation === "discover").length;
    await main.evaluate(el=>el.scrollTop=824);
    await settle();
    await shot("rank");
    assert.equal(await find(".discovery-sky").isVisible(),false);
    const box = await find(".source-combo").boundingBox();
    assert(box.y>=0 && box.y<40, JSON.stringify(box));
    await click('[data-provider-key="zlibrary"]');
    await find(".source-query input").fill("换书源不清空");
    await click('[data-provider-key="fanqie"]');
    await settle();
    assert.equal(await find(".ranked-book:visible").count(),30);
    assert.equal(queries.filter(q=>q.operation==="discover").length,discoveries);
    assert(Math.abs(await offset()-824)<3, "lost source scroll "+await offset());
    await click('[data-results] [data-index="6"]');
    await wait("[data-detail] h1");
    await click('[data-step="1"]');
    await find("[data-detail] h1").filter({hasText:"湖岸笔记 8"}).waitFor();
    await shot("detail");
    await click(".source-back");
    await wait(".ranked-book");
    await settle();
    assert(Math.abs(await offset()-824)<3);
    await click('[data-provider-key="zlibrary"]');
    assert.equal(await find(".source-query input").inputValue(),"换书源不清空");
    await click('.discovery-banner a');
    await wait(".destinations");
    await click("#settings-back");
    await wait(".source-filters");
    await page.keyboard.press("Control+k");
    await settle();
    assert(await find(".source-query input").evaluate(el=>el===document.activeElement));
    await page.goto(base+"/#/read/demo-a/2");
    await ready();
    await click("#page-label");
    await click('[data-jump="chapter"]');
    assert.equal(await find("#page-jump-input").inputValue(),"1");
    assert.match(await find("#jump-preview").innerText(),/第一章/);
    await find("#jump-range").evaluate(el=>{el.value=2;el.dispatchEvent(new Event("input"))});
    assert.equal(await find("#page-jump-input").inputValue(),"2");
    assert.match(await find("#jump-preview").innerText(),/第二章/);
    await click("#page-jump-form button[type=submit]");
    await wait('#page-label[data-chapter="3"]');
    await ready();
    await click("#reader-settings-open");
    await click(".global-appearance");
    await wait("#settings-reading");
    assert.equal(await find("#settings-back").innerText(),"返回阅读");
    await click("#settings-back");
    await ready();
    assert.equal(await find("#page-label").getAttribute("data-chapter"),"3");
    await click("#position-label");
    await wait("#toc-list .active");
    await size(320,540);
    await find("#reader-more summary").focus();
    await page.keyboard.press("ArrowDown");
    await wait("#reader-more-tools");
    assert.equal(await page.evaluate(()=>document.activeElement.id),"reading-mode");
    await layout();
    await page.keyboard.press("Escape");
    await click("#reader-home");
    await wait("#library-view");
    await click('[data-folder="long"]');
    await layout();
    await click('[data-nav="settings"]');
    await click("#settings-picker");
    await wait("#settings-links");
    await click("#tab-source");
    await wait("#settings-source");
    assert(await find("#settings-links").isHidden());
    for (const width of [320,390,760,768,980,1440]) {
      await size(width,780);
      for (const tab of ["tools","ai","translation","mineru","data","source","reading"]) {
        if (width<=760) await click("#settings-picker");
        await click("#tab-"+tab);
        await wait("#settings-"+tab);
        await settle();
        await layout();
      }
    }
    assert.deepEqual(errors,[]);
    console.log(engine,"workspace navigation, job filters, position restore, provider memory, reader jump and all setting layouts passed");
  } catch(error) {
    await shot("failure");
    throw error;
  } finally { await browser.close(); }
})().catch(error=>{console.error(error);process.exitCode=1});
