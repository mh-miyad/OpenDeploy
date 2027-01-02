(() => {
	const script = document.currentScript;
	const id = script?.dataset.agent;
	if (!id || window.openDeployAgent === id) return;
	window.openDeployAgent = id;

	const openAtOnce = script.dataset.open === "yes";
	const base = `${new URL(script.src).origin}/api/agent/${encodeURIComponent(id)}`;
	const memory = `opendeploy-agent-${id}`;
	// The chat speaks the language of the page around it, not that of the browser.
	const texts = {
		en: ["Open the chat", "Close the chat", "Write your question", "Send", "New conversation", "Listen", "No answer arrived. Please try again.", "Answers come from an AI and can be wrong."],
		es: ["Abrir el chat", "Cerrar el chat", "Escribe tu pregunta", "Enviar", "Nueva conversación", "Escuchar", "No llegó ninguna respuesta. Inténtalo de nuevo.", "Las respuestas vienen de una IA y pueden ser incorrectas."],
		fr: ["Ouvrir le chat", "Fermer le chat", "Écrivez votre question", "Envoyer", "Nouvelle conversation", "Écouter", "Aucune réponse reçue. Veuillez réessayer.", "Les réponses viennent d'une IA et peuvent être fausses."],
		de: ["Chat öffnen", "Chat schließen", "Schreiben Sie Ihre Frage", "Senden", "Neues Gespräch", "Anhören", "Es kam keine Antwort. Bitte versuchen Sie es erneut.", "Die Antworten kommen von einer KI und können falsch sein."],
		pt: ["Abrir o chat", "Fechar o chat", "Escreva sua pergunta", "Enviar", "Nova conversa", "Ouvir", "Nenhuma resposta chegou. Tente novamente.", "As respostas vêm de uma IA e podem estar erradas."],
		it: ["Apri la chat", "Chiudi la chat", "Scrivi la tua domanda", "Invia", "Nuova conversazione", "Ascolta", "Nessuna risposta. Riprova.", "Le risposte vengono da un'IA e possono essere sbagliate."],
		nl: ["Chat openen", "Chat sluiten", "Schrijf je vraag", "Versturen", "Nieuw gesprek", "Luisteren", "Er kwam geen antwoord. Probeer het opnieuw.", "Antwoorden komen van een AI en kunnen fout zijn."],
		pl: ["Otwórz czat", "Zamknij czat", "Napisz pytanie", "Wyślij", "Nowa rozmowa", "Posłuchaj", "Brak odpowiedzi. Spróbuj ponownie.", "Odpowiedzi pochodzą od AI i mogą być błędne."],
		ru: ["Открыть чат", "Закрыть чат", "Напишите вопрос", "Отправить", "Новый разговор", "Прослушать", "Ответ не пришёл. Попробуйте ещё раз.", "Отвечает ИИ, ответы могут быть неверными."],
		tr: ["Sohbeti aç", "Sohbeti kapat", "Sorunuzu yazın", "Gönder", "Yeni sohbet", "Dinle", "Yanıt gelmedi. Lütfen tekrar deneyin.", "Yanıtlar yapay zekâdan gelir ve yanlış olabilir."],
		id: ["Buka obrolan", "Tutup obrolan", "Tulis pertanyaan Anda", "Kirim", "Percakapan baru", "Dengarkan", "Tidak ada jawaban. Silakan coba lagi.", "Jawaban berasal dari AI dan bisa salah."],
		ja: ["チャットを開く", "チャットを閉じる", "質問を入力してください", "送信", "新しい会話", "聞く", "回答がありませんでした。もう一度お試しください。", "AIが回答するため、誤りが含まれる場合があります。"],
		zh: ["打开聊天", "关闭聊天", "请输入您的问题", "发送", "新对话", "朗读", "没有收到回答，请重试。", "回答由 AI 生成，可能有误。"],
	};
	const language = document.documentElement.lang.slice(0, 2).toLowerCase();
	const [open, close, write, send, fresh, listen, failed, hint] = texts[language] ?? texts.en;
	const words = { open, close, write, send, fresh, listen, failed, hint };

	const css = `
:host { all: initial; }
* { box-sizing: border-box; font-family: Poppins, system-ui, sans-serif; }
button { border: 0; background: none; color: inherit; cursor: pointer; padding: 0; }
button:focus-visible, textarea:focus-visible { outline: 2px solid var(--color); outline-offset: 2px; }
svg { display: block; width: 20px; height: 20px; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
.launch, .send, .message.mine { background: linear-gradient(rgb(255 255 255 / .2), rgb(255 255 255 / 0) 60%), var(--color); color: var(--on); }
.launch { position: fixed; right: 20px; bottom: 20px; z-index: 2147483000; width: 60px; height: 60px; border-radius: 50%; display: grid;
	place-items: center; box-shadow: inset 0 1px 1px rgb(255 255 255 / .55), inset 0 -1px 1px rgb(255 255 255 / .2), 0 14px 30px -10px rgb(0 0 0 / .5); }
.launch svg { width: 26px; height: 26px; }
.box { position: fixed; right: 20px; bottom: 94px; z-index: 2147483000; width: min(384px, calc(100vw - 40px));
	height: min(600px, calc(100dvh - 116px)); display: flex; flex-direction: column; overflow: hidden; border-radius: 26px;
	background: rgb(247 247 249 / .86); backdrop-filter: blur(24px) saturate(1.5); color: #1a1a1c; font-size: 15px; line-height: 1.5;
	box-shadow: inset 0 1px 1px #fff, 0 2px 6px rgb(40 46 60 / .1), 0 40px 80px -30px rgb(40 46 60 / .55); }
.box[hidden] { display: none; }
header { display: flex; align-items: center; gap: 12px; padding: 14px 16px 10px 14px; }
header strong { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 16px; font-weight: 600; }
header button { width: 32px; height: 32px; display: grid; place-items: center; border-radius: 50%; color: #55585f; }
header button:hover { background: rgb(0 0 0 / .06); }
.orb { flex: none; width: 38px; height: 38px; display: grid; place-items: center; border-radius: 50%;
	background: radial-gradient(80% 45% at 50% 12%, rgb(150 170 180 / .55), transparent 70%), #3d4244;
	box-shadow: inset 0 0 0 2px rgb(255 255 255 / .85), 0 4px 10px -3px rgb(0 0 0 / .5); }
.log { flex: 1; overflow-y: auto; overscroll-behavior: contain; scrollbar-width: thin; scrollbar-color: rgb(0 0 0 / .2) transparent; padding: 8px 14px 14px; display: flex; flex-direction: column; gap: 8px; }
.message { max-width: 85%; padding: 10px 14px; border-radius: 18px 18px 18px 6px; background: #fff; align-self: flex-start;
	white-space: pre-wrap; overflow-wrap: anywhere; box-shadow: 0 1px 2px rgb(40 46 60 / .08); }
.mine { align-self: flex-end; border-radius: 18px 18px 6px; }
.trouble { background: #fef2f2; color: #991b1b; }
.waiting:empty::before { content: ""; display: block; width: 31px; height: 7px; margin: 7px 2px;
	background: radial-gradient(circle, #85898f 3px, transparent 3.5px) 0 0 / 12px 7px; }
.listen { align-self: flex-start; padding: 2px 14px; font-size: 13px; color: #55585f; text-decoration: underline; }
.listen:disabled { opacity: .5; cursor: default; }
form { display: flex; align-items: flex-end; gap: 8px; margin: 0 12px; padding: 6px; border-radius: 24px; background: #fff;
	box-shadow: 0 1px 2px rgb(40 46 60 / .08), 0 12px 24px -18px rgb(40 46 60 / .5); }
form:focus-within { box-shadow: 0 0 0 2px var(--color); }
textarea { flex: 1; resize: none; max-height: 110px; padding: 7px 10px; border: 0; background: none; color: inherit; font-size: 16px; line-height: 1.5; }
textarea:focus-visible { outline: none; }
.send { width: 38px; height: 38px; flex: none; border-radius: 50%; display: grid; place-items: center; }
.send:disabled { opacity: .5; cursor: default; }
small { padding: 8px 20px 12px; color: #6b6f77; font-size: 12px; text-align: center; }
@media (max-width: 480px) { .box { inset: 0; width: 100%; height: 100dvh; border-radius: 0; background: #f7f7f9; } .box:not([hidden]) + .launch { display: none; } }
@media (prefers-reduced-motion: no-preference) {
	.box:not([hidden]) { animation: open .28s cubic-bezier(.22, 1, .36, 1); transform-origin: 100% 100%; }
	.message { animation: arrive .28s cubic-bezier(.22, 1, .36, 1); }
	.message span { animation: appear .35s; }
	.waiting:empty::before { mask: linear-gradient(90deg, rgb(0 0 0 / .3) 40%, #000 50%, rgb(0 0 0 / .3) 60%) 0 0 / 300%; animation: wait 1.1s infinite linear; }
}
@keyframes open { from { opacity: 0; transform: translateY(16px) scale(.96); } }
@keyframes arrive { from { opacity: 0; transform: translateY(10px); } }
@keyframes appear { from { opacity: 0; } }
@keyframes wait { from { mask-position: 100% 0; } to { mask-position: 0 0; } }`;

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
	const star = () => {
		const draw = (tag, set, ...children) => {
			const element = document.createElementNS("http://www.w3.org/2000/svg", tag);
			for (const [name, value] of Object.entries(set)) element.setAttribute(name, value);
			element.append(...children);
			return element;
		};
		const colors = [[0.12, "#ff3d5a"], [0.32, "#ffd84a"], [0.5, "#fff"], [0.68, "#a9c8ff"], [0.9, "#3b5bff"]];
		const stops = colors.map(([offset, color]) => draw("stop", { offset, "stop-color": color }));
		return make("span", { className: "orb" },
			draw("svg", { viewBox: "0 0 24 24", "aria-hidden": "true" },
				draw("linearGradient", { id: "star", x1: 0.1, y1: 0.1, x2: 0.9, y2: 0.9 }, ...stops),
				draw("path", { fill: "url(#star)", stroke: "none",
					d: "M12 0c.7 7.6 4.4 11.3 12 12-7.6.7-11.3 4.4-12 12-.7-7.6-4.4-11.3-12-12 7.6-.7 11.3-4.4 12-12Z" })));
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
			make("header", {}, star(), title, fresh, close), log, form, make("small", { textContent: words.hint }));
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
						line.append(make("span", { textContent: event.text }));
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
