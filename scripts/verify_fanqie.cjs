// Run against an isolated demo library with synthetic rankings and comments.
const assert = require("node:assert/strict");
const { webkit, chromium } = require("playwright");

(async () => {
  const [base, engine = "webkit"] = process.argv.slice(2);
  assert.equal((await (await fetch(base + "/api/formats")).json()).demo, true);
  const browser = await { webkit, chromium }[engine].launch();
  try {
    const page = await browser.newPage({ viewport:{width:1280,height:840} });
    page.setDefaultTimeout(8000);
    const errors = [], calls = [];
    page.on("pageerror", e => errors.push(e.message));
    const find = selector => page.locator(selector);
    const frame = page.frameLocator("#epub-frame");
    const marks = frame.locator(".discussion-bubble");
    const ready = () => find('#reading-viewport[aria-busy="false"]').waitFor();
    const ref = "fanqie:7011111111111111111";
    const ids = ["7011111111111111112", "7011111111111111113"];
    const paragraph = (chapter, index) => `第${chapter + 1}章第${index + 1}段。` + "山路蜿蜒，月色落在湖面。".repeat(1 + index % 5);
    const prefs = { tocOpen:false, textMode:"pages", theme:"paper" };
    const bookPrefs = {};
    await page.route("**/api/state", async route => {
      if (route.request().method() === "GET") {
        const state = await (await route.fetch()).json();
        return route.fulfill({ json:{...state,prefs,bookPrefs,positions:{},bookmarks:[]} });
      }
      const patch = route.request().postDataJSON();
      Object.assign(prefs, patch.prefs);
      for (const [key,value] of Object.entries(patch.bookPrefs || {}))
        bookPrefs[key] = {...bookPrefs[key],...value};
      return route.fulfill({json:{}});
    });
    await page.route("**/api/library", async route => {
      const library = await (await route.fetch()).json();
      const original = library.books.find(b => b.id === "demo-a");
      const chapters = ids.map((id, index) => ({ title: "第" + (index+1) + "章", url:`/demo-data/books/demo-a/content/EPUB/c${id}.xhtml`, characters:3000 }));
      Object.assign(original,{ type:"epub", sourceRef:ref, chapters, toc:[] });
      await route.fulfill({json:library});
    });
    await page.route("**/EPUB/c*.xhtml", route => {
      const chapter = ids.findIndex(id => route.request().url().includes(id));
      const body = Array.from({length:65},(_,i)=>`<p>${paragraph(chapter,i)}</p>`).join("");
      return route.fulfill({body:`<html><head></head><body><h1>第${chapter+1}章</h1>${body}</body></html>`,contentType:"text/html"});
    });
    let fail = true;
    await page.route("**/api/book-source/query", async route => {
      const q = route.request().postDataJSON();
      calls.push(q);
      if (["catalog", "discover"].includes(q.operation)) {
        const rows = Array.from({length:30}, (_,i) => ({rank:i+1, enteredAt:Date.now(), expiresAt:Date.now()+86400000, ref:ref+i, title:q.board+" "+(i+1), author:"演示作者", audience:"13万人在读"}));
        return route.fulfill({json:{rows,categories:[],next_offset:null,refreshAt:Date.now()+21600000}});
      }
      errors.push("Unexpected book source call: " + q.operation);
      return route.abort();
    });
    const options = {display:20,download:20,showCount:true};
    await page.route("**/api/book-source/settings", route => route.fulfill({json:{comments:options,email:"",installed:true}}));
    await page.route("**/api/book-source/comments/settings", route => {
      Object.assign(options, route.request().postDataJSON());
      return route.fulfill({json:options});
    });
    let running = false;
    await page.route("**/api/book-source/comments/download", route => {
      const request = route.request().postDataJSON();
      assert.equal(request.book, "demo-a");
      running = request.action === "fill";
      return route.fulfill({json:{}});
    });
    await page.route("**/api/book-source/comments", async route => {
      if (route.request().method() === "GET") return route.fulfill({json:{tasks:[{id:"demo-a", title:"测试小说", done:0, total:2, running}]}});
      const q = route.request().postDataJSON();
      calls.push(q);
      assert.equal(q.book,"demo-a");
      assert(ids.includes(q.chapter));
      const chapter = ids.indexOf(q.chapter), i = q.paragraph;
      if (i === undefined) {
        const marks = {};
        for (let n=0; n<65; n++) {
          marks[n] = {quote: n === 1 ? "错位段落" : paragraph(chapter,n),count:n === 3 ? 0 : 243};
        }
        return route.fulfill({json:{marks,showCount:true}});
      }
      if (fail) {
        fail = false;
        return route.fulfill({status:400,json:{error:"评论读取失败"}});
      }
      const rows = chapter === 1 ? [] : [{id:"1",name:"示例读者",text:"<b>评论</b> 0",likes:7,replyCount:27,replies:[{name:"回复者",text:"看到了"}]}];
      return route.fulfill({json:{quote:i===null ? "" : paragraph(chapter,i),rows,saved:rows.length,count:chapter ? 0 : 243}});
    });
    await page.goto(base + "/#/source");
    await find(".feed-book").first().waitFor();
    await find('[data-board="recommend"]').click();
    await find(".novel-chart").waitFor();
    assert.equal(await find(".ranked-book:visible").count(),8);
    await find("[data-rank-expand]").click();
    assert.equal(await find(".ranked-book:visible").count(),30);
    for (const key of ["finished","peak","recommend"]) {
      await find(`[data-board="${key}"]`).click();
      await find(".ranked-book strong").first().filter({hasText:key}).waitFor();
      assert.equal(await find(".ranked-book:visible").count(),8);
    }
    await page.goto(base + "/#/read/demo-a/1");
    await ready();
    // Confirm that only a sustained chapter visit advances recommendation depth.
    const progress = await page.waitForRequest(request => request.url().endsWith("/api/book-source/feed") &&
      request.postDataJSON().op==="reading", {timeout:15000});
    assert.deepEqual(progress.postDataJSON().row, {ref,index:1,total:2,tags:[]});
    const geometry = () => frame.locator("#reader-flow").evaluate(el=>[el.scrollWidth,el.textContent,el.parentElement.dataset.pages]);
    const before = await geometry();
    const first = frame.locator('[aria-label^="第 1 段，"]');
    await first.waitFor();
    await frame.locator('[aria-label^="第 5 段，"]').waitFor();
    assert.equal(await frame.locator('[aria-label^="第 2 段，"],[aria-label^="第 4 段，"]').count(),0);
    assert.equal(calls.filter(q=>q.chapter).length,1);
    assert.deepEqual(await geometry(),before);
    await first.click();
    await page.getByText("评论读取失败").waitFor();
    await find(".discussion [data-next]").click();
    await find(".discussion-row").waitFor();
    const drawer = find(".discussion");
    assert.equal(await drawer.getAttribute("aria-label"), "段评");
    assert.equal(await find(".discussion :is(blockquote,h2,.dialog-heading)").count(),0);
    assert(!(await drawer.innerText()).includes(paragraph(0,0)));
    assert((await find(".discussion-row p").first().boundingBox()).y < (await drawer.boundingBox()).y + 80);
    assert(await find(".discussion-replies p").isHidden());
    assert.equal(await find(".discussion-replies summary").innerText(), "展开 1 条回复");
    await find(".discussion-replies summary").click();
    assert.equal(await find(".discussion-replies p").innerText(),"看到了");
    await find(".discussion-replies summary").click();
    assert(await find(".discussion-replies p").isHidden());
    assert.equal(await find(".discussion-row p").first().textContent(),"<b>评论</b> 0");
    assert(await find(".discussion [data-next]").isHidden());
    assert(await find(".discussion [role=status]").isHidden());
    await find(".discussion [data-chapter]").click();
    assert.equal(await drawer.getAttribute("aria-label"), "章评");
    await find(".discussion-row").first().waitFor();
    assert.equal(calls.at(-1).paragraph,null);
    await page.keyboard.press("Escape");
    await find("#next-button").click();
    await first.waitFor({state:"detached"});
    await marks.first().waitFor();
    assert.notEqual(await marks.first().getAttribute("aria-label"),"第 1 段，243 条段评");
    await find("#reader-more summary").click();
    await find("#reading-mode").click();
    await page.waitForSelector("#reading-viewport:not(.paged)");
    await ready();
    await page.waitForFunction(()=>document.querySelector("#reading-viewport").scrollHeight>2500);
    await page.waitForTimeout(500);
    await find("#reading-viewport").evaluate(el=>{el.scrollTop=el.scrollHeight});
    await frame.locator('[aria-label^="第 65 段，"]').waitFor();
    await page.setViewportSize({width:390,height:818});
    await page.goto(base + "/#/read/demo-a/2");
    await ready();
    await first.waitFor();
    await first.click();
    await page.getByText("还没有评论",{exact:true}).waitFor();
    await find(".discussion [data-chapter]").click();
    await page.getByText("还没有评论",{exact:true}).waitFor();
    await find(".discussion input").click();
    await page.keyboard.press("Escape");
    await marks.first().waitFor({state:"detached"});
    await page.reload();
    await ready();
    await page.waitForTimeout(400);
    assert.equal(await marks.count(),0);
    await find("#chapter-comments").click();
    await find(".discussion input").click();
    await page.keyboard.press("Escape");
    await marks.first().waitFor();
    await page.goto(base + "/#/read/demo-b");
    await ready();
    assert(await find("#chapter-comments").isHidden());
    await page.goto(base + "/#/settings/source");
    await find("[data-feed-preferences]").click();
    await find(".feed-preferences[open]").waitFor();
    await page.keyboard.press("Escape");
    const section = find(".comment-settings");
    for (const [key, value] of [["display", "5"], ["download", "30"]]) {
      const field = section.locator("input[name="+key+"]");
      await field.fill(value);
      await Promise.all([page.waitForResponse("**/api/book-source/comments/settings"), field.blur()]);
    }
    await Promise.all([page.waitForResponse("**/api/book-source/comments/settings"), section.locator("input[name=showCount]").click()]);
    assert.deepEqual(options,{display:5,download:30,showCount:false});
    await section.getByText("下载评论",{exact:true}).click();
    await section.getByText("暂停",{exact:true}).click();
    await section.getByText("下载评论",{exact:true}).waitFor();
    assert.equal(running,false);
    const downloadCount = section.locator("input[name=download]");
    const fill = section.getByText("下载评论",{exact:true});
    for (const limit of [0,20]) {
      await downloadCount.fill(String(limit));
      await Promise.all([page.waitForResponse("**/api/book-source/comments/settings"), downloadCount.blur()]);
      await page.waitForFunction(() => !document.querySelector(".comment-settings input[name=download]").disabled);
      assert.equal(await fill.isDisabled(), limit === 0);
    }
    assert(await section.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    assert.deepEqual(errors,[]);
    console.log(engine,"rankings, quote validation, offline threads, scroll, chapter change, badge preference and retry passed.");
  } finally { await browser.close(); }
})().catch(error=>{console.error(error);process.exitCode=1});
