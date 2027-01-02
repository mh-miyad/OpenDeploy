// Deploys a real SQL Server and a Valkey from a Compose file, as people paste them, and connects to
// both with the addresses that the Connection tab shows. Then it runs the versions that the form for a
// new database offers. Runs after tests/ui.mjs on the same server.
//
//   BASE_URL, OWNER_EMAIL, OWNER_PASSWORD   a server that has an owner
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { createServer } from "node:http";
import { chromium } from "playwright";

const baseURL = process.env.BASE_URL;
const SQL_SERVER = "mcr.microsoft.com/mssql/server:2022-latest";
const password = "Sh0rt@pass;1";
mkdirSync("evidence", { recursive: true });
const browser = await chromium.launch({ headless: !process.env.HEADED });
const page = await browser.newPage({ baseURL, viewport: { width: 1366, height: 1000 } });
page.setDefaultTimeout(30000);
const errors = [];
let releases = [];
const releaseList = createServer((_, answer) => answer.end(JSON.stringify(releases)));
releaseList.listen(Number(new URL(process.env.UPDATE_URL).port), "127.0.0.1");
page.on("pageerror", (e) => errors.push(`${new URL(page.url()).pathname}: ${e.message}`));
page.on("response", (r) => r.status() >= 500 && errors.push(`${r.status()} ${r.url()}`));
const shot = (name) => page.screenshot({ path: `evidence/databases-${name}.png`, animations: "disabled" });
const ask = async (kind, name, json) => {
	const answer = await (kind === "query"
		? page.request.get(`/api/trpc/${name}?input=${encodeURIComponent(JSON.stringify({ json }))}`)
		: page.request.post(`/api/trpc/${name}`, { headers: { origin: baseURL }, data: { json } }));
	assert.ok(answer.ok(), `${name}: ${await answer.text()}`);
	return (await answer.json()).result.data.json;
};
const docker = (...args) => execFileSync("docker", args, { encoding: "utf8", timeout: 120000 });

const composeFile = `services:
  mssql:
    image: ${SQL_SERVER}
    container_name: mssql-server
    environment:
      ACCEPT_EULA: "Y"
      MSSQL_SA_PASSWORD: "${password}"
      MSSQL_PID: "Express"
    ports:
      - "1433:1433"
    volumes:
      - mssql_data:/var/opt/mssql
    healthcheck:
      test: ["CMD-SHELL", "/opt/mssql-tools18/bin/sqlcmd -S localhost -U sa -P \\"$$MSSQL_SA_PASSWORD\\" -C -Q \\"SELECT 1\\" || exit 1"]
      interval: 5s
      retries: 30
  cache:
    image: valkey/valkey:9-alpine
    command: ["valkey-server", "--requirepass", "a-long-password-for-valkey"]
volumes:
  mssql_data:
`;

/** Runs SQL from another container, with the parts of a .NET address. */
const sql = (address, network, query) => {
	const [, server, user] = /^Server=([^;]+);.*User Id=([^;]+);/.exec(address);
	const secret = /Password="((?:[^"]|"")*)"/.exec(address)[1].replaceAll('""', '"');
	return docker("run", "--rm", "--network", network, "-e", `SQLCMDPASSWORD=${secret}`, "--entrypoint", "/opt/mssql-tools18/bin/sqlcmd",
		SQL_SERVER, "-C", "-b", "-h", "-1", "-l", "10", "-S", server, "-U", user, "-Q", `set nocount on; ${query}`);
};
const healthy = async () => {
	for (let i = 0; i < 90; i++) {
		try {
			if (docker("inspect", "-f", "{{.State.Health.Status}}", "mssql-server").trim() === "healthy") return;
		} catch {}
		await new Promise((done) => setTimeout(done, 2000));
	}
	throw new Error("SQL Server did not become healthy");
};

