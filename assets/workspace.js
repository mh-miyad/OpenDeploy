
// Shared enhancements. Native forms and disclosure controls work independently.
const one = (selector, parent = document) => parent.querySelector(selector);
const all = (selector, parent = document) => [...parent.querySelectorAll(selector)];
const control = (label, run, className = "quiet") => {
	const b = element("button", {type:"button", textContent:label, className});
	b.addEventListener("click", run);
	return b;
};
let toastTimer;
function toast(message) {
	const box = one(".toast[role=status]") || element("div",{className:"toast",role:"status"});
	if (!box.isConnected) document.body.append(box);
	box.textContent = message;
	clearTimeout(toastTimer);
	toastTimer = setTimeout(()=>box.remove(),3500);
}
window.toast = toast;
const menu = one("#menu");
if (menu) {
	const collapse = one("[data-collapse]");
	if (collapse) {
		collapse.hidden = false;
		const compact = () => {
			const small = document.documentElement.classList.toggle("compact", localStorage.sidebar === "compact");
			collapse.ariaLabel = small ? "Expand sidebar" : "Collapse sidebar";
		};
		compact();
		collapse.onclick = () => {
			localStorage.sidebar = localStorage.sidebar === "compact" ? "wide" : "compact";
			compact();
		};
	}
	const current = all(".entries a").find(a => a.search && a.search === location.search && a.pathname === location.pathname);
	if (current) {
		one(".entries [aria-current]")?.removeAttribute("aria-current");
		current.setAttribute("aria-current","page");
	}
	for (const group of all(".entries details")) {
		const key = "group:" + group.firstElementChild.textContent;
		group.open = !!one("[aria-current]",group) || localStorage.getItem(key) !== "closed";
		group.ontoggle = () => localStorage.setItem(key, group.open ? "open" : "closed");
	}
	one(".entries [aria-current]")?.scrollIntoView({block:"nearest"});
	matchMedia("(min-width:60rem)").onchange = () => {
		if (menu.matches(":popover-open")) menu.hidePopover();
	};
}
document.addEventListener("click", event => {
	for (const popup of all(".popup[open]")) {
		if (!popup.contains(event.target) || event.target.closest("a")) popup.open = false;
	}
});
document.addEventListener("keydown", event => {
	if (event.key !== "Escape") return;
	for (const popup of all(".popup[open]")) {
		popup.open = false;
		one("summary", popup).focus();
	}
});

// Keep validation feedback and user input in the form. Follow only same-origin redirects.
function enhanceForm(form) {
	const error = element("div",{role:"alert", className:"error",hidden:true,tabIndex:-1});
	form.append(error);
	form.addEventListener("submit", async event => {
		event.preventDefault();
		if (form.hasAttribute("aria-busy")) return;
		const button = event.submitter || one("button:not([type=button])",form);
		const data = new FormData(form,event.submitter || undefined);
		error.hidden = true;
		form.setAttribute("aria-busy","true");
		button.disabled = true;
		try {
			const response = await fetch(form.action, {method:"POST",body:new URLSearchParams(data)});
			const url = new URL(response.url);
			if (response.redirected && url.origin === location.origin && url.pathname !== "/login") {
				if (["/applications","/compose"].includes(form.getAttribute("action"))) url.hash = "source";
				sessionStorage.setItem("sent",button.textContent.trim());
				location.assign(url.href);
				return;
			}
			const doc = new DOMParser().parseFromString(await response.text(),"text/html");
			error.textContent = url.pathname === "/login" ? "Session expired. Sign in again." :
				one("[role=alert]",doc)?.textContent || "Request failed (" + response.status + "). Check the fields and try again.";
		} catch {
			error.textContent = "Connection interrupted. Check activity before submitting again.";
		}
		button.disabled = false;
		form.removeAttribute("aria-busy");
		error.hidden = false;
		error.focus();
	});
}

