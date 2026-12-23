import { chromium } from "playwright";
import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import { provider,sql } from "./ui-provider.mjs";
import assert from "node:assert/strict";

const after = process.argv[2] === "after";
const baseURL = "http://127.0.0.1:3081";
const password = randomBytes(18).toString("hex");
const email = "owner@example.test";
const browser = await chromium.launch();
const page = await browser.newPage({ baseURL });
page.setDefaultTimeout(12000);
let fixture;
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
  const count = () => Number(sql("select coalesce(sum(calls),0) from pg_stat_statements where dbid=(select oid from pg_database where datname=current_database()) and query not like '%pg_stat_statements%'"));
  const startCount=count();
  await go("/projects");
  metrics.projectsStatements = count()-startCount;
  metrics.projectsLoadMs = await page.evaluate(() => performance.getEntriesByType("navigation")[0].duration);
  metrics.heapBytes = (await cdp.send("Runtime.getHeapUsage")).usedSize;
  writeFileSync("evidence/metrics.json", JSON.stringify(metrics,null,2));
  await shot("empty");
  if (after) {
    await page.locator(".create summary").first().click();
    await shot("create");
    await page.keyboard.press("Escape");
    await page.locator(".create summary").first().click();
    await fill("name","   ");
    await fill("description","Retained on errors");
    await page.keyboard.press("Enter");
    await page.locator("dialog[open] [role=alert]").waitFor();
    assert.equal(await page.locator("dialog[open] [name=description]").inputValue(),"Retained on errors");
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
  if (after) {
    const env = sql("select \"environmentId\" from environment where name='production' limit 1");
    await go("/projects");
    await fillProjectFilter();
    async function fillProjectFilter() {
      const filter = page.getByLabel("Search projects");
      await filter.fill("not present");
      assert.equal(await page.locator(".projects .tile:visible").count(),0);
      await filter.fill("checkout");
      await click("List view");
      assert.equal(await page.locator(".projects.rows .tile:visible").count(),1);
    }
    await page.keyboard.press("Control+k");
    await page.getByLabel("Search workspace").fill("checkout");
    await page.locator("#commands [role=option]").filter({hasText:"Checkout"}).waitFor();
    await shot("palette");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await page.waitForURL(baseURL+project);
    await page.locator("[data-environment]").selectOption({label:"staging"});
    await page.waitForURL(/\?environment=[^&]+/);
    assert.equal(await page.locator("[data-environment-id]:visible").count(),1);
    await page.locator("[data-theme-switch]").click();
    const theme=await page.locator("html").getAttribute("data-theme");
    await page.reload();
    assert.equal(await page.locator("html").getAttribute("data-theme"),theme);
    await page.setViewportSize({width:360,height:800});
    await page.getByRole("button",{name:"Menu",exact:true}).click();
    await page.locator("#menu:popover-open").waitFor();
    await page.keyboard.press("Escape");
    await page.setViewportSize({width:1366,height:900});
    fixture = await provider();
    const waitJob = async status => {
      await page.waitForURL(/\/jobs\/[^/]+$/,{timeout:30000});
      await page.locator('#job-log[data-status="'+status+'"]').waitFor({timeout:150000});
      assert.ok(!(await page.locator("#job-log").textContent()).includes("disposable-fixture"));
    };
    const launch = async (branch,name,expected)=>{
      await go("/deploy?environment="+env);
      await page.locator("select[name=account]").selectOption("fixture-account");
      await click("Continue");
      await fill("repository","TEAM/STO");
      await page.locator("#git-repositories [role=option]").filter({hasText:"team/store"}).waitFor();
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("Enter");
      await page.waitForFunction(()=>document.querySelector("input[name=branch]").value==="main");
      await page.locator("input[name=branch]").fill(branch.slice(-2));
      await page.locator("#git-branches [role=option]").filter({hasText:branch}).waitFor();
      await shot("picker-"+name);
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("Enter");
      await click("Continue");
      await fill("name",name);
      await page.locator("[name=build_type]").selectOption("dockerfile");
      await fill("port","8080");
      await page.locator("[name=address]").uncheck();
      await click("Continue");
      await click("Back");
      assert.equal(await page.locator("input[name=name]").inputValue(),name);
      await click("Continue");
      await shot("review-"+name);
      await click("Deploy Application");
      await waitJob(expected);
      await shot("deployment-"+expected);
    };
    await launch("release/ui","shop","done");
    await page.locator(".viewer input[type=search]").fill("Branch");
    assert.match(await page.locator("#job-log").textContent(),/release\/ui/);
    await page.locator('a[href$="#deployments"]').click();
    await page.locator("#tab-deployments.on").waitFor();
    const app = new URL(page.url()).pathname;
    await go(app+"#general");
    await shot("application");
    await click("Redeploy");
    await waitJob("done");
    await go(app+"/domains#new");
    await fill("host","shop.example.test");
    await page.locator("dialog[open] [name=https]").selectOption("off");
    await fill("port","8080");
    await click("Add domain");
    await page.getByRole("link",{name:"shop.example.test"}).first().waitFor();
    await shot("domains");
    await launch("broken","failure","error");
    await click("Retry deployment");
    await page.locator("dialog[open] button[value=yes]").click();
    await waitJob("error");
    await go("/databases?environment="+env+"#new");
    await page.locator("input[value=redis]").check();
    await fill("name","cache");
    await shot("database-editor");
    await click("Create and deploy");
    await waitJob("done");
    assert.equal(sql('select count(*) from redis where "externalPort" is not null'),"0");
    await go("/databases");
    await page.getByRole("link",{name:"cache",exact:true}).click();
    await shot("database");
    await go(project);
    await shot("services");
    await go("/servers/local");
    await shot("server");
    await post("/members/create",{email:"member@example.test",password,role:"member",name:"Member"});
    await post("/organizations",{name:"Second"});
    await go("/projects");
    assert.equal(await page.locator(".projects .tile").count(),0);
    await page.locator(".organization select").selectOption({label:"My Organization"});
    await page.waitForURL("**/home");
    await post("/logout",{});
    await post("/login",{email:"member@example.test",password});
    await go("/projects");
    assert.equal(await page.locator(".create").count(),0);
    assert.equal((await page.request.get(project)).status(),403);
    assert.equal((await page.request.get("/deploy/catalog?account=fixture-account&page=1")).status(),403);
    assert.deepEqual(await (await page.request.get("/search/commands?q=checkout")).json(),[]);
    await shot("member");
  }
  assert.deepEqual(errors, []);
} finally {
  fixture?.close();
  await browser.close();
}
