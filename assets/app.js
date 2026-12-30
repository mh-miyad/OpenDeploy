const element = (name, props = {}, ...children) => {
	const node = Object.assign(document.createElement(name), props);
	node.append(...children);
	return node;
};

const agreed = new WeakSet();
document.addEventListener("submit", (event) => {
	const form = event.target;
	const button = event.submitter;
	const question = form.dataset.confirm;
	if (question && !agreed.has(form)) {
		event.preventDefault();
		const cancel = element("button", {
			className: "quiet",
			value: "",
			textContent: "Cancel",
		});
		const go = element("button", {
			value: "yes",
			className: button?.classList.contains("danger") ? "danger" : "",
			textContent: button?.textContent.trim() || "Continue",
		});
		const dialog = element(
			"dialog",
			{ ariaLabel: question },
			element(
				"form",
				{ method: "dialog", className: "plain" },
				element("h2", { textContent: question }),
				element("div", { className: "actions" }, cancel, go),
			),
		);
		dialog.addEventListener("close", () => {
			dialog.remove();
			if (dialog.returnValue !== "yes") {
				button?.focus({ preventScroll: true });
				return;
			}
			agreed.add(form);
			form.requestSubmit(button);
			agreed.delete(form);
		});
		document.body.append(dialog);
		dialog.showModal();
		cancel.focus();
		return;
	}
	if (event.defaultPrevented || form.method !== "post") return;
	if (form.dataset.busy) { event.preventDefault(); return; }
    form.dataset.busy = "true";
    form.setAttribute("aria-busy", "true");
    const silent = "passkey" in form.dataset || "step" in form.dataset || form.closest("#menu");
	if (button && !silent && document.getElementById("menu")) {
		sessionStorage.setItem("sent", button.textContent.trim());
	}
	// Later, because a disabled button would not be sent with the form.
	setTimeout(() => {
		if (button && !form.dataset.passkey) { button.disabled = true; button.dataset.pending = "true"; }
	});
});
// A page that comes back from the history would keep its buttons switched off.
addEventListener("pageshow", (event) => {
	if (!event.persisted) return;
	for (const form of document.querySelectorAll("form[data-busy]")) {
        delete form.dataset.busy;
        form.removeAttribute("aria-busy");
    }
    for (const button of document.querySelectorAll("form button[data-pending]")) {
        delete button.dataset.pending;
		button.disabled = false;
	}
});

const sent = sessionStorage.getItem("sent");
sessionStorage.removeItem("sent");
if (
	sent &&
	document.getElementById("menu") &&
	!location.pathname.startsWith("/jobs/")
) {
	const toast = element("div", {
		className: "toast",
		role: "status",
		textContent: sent.startsWith("Save") ? "Saved" : `Done: ${sent}`,
	});
	document.body.append(toast);
	setTimeout(() => toast.remove(), 4000);
}

const back = document.querySelector("[data-back]");
if (back && history.length > 1) {
	back.hidden = false;
	back.addEventListener("click", () => history.back());
}

const themeSwitch = document.querySelector("[data-theme-switch]");
if (themeSwitch) {
	themeSwitch.hidden = false;
	themeSwitch.addEventListener("click", () => {
		const root = document.documentElement;
		const dark = root.dataset.theme
			? root.dataset.theme === "dark"
			: matchMedia("(prefers-color-scheme: dark)").matches;
		root.dataset.theme = dark ? "light" : "dark";
		localStorage.setItem("theme", root.dataset.theme);
	});
}

const tabs = [...document.querySelectorAll("a[data-tab]")];
if (tabs.length > 0) {
	const key = `tab:${location.pathname}`;
	const settingsSections = ["source", "build", "storage", "networking", "advanced"];
	const open = (name) => {
		const section = settingsSections.includes(name)
			? name
			: settingsSections.includes(name?.slice(9))
				? name.slice(9)
				: null;
		const settings = Boolean(section) || name === "settings";
		const target = settings ? "advanced" : name;
		const panel = settings
			? document.getElementById("tab-advanced") || document.getElementById("tab-settings")
			: null;
		if (settings && !panel) return;
		if (!settings && !tabs.some((tab) => tab.dataset.tab === name)) return;
		const chosenTab =
			settings &&
			!tabs.some((tab) => tab.dataset.tab === "advanced") &&
			tabs.some((tab) => tab.dataset.tab === "settings")
				? "settings"
				: target;
		for (const tab of tabs) {
			const chosen = tab.dataset.tab === chosenTab;
			document
				.getElementById(`tab-${tab.dataset.tab}`)
				?.classList.toggle("on", chosen);
			if (chosen) tab.setAttribute("aria-current", "page");
			else tab.removeAttribute("aria-current");
		}
		if (settings) panel.classList.add("on");
		sessionStorage.setItem(key, target);
		if (section)
			document.getElementById(`settings-${section}`)?.scrollIntoView();
	};
	for (const tab of tabs) {
		tab.addEventListener("click", (event) => {
			if (event.ctrlKey || event.metaKey || event.shiftKey) return;
			event.preventDefault();
			history.replaceState(null, "", tab.hash);
			open(tab.dataset.tab);
		});
	}
	// Saving a form comes back without the part of the address that names the tab.
	open(location.hash.slice(1) || sessionStorage.getItem(key));
	addEventListener("hashchange", () => open(location.hash.slice(1)));
}
document.querySelector(".tabs [aria-current]")?.scrollIntoView({
	block: "nearest",
	inline: "center",
});

