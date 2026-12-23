(() => {
	const canvasDeferred = new WeakSet();

	function canvasZoomClamp(value) {
		return Math.min(2, Math.max(0.4, value));
	}

	function canvasLoadPositions(key) {
		try {
			const parsed = JSON.parse(localStorage.getItem(key) || "{}");
			return parsed && typeof parsed === "object" ? parsed : {};
		} catch {
			return {};
		}
	}

	function canvasInitCanvas(container) {
		if (window.innerWidth < 768) return;
		if (container.querySelector(":scope > .canvas-inner")) return;
		if (!container.clientWidth && typeof ResizeObserver === "function") {
			if (canvasDeferred.has(container)) return;
			canvasDeferred.add(container);
			const canvasObserver = new ResizeObserver(() => {
				if (!container.clientWidth) return;
				canvasDeferred.delete(container);
				canvasObserver.disconnect();
				canvasInitCanvas(container);
			});
			canvasObserver.observe(container);
			return;
		}

		const canvasChildren = [...container.children];
		const canvasDirectNodes = canvasChildren.filter((child) => child.hasAttribute("data-node-id"));
		const canvasNodes = canvasDirectNodes.length ? canvasDirectNodes : canvasChildren;
		const canvasInner = document.createElement("div");
		canvasInner.className = "canvas-inner";
		canvasInner.style.position = "relative";
		canvasInner.style.transformOrigin = "0 0";
		canvasInner.style.touchAction = "none";
		for (const child of canvasChildren) canvasInner.append(child);
		container.append(canvasInner);
		container.classList.add("canvas");
		container.style.touchAction = "none";
		if (getComputedStyle(container).position === "static") container.style.position = "relative";

		const canvasEnvironmentId =
			container.dataset.environmentId ||
			container.closest("[data-environment-id]")?.dataset.environmentId ||
			new URLSearchParams(location.search).get("environment") ||
			"";
		const canvasStorageKey = "project-canvas:" + canvasEnvironmentId;
		const canvasStored = canvasLoadPositions(canvasStorageKey);
		const canvasCols = Math.min(4, Math.max(1, Math.floor((container.clientWidth - 48) / 260)));
		const canvasRows = Math.ceil(canvasNodes.length / canvasCols);
		const canvasNodeStates = canvasNodes.map((node, index) => {
			const canvasId = node.dataset.nodeId || node.dataset.id || String(index);
			const stored = canvasStored[canvasId] || {};
			return {
				node,
				id: canvasId,
				x: Number.isFinite(stored.x) ? stored.x : (index % canvasCols) * 260 + 48,
				y: Number.isFinite(stored.y) ? stored.y : Math.floor(index / canvasCols) * 170 + 80,
			};
		});
		let canvasMaxBottom = 0;
		for (const state of canvasNodeStates) {
			state.node.classList.add("canvas-node");
			state.node.style.left = `${state.x}px`;
			state.node.style.top = `${state.y}px`;
			canvasMaxBottom = Math.max(canvasMaxBottom, state.y + (state.node.offsetHeight || 150));
		}
		canvasInner.style.minHeight = `${Math.max(canvasRows * 170 + 160, canvasMaxBottom + 80)}px`;

		const canvasView = { x: 0, y: 0, zoom: 1 };
		let canvasPercent = null;
		let canvasActive = null;

		function canvasApplyView() {
			canvasInner.style.transform = `translate(${canvasView.x}px,${canvasView.y}px) scale(${canvasView.zoom})`;
			container.style.backgroundPosition = `${canvasView.x}px ${canvasView.y}px`;
			container.style.backgroundSize = `${22 * canvasView.zoom}px ${22 * canvasView.zoom}px`;
			if (canvasPercent) canvasPercent.textContent = `${Math.round(canvasView.zoom * 100)}%`;
		}

		function canvasZoomAt(pointX, pointY, zoom) {
			const nextZoom = canvasZoomClamp(zoom);
			const innerX = (pointX - canvasView.x) / canvasView.zoom;
			const innerY = (pointY - canvasView.y) / canvasView.zoom;
			canvasView.zoom = nextZoom;
			canvasView.x = pointX - innerX * nextZoom;
			canvasView.y = pointY - innerY * nextZoom;
			canvasApplyView();
		}

		function canvasSavePositions() {
			const positions = {};
			for (const state of canvasNodeStates) positions[state.id] = { x: state.x, y: state.y };
			try {
				localStorage.setItem(canvasStorageKey, JSON.stringify(positions));
			} catch {
				// Storage can be unavailable; dragging still works for this page.
			}
		}

		function canvasSuppressNextClick() {
			const canvasSuppressClick = (event) => {
				event.stopPropagation();
				event.preventDefault();
			};
			container.addEventListener("click", canvasSuppressClick, { capture: true, once: true });
			setTimeout(() => container.removeEventListener("click", canvasSuppressClick, { capture: true }), 1000);
		}

		function canvasFitView() {
			if (!canvasNodeStates.length) {
				canvasView.x = 0;
				canvasView.y = 0;
				canvasView.zoom = 1;
				canvasApplyView();
				return;
			}
			let minX = Infinity;
			let minY = Infinity;
			let maxX = -Infinity;
			let maxY = -Infinity;
			for (const state of canvasNodeStates) {
				minX = Math.min(minX, state.x);
				minY = Math.min(minY, state.y);
				maxX = Math.max(maxX, state.x + (state.node.offsetWidth || 260));
				maxY = Math.max(maxY, state.y + (state.node.offsetHeight || 150));
			}
			const boxWidth = maxX - minX + 220;
			const boxHeight = maxY - minY + 140;
			canvasView.zoom = canvasZoomClamp(
				Math.min(1, Math.min(container.clientWidth / boxWidth, container.clientHeight / boxHeight)),
			);
			canvasView.x = container.clientWidth / 2 - ((minX + maxX) / 2) * canvasView.zoom;
			canvasView.y = container.clientHeight / 2 - ((minY + maxY) / 2) * canvasView.zoom;
			canvasApplyView();
		}

		const canvasTools = document.createElement("div");
		canvasTools.className = "canvas-tools";
		const canvasZoomOut = document.createElement("button");
		canvasZoomOut.type = "button";
		canvasZoomOut.textContent = "−";
		canvasZoomOut.title = "Zoom out";
		canvasZoomOut.setAttribute("aria-label", "Zoom out");
		canvasZoomOut.addEventListener("click", () => {
			canvasZoomAt(container.clientWidth / 2, container.clientHeight / 2, canvasView.zoom / 1.2);
		});
		canvasPercent = document.createElement("span");
		const canvasZoomIn = document.createElement("button");
		canvasZoomIn.type = "button";
		canvasZoomIn.textContent = "+";
		canvasZoomIn.title = "Zoom in";
		canvasZoomIn.setAttribute("aria-label", "Zoom in");
		canvasZoomIn.addEventListener("click", () => {
			canvasZoomAt(container.clientWidth / 2, container.clientHeight / 2, canvasView.zoom * 1.2);
		});
		const canvasFit = document.createElement("button");
		canvasFit.type = "button";
		canvasFit.textContent = "⛶";
		canvasFit.title = "Fit view";
		canvasFit.setAttribute("aria-label", "Fit view");
		canvasFit.addEventListener("click", canvasFitView);
		canvasTools.append(canvasZoomOut, canvasPercent, canvasZoomIn, canvasFit);
		container.append(canvasTools);
		canvasApplyView();

		container.addEventListener("pointerdown", (event) => {
			if (event.button !== 0) return;
			const nodeElement = event.target.closest(".canvas-node");
			const state = canvasNodeStates.find((item) => item.node === nodeElement);
			if (state) {
				const interactive = event.target.closest("a,button,input,select,textarea,summary,label,form");
				if (interactive && interactive !== state.node && state.node.contains(interactive)) return;
				canvasActive = {
					kind: "node",
					state,
					startX: event.clientX,
					startY: event.clientY,
					startNodeX: state.x,
					startNodeY: state.y,
					dragged: false,
				};
				container.classList.add("dragging");
				return;
			}
			if (event.target === container || event.target === canvasInner) {
				canvasActive = {
					kind: "pan",
					startX: event.clientX,
					startY: event.clientY,
					startViewX: canvasView.x,
					startViewY: canvasView.y,
					dragged: false,
				};
				container.classList.add("dragging");
			}
		});

		window.addEventListener("pointermove", (event) => {
			if (!canvasActive) return;
			const deltaX = event.clientX - canvasActive.startX;
			const deltaY = event.clientY - canvasActive.startY;
			if (!canvasActive.dragged && Math.hypot(deltaX, deltaY) <= 4) return;
			canvasActive.dragged = true;
			if (canvasActive.kind === "node") {
				canvasActive.state.x = canvasActive.startNodeX + deltaX / canvasView.zoom;
				canvasActive.state.y = canvasActive.startNodeY + deltaY / canvasView.zoom;
				canvasActive.state.node.style.left = `${canvasActive.state.x}px`;
				canvasActive.state.node.style.top = `${canvasActive.state.y}px`;
			} else {
				canvasView.x = canvasActive.startViewX + deltaX;
				canvasView.y = canvasActive.startViewY + deltaY;
				canvasApplyView();
			}
		});

		function canvasEndPointer() {
			if (!canvasActive) return;
			const finished = canvasActive;
			canvasActive = null;
			container.classList.remove("dragging");
			if (!finished.dragged) return;
			if (finished.kind === "node") canvasSavePositions();
			canvasSuppressNextClick();
		}
		window.addEventListener("pointerup", canvasEndPointer);
		window.addEventListener("pointercancel", canvasEndPointer);

		container.addEventListener(
			"wheel",
			(event) => {
				if (event.ctrlKey || event.metaKey) {
					event.preventDefault();
					const rect = container.getBoundingClientRect();
					canvasZoomAt(
						event.clientX - rect.left,
						event.clientY - rect.top,
						canvasView.zoom * Math.exp(-event.deltaY * 0.01),
					);
				} else {
					canvasView.x -= event.deltaX;
					canvasView.y -= event.deltaY;
					canvasApplyView();
				}
			},
			{ passive: false },
		);

		container.addEventListener("click", (event) => {
			if (event.target !== container && event.target !== canvasInner) return;
			const params = new URLSearchParams(location.search);
			if (!params.has("service")) return;
			const environment = params.get("environment");
			location.href = location.pathname + (environment ? `?environment=${encodeURIComponent(environment)}` : "");
		});
	}

	function canvasInitAll() {
		for (const container of document.querySelectorAll("[data-canvas]")) canvasInitCanvas(container);
	}

	if (document.readyState === "loading") {
		document.addEventListener("DOMContentLoaded", canvasInitAll, { once: true });
	} else {
		canvasInitAll();
	}
})();