for (const entry of all("details.create")) {
	const trigger = one("summary",entry);
	const card = one(".card",entry);
	const title = trigger.textContent.trim();
	const dialog = element("dialog", {ariaLabel:title,className:"editor"});
	const dismiss = control("Cancel", () => { if (!one("[aria-busy=true]",card)) dialog.close(); });
	dialog.append(element("div",{className:"bar"},element("h2",{textContent:title}),dismiss),card);
	document.body.append(dialog);
	trigger.setAttribute("aria-haspopup","dialog");
	entry.open = false;
	const form = one("form",card);
	if (form?.method === "post" && !form.hasAttribute("data-confirm") &&
		["/projects","/applications","/compose","/databases"].includes(form.getAttribute("action"))) enhanceForm(form);
	const open = () => {
		const params = new URLSearchParams(location.search);
		for (const name of ["environment","source"]) {
			const select = one("select[name="+name+"]",card);
			const value = params.get(name);
			if (select && value && [...select.options].some(o => o.value === value)) select.value = value;
		}
		dialog.showModal();
		one("input[name=name]",card)?.focus();
	};
	trigger.onclick = e => { e.preventDefault(); open(); };
	dialog.oncancel = event => {
		if (one("[aria-busy=true]",card)) event.preventDefault();
	};
	dialog.onclose = () => {
		trigger.focus({preventScroll:true});
		if (location.hash === "#new") history.replaceState(null,"",location.pathname+location.search);
	};
	if (entry.id === "new") {
		if (location.hash === "#new") open();
		addEventListener("hashchange", () => { if (location.hash === "#new" && !dialog.open) open(); });
	}
}

// Use only text nodes for results, even when labels come from a Git provider.
function listbox(input, list, choose) {
	let index = -1;
	input.setAttribute("role","combobox");
	input.setAttribute("aria-controls",list.id);
	input.setAttribute("aria-autocomplete","list");
	list.setAttribute("role","listbox");
	const close = () => {
		index = -1;
		input.ariaExpanded = "false";
		input.removeAttribute("aria-activedescendant");
		list.hidden = true;
	};
	const draw = rows => {
		close();
		list.replaceChildren();
		let group;
		for (const [heading,label,value,meta] of rows) {
			if (heading && group !== heading) {
				list.append(element("div",{className:"group",textContent:heading,role:"presentation"}));
				group = heading;
			}
			const option = element("div",{role:"option",id:list.id+"-"+list.childElementCount},label);
			if (meta) option.append(element("small",{textContent:meta}));
			option.onmousedown = e => e.preventDefault();
			option.onclick = () => {close();choose(value,label);};
			list.append(option);
		}
		list.hidden = !rows.length;
		input.ariaExpanded = String(!!rows.length);
	};
	input.addEventListener("keydown",event => {
		if (list.hidden) return;
		const items = all("[role=option]",list);
		if (event.key === "Escape" && !list.closest(".palette")) {
			event.preventDefault();
			close();
		} else if (event.key === "Enter" && !event.isComposing) {
			event.preventDefault();
			items[Math.max(index,0)]?.click();
		} else if (["ArrowDown","ArrowUp"].includes(event.key)) {
			event.preventDefault();
			const delta = event.key === "ArrowDown" ? 1 : -1;
			index = index === -1 && delta === -1 ? items.length-1 : (index+delta+items.length)%items.length;
			for (const option of items) option.ariaSelected = String(option === items[index]);
			input.setAttribute("aria-activedescendant",items[index].id);
			items[index].scrollIntoView({block:"nearest"});
		}
	});
	close();
	return {draw,close};
}

