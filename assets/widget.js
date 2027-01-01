(() => {
	const script = document.currentScript;
	const id = script?.dataset.agent;
	if (!id || window.openDeployAgent === id) return;
	window.openDeployAgent = id;

	const openAtOnce = script.dataset.open === "yes";
	const base = `${new URL(script.src).origin}/api/agent/${encodeURIComponent(id)}`;
	const memory = `opendeploy-agent-${id}`;
	const bangla = /^bn/i.test(document.documentElement.lang || navigator.language);
	const words = bangla
		? {
				open: "চ্যাট খুলুন",
				close: "চ্যাট বন্ধ করুন",
				write: "আপনার প্রশ্ন লিখুন",
				send: "পাঠান",
				fresh: "নতুন কথোপকথন",
				listen: "শুনুন",
				failed: "উত্তর আসেনি। আবার চেষ্টা করুন।",
				hint: "উত্তর একটি AI দেয়, ভুল হতে পারে।",
			}
		: {
				open: "Open the chat",
				close: "Close the chat",
				write: "Write your question",
				send: "Send",
				fresh: "New conversation",
				listen: "Listen",
				failed: "No answer arrived. Please try again.",
				hint: "Answers come from an AI and can be wrong.",
			};

	const css = `
:host { all: initial; }
* { box-sizing: border-box; font-family: system-ui, "Noto Sans Bengali", sans-serif; }
button { border: 0; background: none; color: inherit; cursor: pointer; padding: 0; }
button:focus-visible, textarea:focus-visible { outline: 2px solid var(--color); outline-offset: 2px; }
svg { display: block; width: 22px; height: 22px; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
.launch { position: fixed; right: 20px; bottom: 20px; z-index: 2147483000; width: 56px; height: 56px; border-radius: 50%;
	display: grid; place-items: center; background: var(--color); color: var(--on); box-shadow: 0 6px 20px rgb(0 0 0 / .25); }
.box { position: fixed; right: 20px; bottom: 88px; z-index: 2147483000; width: min(370px, calc(100vw - 40px));
	height: min(560px, calc(100dvh - 110px)); display: flex; flex-direction: column; overflow: hidden; border-radius: 14px;
	background: #fff; color: #18181b; box-shadow: 0 12px 40px rgb(0 0 0 / .25); font-size: 15px; line-height: 1.5; }
.box[hidden] { display: none; }
header { display: flex; align-items: center; gap: 12px; padding: 12px 16px; background: var(--color); color: var(--on); }
header strong { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 16px; }
.log { flex: 1; overflow-y: auto; overscroll-behavior: contain; padding: 16px; display: flex; flex-direction: column; gap: 10px; }
.message { max-width: 85%; padding: 8px 12px; border-radius: 12px; background: #f1f1f3; align-self: flex-start;
	white-space: pre-wrap; overflow-wrap: anywhere; }
.mine { align-self: flex-end; background: var(--color); color: var(--on); }
.trouble { background: #fef2f2; color: #991b1b; }
.waiting::after { content: "…"; }
.listen { align-self: flex-start; font-size: 13px; color: #52525b; text-decoration: underline; margin-top: -4px; }
.listen:disabled { opacity: .5; cursor: default; }
form { display: flex; align-items: flex-end; gap: 8px; padding: 10px 12px 4px; border-top: 1px solid #e4e4e7; }
textarea { flex: 1; resize: none; max-height: 110px; padding: 9px 12px; border: 1px solid #d4d4d8; border-radius: 10px;
	background: #fff; color: inherit; font-size: 16px; line-height: 1.4; }
.send { width: 40px; height: 40px; border-radius: 10px; display: grid; place-items: center; background: var(--color); color: var(--on); }
.send:disabled { opacity: .5; cursor: default; }
small { padding: 0 12px 8px; color: #71717a; font-size: 12px; }
@media (max-width: 480px) { .box { inset: 0; width: 100%; height: 100dvh; border-radius: 0; } .box:not([hidden]) + .launch { display: none; } }`;

	const shapes = {
		chat: "M21 12a8 8 0 0 1-8 8H4l2-3a8 8 0 1 1 15-5z",
		close: "M6 6l12 12M18 6L6 18",
		fresh: "M12 5v14M5 12h14",
		send: "M5 12h14M13 6l6 6-6 6",
	};
	const icon = (name) => {
		const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
		svg.setAttribute("viewBox", "0 0 24 24");
		svg.setAttribute("aria-hidden", "true");
		const path = document.createElementNS(svg.namespaceURI, "path");
		path.setAttribute("d", shapes[name]);
		svg.append(path);
		return svg;
	};
	const make = (tag, set = {}, ...children) => {
		const element = Object.assign(document.createElement(tag), set);
		element.append(...children);
		return element;
	};
	const button = (className, label, shape) => {
		const made = make("button", { type: "button", className, title: label }, icon(shape));
		made.setAttribute("aria-label", label);
		return made;
	};

	const readable = (color) => {
		const [r, g, b] = [1, 3, 5].map((at) => Number.parseInt(color.slice(at, at + 2), 16));
		return r * 0.299 + g * 0.587 + b * 0.114 > 160 ? "#18181b" : "#fff";
	};

	const post = (what, body) =>
		fetch(`${base}/${what}`, {
			method: "POST",
			credentials: "omit",
			headers: { "content-type": "application/json" },
			body: JSON.stringify(body),
		});

	const reason = async (response) => {
		const answer = await response.json().catch(() => null);
		return answer?.error || words.failed;
	};

	async function* events(response) {
		const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
		let rest = "";
		for (;;) {
			const { done, value } = await reader.read();
			if (done) return;
			const parts = (rest + value).split("\n\n");
			rest = parts.pop();
			for (const part of parts)
				if (part.startsWith("data: ")) yield JSON.parse(part.slice(6));
		}
	}

	const build = (looks) => {
		let messages = [];
		try {
			messages = JSON.parse(sessionStorage.getItem(memory)) || [];
		} catch {}
		const keep = () => {
			try {
				sessionStorage.setItem(memory, JSON.stringify(messages.slice(-30)));
			} catch {}
		};

		const host = make("div", { id: "opendeploy-agent" });
		host.style.setProperty("--color", looks.color);
		host.style.setProperty("--on", readable(looks.color));
		const root = host.attachShadow({ mode: "open" });

		const log = make("div", { className: "log" });
		log.setAttribute("role", "log");
		const field = make("textarea", { rows: 1, maxLength: 1000, placeholder: words.write });
		field.setAttribute("aria-label", words.write);
		const send = button("send", words.send, "send");
		send.type = "submit";
		const form = make("form", {}, field, send);
		const fresh = button("", words.fresh, "fresh");
		const close = button("", words.close, "close");
		const title = make("strong", { textContent: looks.name });
		const box = make("section", { className: "box", hidden: true },
			make("header", {}, title, fresh, close), log, form, make("small", { textContent: words.hint }));
		box.setAttribute("role", "dialog");
		box.setAttribute("aria-label", looks.name);
		const launch = button("launch", words.open, "chat");
		root.append(make("style", { textContent: css }), box, launch);

		let sound;
		const listen = (text) => {
			const read = make("button", { type: "button", className: "listen", textContent: words.listen });
			read.onclick = async () => {
				read.disabled = true;
				try {
					sound ||= new AudioContext();
					await sound.resume();
					const response = await post("speak", { text });
					if (!response.ok) throw new Error(await reason(response));
					const source = sound.createBufferSource();
					source.buffer = await sound.decodeAudioData(await response.arrayBuffer());
					source.connect(sound.destination);
					source.onended = () => (read.disabled = false);
					source.start();
				} catch (error) {
					read.disabled = false;
					read.title = error.message;
					read.textContent = words.failed;
				}
			};
			return read;
		};

		const show = (role, text) => {
			const line = make("div", { className: role === "user" ? "message mine" : "message", textContent: text });
			log.append(line);
			log.scrollTop = log.scrollHeight;
			return line;
		};
		const finish = (text) => {
			if (looks.speech) log.append(listen(text));
			log.scrollTop = log.scrollHeight;
		};
		const draw = () => {
			log.replaceChildren();
			if (looks.greeting) show("assistant", looks.greeting);
			for (const { role, content } of messages) {
				show(role, content);
				if (role === "assistant") finish(content);
			}
		};

		let round = 0;
		const ask = async (question) => {
			const mine = ++round;
			messages.push({ role: "user", content: question });
			show("user", question);
			const line = show("assistant", "");
			line.classList.add("waiting");
			send.disabled = true;
			let answer = "";
			try {
				const response = await post("chat", { messages });
				if (!response.ok) throw new Error(await reason(response));
				for await (const event of events(response)) {
					if (mine !== round) return;
					if (event.error) throw new Error(event.error);
					if (event.text) {
						answer += event.text;
						line.textContent = answer;
						log.scrollTop = log.scrollHeight;
					}
				}
				if (!answer) throw new Error(words.failed);
				messages.push({ role: "assistant", content: answer });
				keep();
				finish(answer);
			} catch (error) {
				if (mine !== round) return;
				messages.pop();
				line.classList.add("trouble");
				line.textContent = error instanceof TypeError ? words.failed : error.message;
				field.value ||= question;
			} finally {
				if (mine === round) {
					line.classList.remove("waiting");
					send.disabled = false;
				}
			}
		};

		form.onsubmit = (event) => {
			event.preventDefault();
			const question = field.value.trim();
			if (!question || send.disabled) return;
			field.value = "";
			ask(question);
		};
		field.onkeydown = (event) => {
			if (event.key !== "Enter" || event.shiftKey || event.isComposing) return;
			event.preventDefault();
			form.requestSubmit();
		};
		const toggle = (open) => {
			box.hidden = !open;
			launch.replaceChildren(icon(open ? "close" : "chat"));
			launch.setAttribute("aria-label", open ? words.close : words.open);
			launch.setAttribute("aria-expanded", open);
			(open ? field : launch).focus();
			log.scrollTop = log.scrollHeight;
		};
		launch.onclick = () => toggle(box.hidden);
		close.onclick = () => toggle(false);
		box.onkeydown = (event) => event.key === "Escape" && toggle(false);
		fresh.onclick = () => {
			round++;
			messages = [];
			send.disabled = false;
			keep();
			draw();
			field.focus();
		};

		draw();
		document.body.append(host);
		if (openAtOnce) toggle(true);
	};

	fetch(base, { credentials: "omit" })
		.then(async (response) => {
			if (!response.ok) throw new Error(await reason(response));
			return response.json();
		})
		.then((looks) => (document.body ? build(looks) : addEventListener("DOMContentLoaded", () => build(looks))))
		.catch((error) => console.warn(`OpenDeploy agent: ${error.message}`));
})();
