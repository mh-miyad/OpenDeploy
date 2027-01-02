// Drives the interface of a running server in Chromium: first owner (or sign-in), the main pages,
// a project, and a passkey made and used with Chromium's virtual authenticator.
//
//   BASE_URL                              http://localhost:3081; an IP address cannot hold passkeys
//   OWNER_EMAIL, OWNER_PASSWORD           signs in, on a server that has an owner; otherwise it creates one
//   HEADED=1                              shows the browser
//   DOCKER                                how to reach the Docker of the server, if not with "docker"
//   SQL                                   a command that runs the SQL after it on the server's database;
//                                         without it, the pages for connected Git accounts are left out
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";

const baseURL = process.env.BASE_URL || "http://localhost:3081";
const isNew = !process.env.OWNER_EMAIL;
const email = process.env.OWNER_EMAIL || "owner@example.test";
const password = process.env.OWNER_PASSWORD || `Aa1!${randomBytes(18).toString("hex")}`;
const mark = randomBytes(3).toString("hex");

mkdirSync("evidence", { recursive: true });
const browser = await chromium.launch({ headless: !process.env.HEADED });
const page = await browser.newPage({ baseURL, viewport: { width: 1366, height: 850 } });
page.setDefaultTimeout(20000);
const errors = [];
page.on("pageerror", (e) => errors.push(`${new URL(page.url()).pathname}: ${e.message}`));
// The made-up Git accounts of this test cannot list repositories.
page.on("response", (r) => r.status() >= 500 && !/get\w+Repositories/.test(r.url()) && errors.push(`${r.status()} ${r.url()}`));

const shot = (name) => page.screenshot({ path: `evidence/${name}.png`, animations: "disabled" });
const arrives = (path) => page.waitForURL((url) => url.pathname.startsWith(path));

const cdp = await page.context().newCDPSession(page);
await cdp.send("WebAuthn.enable");
const { authenticatorId } = await cdp.send("WebAuthn.addVirtualAuthenticator", {
	options: {
		protocol: "ctap2",
		transport: "internal",
		hasResidentKey: true,
		hasUserVerification: true,
		isUserVerified: true,
		automaticPresenceSimulation: true,
	},
});

// Git accounts normally arrive after a sign-in at the Git host, so these are written into the database.
const showsGitAccounts = async (application) => {
	const [command, ...first] = process.env.SQL.split(" ");
	const hosts = [
		["GitHub", "github", '"githubPrivateKey", "githubInstallationId"'],
		["GitLab", "gitlab", "access_token, refresh_token"],
		["Gitea", "gitea", "access_token, refresh_token"],
		["Bitbucket", "bitbucket", '"appPassword", "apiToken"'],
	];
	for (const [, kind, columns] of hosts) {
		const id = `${kind}-${mark}`;
		execFileSync(command, [
			...first,
			`insert into git_provider ("gitProviderId", name, "providerType", "createdAt", "organizationId", "userId")
			   select '${id}', 'My ${kind}', '${kind}', now()::text, organization_id, user_id from member limit 1;
			 insert into ${kind} ("${kind}Id", "gitProviderId", ${columns}) values ('${id}', '${id}', 'x', 'x')`,
		]);
	}
	await page.goto(application);
	await page.getByRole("button", { name: "Repository", exact: true }).click();
	const main = page.getByRole("main");
	for (const [label, kind] of hosts) {
		await main.getByRole("combobox").first().click();
		await page.getByRole("option", { name: label }).click();
		await main.getByRole("combobox").filter({ hasText: /^Select a \w+ Account$/i }).click();
		await page.getByRole("option", { name: `My ${kind}` }).click();
	}
	await shot("git-accounts");
};

const signOut = async () => {
	await page.getByRole("button", { name: "Account menu" }).click();
	await page.getByRole("menuitem", { name: "Log out" }).click();
	await page.getByRole("button", { name: "Sign in with passkey" }).waitFor();
};