function palette() {
	const search = one("form.search");
	const input = element("input",{type:"search",placeholder:"Find a project, service, server or action…",ariaLabel:"Search workspace",autocomplete:"off"});
	const list = element("div",{id:"commands",className:"choices"});
	const status = element("small",{role:"status"});
	const dialog = element("dialog",{className:"palette",ariaLabel:"Command palette"},
		input,list,element("div",{className:"bar"},status,control("Close",()=>dialog.close())));
	document.body.append(dialog);
	const key = "recent:"+menu.dataset.scope;
	const history = () => JSON.parse(sessionStorage.getItem(key)||"[]");
	const links = all(".quick a,.entries a").map(a=>[a.closest(".quick")?"Quick actions":"Navigation",a.textContent.trim(),a.getAttribute("href")]);
	links.sort((a,b)=>b[0].localeCompare(a[0]));
	let controller,timer;
	const box = listbox(input,list,(url,label) => {
		const q = input.value.trim();
		if (!url) {
			input.value = label;
			refresh();
			input.focus();
			return;
		}
		if (q) sessionStorage.setItem(key,JSON.stringify([[q,url],...history().filter(r=>r[0]!==q)].slice(0,5)));
		location.assign(url);
		dialog.close();
	});
	const refresh = () => {
		controller?.abort();
		clearTimeout(timer);
		const q = input.value.trim();
		const local = links.filter(a=>a[1].toLowerCase().includes(q.toLowerCase()));
		if (!q) {
			box.draw([...history().map(([term])=>["Recent searches",term,""]),...local]);
			status.textContent = "↑ ↓ Navigate   ·   Enter Open   ·   Esc Close";
			return;
		}
		box.draw(local);
		status.textContent = "Searching…";
		controller = new AbortController();
		const {signal} = controller;
		timer = setTimeout(async () => {
			try {
				const res = await fetch("/search/commands?"+new URLSearchParams({q}),{signal});
				if (!res.ok || res.redirected) throw Error();
				const rows = await res.json();
				if (signal.aborted) return;
				const recent = history().map(h=>h[1]);
				rows.sort((a,b)=>a[0].localeCompare(b[0]));
				const combined = [...rows.map(r=>recent.includes(r[2])?[...r,"Recent"]:r),...local];
				if (one('.entries a[href="/templates"]')) combined.push(["Catalog","Search templates for “"+q+"”","/templates?"+new URLSearchParams({q})]);
				box.draw(combined);
				status.textContent = rows.length+local.length ? "Enter to open" : "No workspace matches";
			} catch {
				if (!signal.aborted) status.textContent = "Search unavailable. Check your session and try again.";
			}
		},220);
	};
	const open = () => {dialog.showModal();refresh();input.focus();input.select();};
	dialog.onclose = () => { controller?.abort();clearTimeout(timer); };
	input.oninput = refresh;
	const button = control("Search",open,"quiet find");
	button.prepend(one("svg",search));
	button.append(element("kbd",{textContent:/Mac/.test(navigator.platform)?"⌘ K":"Ctrl K"}));
	search.replaceWith(button);
	document.addEventListener("keydown",e=>{
		if ((e.ctrlKey||e.metaKey) && e.key.toLowerCase()==="k" && !one("dialog[open]")) {
			e.preventDefault();open();
		}
	});
}
if (menu && one(".entries a[href='/home']")) palette();

for (const field of all("input[type=password]:not([disabled])")) {
	const wrap = element("div",{className:"secret"});
	field.before(wrap);
	const toggle = control("Show",()=>{
		field.type = field.type === "password" ? "text" : "password";
		toggle.textContent = field.type === "password" ? "Show" : "Hide";
	});
	wrap.append(field,toggle);
}
async function copyText(button,text) {
	try {
		await navigator.clipboard.writeText(text);
		button.textContent = "Copied";
		toast("Copied");
	} catch {
		button.textContent = "Copy unavailable";
		toast("Copy unavailable");
	}
	setTimeout(()=>button.textContent="Copy",1800);
}
for (const code of all("[data-copy]")) {
	const copy = control("Copy",()=>copyText(copy,code.textContent));
	code.after(copy);
}

