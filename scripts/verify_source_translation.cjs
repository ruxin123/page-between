// Isolated demo library. No search text or translations leave the test browser.
const assert = require("node:assert/strict");
const { webkit, chromium } = require("playwright");

(async () => {
  const [base, engine = "webkit"] = process.argv.slice(2);
  assert.equal((await (await fetch(base + "/api/formats")).json()).demo, true);
  const browser = await { webkit, chromium }[engine].launch();
  const page = await browser.newPage({viewport:{width:1280,height:860}, reducedMotion:"reduce"});
  const errors = [], requests = [], searches = [], cancelled = [];
  page.on("pageerror", e => errors.push(e.message));
  page.setDefaultTimeout(6500);
  const find = selector => page.locator(selector);
  const click = selector => find(selector).click();
  const paper = {
    ref:"arxiv:2310.01234", format:"pdf", title:"Cloud formation in cold air",
    author:"Example Author", categories:["physics.ao-ph"], published:"2023-10-03",
    description:"Water droplets form clouds. We study the effect of temperature on this process.",
  };
  const book = {ref:"example-book",title:"A Field Guide to Clouds",format:"epub",author:"Example Author",description:"A handbook for identifying clouds."};
  const output = ".catalog-output";
  const screenshot = name => process.env.CAPTURE && page.screenshot({path:"qa/translation-"+engine+"-"+name+".png"});
  const fits = async () => {
    for (const node of ["#book-source-view", ".catalog-translation", ".catalog-tools"])
      assert(await find(node).evaluate(el => el.scrollWidth <= el.clientWidth+1), node);
  };
  let limited = true, pending = false, aiReady = true;
  try {
    await page.route("**/api/book-source/query", route => {
      const q = route.request().postDataJSON();
      if (q.operation === "details") return route.fulfill({json:q.ref === paper.ref ? paper : book});
      if (q.operation !== "search") return route.fulfill({json:{rows:[],categories:[]}});
      searches.push(q);
      return route.fulfill({json:{rows:[q.provider === "arxiv" ? paper : book]}});
    });
    await page.route("**/api/translation/status", r => r.fulfill({json:{provider:"google",aiReady}}));
    const translate = route => {
      const q = route.request().postDataJSON();
      requests.push(q);
      if (pending) return route.fulfill({json:{id:"pending",status:"running"}});
      if (limited && q.provider === "google")
        return route.fulfill({json:{status:"error",error:"Google 要求验证当前网络，请一分钟后重试。"}});
      const translation = q.text === "云的形成" ? "cloud formation" :
        q.text.includes("Water droplets") ? "冷空气中的云形成\n\n水滴聚集成云。我们研究了温度对这一过程的影响。" : "云的辨识手册";
      return route.fulfill({json:{status:"ready",result:{translation,provider:q.provider,html:"<p>"+translation.replace("\n\n","</p><p>")+"</p>"}}});
    };
    await page.route("**/api/book-source/translation", translate);
    await page.route("**/api/book-source/translation?id=*", r => r.fulfill({json:{id:"pending",status:"running"}}));
    await page.route("**/api/book-source/translation/cancel", r => {
      cancelled.push(r.request().postDataJSON().id);
      return r.fulfill({json:{status:"cancelled"}});
    });
    await page.goto(base+"/#/source");
    await click('[data-provider-key="arxiv"]');
    await find(".paper-row").waitFor();
    assert.equal(requests.length,0);
    await click("[data-translate-hit]");
    await find(".catalog-translation [data-switch]").waitFor();
    assert.deepEqual(requests,[{text:paper.title+"\n\n"+paper.description,provider:"google",targetLanguage:"auto"}]);
    await screenshot("limited");
    await click(".catalog-translation [data-switch]");
    await find(output+" p").first().waitFor();
    assert.deepEqual(requests[1],{...requests[0],provider:"ai"});
    await fits();
    await screenshot("list");
    limited = false;
    await click(".paper-row");
    await click("[data-translate-description]");
    await find(output+" p").first().waitFor();
    assert.equal(requests.at(-1).text,paper.description);
    assert.equal(requests.at(-1).provider,"google");
    assert.equal(await find(".source-description > p").textContent(),paper.description);
    await screenshot("paper");
    await page.getByRole("button",{name:"译文语言：中英互译"}).click();
    await page.getByRole("group",{name:"译文语言"}).getByText("简体中文").click();
    await find(output+" p").first().waitFor();
    assert.equal(requests.at(-1).targetLanguage,"zh");
    await page.keyboard.press("Escape");
    await find(".catalog-translation").waitFor({state:"detached"});
    await find(".source-description > p").evaluate(el => {
      const range = document.createRange();
      range.setStart(el.firstChild,0);
      range.setEnd(el.firstChild,14);
      getSelection().removeAllRanges();
      getSelection().addRange(range);
    });
    await page.keyboard.press("Meta+Shift+t");
    await find(output+" p").first().waitFor();
    assert.equal(requests.at(-1).text,"Water droplets");
    await click("[data-translate-title]");
    await find(output+" p").waitFor();
    assert.equal(requests.at(-1).text,paper.title);
    await click(".source-back");
    const query = find(".source-query input");
    await query.fill("云的形成");
    await click("[data-translate-query]");
    await find("[data-use]").waitFor();
    assert.equal(requests.at(-1).targetLanguage,"auto");
    await screenshot("query");
    await Promise.all([page.waitForResponse("**/api/book-source/query"),click("[data-use]")]);
    assert.equal(searches.at(-1).query,"cloud formation");
    await click('[data-provider-key="zlibrary"]');
    await query.fill("clouds");
    await query.press("Enter");
    await find(".source-result strong").filter({hasText:book.title}).waitFor();
    await click("[data-translate-hit]");
    await find(output+" p").waitFor();
    assert.equal(requests.at(-1).text,book.title);
    await click(".source-result");
    await page.setViewportSize({width:390,height:820});
    await click("[data-translate-description]");
    await find(output+" p").waitFor();
    assert.equal(requests.at(-1).text,book.description);
    await fits();
    await screenshot("book");
    await page.setViewportSize({width:320,height:720});
    await fits();
    limited = true;
    aiReady = false;
    await click("[data-translate-title]");
    await find(".catalog-translation a").waitFor();
    assert(await find(".catalog-translation [data-switch]").isHidden());
    await fits();
    await screenshot("compact");
    pending = true;
    await click("[data-translate-description]");
    await find(".catalog-translation[aria-busy=true]").waitFor();
    await Promise.all([page.waitForResponse("**/api/book-source/translation/cancel"),click(".source-back")]);
    assert.deepEqual(cancelled,["pending"]);
    assert.equal(await find(".catalog-translation").count(),0);
    aiReady = true;
    pending = false;
    await page.setViewportSize({width:1280,height:860});
    await page.route("**/api/translation/start", translate);
    await page.goto(base+"/#/read/demo-b");
    await page.waitForSelector('#reading-viewport[aria-busy="false"] #chapter-body p');
    await page.evaluate(() => {
      const node = document.querySelector("#chapter-body p").firstChild;
      const range = document.createRange();
      range.setStart(node,0);
      range.setEnd(node,Math.min(node.length,24));
      getSelection().removeAllRanges();
      getSelection().addRange(range);
      document.dispatchEvent(new Event("selectionchange"));
    });
    await click("#translate-selection");
    await find("#translation-status button").waitFor();
    await screenshot("reader");
    const original = requests.at(-1);
    await click("#translation-status button");
    await find("#translation-result").waitFor();
    assert.equal(requests.at(-1).provider,"ai");
    assert.equal(requests.at(-1).text,original.text);
    assert.deepEqual(errors,[]);
    console.log(engine,"catalog translation and explicit reader fallback passed");
  } catch (e) {
    await screenshot("failure");
    console.error(errors);
    throw e;
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exitCode=1; });