for (const select of document.querySelectorAll("[data-autosubmit]")) {
	select.addEventListener("change", () => select.form.requestSubmit());
}

document.addEventListener("click", event => {
    const link = event.target.closest('a[href*="#"]');
    if (link && link.pathname===location.pathname && link.hash && !event.metaKey && !event.ctrlKey && !link.hasAttribute("data-tab")) {
        const target = tabs.find(tab => tab.hash===link.hash);
        if (target) {event.preventDefault();target.click();}
    }
});
for (const figure of document.querySelectorAll("[data-chart]")) {
	const { times, series } = JSON.parse(figure.dataset.chart);
	const plot = figure.querySelector(".plot");
	const cursor = plot.querySelector(".cursor");
	const tip = plot.querySelector(".tip");
	const last = times.length - 1;
	let at = last;

	const hide = () => {
		cursor.hidden = true;
		tip.hidden = true;
	};
	const show = (index) => {
		at = Math.min(last, Math.max(0, index));
		const x = (at / last) * plot.clientWidth;
		const rows = [document.createElement("div")];
		rows[0].textContent = times[at];
		series.forEach((line, i) => {
			const row = document.createElement("div");
			const key = document.createElement("i");
			key.className = `key s${i + 1}`;
			const value = document.createElement("strong");
			value.textContent = line.values[at];
			row.append(key, value, ` ${line.name}`);
			rows.push(row);
		});
		tip.replaceChildren(...rows);
		cursor.hidden = false;
		tip.hidden = false;
		cursor.style.left = `${x}px`;
		const right = x + 10 + tip.offsetWidth <= plot.clientWidth;
		tip.style.left = `${right ? x + 10 : Math.max(-60, x - 10 - tip.offsetWidth)}px`;
	};
	plot.addEventListener("pointermove", (event) => {
		const box = plot.getBoundingClientRect();
		show(Math.round(((event.clientX - box.left) / box.width) * last));
	});
	plot.addEventListener("pointerleave", hide);
	plot.addEventListener("focus", () => show(at));
	plot.addEventListener("blur", hide);
	plot.addEventListener("keydown", (event) => {
		const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
		if (!step) return;
		event.preventDefault();
		show(at + step);
	});
}

const toBytes = (text) =>
	Uint8Array.from(
		atob(text.replaceAll("-", "+").replaceAll("_", "/")),
		(c) => c.charCodeAt(0),
	);
const toText = (buffer) =>
	btoa(String.fromCharCode(...new Uint8Array(buffer)))
		.replaceAll("+", "-")
		.replaceAll("/", "_")
		.replaceAll("=", "");

const send = async (url, options) => {
	const response = await fetch(url, { method: "POST", ...options });
	const answer = await response.json();
	if (!response.ok) throw new Error(answer.error);
	return answer;
};
const sendJson = (url, body) =>
	send(url, {
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(body),
	});

const addPasskey = async (form) => {
	const options = await send(form.action, {
		body: new URLSearchParams(new FormData(form)),
	});
	options.challenge = toBytes(options.challenge);
	options.user.id = toBytes(options.user.id);
	for (const known of options.excludeCredentials) known.id = toBytes(known.id);
	const { response } = await navigator.credentials.create({
		publicKey: options,
	});
	return sendJson("/account/passkeys", {
		client: toText(response.clientDataJSON),
		attestation: toText(response.attestationObject),
		transports: response.getTransports?.() ?? [],
	});
};

const usePasskey = async (form) => {
	const options = await send(form.action);
	options.challenge = toBytes(options.challenge);
	const { id, response } = await navigator.credentials.get({
		publicKey: options,
	});
	return sendJson("/login/passkey", {
		id,
		client: toText(response.clientDataJSON),
		data: toText(response.authenticatorData),
		signature: toText(response.signature),
		invitation: form.dataset.invitation ?? "",
	});
};

for (const form of document.querySelectorAll("[data-passkey]")) {
	const message = form.querySelector("[role=alert]");
	const button = form.querySelector("button");
	if (!window.PublicKeyCredential) {
		form.hidden = false;
		document.querySelector(".auth-divider")?.removeAttribute("hidden");
		if (button) button.disabled = true;
		if (message) {
			message.textContent =
				"This browser offers passkeys only on pages with HTTPS.";
			message.hidden = false;
		}
		continue;
	}
	form.hidden = false;
	document.querySelector(".auth-divider")?.removeAttribute("hidden");
	form.addEventListener("submit", async (event) => {
		event.preventDefault();
		message.hidden = true;
		button.disabled = true;
		try {
			const work = form.dataset.passkey === "add" ? addPasskey : usePasskey;
			location.href = (await work(form)).next;
		} catch (error) {
			message.textContent =
				error.name === "NotAllowedError"
					? "Cancelled, or no passkey was found."
					: error.name === "InvalidStateError"
						? "This device already has a passkey for your account."
						: error.message;
			message.hidden = false;
		}
		button.disabled = false;
	});
}
