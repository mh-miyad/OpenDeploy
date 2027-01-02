// Deploys a small real model from the Ollama library, puts a chat on top of it, and asks it something.
// Runs after tests/ui.mjs on the same server.
//
//   BASE_URL, OWNER_EMAIL, OWNER_PASSWORD   a server that has an owner
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { chromium } from "playwright";

const baseURL = process.env.BASE_URL;
mkdirSync("evidence", { recursive: true });
const browser = await chromium.launch({ headless: !process.env.HEADED });
const page = await browser.newPage({ baseURL, viewport: { width: 1366, height: 950 } });
page.setDefaultTimeout(30000);
const errors = [];
page.on("pageerror", (e) => errors.push(`${new URL(page.url()).pathname}: ${e.message}`));
page.on("response", (r) => r.status() >= 500 && errors.push(`${r.status()} ${r.url()}`));
const shot = (name) => page.screenshot({ path: `evidence/ai-${name}.png`, animations: "disabled" });
const ask = async (kind, name, json) => {
	const answer = await (kind === "query"
		? page.request.get(`/api/trpc/${name}?input=${encodeURIComponent(JSON.stringify({ json }))}`)
		: page.request.post(`/api/trpc/${name}`, { headers: { origin: baseURL }, data: { json } }));
	assert.ok(answer.ok(), `${name}: ${await answer.text()}`);
	return (await answer.json()).result.data.json;
};

try {
	await page.goto("/");
	await page.getByPlaceholder("you@example.com").fill(process.env.OWNER_EMAIL);
	await page.locator('input[type="password"]').fill(process.env.OWNER_PASSWORD);
	await page.locator('form button[type="submit"]').click();
	await page.waitForURL(/home/);

	await page.goto("/models?deploy=true");
	const dialog = page.getByRole("dialog");
	await dialog.getByText("Recommended").waitFor();
	const choose = async (label, option) => {
		await dialog.getByRole("combobox", { name: label }).click();
		await page.getByRole("option", { name: option, exact: true }).click();
		// The dialog is hidden from roles until the list is gone.
		await page.getByRole("listbox").waitFor({ state: "detached" });
		await dialog.waitFor();
	};
	const listed = async () => {
		await dialog.getByText("Looking for models that fit").waitFor({ state: "detached", timeout: 90000 });
		return dialog.locator("label[for^='model-']:not([for='model-host'])").allInnerTexts();
	};
	const own = 3;
	for (const from of ["Hugging Face", "Ollama"]) {
		await choose("From", from);
		const orders = [];
		for (const order of ["Most used", "Newest"]) {
			await choose("Show first", order);
			const found = (await listed()).slice(own).map((text) => text.replaceAll("\n", " | "));
			console.log(`\n${from}, ${order}: ${found.length}\n  ${found.join("\n  ")}`);
			assert.ok(found.length >= 5, `${from} lists models`);
			assert.ok(found.every((text) => !/uncensored|abliterat|heretic|llava|codellama/i.test(text)));
			orders.push(found.join());
			await dialog.getByRole("heading", { name: "All models" }).scrollIntoViewIfNeeded();
			await shot(`${from}-${order}`.toLowerCase().replaceAll(" ", "-"));
		}
		assert.notEqual(orders[0], orders[1]);
	}

	const search = dialog.getByRole("searchbox", { name: "Search models" });
	await search.fill("https://huggingface.co/nvidia/NVIDIA-Nemotron-Labs-Dory2.0-4B-GGUF");
	await dialog.getByText("This kind of model is too new for OpenDeploy").waitFor();
	await search.fill("ollama run nemotron-3-nano:4b");
	await dialog.getByText("This model only runs inside Ollama").waitFor({ timeout: 90000 });
	await search.fill("ollama run gemma3:1b");
	await dialog.getByText("Gemma3 1B").click({ timeout: 90000 });
	await dialog.getByRole("switch", { name: "Public API address" }).click();
	await dialog.getByRole("switch", { name: "Read answers aloud" }).click();
	await choose("Language of the voice", "Spanish");
	await shot("ready-to-deploy");
	await dialog.getByRole("button", { name: "Deploy", exact: true }).click();
	await page.getByRole("dialog").getByText("Recommended").waitFor({ state: "detached" });
	await page.keyboard.press("Escape");

	const row = page.getByRole("main").getByRole("listitem").filter({ hasText: "Gemma3 1B" });
	await row.getByText(/^(Starting|Downloading)/).first().waitFor();
	await shot("starting");
	const began = Date.now();
	await row.getByText("Ready", { exact: true }).waitFor({ timeout: 900000 });
	console.log(`\nready after ${Math.round((Date.now() - began) / 1000)} s`);
	await shot("ready");

	await page.getByRole("button", { name: "New chat" }).click();
	await dialog.getByLabel("Name", { exact: true }).fill("Shop helper");
	await dialog
		.getByLabel("What it knows", { exact: true })
		.fill("We sell handmade shoes.\nDelivery costs $5 and takes two days.\nWe are closed on Sunday.");
	await dialog.getByLabel("Websites", { exact: true }).fill("https://shop.example.com");
	await dialog.getByRole("switch", { name: "Read answers aloud" }).click();
	await dialog.getByRole("button", { name: "Save", exact: true }).click();
	await page.getByRole("button", { name: "Try it" }).click();

	const chat = page.locator("#opendeploy-agent");
	await chat.getByPlaceholder("Write your question").fill("How much does delivery cost?");
	const asked = Date.now();
	await chat.getByRole("button", { name: "Send", exact: true }).click();
	await chat.getByRole("button", { name: "Listen" }).waitFor({ timeout: 180000 });
	const answer = await chat.locator(".message:not(.mine)").last().innerText();
	console.log(`answer after ${((Date.now() - asked) / 1000).toFixed(1)} s: ${answer}`);
	assert.match(answer, /5/);
	await shot("chat");

	const { agents, installed } = await ask("query", "agents.overview", null);
	const agent = `/api/agent/${agents[0].agentId}`;
	const spoken = await page.request.post(`${agent}/speak`, { headers: { origin: baseURL }, data: { text: "Hola, ¿en qué puedo ayudar?" } });
	assert.equal(spoken.headers()["content-type"], "audio/wav", await spoken.text().then((t) => t.slice(0, 200)));
	assert.ok((await spoken.body()).length > 20000, "there is something to hear");
	const question = { messages: [{ role: "user", content: "Hello" }] };
	const elsewhere = await page.request.post(`${agent}/chat`, { headers: { origin: "https://other.example" }, data: question });
	assert.equal(elsewhere.status(), 403);

	await ask("mutate", "compose.delete", { composeId: installed[0].composeId, deleteVolumes: true });
	await page.goto("/models");
	await page.getByText("Its model was deleted").waitFor({ timeout: 90000 });
	await page.getByText("Start with a model").waitFor();
	await shot("model-deleted");
	await page.getByRole("button", { name: "Delete Shop helper" }).click();
	await page.getByRole("alertdialog").getByRole("button", { name: "Confirm" }).click();
	await page.getByText("Chats on your websites").waitFor({ state: "detached" });

	assert.deepEqual(errors, []);
	console.log("A model from Ollama runs, answers on a website and speaks.");
} catch (e) {
	await shot("failure");
	console.log(errors.join("\n"));
	throw e;
} finally {
	await browser.close();
}
