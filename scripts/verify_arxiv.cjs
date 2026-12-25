// Run against an isolated demo library. Search is simulated, folder settings use the local server.
const assert = require("node:assert/strict");
const { webkit, chromium } = require("playwright");

(async () => {
  const [base, engine = "webkit"] = process.argv.slice(2);
  const get = async path => (await fetch(base + path)).json();
  assert.equal((await get("/api/formats")).demo, true);
  const folder = async payload => (await fetch(base + "/api/folders", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload),
  })).json();
  const config = await get("/api/book-source/settings");
  const dest = config.downloadFolders.arxiv;
  const created = await folder({ operation: "create", name: "检索测试 " + Date.now() });
  const custom = created.folders.at(-1);
  const browser = await { webkit, chromium }[engine].launch();
  try {
    const page = await browser.newPage({ viewport: {width:1280,height:860}, reducedMotion:"reduce" });
    page.setDefaultTimeout(8000);
    const errors = [], requests = [];
    const find = selector => page.locator(selector);
    page.on("pageerror", e => errors.push(e.message));
    const paper = {
      ref:"arxiv:1706.03762v7", title:"A <test> & its applications", format:"pdf",
      categories:["cs.LG", "cs.AI"], description:"Abstract <b>test</b>", published:"2017-06-12",
      author:"Example Author, Another Author",
    };
    await page.route("**/api/book-source/query", route => {
      const q = route.request().postDataJSON();
      requests.push(q);
      if (["catalog","discover"].includes(q.operation)) return route.fulfill({json:{rows:[],categories:[]}});
      if (q.operation === "details") return route.fulfill({json:paper});
      if (q.query === "missing") return route.fulfill({json:{rows:[]}});
      if (q.query === "offline") return route.fulfill({status:400,json:{error:"网络暂不可用"}});
      if (q.cursor) return route.fulfill({json:{rows:[paper,{...paper, ref:"arxiv:2310.01234"}]}});
      return route.fulfill({json:{rows:[paper],next_cursor:"atom:10"}});
    });
    await page.goto(base + "/#/source");
    const choose = async (name, label) => {
      await page.getByRole("button", { name:new RegExp("^"+name+"：") }).click();
      await page.getByRole("group", {name,exact:true}).getByRole("button",{name:label,exact:true}).click();
    };
    await find('[data-provider-key="arxiv"]').click();
    await find(".paper-row").waitFor();
    assert.equal(await find(".paper-row strong").textContent(),paper.title);
    const size = await find(".paper-row .paper-plate").boundingBox();
    assert(size.width >= 70 && Math.abs(size.width-size.height)<1);
    await choose("检索范围","作者");
    await choose("学科","机器学习");
    await choose("论文排序","最新优先");
    const search = async text => {
      const field = find(".source-query input");
      await field.fill(text);
      await field.press("Enter");
    };
    await search("Example");
    await find(".paper-row").waitFor();
    await find(".source-query input").fill("changed before paging");
    await find("[data-more]").click();
    await find(".paper-row").nth(1).waitFor();
    assert.deepEqual(requests.at(-1), {operation:"search", provider:"arxiv", field:"author", category:"cs.LG",
      sort:"latest", query:"Example", cursor:"atom:10"});
    await find(".paper-row").first().click();
    await find(".paper-hero").waitFor();
    assert.equal(await find(".paper-body p").textContent(),paper.description);
    assert.equal(await find(".paper-facts a").getAttribute("href"),"https://arxiv.org/abs/1706.03762v7");
    assert(await find("[data-parse]").isChecked());
    await find(".source-back").click();
    await page.setViewportSize({width:390,height:800});
    await find(".paper-row").first().waitFor();
    assert(await find("#book-source-view").evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    await search("missing");
    await page.getByText("未找到论文",{exact:true}).waitFor();
    await page.screenshot({path:"qa/arxiv-empty.png"});
    await search("offline");
    await page.getByText("网络暂不可用",{exact:true}).waitFor();
    await page.screenshot({path:"qa/arxiv-error.png"});
    await page.getByRole("link",{name:"书源设置"}).click();
    const change = async (label, value) => {
      const saved = page.waitForResponse(r=>r.url().endsWith("/api/folders") && r.request().method()==="POST");
      await choose("arXiv 下载文件夹",label);
      assert((await saved).ok());
      await page.reload();
      await find(".destinations .dropdown-trigger").first().waitFor();
      assert.equal(await find('[data-destination="arxiv"]').inputValue(), value);
    };
    await change(custom.name,custom.id);
    await page.screenshot({path:"qa/arxiv-settings.png"});
    await change("不放入文件夹","");
    assert.equal((await get("/api/book-source/settings")).downloadFolders.fanqie, config.downloadFolders.fanqie);
    assert.deepEqual(errors, []);
    console.log(engine, "arXiv search, filters, pagination, detail, compact layout and persisted folder choices passed.");
  } finally {
    await browser.close();
    await folder({operation:"downloadFolder", provider:"arxiv", id:dest});
    await folder({operation:"remove", id:custom.id});
  }
})().catch(error => { console.error(error); process.exitCode=1; });
