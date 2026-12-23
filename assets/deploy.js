
// A search walks provider pages until it finds matches. Each page replaces the
// old list. Neither tokens nor an unbounded repository index enter the DOM.
function gitPicker(input) {
	const form = input.form;
	const {account,repository,branch} = form.elements;
	const branches = input === branch;
	const label = input.closest("label");
	const title = branches ? "branches" : "repositories";
	const list = element("div",{className:"choices",id:"git-"+title});
	const message = element("small",{role:"status",className:"muted"});
	const owner = element("input",{type:"search",placeholder:"Filter owner or group",ariaLabel:"Filter owner or group"});
	const previous = control("Previous",()=>load(trail.pop()));
	const next = control("Next page",()=>{trail.push(start);load(page+1);});
	const retry = control("Refresh",()=>reset());
	const clear = control("Clear",()=>{input.value="";input.dispatchEvent(new Event("input"));input.focus();});
	const buttons = element("div",{className:"bar"},clear,retry,previous,next);
	const panel = element("div",{className:"picker"},list,message,buttons);
	if (!branches) panel.prepend(owner);
	label.after(panel);
	let page = 1, start = 1, trail = [], controller, timer;
	const box = listbox(input,list,(_,name)=>{
		cancel();
		input.value = name;
		message.textContent = "Selected "+name;
		previous.hidden = next.hidden = true;
		if (!branches && branch) {
			branch.value = "";
			branch.dispatchEvent(new Event("repository"));
		}
	});
	function cancel() {
		clearTimeout(timer);
		controller?.abort();
		box.close();
	}
	function reset(wait=0) {
		cancel();
		trail = [];
		next.hidden = previous.hidden = true;
		retry.textContent = "Refresh";
		message.textContent = "";
		panel.hidden = !account.value || (branches && !repository.value);
		if (panel.hidden) return;
		timer = setTimeout(()=>{timer=null;load(1);},wait);
	}
	async function load(from) {
		cancel();
		controller = new AbortController();
		const {signal} = controller;
		start = page = from;
		previous.hidden = next.hidden = true;
		retry.textContent = "Refresh";
		const query = input.value;
		try {
			while (!signal.aborted) {
				message.textContent = "Loading "+title+" · page "+page+"…";
				const params = new URLSearchParams({account:account.value,q:query,page,owner:owner.value});
				if (branches) params.set("repository",repository.value);
				const response = await fetch(location.pathname+"/catalog?"+params,{signal});
				if (response.redirected) throw Error("Sign in again to load "+title+".");
				if (!response.ok) {
					const doc = new DOMParser().parseFromString(await response.text(),"text/html");
					throw Error(one("[role=alert]",doc)?.textContent || "Account unavailable. Check access.");
				}
				const data = await response.json();
				if (signal.aborted) return;
				if (branches && !query && page === 1 && data.default) input.value = data.default;
				// Bound unattended scans. Next continues from the last checked page.
				if (data.items.length || !data.more || page-start >= 7) {
					box.draw(data.items.map(item=>["",item.name,item.name,item.visibility]));
					previous.hidden = !trail.length;
					next.hidden = !data.more;
					message.textContent = data.items.length ? "Page "+page+" · "+data.items.length+" matches" :
						data.more ? "No matches yet. Continue on the next page." : "No matching "+title+".";
					return;
				}
				page++;
			}
		} catch (error) {
			if (signal.aborted) return;
			message.textContent = error.message;
			retry.textContent = "Retry";
			previous.hidden = !trail.length;
		}
	}
	owner.oninput = () => reset(280);
	input.addEventListener("input",()=>{
		if (!branches && branch) {branch.value = "";branch.dispatchEvent(new Event("clearbranch"));}
		reset(280);
	});
	input.addEventListener("clearbranch",()=>{cancel();panel.hidden = true;});
	input.addEventListener("repository",()=>reset());
	input.addEventListener("focus",()=>{if (list.hidden && !timer) reset();});
	input.addEventListener("keydown",e=>{
		if (e.key==="Escape") cancel();
		if (e.key==="ArrowDown" && list.hidden) reset();
	});
	account.addEventListener("change",()=>{
		input.value = "";
		input.placeholder = account.value ? (branches ? "Default branch" : "owner/name") :
			(branches ? "Default branch" : "https://github.com/owner/name");
		if (form.elements.key) {
			form.elements.key.disabled = !!account.value;
			form.elements.key.closest("label").hidden = !!account.value;
		}
		cancel();
		panel.hidden = true;
	});
	panel.hidden = true;
	if (form.elements.key && account.value) {
		form.elements.key.disabled = true;
		form.elements.key.closest("label").hidden = true;
	}
	if (!form.classList.contains("wizard")) reset();
	else input.addEventListener("stage",()=>{if (panel.hidden && (!branches || repository.value)) reset();});
}
for (const input of all("[data-git-repo],[data-git-branch]")) gitPicker(input);