const tools = one(".browser-tools");
if (tools) {
	tools.hidden = false;
	const grid = one(".projects");
	const cards = [...grid.children];
	const [filter,sort] = all("select",tools);
	const search = one("input",tools);
	const apply = () => {
		let visible = 0;
		const key = sort.value;
		cards.sort(({dataset:a},{dataset:b})=> key === "name" ? a.name.localeCompare(b.name) :
			key === "count" ? b.count-a.count : b.recent.localeCompare(a.recent));
		for (const card of cards) {
			card.hidden = !card.dataset.status.includes(filter.value) ||
				!card.textContent.toLowerCase().includes(search.value.toLowerCase().trim());
			if (!card.hidden) visible++;
		}
		one("[data-count]",tools).textContent = visible ? visible===cards.length ? visible+(visible===1?" project":" projects") : visible+" of "+cards.length+" projects" : "No matches";
		grid.replaceChildren(...cards);
		const list = localStorage.projectView === "list";
		grid.classList.toggle("rows",list);
		one("button",tools).ariaPressed = String(list);
		one("button span",tools).textContent = list ? "Grid view" : "List view";
	};
	one("button",tools).onclick = () => {
		localStorage.projectView = localStorage.projectView === "list" ? "grid" : "list";
		apply();
	};
	tools.oninput = apply;
	apply();
}
const environment = one("[data-environment]");
if (environment?.options.length) {
	const url = new URL(location.href);
	const choice = url.searchParams.get("environment");
	if ([...environment.options].some(o=>o.value === choice)) environment.value = choice;
	environment.parentElement.hidden = false;
	const select = () => {
		for (const panel of all("[data-environment-id]")) panel.hidden = panel.dataset.environmentId !== environment.value;
	};
	environment.onchange = () => {
		const target = new URL(location.href);
		target.searchParams.set("environment",environment.value);
		target.searchParams.delete("service");
		target.hash = "";
		location.assign(target);
	};
	select();
}
if (location.hash === "#duplicate" && one("#duplicate")) one("#duplicate").open = true;
if (location.pathname.startsWith("/templates")) {
	const id = new URLSearchParams(location.search).get("environment");
	if (id) {
		for (const link of all('main a[href^="/templates/"]')) link.search = new URLSearchParams({environment:id});
		const picker = one('main select[name=environment]');
		if (picker && [...picker.options].some(o=>o.value===id)) picker.value = id;
		one('main form[method=get]')?.append(element("input",{type:"hidden",name:"environment",value:id}));
	}
}

const mode = one("[data-mode]");
if (mode) {
	const summary = element("p",{role:"status"});
	mode.closest("label").after(summary);
	mode.onchange = () => summary.textContent = ({
		fresh:"Install deployment tools, configure the web server and firewall, and save a dedicated SSH key.",
		existing:"Save a dedicated SSH key. Existing services keep running. No deployment tools are installed.",
		monitor:"Save a dedicated SSH key for monitoring. Management actions will be blocked.",
		inspect:"Read inventory once without saving credentials or adding the server."
	})[mode.value];
	mode.onchange();
}

const engines = one(".engines");
if (engines) {
	const form = engines.closest("form");
	const image = form.elements.image;
	const versions = one("#versions",form);
	function configure() {
		const engine = one("input:checked",engines);
		const kind = engine.value;
		const choices = {postgres:["postgres:17","postgres:16"],mysql:["mysql:8.4"],redis:["redis:7"],mongo:["mongo:7"],mariadb:["mariadb:10.11"]};
		image.value = "";
		image.placeholder = engine.dataset.image;
		versions.replaceChildren(...[engine.dataset.image,...(choices[kind]||[])].map(tag => element("option",{value:tag})));
		for (const name of ["replica_set","namespaces","primary"]) {
			const input = form.elements[name];
			input.closest("label").hidden = input.disabled = kind !== (name==="replica_set"?"mongo":"libsql");
		}
		form.elements.primary.closest("details").hidden = !["mongo","libsql"].includes(kind);
		for (const name of ["db_name","user"]) {
			const input = form.elements[name];
			input.closest("label").hidden = kind==="redis" || name==="db_name" && ["mongo","libsql"].includes(kind);
			if (input.closest("label").hidden) input.value = "app";
		}
	}
	engines.onchange = configure;
	configure();
}