try {
	if (isNew) {
		await page.goto("/setup");
		await page.locator('input[name="name"]').fill("Test");
		await page.locator('input[name="lastName"]').fill("Owner");
		await page.locator('input[name="email"]').fill(email);
		await page.locator('input[name="password"]').fill(password);
		await page.locator('input[name="confirmPassword"]').fill(password);
		await page.getByRole("button", { name: "Create account" }).click();
	} else {
		await page.goto("/");
		await page.getByPlaceholder("you@example.com").fill(email);
		await page.locator('input[type="password"]').fill(password);
		await page.locator('form button[type="submit"]').click();
	}
	await arrives("/home");
	if (isNew) await page.getByText("Welcome to OpenDeploy, Test").waitFor();

	for (const path of [
		"/home",
		"/projects",
		"/services",
		"/infrastructure",
		"/models",
		"/settings/profile",
		"/settings/server",
		"/settings/users",
		"/settings/ssh-keys",
		"/settings/git-providers",
		"/settings/registry",
		"/settings/destinations",
		"/settings/certificates",
		"/settings/notifications",
		"/settings/tags",
	]) {
		await page.goto(path);
		await page.getByRole("button", { name: "Account menu" }).waitFor();
		await page.waitForLoadState("networkidle", { timeout: 8000 }).catch(() => {});
		await shot(path.slice(1).replaceAll("/", "-"));
	}

	await page.goto("/projects");
	const name = `ui-test-${mark}`;
	await page.getByRole("button", { name: "Create Project" }).first().click();
	await page.getByRole("dialog").locator('input[name="name"]').fill(name);
	await page.getByRole("dialog").getByRole("button", { name: "Create", exact: true }).click();
	await page.getByText(name).first().waitFor();
	await shot("project");

	const temporary = mkdtempSync(join(tmpdir(), "drop-"));
	try {
		const site = join(temporary, "dist");
		const title = `Drop ${mark}`;
		const write = (text) =>
			writeFileSync(join(site, "index.html"), `<title>${title}</title><p>${text}</p><script src="/assets/app.js"></script>`);
		mkdirSync(join(site, "assets"), { recursive: true });
		writeFileSync(join(site, "assets", "app.js"), "");
		// Large enough to be sent in several pieces.
		const large = randomBytes(3 * 1024 * 1024);
		writeFileSync(join(site, "assets", "large.bin"), large);
		const [command, ...first] = (process.env.DOCKER || "docker").split(" ");
		const docker = (...args) => execFileSync(command, [...first, ...args], { encoding: "utf8" }).trim();
		const inside = (...command) => {
			const [container] = docker("ps", "-q", "--filter", `name=drop-${mark}`).split("\n");
			return docker("exec", container, ...command);
		};
		const serves = (path) => inside("wget", "-qO-", `http://127.0.0.1:3000${path}`);
		const live = () => page.getByText(`${title} is live`).waitFor({ timeout: 150000 });

		write("one");
		await page.goto("/home");
		await page.getByLabel("Folder to deploy").setInputFiles(site);
		await live();
		await page.getByText("Recognised as: Static files").waitFor();
		await shot("drop");
		assert.match(serves("/an/address/of/the/app"), /<p>one</);
		const sum = createHash("sha256").update(large).digest("hex");
		assert.ok(inside("sha256sum", "/site/assets/large.bin").startsWith(sum));

		write("two");
		await page.getByRole("button", { name: "Drop something else" }).click();
		await page.getByLabel("Folder to deploy").setInputFiles(site);
		await page.getByRole("button", { name: `Update ${title}` }).click();
		await live();
		assert.match(serves("/"), /<p>two</);

		const own = new URL(
			await page.getByRole("link", { name: "Use your own domain" }).getAttribute("href"),
			baseURL,
		);
		write("three");
		await page.goto(`${own.pathname}?environmentId=${own.searchParams.get("environmentId")}&service=${own.searchParams.get("service")}`);
		await page.getByText("Drop the new version here").waitFor();
		await page.getByLabel("Folder to deploy").setInputFiles(site);
		await page.getByText(`The new version of ${title} is live`).waitFor({ timeout: 150000 });
		await shot("new-version");
		assert.match(serves("/"), /<p>three</);

		if (process.env.SQL) {
			const environmentId = own.searchParams.get("environmentId");
			const answer = await page.request.post("/api/trpc/application.create", {
				headers: { origin: baseURL },
				data: { json: { name: "Git", appName: `git-${mark}`, environmentId } },
			});
			const { applicationId } = (await answer.json()).result.data.json;
			await showsGitAccounts(`${own.pathname}?environmentId=${environmentId}&service=${applicationId}`);
		}
	} finally {
		rmSync(temporary, { recursive: true });
	}

	await page.goto("/settings/profile");
	await page.getByRole("button", { name: "Manage passkeys" }).click();
	const dialog = page.getByRole("dialog");
	const passkey = `key-${mark}`;
	await dialog.locator("#passkey-name").fill(passkey);
	await dialog.getByRole("button", { name: "Add Passkey" }).click();
	await dialog.getByText(passkey).waitFor();
	const { credentials } = await cdp.send("WebAuthn.getCredentials", { authenticatorId });
	assert.equal(credentials.length, 1, "the browser holds the new passkey");
	await shot("passkey-added");
	await page.keyboard.press("Escape");

	await signOut();
	await page.getByRole("button", { name: "Sign in with passkey" }).click();
	await arrives("/home");
	await page.getByRole("button", { name: "Account menu" }).waitFor();
	await shot("passkey-signed-in");

	// A server that is tested again must not collect passkeys.
	await page.goto("/settings/profile");
	await page.getByRole("button", { name: "Manage passkeys" }).click();
	await dialog.getByText(passkey).waitFor();
	const trash = page.locator("button:has(svg[class*=trash])");
	await dialog.locator("div").filter({ hasText: passkey }).filter({ has: trash }).last().locator(trash).click();
	await page.getByRole("alertdialog").getByRole("button", { name: "Confirm" }).click();
	await dialog.getByText(passkey).waitFor({ state: "detached" });

	assert.deepEqual(errors, []);
	console.log("The interface works, and the passkey signs in.");
} catch (e) {
	await shot("failure");
	console.log(errors.join("\n"));
	throw e;
} finally {
	await browser.close();
}
