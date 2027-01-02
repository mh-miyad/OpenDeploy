// The right half of the screen: a person who opens the panel, makes an account and looks around.
import { existsSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { chromium } from "playwright";

const product = process.argv[2];
const S = "/tmp/stage/";
const base = `http://localhost:${product === "coolify" ? 8000 : 3000}`;
const pages = { dokploy: ["/dashboard/projects", "/dashboard/monitoring", "/dashboard/docker"], coolify: ["/projects", "/servers", "/settings"], opendeploy: ["/projects", "/home", "/models"] }[product];
const mail = "alex@example.com", password = `Aa1!${randomBytes(9).toString("hex")}`;
const until = async (name) => {
	while (!existsSync(S + name)) await new Promise((r) => setTimeout(r, 200));
};
const browser = await chromium.launch({ headless: false, args: ["--window-position=960,0", "--window-size=960,1080", "--no-first-run", "--test-type", "--hide-crash-restore-bubble"] });
const context = await browser.newContext({ viewport: null });
const page = await context.newPage();
page.setDefaultTimeout(60000);
const shot = (name) => page.screenshot({ path: `out/${product}-${name}.png` });
const write = async () => {
	const names = ["Alex", "Morgan"];
	for (const input of await page.locator("form input:visible").all()) {
		const type = (await input.getAttribute("type")) ?? "text";
		const about = await input.evaluate((i) => [i.type, i.name, i.id, i.placeholder, i.autocomplete, ...[...i.labels ?? []].map((l) => l.textContent)].join(" "));
		if (["checkbox", "hidden", "submit"].includes(type)) continue;
		await input.click();
		await input.fill("");
		await input.pressSequentially(type === "password" ? password : /mail/i.test(about) ? mail : names.shift() ?? "Alex", { delay: 25 });
	}
	await page.locator('form button[type="submit"]:visible').first().click();
};
const opening = {};
try {
	await page.setContent(`<body style="margin:0;height:100vh;display:grid;place-items:center;font:600 30px sans-serif;background:#f6f6f8;color:#111">Waiting for the installation</body>`);
	await until("ready");
	await page.goto(product === "dokploy" ? `${base}/` : `${base}/register`, { waitUntil: "load" });
	await page.locator('form input[type="password"]:visible').first().waitFor();
	await page.waitForTimeout(1200);
	await shot("1-register");
	await write();
	await page.waitForTimeout(5000);
	if (await page.locator('form input[type="password"]:visible').count()) {
		await shot("2-login");
		await write();
		await page.waitForTimeout(5000);
	}
	await shot("3-first-page");
	if (await page.locator('form input[type="password"]:visible').count()) throw new Error("No account was made");
	writeFileSync(`${S}login`, `${mail} ${password}`);
	writeFileSync(`${S}signed-in`, "");
	await until("loaded");
	for (const path of pages) {
		const times = [];
		for (let i = 0; i < 4; i++) {
			const began = Date.now();
			await page.goto(base + path, { waitUntil: "load" });
			if (i) times.push(Date.now() - began);
		}
		opening[path] = times.sort((a, b) => a - b)[1];
		await page.waitForTimeout(2500);
		await shot(`4${path.replaceAll("/", "-")}`);
	}
} catch (e) {
	await shot("failure");
	console.log(e.message.slice(0, 1500));
	process.exitCode = 1;
} finally {
	writeFileSync(`out/${product}-pages.json`, JSON.stringify(opening, null, 1));
	writeFileSync(`${S}signed-in`, "");
	writeFileSync(`${S}done`, "");
	await page.waitForTimeout(2500);
	await browser.close();
}
