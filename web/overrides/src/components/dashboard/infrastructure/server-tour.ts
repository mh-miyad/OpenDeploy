import { type DriveStep, driver } from "driver.js";
import "driver.js/dist/driver.css";

const SEEN_KEY = "server-tour-seen";

export const wasServerTourSeen = () => localStorage.getItem(SEEN_KEY) === "yes";

const step = (name: string, title: string, description: string): DriveStep => ({
	element: `[data-tour="${name}"]`,
	popover: { title, description },
});

const STEPS = [
	step(
		"overview",
		"Look after your server here",
		"This page shows how the machine itself is doing. You do not need a terminal for anything on it.",
	),
	step(
		"updates",
		"Updates",
		"Linux gets new versions of its programs, and some of them close security holes. Once a month is a good habit.",
	),
	step(
		"restart",
		"Restart",
		"A few updates only work after a restart. Pick a quiet hour for it, because websites are offline for a minute or two.",
	),
	step(
		"swap",
		"Extra memory",
		"A small server can run out of memory. This lends it a piece of the disk, so apps are not stopped.",
	),
	step(
		"memory",
		"Memory",
		"Full memory is normal on Linux, because free space is used for copies of files. You rarely need this button.",
	),
	step(
		"disk",
		"Disk space",
		"Old versions and logs pile up with time. Cleaning up removes only what nothing needs any more.",
	),
	step(
		"everything",
		"Or all at once",
		"This button does all the steps for you and shows what it is doing. It asks before it starts.",
	),
];

export const startServerTour = () => {
	localStorage.setItem(SEEN_KEY, "yes");
	const tour = driver({
		steps: STEPS,
		popoverClass: "opendeploy-tour",
		showProgress: true,
		progressText: "{{current}} of {{total}}",
		nextBtnText: "Next",
		prevBtnText: "Back",
		doneBtnText: "Done",
		stagePadding: 4,
		stageRadius: 12,
		animate: !window.matchMedia("(prefers-reduced-motion: reduce)").matches,
		onDestroyed: () => window.removeEventListener("keydown", leave, true),
	});
	// The window around the page listens for Escape too and would close with the guide.
	const leave = (event: KeyboardEvent) => {
		if (event.key !== "Escape") return;
		event.stopPropagation();
		tour.destroy();
	};
	window.addEventListener("keydown", leave, true);
	tour.drive();
};
