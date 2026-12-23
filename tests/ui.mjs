import { chromium } from "playwright";
import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import assert from "node:assert/strict";

const after = process.argv[2] === "after";
const baseURL = "http://127.0.0.1:3081";
const password = randomBytes(18).toString("hex");
const email = "owner@example.test";
const browser = await chromium.launch();
const page = await browser.newPage({ baseURL });
page.setDefaultTimeout(12000);
const errors = [];
page.on("pageerror", e => errors.push(e.message));
const go = async path => {
  const response = await page.goto(path);
  assert.equal(response.status(), 200, path);
  await page.evaluate(() => document.fonts.ready);
};
const fill = (name, value) => page.locator('[name="' + name + '"]:visible').first().fill(value);
const click = label => page.getByRole("button", { name: label, exact: true }).first().click();
const shot = name => page.screenshot({path: "evidence/" + name + ".png", animations: "disabled"});
const post = async (path, form) => {
  const res = await page.request.post(path, {form, headers: {Origin: baseURL}});
  assert.ok(res.ok(), path + " " + res.status());
  return new URL(res.url()).pathname;
};
try {
  await post("/setup", {setup_token: process.env.OPENDEPLOY_SETUP_TOKEN, name:"Owner", email, password});
  await post("/logout", {});
  await go("/login");
  await shot("login");
  await fill("email", email);
  await fill("password", password);
  await page.locator('form[action="/login"] button[type=submit],form[action="/login"] button:not([type])').first().click();
  await page.waitForURL("**/home");
  const metrics = {};
  for (const path of ["/app.js","/style.css","/theme.js","/search?q=api"]) {
    const start = performance.now();
    const res = await page.request.get(path);
    assert.ok(res.ok());
    metrics[path] = { bytes: (await res.body()).length, ms: performance.now()-start };
  }
  const cdp = await page.context().newCDPSession(page);
  await go("/projects");
  metrics.projectsLoadMs = await page.evaluate(() => performance.getEntriesByType("navigation")[0].duration);
  metrics.heapBytes = (await cdp.send("Runtime.getHeapUsage")).usedSize;
  writeFileSync("evidence/metrics.json", JSON.stringify(metrics,null,2));
  await shot("empty");
  if (after) {
    await page.locator(".create summary").first().click();
    await shot("create");
    await page.keyboard.press("Escape");
    await page.locator(".create summary").first().click();
    await fill("name","Storefront");
    await page.keyboard.press("Enter");
    await page.waitForURL(/\/projects\/[^/]+$/);
  } else {
    await go(await post("/projects",{name:"Storefront",description:""}));
  }
  const project = new URL(page.url()).pathname;
  const rename = page.locator('form[action$="/rename"]').filter({has:page.locator('[name=description]')}).first();
  await rename.locator("[name=name]").fill("Checkout");
  await rename.locator("button").click();
  await page.getByRole("heading",{name:"Checkout",exact:true}).first().waitFor();
  await page.getByText("New environment",{exact:true}).first().click();
  await page.locator('form[action$="/environments"] [name=name]').fill("staging");
  await click("Create environment");
  await page.waitForLoadState("load");
  const routes = ["/home","/projects",project,"/deploy","/applications","/databases","/compose","/servers","/jobs","/account","/git-accounts","/members","/overview"];
  for (const route of routes) {
    await go(route);
    for (const theme of ["dark","light"]) {
      await page.evaluate(t => document.documentElement.dataset.theme = t, theme);
      for (const width of [360,390,768,1024,1366,1440,1920]) {
        await page.setViewportSize({width,height:900});
        if ([390,1440].includes(width)) await shot((route===project?"project":route.slice(1))+"-"+width+"-"+theme);
        if (after && await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1))
          errors.push(route+" overflows at "+width);
      }
    }
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
