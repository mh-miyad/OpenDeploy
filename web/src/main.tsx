import { RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "~/styles.css";
import "./theme.css";
import { getRouter } from "~/router";

// A tab that was open during an update of OpenDeploy asks for files that are gone by then.
window.addEventListener("vite:preloadError", (event) => {
	const last = Number(sessionStorage.getItem("reloadedForUpdate"));
	if (Date.now() - last < 60_000) return;
	sessionStorage.setItem("reloadedForUpdate", String(Date.now()));
	event.preventDefault();
	window.location.reload();
});

const root = document.getElementById("root");
if (root) {
	createRoot(root).render(
		<StrictMode>
			<RouterProvider router={getRouter()} />
		</StrictMode>,
	);
}
