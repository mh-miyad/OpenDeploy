// Drives the interface of a running server in Chromium: first owner (or sign-in), the main pages,
// a project, an AI client that connects by signing in, and a passkey made and used with Chromium's
// virtual authenticator.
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
import { chromium, request } from "playwright";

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

// Does what Claude does after "Connect": finds the sign-in by itself, opens it in a browser that is
// signed out, and comes back with a code.
const connectsAnApp = async () => {
	await page.goto("/settings/profile");
	const mcp = page.getByRole("switch", { name: "Turn on MCP" });
	if ((await mcp.getAttribute("aria-checked")) !== "true") await mcp.click();
	await page.getByLabel("Address").waitFor();
	await page.getByRole("region", { name: "AI clients (MCP)" }).screenshot({ path: "evidence/mcp-card.png" });

	const app = await request.newContext({ baseURL });
	const ask = (token, method = "tools/list") =>
		app.post("/api/mcp", {
			headers: {
				accept: "application/json, text/event-stream",
				...(token && { authorization: `Bearer ${token}` }),
			},
			data: { jsonrpc: "2.0", id: 1, method, params: {} },
		});
	const refused = await ask();
	assert.equal(refused.status(), 401);
	const [, about] = refused.headers()["www-authenticate"].match(/resource_metadata="([^"]+)"/);
	const resource = await (await app.get(about)).json();
	assert.equal(resource.resource, `${baseURL}/api/mcp`);
	const server = await (
		await app.get(`${resource.authorization_servers[0]}/.well-known/oauth-authorization-server`)
	).json();
	const name = `App ${mark}`;
	const registered = await app.post(server.registration_endpoint, {
		data: { client_name: name, redirect_uris: ["http://localhost/callback"] },
	});
	assert.equal(registered.status(), 201);
	const { client_id } = await registered.json();

	const back = "http://localhost:49321/callback";
	const verifier = randomBytes(32).toString("base64url");
	const address = (changed = {}) =>
		`${server.authorization_endpoint}?${new URLSearchParams({
			client_id,
			redirect_uri: back,
			response_type: "code",
			code_challenge: createHash("sha256").update(verifier).digest("base64url"),
			code_challenge_method: "S256",
			state: mark,
			scope: "mcp",
			resource: resource.resource,
			...changed,
		})}`;
	const stranger = await app.get(address({ redirect_uri: "https://example.com/" }), { maxRedirects: 0 });
	assert.equal(stranger.status(), 400, "a code never goes to an address that the app did not register");

	const other = await browser.newContext({ viewport: { width: 1366, height: 850 } });
	await other.route(`${new URL(back).origin}/**`, (route) => route.fulfill({ body: "Connected" }));
	const person = await other.newPage();
	person.setDefaultTimeout(20000);
	person.on("pageerror", (e) => errors.push(`${new URL(person.url()).pathname}: ${e.message}`));
	await person.goto(address());
	await person.getByPlaceholder("you@example.com").fill(email);
	await person.locator('input[type="password"]').fill(password);
	await person.locator('form button[type="submit"]').click();
	await person.getByText(`Connect ${name} to OpenDeploy?`).waitFor();
	await person.getByText("localhost:49321").waitFor();
	await person.screenshot({ path: "evidence/mcp-consent.png", animations: "disabled" });
	await person.getByRole("button", { name: "Allow", exact: true }).click();
	await person.waitForURL(`${back}?**`);
	const answer = new URL(person.url()).searchParams;
	await other.close();
	assert.equal(answer.get("state"), mark);
	assert.equal(answer.get("iss"), server.issuer);

	const exchange = (form) => app.post(server.token_endpoint, { form: { client_id, ...form } });
	const redeem = (code_verifier) =>
		exchange({
			grant_type: "authorization_code",
			code: answer.get("code"),
			redirect_uri: back,
			code_verifier,
			resource: resource.resource,
		});
	const first = await redeem(verifier);
	assert.equal(first.status(), 200);
	const tokens = await first.json();
	assert.equal((await (await redeem(verifier)).json()).error, "invalid_grant", "a code works once");

	const { result } = await (await ask(tokens.access_token)).json();
	assert.ok(result.tools.length > 20, "the app sees the tools");
	const elsewhere = await app.get("/api/project.all", { headers: { "x-api-key": tokens.access_token } });
	assert.equal(elsewhere.status(), 401, "the token only opens MCP");

	const renewed = await exchange({ grant_type: "refresh_token", refresh_token: tokens.refresh_token });
	const { access_token } = await renewed.json();
	assert.equal((await ask(access_token)).status(), 200);

	await page.goto("/settings/profile");
	const connection = page.getByRole("listitem").filter({ hasText: name });
	await connection.scrollIntoViewIfNeeded();
	await shot("mcp-connected");
	await connection.getByRole("button", { name: "Disconnect" }).click();
	await page.getByRole("alertdialog").getByRole("button", { name: "Confirm" }).click();
	await connection.waitFor({ state: "detached" });
	assert.equal((await ask(access_token)).status(), 401, "a disconnected app is out at once");
	const late = await exchange({ grant_type: "refresh_token", refresh_token: (await renewed.json()).refresh_token });
	assert.equal((await late.json()).error, "invalid_grant");
	await app.dispose();
};

