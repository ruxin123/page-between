// Usage: node scripts/verify_lake.cjs http://127.0.0.1:PORT [webkit|chromium]
const assert = require("node:assert/strict");
const { webkit, chromium } = require("playwright");

(async () => {
  const [base, engine = "webkit"] = process.argv.slice(2);
  assert.equal((await (await fetch(base + "/api/formats")).json()).demo, true);
  const browser = await { webkit, chromium }[engine].launch();
  try {
    const page = await browser.newPage({ reducedMotion: "reduce" });
    page.setDefaultTimeout(7000);
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.route("**/api/state", async route => {
      if (route.request().method() !== "GET") return route.fulfill({ json: {} });
      const state = await (await route.fetch()).json();
      await route.fulfill({ json: { ...state, prefs: { theme: "paper" } } });
    });
    let populated = true;
    await page.route("**/api/library", async route => {
      const library = await (await route.fetch()).json();
      const folders = Array.from({length: populated ? 50 : 0}, (_, i) =>
        ({ id: "folder-" + i, name: "分类 " + i, books: [] }));
      await route.fulfill({json: { ...library, books: populated ? library.books : [], folders, jobs: [] }});
    });
    await page.route("**/api/book-source/query", route => {
      const {operation} = route.request().postDataJSON();
      return operation === "search"
        ? route.fulfill({status:503, json:{error:"书源暂时不可用"}})
        : route.fulfill({json:{rows:[], categories:[]}});
    });
    await page.goto(base + "/#/library");
    const find = locator => page.locator(locator);
    await find(".folder-landscape").first().waitFor();
    assert(!await find(".rail-inlet .lake").isVisible());
    await find("#library-search").fill("no-such-title-test");
    await find("#library-empty .lake-buoy").waitFor();
    await find("#empty-action").click();
    await find("#import-open").click();
    await find(".lake-flight").waitFor();
    assert.equal(await find(".lake-flight").evaluate(el => getComputedStyle(el).transitionDuration), "0s");
    await find("#drop-zone").evaluate(el => {
      const dataTransfer = new DataTransfer();
      dataTransfer.items.add(new File(["Chapter"], "test.txt", {type:"text/plain"}));
      el.dispatchEvent(new DragEvent("dragover", {dataTransfer, cancelable:true}));
      el.dispatchEvent(new DragEvent("drop", {dataTransfer, cancelable:true}));
    });
    await find(".import-file").waitFor();
    assert(!await find(".lake-flight").isVisible());
    assert(!await find(".lake-valley").isVisible());
    await page.keyboard.press("Escape");

    populated = false;
    await page.reload();
    await find("#library-empty").waitFor();
    assert(!await find("#library-empty .lake-buoy").isVisible());
    await find("#jobs-open").click();
    await find(".lake-anchorage").waitFor();
    await page.keyboard.press("Escape");
    await find("#book-source-open").click();
    await find(".source-browser .lake-buoy").waitFor();
    for (const width of [320, 390, 768, 990, 1360]) {
      await page.setViewportSize({width, height:760});
      await find(".source-query input").fill("test");
      assert(await find(".source-query input").evaluate(el => el.clientWidth > 55));
      assert(await find(".discovery-banner").evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    }
    await find(".source-query input").press("Enter");
    await page.getByText("书源暂时不可用").waitFor();
    assert.equal(await find(".source-browser .still-water").count(), 0);
    await page.goto(base + "/#/settings");
    for (const theme of ["sage", "blue", "night", "paper"]) {
      const button = find('#global-settings [data-theme="' + theme + '"]');
      await button.click();
      await page.waitForSelector('body[data-theme="' + theme + '"]');
      await button.locator(".theme-scene svg").waitFor();
    }
    assert(await page.evaluate(() => [...document.querySelectorAll("svg.lake")].every(node =>
      node.getAttribute("aria-hidden") === "true" && document.querySelector(node.firstElementChild.getAttribute("href")))));
    assert.deepEqual(errors, []);
    console.log(engine + " lake scenes, reduced motion, folder overflow, drag-and-drop, empty and error states passed.");
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