function logViewer(log) {
	const job = !!log.dataset.job;
	const active = job ? log.dataset.status==="running" : log.hasAttribute("data-live");
	const view = element("section",{className:"viewer"});
	const search = element("input",{type:"search",placeholder:"Filter log lines",ariaLabel:"Filter log lines"});
	const follow = element("input",{type:"checkbox",checked:true});
	const status = element("small",{role:"status",className:"muted"});
	const copy = control("Copy",()=>copyText(copy,log.textContent));
	const save = control("Download",()=>{
		const url = URL.createObjectURL(new Blob([log.textContent],{type:"text/plain"}));
		element("a",{href:url,download:(log.dataset.job||"container")+".log"}).click();
		setTimeout(()=>URL.revokeObjectURL(url),5000);
	});
	const expand = control("Fullscreen",async()=>{
		try {
			if (document.fullscreenElement) await document.exitFullscreen();
			else await view.requestFullscreen();
		} catch {status.textContent="Fullscreen unavailable.";}
	});
	view.onfullscreenchange = ()=>expand.textContent=document.fullscreenElement?"Exit fullscreen":"Fullscreen";
	expand.hidden = !document.fullscreenEnabled;
	let output = log.textContent;
	log.before(view);
	view.append(element("div",{className:"bar"},search,element("label",{className:"check"},follow,"Follow"),copy,save,expand),status,log);
	const render = () => {
		const query = search.value.trim().toLowerCase();
		log.textContent = query ? output.split("\n").filter(line=>line.toLowerCase().includes(query)).join("\n") : output;
		if (!log.textContent && query) status.textContent = "No matching lines";
		else status.textContent = active?"Following activity":"";
		if (follow.checked) log.scrollTop = log.scrollHeight;
	};
	search.oninput = render;
	follow.onchange = render;
	log.onscroll = ()=>{ if (log.scrollHeight-log.scrollTop-log.clientHeight>50) follow.checked=false; };
	if (!active) return;
	render();
	let offset = Number(log.dataset.next);
	const elapsed = one("[data-elapsed]");
	const start = Date.now();
	const interval = job?1200:3000;
	let delay = interval;
	const poll = async()=>{
		if (!document.hidden && !String(getSelection())) {
			const url = new URL(location.href);
			if (job) {
				url.pathname = "/jobs/"+log.dataset.job+"/log";
				url.search = "?from="+offset;
			} else url.searchParams.set("raw","text");
			try {
				const response = await fetch(url,{signal:AbortSignal.timeout(25000)});
				if (response.redirected || [401,403,404].includes(response.status)) {
					status.textContent = "Log access ended. Reload to reconnect.";
					return;
				}
				if (!response.ok) throw Error();
				if (job) {
					const update = await response.json();
					offset = update.next;
					if (update.text) {output+=update.text;render();}
					if (elapsed) elapsed.textContent = (Number(elapsed.dataset.elapsed)+Math.floor((Date.now()-start)/1000))+"s";
					if (update.status!=="running") { location.reload();return; }
				} else {
					const text = await response.text();
					if (text!==output) {output=text;render();}
				}
				if (delay!==interval) status.textContent = "Reconnected";
				delay = interval;
			} catch {
				delay = Math.min(delay*2,30000);
				status.textContent = "Connection interrupted. Retrying…";
			}
		}
		setTimeout(poll,delay);
	};
	setTimeout(poll,interval);
}
for (const log of all("#job-log,#live-log")) logViewer(log);

