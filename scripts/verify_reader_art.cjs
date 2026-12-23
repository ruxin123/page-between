// Usage: node scripts/verify_reader_art.cjs http://127.0.0.1:PORT [webkit|chromium]
const assert = require("node:assert/strict");
const { webkit, chromium } = require("playwright");

(async () => {
  const [base, engine = "webkit"] = process.argv.slice(2);
  assert.equal((await (await fetch(base + "/api/formats")).json()).demo, true);
  const browser = await { webkit, chromium }[engine].launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(6500);
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    const prefs = { tocOpen: true, textMode: "pages" }, bookPrefs = {};
    await page.route("**/api/state", async route => {
      if (route.request().method() === "GET") {
        const state = await (await route.fetch()).json();
        return route.fulfill({ json: { ...state, prefs, bookPrefs, positions: {}, bookmarks: [] } });
      }
      const patch = route.request().postDataJSON();
      Object.assign(prefs, patch.prefs);
      for (const [id, changes] of Object.entries(patch.bookPrefs || {})) {
        bookPrefs[id] = { ...bookPrefs[id], ...changes };
      }
      await route.fulfill({ json: {} });
    });
    const find = selector => page.locator(selector);
    const ready = () => find('#reading-viewport[aria-busy="false"]').waitFor();
    const go = async id => {
      await page.goto(base + "/#/read/demo-" + id);
      await ready();
    };
    const geometry = () => page.evaluate(() => {
      const flow = document.getElementById("text-paper");
      return [flow.parentElement.dataset.pages, flow.style.transform, flow.scrollWidth,
        document.getElementById("chapter-body").getBoundingClientRect().top];
    });
    await go("b");
    for (const name of ["skyway", "crossing", "headwaters", "boathouse", "viaduct"]) {
      const art = find(".lake-" + name);
      await art.waitFor();
      assert.equal(await art.getAttribute("aria-hidden"), "true");
      assert.equal(await art.evaluate(el => getComputedStyle(el).pointerEvents), "none");
    }
    const paper = await find("#text-host").boundingBox();
    const left = await find(".lake-headwaters").boundingBox();
    const right = await find(".lake-boathouse").boundingBox();
    assert(left.x + left.width <= paper.x && right.x >= paper.x + paper.width);
    const list = find("#toc-list");
    await list.evaluate(el => {
      const item = el.querySelector(".toc-item");
      for (let i = 0; i < 100; i++) el.append(item.cloneNode(true));
    });
    await find(".lake-viaduct").waitFor({ state: "hidden" });
    assert(await list.evaluate(el => el.scrollHeight > el.clientHeight));
    await find("#toc-search").fill("not-a-real-chapter");
    await find("#toc-list .empty-state").waitFor();
    await find(".lake-viaduct").waitFor();
    await find("#toc-search").fill("");
    await find("#toc-close").click();
    await ready();
    await find("#next-button").click();
    await find("#text-paper").evaluate(el => {
      if (!el.style.transform.startsWith("translateX(-")) throw Error("Expected a second page");
    });
    await find("#reader-settings-open").click();
    const before = await geometry();
    const toggle = find('#quick-settings [data-pref="readerArt"]');
    await toggle.press("Space");
    await find(".reader.without-art").waitFor();
    assert.deepEqual(await geometry(), before);
    assert(!await find(".lake-crossing").isVisible());
    assert(!await find(".lake-boathouse").isVisible());
    await page.reload();
    await ready();
    assert.equal(bookPrefs["demo-b"].readerArt, false);
    assert(!await find(".lake-skyway").isVisible());
    await find("#reader-settings-open").click();
    await toggle.check();
    await find("#reader-settings-close").click();
    await find("#reading-viewport").focus();
    await page.keyboard.press("f");
    await find(".reader.focused").waitFor();
    assert(!await find(".lake-crossing").isVisible());
    assert(!await find(".lake-boathouse").isVisible());
    await page.keyboard.press("Escape");
    await find(".lake-crossing").waitFor();
    await page.setViewportSize({ width: 340, height: 640 });
    assert(!await find(".lake-skyway").isVisible());
    assert(!await find(".lake-headwaters").isVisible());
    await page.setViewportSize({ width: 1440, height: 900 });
    await go("a");
    await find("#epub-frame").waitFor();
    await find(".lake-boathouse").waitFor();
    assert.equal(await page.frameLocator("#epub-frame").locator(".lake").count(), 0);
    await go("c");
    await find(".pdf-page").first().waitFor();
    assert(!await find(".lake-boathouse").isVisible());
    assert.deepEqual(errors, []);
    console.log(engine, "reader artwork, pagination, TOC, preferences and focus passed");
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
