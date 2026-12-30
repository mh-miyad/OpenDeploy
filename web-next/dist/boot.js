// Sets the theme before the first paint. A separate file, because the server forbids inline scripts.
(() => {
	let theme = "dark";
	try {
		theme = localStorage.getItem("theme") || theme;
	} catch {}
	if (theme === "system") {
		theme = matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
	}
	document.documentElement.classList.add(theme);
	document.documentElement.style.colorScheme = theme;
})();