let ctxMenu = null;
let ctxTile = null;
function closeCtxMenu(returnFocus = false) {
	if (!ctxMenu) return false;
	const tile = ctxTile;
	ctxMenu.remove();
	ctxMenu = null;
	ctxTile = null;
	if (returnFocus && tile) {
		if (!tile.hasAttribute("tabindex") && !tile.matches("a,button,input,select,textarea")) tile.tabIndex = -1;
		tile.focus({preventScroll:true});
	}
	return true;
}
document.addEventListener("contextmenu", event => {
	const tile = event.target.closest?.("[data-node-id]");
	if (!tile) return;
	event.preventDefault();
	closeCtxMenu(false);
	for (const stray of all(".ctx-menu")) stray.remove();
	const menuEl = element("div", {className:"ctx-menu", role:"menu"});
	const seen = new Set();
	for (const anchor of all("a[href]", tile)) {
		const label = anchor.textContent.trim().replace(/\s+/g," ") || anchor.getAttribute("aria-label")?.trim() || anchor.title?.trim();
		if (!label) continue;
		const href = anchor.getAttribute("href");
		const key = "a:" + href + "\0" + label;
		if (seen.has(key)) continue;
		seen.add(key);
		const props = {href, textContent:label, className:/delete|stop/i.test(label) ? "danger" : ""};
		if (anchor.target) props.target = anchor.target;
		if (anchor.rel) props.rel = anchor.rel;
		const item = element("a", props);
		item.addEventListener("click", () => closeCtxMenu(true));
		menuEl.append(item);
	}
	for (const form of all("form", tile)) {
		for (const submitter of all("button,input[type=submit]", form)) {
			if (submitter.type !== "submit" || submitter.disabled) continue;
			const label = ((submitter.tagName === "INPUT" ? submitter.value : submitter.textContent) || "").trim().replace(/\s+/g," ") || submitter.getAttribute("aria-label")?.trim();
			if (!label) continue;
			const item = element("button", {type:"button", textContent:label, className:/delete|stop/i.test(label) ? "danger" : ""});
			item.addEventListener("click", () => {
				closeCtxMenu(true);
				form.requestSubmit(submitter);
			});
			menuEl.append(item);
		}
	}
	if (!menuEl.childElementCount) return;
	document.body.append(menuEl);
	menuEl.style.left = Math.max(0, Math.min(event.clientX, innerWidth - menuEl.offsetWidth)) + "px";
	menuEl.style.top = Math.max(0, Math.min(event.clientY, innerHeight - menuEl.offsetHeight)) + "px";
	ctxMenu = menuEl;
	ctxTile = tile;
});
document.addEventListener("click", event => {
	if (ctxMenu && !ctxMenu.contains(event.target)) closeCtxMenu(true);
});
document.addEventListener("keydown", event => {
	if (event.key !== "Escape") return;
	closeCtxMenu(true);
	const drawer = one(".drawer");
	if (drawer) (one("[data-drawer-close]", drawer) || one("[data-drawer-close]"))?.click();
});