try {
	await page.goto("/");
	await page.getByPlaceholder("you@example.com").fill(process.env.OWNER_EMAIL);
	await page.locator('input[type="password"]').fill(process.env.OWNER_PASSWORD);
	await page.locator('form button[type="submit"]').click();
	await page.waitForURL(/home/);

	await ask("mutate", "project.create", { name: "Databases" });
	const project = (await ask("query", "project.all", null)).find((p) => p.name === "Databases");
	const { environmentId } = project.environments[0];
	await ask("mutate", "compose.create", { name: "sql", appName: "sql", environmentId, composeType: "docker-compose", sourceType: "raw", composeFile });
	const environment = await ask("query", "environment.one", { environmentId });
	const { composeId, appName } = environment.compose[0];
	await ask("mutate", "settings.updateServerIp", { serverIp: "203.0.113.7" });
	await page.goto(`/project/${project.projectId}?environmentId=${environmentId}&service=${composeId}`);
	await page.getByRole("tab", { name: "General" }).waitFor();
	assert.equal(await page.getByRole("tab", { name: "Connection" }).count(), 0, "nothing runs yet");

	const update = page.getByRole("button", { name: "Update to 99.0.0" });
	assert.equal(await update.count(), 0);
	const assets = ["opendeploy-x86_64-linux", "SHA256SUMS"].map((name) => ({ name, browser_download_url: "http://127.0.0.1:9/" }));
	releases = [{ tag_name: "v99.0.0", assets }];
	const released = Date.now();
	const shown = update.waitFor({ timeout: 130000 }).then(() => Math.round((Date.now() - released) / 1000));

	await ask("mutate", "compose.deploy", { composeId });
	await healthy();
	console.log(`A release shows up on an open page after ${await shown} s.`);
	releases = [];
	await page.getByRole("tab", { name: "Connection" }).click({ timeout: 60000 });
	const server = page.getByRole("region", { name: "SQL Server (mssql)" });
	const cache = page.getByRole("region", { name: "Valkey (cache)" });
	await server.getByText("Exposed to the internet").waitFor();
	await server.getByText("this one is short").waitFor();
	await cache.getByText("Not exposed").waitFor();
	assert.ok(!(await page.getByRole("main").innerText()).includes("Sh0rt"), "the password is hidden");
	await shot("sql-server");
	await server.getByRole("button", { name: "Show secrets" }).click();
	await server.getByText(password, { exact: true }).waitFor();
	await server.scrollIntoViewIfNeeded();
	await shot("password-shown");

	const read = async () => (await ask("query", "compose.databaseLinks", { composeId })).find((d) => d.label === "SQL Server");
	const before = await read();
	assert.equal(before.host, "mssql");
	assert.match(before.publicLinks[0].value, /^Server=203\.0\.113\.7,1433;/);
	const inside = before.links[0].value;
	sql(inside, `${appName}_default`, "create database shop; exec('use shop; create table t(n int); insert t values (42)')");
	assert.throws(() => sql(inside, "dokploy-network", "select 1"), "other apps cannot reach it yet");
	sql(before.publicLinks[0].value.replace("203.0.113.7", "127.0.0.1"), "host", "select 1");

	await server.getByRole("button", { name: "Let other apps connect" }).click();
	await page.getByText("joins the shared network").first().waitFor();
	let after;
	for (let i = 0; i < 60 && !after?.shared; i++) {
		await new Promise((done) => setTimeout(done, 2000));
		after = await read();
	}
	assert.equal(after.host, "mssql-server");
	await healthy();
	const kept = sql(after.links[0].value, "dokploy-network", "select n from shop.dbo.t");
	assert.match(kept, /42/, "the data is still there, and another app reaches it");
	await server.getByText("Server=mssql-server,1433").waitFor();
	assert.equal(await cache.getByRole("button", { name: "Let other apps connect" }).count(), 1, "the other database stays private");
	await shot("shared");
	console.log(docker("stats", "--no-stream", "--format", "{{.Name}} {{.MemUsage}}"));

	await ask("mutate", "compose.delete", { composeId, deleteVolumes: true });
	while ((await ask("query", "environment.one", { environmentId })).compose.length) {
		await new Promise((done) => setTimeout(done, 1000));
	}

	await page.goto(`/project/${project.projectId}?environmentId=${environmentId}`);
	await page.getByText("Postgres, MySQL, MariaDB, Mongo, Redis or libSQL").click({ timeout: 60000 });
	const dialog = page.getByRole("dialog");
	const version = dialog.getByRole("combobox", { name: "Version" });
	const choose = async (name) => {
		await version.click();
		await page.getByRole("option", { name, exact: true }).click();
		await page.getByRole("listbox").waitFor({ state: "detached" });
	};
	assert.match(await version.innerText(), /^18/);
	await choose("16");
	await dialog.getByText("MongoDB", { exact: true }).click();
	assert.match(await version.innerText(), /^8/, "another database starts with its own version");
	await dialog.getByText("PostgreSQL", { exact: true }).click();
	await choose("19");
	await dialog.getByPlaceholder("My PostgreSQL").fill("Nineteen");
	await shot("version");
	await dialog.getByRole("button", { name: "Create" }).click();
	await dialog.waitFor({ state: "detached" });

	const common = (name) => ({ name, appName: name, environmentId, databasePassword: "a-long-password-1" });
	const wanted = [
		["postgres", "postgres:16", { databaseName: "app", databaseUser: "app" }],
		["mysql", "mysql:26", { databaseName: "app", databaseUser: "app", databaseRootPassword: "a-long-password-2" }],
		["mariadb", "mariadb:13", { databaseName: "app", databaseUser: "app", databaseRootPassword: "a-long-password-2" }],
		["mongo", "mongo:9", { databaseUser: "app" }],
		["redis", "redis:7", {}],
	];
	for (const [kind, dockerImage, more] of wanted) {
		await ask("mutate", `${kind}.create`, { ...common(`${kind}-v`), ...more, dockerImage });
	}
	const clients = {
		postgres: ["psql", "-U", null, "-Atc", "show server_version"],
		mysql: ["mysql", "-uroot", "-pa-long-password-2", "-Ne", "select version()"],
		mariadb: ["mariadb", "-uroot", "-pa-long-password-2", "-Ne", "select version()"],
		mongo: ["mongosh", "--quiet", "-u", "app", "-p", "a-long-password-1", "--eval", "db.version()"],
		redis: ["redis-server", "--version"],
	};
	// A file that the database writes into its folder. Redis writes none until it has something to save.
	const files = { postgres: "PG_VERSION", mysql: "ibdata1", mariadb: "ibdata1", mongo: "WiredTiger" };
	const containerOf = (name) => docker("ps", "-q", "--filter", `label=com.docker.swarm.service.name=${name}`).trim();
	const environmentNow = await ask("query", "environment.one", { environmentId });
	const made = [];
	for (const kind of Object.keys(clients)) {
		for (const row of environmentNow[kind]) made.push(await ask("query", `${kind}.one`, { [`${kind}Id`]: row[`${kind}Id`] }));
	}
	for (const [kind, image] of [["postgres", "postgres:19"], ...wanted]) {
		const { dockerImage, appName, databaseUser } = made.find((d) => d.dockerImage === image);
		const command = clients[kind].map((part) => part ?? databaseUser);
		let answer;
		for (let i = 0; i < 90 && !answer; i++) {
			try {
				answer = docker("exec", containerOf(appName), ...command).trim();
			} catch {
				await new Promise((done) => setTimeout(done, 2000));
			}
		}
		console.log(`${dockerImage}: ${answer}`);
		const major = dockerImage.split(":")[1];
		assert.match(answer ?? "", new RegExp(`(^|v=)${major}\\.`), `${dockerImage} runs`);
		const id = containerOf(appName);
		const mounts = JSON.parse(docker("inspect", "-f", "{{json .Mounts}}", id));
		const folder = mounts.find((m) => m.Name === `${appName}-data`)?.Destination;
		assert.ok(folder, `${dockerImage} has its own volume`);
		const kept = docker("exec", id, "ls", "-A", folder);
		if (files[kind]) assert.ok(kept.split("\n").includes(files[kind]), `${dockerImage} keeps its data in ${folder}: ${kept}`);
	}

	const databaseOf = (image) => made.find((d) => d.dockerImage === image);
	const settled = async (kind, id) => {
		for (let i = 0; i < 90; i++) {
			const now = await ask("query", `${kind}.one`, { [`${kind}Id`]: id });
			if (now.applicationStatus !== "running") {
				assert.equal(now.applicationStatus, "done");
				return now;
			}
			await new Promise((done) => setTimeout(done, 1000));
		}
		throw new Error(`${kind} is still being deployed`);
	};
	const { redisId, databasePassword } = databaseOf("redis:7");
	const ping = () => docker("run", "--rm", "--network", "host", "redis:7", "redis-cli", "--no-auth-warning", "-h", "127.0.0.1", "-a", databasePassword, "ping");
	await settled("redis", redisId);
	assert.throws(ping, "a new database is private");
	await page.goto(`/project/${project.projectId}?environmentId=${environmentId}&service=${redisId}`);
	await page.getByRole("tab", { name: "Connection" }).click();
	const access = page.getByRole("switch", { name: "Public access" });
	assert.equal(await access.isChecked(), false);
	await shot("public-off");
	await access.click();
	await page.getByText("Public access is on.").first().waitFor();
	const early = await page.request.post("/api/trpc/redis.saveExternalPort", { headers: { origin: baseURL }, data: { json: { redisId, externalPort: null } } });
	assert.equal(early.status(), 400, "nothing changes while the database restarts");
	assert.equal((await settled("redis", redisId)).externalPort, 6379);
	assert.equal(ping().trim(), "PONG");
	await page.getByText("redis://default:••••••••@203.0.113.7:6379").waitFor();
	assert.equal(await access.isChecked(), true);
	await shot("public-on");
	const field = page.getByRole("textbox", { name: "Port external port" });
	await field.fill(new URL(baseURL).port);
	await page.getByRole("button", { name: "Save", exact: true }).click();
	await page.getByText("is already in use on this server").first().waitFor();
	assert.equal(ping().trim(), "PONG", "a port that is taken does not stop the database");
	await access.click();
	await page.getByText("Public access is off.").first().waitFor();
	assert.equal((await settled("redis", redisId)).externalPort, null);
	assert.throws(ping, "nobody reaches it from outside any more");
	assert.equal(await access.isChecked(), false);

	const postgres = databaseOf("postgres:16");
	const { postgresId } = postgres;
	await ask("mutate", "postgres.saveExternalPort", { postgresId, externalPort: 0 });
	const { externalPort } = await settled("postgres", postgresId);
	assert.equal(externalPort, 15432, "the PostgreSQL of this machine has the usual port");
	let reply;
	for (let i = 0; i < 30 && !reply; i++) {
		try {
			reply = docker("run", "--rm", "--network", "host", "-e", `PGPASSWORD=${postgres.databasePassword}`, "postgres:16", "psql", "-h", "127.0.0.1", "-p", String(externalPort), "-U", postgres.databaseUser, "-d", "app", "-Atc", "select 42");
		} catch {
			await new Promise((done) => setTimeout(done, 1000));
		}
	}
	assert.equal(reply?.trim(), "42");
	assert.deepEqual(errors, []);
	console.log("SQL Server and Valkey are reached with the addresses of the Connection tab, and every chosen version runs.");
} catch (e) {
	await shot("failure");
	console.log(errors.join("\n"));
	throw e;
} finally {
	releaseList.close();
	await browser.close();
}
