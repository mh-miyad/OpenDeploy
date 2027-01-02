// Deploys a real SQL Server and a Valkey from a Compose file, as people paste them, and connects to
// both with the addresses that the Connection tab shows. Runs after tests/ui.mjs on the same server.
//
//   BASE_URL, OWNER_EMAIL, OWNER_PASSWORD   a server that has an owner
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { chromium } from "playwright";

const baseURL = process.env.BASE_URL;
const SQL_SERVER = "mcr.microsoft.com/mssql/server:2022-latest";
const password = "Sh0rt@pass;1";
mkdirSync("evidence", { recursive: true });
const browser = await chromium.launch({ headless: !process.env.HEADED });
const page = await browser.newPage({ baseURL, viewport: { width: 1366, height: 1000 } });
page.setDefaultTimeout(30000);
const errors = [];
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

	await ask("mutate", "compose.deploy", { composeId });
	await healthy();
	await page.getByRole("tab", { name: "Connection" }).click({ timeout: 60000 });
	await page.getByText("SQL Server: internal connection").waitFor();
	await page.getByText("Valkey: internal connection").waitFor();
	await page.getByText("Exposed to the internet").waitFor();
	await page.getByText("this one is short").waitFor();
	assert.equal(await page.getByText("Not exposed").count(), 1);
	assert.ok(!(await page.getByRole("main").innerText()).includes("Sh0rt"), "the password is hidden");
	await shot("sql-server");
	await page.getByRole("button", { name: "Show secrets" }).first().click();
	await page.getByText(password, { exact: true }).waitFor();

	const read = async () => (await ask("query", "compose.databaseLinks", { composeId })).find((d) => d.label === "SQL Server");
	const before = await read();
	assert.equal(before.host, "mssql");
	assert.match(before.publicLinks[0].value, /^Server=203\.0\.113\.7,1433;/);
	const inside = before.links[0].value;
	sql(inside, `${appName}_default`, "create database shop; exec('use shop; create table t(n int); insert t values (42)')");
	assert.throws(() => sql(inside, "dokploy-network", "select 1"), "other apps cannot reach it yet");
	sql(before.publicLinks[0].value.replace("203.0.113.7", "127.0.0.1"), "host", "select 1");

	await page.getByRole("button", { name: "Let other apps connect" }).first().click();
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
	await page.getByText("Server=mssql-server,1433").first().waitFor();
	await shot("shared");
	console.log(docker("stats", "--no-stream", "--format", "{{.Name}} {{.MemUsage}}"));

	await ask("mutate", "compose.delete", { composeId, deleteVolumes: true });
	assert.deepEqual(errors, []);
	console.log("SQL Server and Valkey are reached with the addresses of the Connection tab.");
} catch (e) {
	await shot("failure");
	console.log(errors.join("\n"));
	throw e;
} finally {
	await browser.close();
}