function filterSettingsNav(value) {
	const query = value.trim().toLowerCase();
	const links = all(".settings-nav a");
	const visibility = new Map();
	const groups = new Map();
	for (const link of links) {
		const visible = !query || link.textContent.toLowerCase().includes(query);
		visibility.set(link, visible);
		link.hidden = !visible;
		link.style.display = visible ? "" : "none";
		const nav = link.closest(".settings-nav");
		let group = null;
		for (let node = link.parentElement; node && node !== nav; node = node.parentElement) {
			if (node.matches("section,div") && one(".app-label", node)) {
				group = node;
				break;
			}
		}
		if (group) groups.set(group, (groups.get(group) || false) || visible);
	}
	for (const [group, visible] of groups) {
		group.hidden = !visible;
		group.style.display = visible ? "" : "none";
	}
	const labels = all(".settings-nav .app-label");
	labels.forEach((label, index) => {
		const next = labels[index + 1];
		const segment = links.filter(link => (label.compareDocumentPosition(link) & Node.DOCUMENT_POSITION_FOLLOWING) &&
			(!next || (next.compareDocumentPosition(link) & Node.DOCUMENT_POSITION_PRECEDING)));
		if (!segment.length) return;
		const visible = segment.some(link => visibility.get(link));
		label.hidden = !visible;
		label.style.display = visible ? "" : "none";
	});
}
for (const input of all("input[data-settings-search]")) {
	input.addEventListener("input", () => filterSettingsNav(input.value));
}
document.addEventListener("input", event => {
	if (event.target.matches?.("input[data-settings-search]")) filterSettingsNav(event.target.value);
});
for (const box of all("[data-select-all]")) box.addEventListener("change", () => {
	for (const tile of all("[data-node-id]", box.closest("section") || document))
		for (const input of all('input[type="checkbox"][name="service"]', tile)) input.checked = box.checked;
});
function applyServiceFilters(section) {
	let scope = section || document;
	if (scope !== document && !scope.querySelector?.("[data-node-id]") && scope.closest?.("section")) scope = scope.closest("section");
	const term = (one("[data-filter-services]", scope)?.value || "").trim().toLowerCase();
	const kind = one("[data-filter-kind]", scope)?.value || "all";
	const server = one("[data-filter-server]", scope)?.value || "all";
	const tiles = all("[data-node-id]", scope);
	for (const tile of tiles) {
		tile.hidden = (!!term && !tile.textContent.toLowerCase().includes(term)) ||
			(kind && kind !== "all" && tile.dataset.kind !== kind && !tile.classList.contains("kind-" + kind)) ||
			(server && server !== "all" && tile.dataset.server !== server && !(server === "dokploy-server" && !tile.dataset.server));
	}
	const sort = one("[data-sort-services]", scope)?.value;
	if (!sort) return;
	const recentOf = tile => {
		const value = tile.dataset.recent ?? "";
		const epoch = Number(value);
		return value !== "" && Number.isFinite(epoch) ? epoch : Date.parse(value) || 0;
	};
	const nameOf = tile => (all("a", tile).map(a => a.textContent.trim()).find(Boolean) || tile.dataset.name || tile.textContent || "").trim().replace(/\s+/g, " ");
	let compare;
	if (sort === "name" || sort === "name-asc") compare = (a, b) => nameOf(a).localeCompare(nameOf(b));
	else if (sort === "name-desc") compare = (a, b) => nameOf(b).localeCompare(nameOf(a));
	else if (sort === "oldest" || sort === "lastDeploy-asc" || sort === "createdAt-asc") compare = (a, b) => recentOf(a) - recentOf(b);
	else if (sort === "recent" || sort === "newest" || sort === "lastDeploy-desc" || sort === "createdAt-desc") compare = (a, b) => recentOf(b) - recentOf(a);
	else return;
	const byParent = new Map();
	for (const tile of tiles) {
		if (!tile.parentElement) continue;
		byParent.set(tile.parentElement, [...(byParent.get(tile.parentElement) || []), tile]);
	}
	for (const [parent, group] of byParent) {
		group.sort(compare);
		for (const tile of group) parent.append(tile);
	}
}
for (const el of all("[data-filter-services],[data-filter-kind],[data-filter-server],[data-sort-services]")) {
	const run = () => applyServiceFilters(el.closest("section") || document);
	el.addEventListener("input", run);
	el.addEventListener("change", run);
}
for (const scope of new Set(all("[data-filter-services],[data-filter-kind],[data-filter-server],[data-sort-services]").map(el => el.closest("section") || document))) applyServiceFilters(scope);
const clockTime = one("[data-clock-time]");
if (clockTime) {
	const tickClock = () => { clockTime.textContent = new Date().toUTCString().slice(17, 25); };
	tickClock();
	setInterval(tickClock, 1000);
}