function guide(form) {
	const pages = all("[data-stage]",form);
	const progress = one(".wizard-progress",form);
	const dots = progress ? all("[data-stage-dot]",progress) : [];
	const steps = element("ol",{className:"tracker",ariaLabel:"Deployment steps"});
	steps.append(...pages.map(p=>element("li",{textContent:p.dataset.stage})));
	if (progress) progress.after(steps);
	else form.prepend(steps);
	const submit = one("button[type=submit]",form);
	const back = control("Back",()=>show(at-1));
	const next = control("Continue",advance,"");
	submit.before(back,next);
	let at = 0;
	const fields = form.elements;
	const dependencies = () => {
		fields.services.disabled = fields.build_type.value !== "auto";
		fields.services.closest("label").hidden = fields.services.disabled;
	};
	fields.build_type.onchange = dependencies;
	dependencies();
	function advance() {
		for (const field of all("input,select,textarea",pages[at])) if (!field.reportValidity()) return;
		show(at+1);
	}
	function show(index) {
		at = index;
		const last = index === pages.length-1;
		for (const [i,p] of pages.entries()) {
			p.hidden = i !== index;
			steps.children[i].ariaCurrent = i===index?"step":null;
		}
		for (const dot of dots) {
			const i = Number(dot.dataset.stageDot);
			dot.classList.toggle("done",i<index);
			dot.classList.toggle("current",i===index);
			if (i===index) dot.setAttribute("aria-current","step");
			else if (i<index) dot.setAttribute("aria-current","true");
			else dot.removeAttribute("aria-current");
		}
		back.hidden = !at;
		submit.hidden = !last;
		submit.disabled = !last;
		next.hidden = last;
		if (index===1) for (const i of all("[data-git-repo],[data-git-branch]",form)) i.dispatchEvent(new Event("stage"));
		if (last) {
			const facts = one("dl",form);
			facts.replaceChildren();
			const values = [
				["Source",fields.account.selectedOptions[0].textContent],
				["Repository",fields.repository.value.replace(/(https?:\/\/)[^/]*@/i,"$1…@").split(/[?#]/)[0]],
				["Branch",fields.branch.value || "Repository default"],
				["Application",fields.name.value || "Repository name"],
				["Project / environment",fields.environment.selectedOptions[0].textContent],
				["Server",fields.server.selectedOptions[0].textContent],
				["Build",fields.build_type.selectedOptions[0].textContent],
				["Directory",fields.folder.value || "/"],
				["Port",fields.port.value || "Automatic"],
				["Variables",fields.env.value.trim()?"Configured (hidden)":"None"],
				["Automatic databases",fields.services.checked && !fields.services.disabled?"Enabled":"Off"],
				["Web address",fields.address.checked?"Requested":"Off"]
			];
			for (const [label,value] of values) facts.append(element("div",{},element("dt",{textContent:label}),element("dd",{textContent:value})));
		}
		const heading = one("h2",pages[at]);
		heading.tabIndex = -1;
		heading.focus({preventScroll:true});
		if (steps.getBoundingClientRect().top < 0) steps.scrollIntoView();
	}
	form.addEventListener("keydown",e=>{
		if (e.key==="Enter" && !e.defaultPrevented && !e.isComposing && e.target.tagName==="INPUT" && at<pages.length-1) {
			e.preventDefault();advance();
		}
	});
	form.addEventListener("invalid",e=>{
		const stage = pages.indexOf(e.target.closest("[data-stage]"));
		if (stage>=0 && stage!==at) show(stage);
	},true);
	for (const dot of dots) dot.addEventListener("click",()=>{
		const i = Number(dot.dataset.stageDot);
		if (i<at) show(i);
	});
	enhanceForm(form);
	show(fields.repository.value ? 1 : 0);
}
if (one(".wizard")) guide(one(".wizard"));

if (/^\/applications\/[^/]+$/.test(location.pathname) && new URLSearchParams(location.search).get("setup")==="failed") {
    one(".content").prepend(element("p",{role:"alert",className:"error",textContent:"Application saved, but deployment could not start. Check source, build and environment settings here before retrying."}));
}