// Someone who was invited and has no rights yet, and another website that uses the cookies of the owner.
const keepsOthersOut = async (service, container) => {
	const change = async (name, json) => {
		const answer = await page.request.post(`/api/trpc/${name}`, { headers: { origin: baseURL }, data: { json } });
		assert.equal(answer.status(), 200, name);
	};
	const upload = async (origin) => {
		const answer = await page.request.post("/api/files/upload?place=none&path=/&name=a.txt", { headers: { origin }, data: "a" });
		return answer.status();
	};
	assert.equal(await upload("https://other.example"), 403);
	assert.equal(await upload(baseURL), 400, "the page itself gets as far as the missing place");

	const account = { email: `member-${mark}@example.test`, password };
	await change("user.createUserWithCredentials", { ...account, role: "member" });
	const other = await browser.newContext({ baseURL });
	const signedIn = await other.request.post("/api/auth/sign-in/email", { headers: { origin: baseURL }, data: account });
	assert.equal(signedIn.status(), 200);
	const { id } = (await signedIn.json()).user;
	const status = async (path) => (await other.request.get(path)).status();
	assert.equal(await status("/api/me"), 200);
	assert.equal(await status(`/api/trpc/serverCare.status?input=${encodeURIComponent('{"json":{}}')}`), 403);
	for (const path of ["", "/local", "/local/docker/containers", "/local/networks", "/local/security", "/local/health", "/local/files"])
		assert.equal(await status(`/api/servers${path}`), 403, `a member reads servers${path}`);

	await change("user.assignPermissions", { id, accessedServices: [service] });
	const person = await other.newPage();
	await person.goto("/");
	await person.getByRole("button", { name: "Account menu" }).waitFor();
	await person.evaluate(
		([containerId, serviceId]) => {
			const query = new URLSearchParams({ containerId, serviceId, activeWay: "sh" });
			const socket = new WebSocket(`${location.origin.replace("http", "ws")}/docker-container-terminal?${query}`);
			socket.binaryType = "arraybuffer";
			window.terminal = { socket, text: "" };
			socket.onmessage = ({ data }) => {
				window.terminal.text += typeof data === "string" ? data : new TextDecoder().decode(data);
			};
		},
		[container, service],
	);
	const shows = (text) =>
		person.waitForFunction((text) => window.terminal.text.includes(text), text, { timeout: 40000 });
	await person.waitForFunction(() => window.terminal.socket.readyState === 1);
	await person.evaluate(() => window.terminal.socket.send("echo $((40 + 2))-works\n"));
	await shows("42-works");
	await change("user.assignPermissions", { id, accessedServices: [] });
	await shows("no longer have access");

	// Each try comes from another computer, all at the same moment.
	const guess = async (from, password) => {
		const stranger = await request.newContext({ baseURL });
		const answer = await stranger.post("/api/auth/sign-in/email", {
			headers: { origin: baseURL, "x-forwarded-for": from },
			data: { email: account.email, password },
		});
		await stranger.dispose();
		return answer.status();
	};
	const guesses = await Promise.all(Array.from({ length: 30 }, (_, i) => guess(`203.0.113.${i + 1}`, "Wrong-1234")));
	assert.equal(guesses.filter((status) => status === 401).length, 5, "a hundred computers get five tries");
	assert.equal(await guess("203.0.113.99", password), 429);
	const back = await other.request.post("/api/auth/sign-in/email", { headers: { origin: baseURL }, data: account });
	assert.equal(back.status(), 200, "the browser of the member still gets in");
	await other.close();
};

