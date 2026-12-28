// Run against a disposable demo profile with server.py --demo.
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const { chromium, webkit } = require("playwright");

(async () => {
  const [base, engine = "webkit"] = process.argv.slice(2);
  assert.equal((await (await fetch(base + "/api/formats")).json()).demo, true);
  const browser = await { chromium, webkit }[engine].launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1200, height: 760 } });
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    page.setDefaultTimeout(7500);
    const dialog = page.locator("#export-dialog");
    const open = async id => {
      const card = page.locator(".library-book").filter({ has: page.locator('[data-read="' + id + '"]') });
      await card.locator(".book-more").click({ force: true });
      await page.locator("#book-export").click();
      await dialog.waitFor();
    };
    const capture = async name => {
      assert(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth));
      if (process.env.CAPTURE) await dialog.screenshot({ path: "qa/export-" + name + ".png" });
    };
    const download = async (button = "#export-txt") => {
      const [file] = await Promise.all([
        page.waitForEvent("download"), page.locator(button).press("Enter"),
      ]);
      const title = await page.locator("#export-book-title").textContent();
      if (button === "#export-txt") assert.equal(file.suggestedFilename(), title + ".txt");
      return fs.readFile(await file.path());
    };
    await page.goto(base + "/#/library");
    await open("demo-a");
    await capture("epub");
    const text = (await download()).toString();
    assert(text.startsWith("第一章 清晨\n"));
    assert(text.includes("第六章 归来"));
    assert(!text.includes("原创演示封面"));
    assert.equal((await download("#export-submit")).subarray(0, 2).toString(), "PK");
    await page.keyboard.press("Escape");
    await open("demo-b");
    assert((await download()).toString().startsWith("第1卷 示例分卷\n第1章 示例章节"));
    await page.keyboard.press("Escape");
    await open("demo-c");
    await page.setViewportSize({ width: 360, height: 530 });
    const pages = page.locator("#export-pages");
    await pages.fill("888");
    await page.locator("#export-txt").click();
    await dialog.getByText(/页码超出/).waitFor();
    await capture("range");
    await pages.fill("2");
    const pdf = (await download()).toString();
    assert(pdf.includes("2. A simple relation") && !pdf.includes("1. Concepts"));
    await page.keyboard.press("Escape");
    await open("demo-e");
    await page.locator("#export-txt").click();
    await dialog.getByText("没有可导出的文字。").waitFor();
    await capture("scan");
    assert(await page.locator("#export-submit").isEnabled());
    assert.deepEqual(errors, []);
    console.log(engine, "book exports passed");
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