// Changes the machine it runs on: packages, swap and caches. The restart is left out.
const caresForTheServer = async () => {
	const root = (command) => execFileSync("sudo", ["sh", "-c", command], { encoding: "utf8" }).trim();
	const version = (name) => root(`dpkg-query -W -f '\${Version}' ${name}`);
	root("apt-mark hold $(dpkg-query -W -f '${Package} ' | sed 's/ tzdata / /') >/dev/null; apt-get -qq update");
	root("DEBIAN_FRONTEND=noninteractive apt-get install -qq -y --allow-downgrades tzdata=$(apt-cache madison tzdata | tail -n 1 | cut -d'|' -f2)");
	const old = version("tzdata");
	const docker = root("apt-mark showhold | grep -E '^(docker|containerd)' | xargs apt-mark unhold >/dev/null; docker --version");

	await page.goto("/infrastructure/local/care");
	const guide = page.locator(".driver-popover");
	await guide.getByText("Look after your server here").waitFor();
	await guide.getByRole("button", { name: "Next" }).click();
	await guide.getByText("Once a month is a good habit").waitFor();
	await shot("care-guide");
	await page.keyboard.press("Escape");
	await guide.waitFor({ state: "detached" });
	await page.getByText("1 update is waiting").waitFor();
	await shot("care");

	const ends = async (text) => {
		await page.getByText(text).waitFor({ timeout: 180000 });
		await shot(`care-${text.split(" ").at(-1).replace(".", "")}`);
		await page.getByRole("button", { name: "Close" }).last().click();
	};
	await page.getByRole("button", { name: "Do everything for me" }).click();
	await page.getByRole("button", { name: "Start", exact: true }).click();
	await ends("MB of memory is free again.");
	await page.getByText("The system is up to date.").waitFor();
	assert.notEqual(version("tzdata"), old);
	assert.equal(root("docker --version"), docker, "Docker is left alone");
	assert.doesNotMatch(root("apt-mark showhold"), /docker|containerd/, "Docker can be updated later");

	const resize = async (size, answer) => {
		await page.getByLabel("Size of the extra memory").click();
		await page.getByRole("option", { name: size }).click();
		await page.getByRole("button", { name: /^(Add|Change)$/ }).click();
		await page.getByRole("alertdialog").getByRole("button", { name: "Confirm" }).click();
		await ends(answer);
	};
	await resize("1 GB", "The server has 1 GB of extra memory now.");
	assert.match(root("grep '^/swapfile ' /proc/swaps"), /\b1048572\b/);
	assert.equal(root("grep -c '^/swapfile ' /etc/fstab"), "1");
	await resize("None", "The extra memory is removed.");
	assert.equal(root("grep -c '^/swapfile ' /proc/swaps /etc/fstab | paste -sd,"), "/proc/swaps:0,/etc/fstab:0");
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
		const container = () => docker("ps", "-q", "--filter", `name=drop-${mark}`).split("\n")[0];
		const inside = (...command) => docker("exec", container(), ...command);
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
		if (isNew) await keepsOthersOut(own.searchParams.get("service"), container());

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

	await connectsAnApp();
	if (process.env.GITHUB_ACTIONS) await caresForTheServer();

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
	console.log("The interface works, an AI client connects, and the passkey signs in.");
} catch (e) {
	await shot("failure");
	console.log(errors.join("\n"));
	throw e;
} finally {
	await browser.close();
}
