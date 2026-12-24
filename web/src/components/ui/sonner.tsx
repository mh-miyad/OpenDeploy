const CONTAINER_ID = "toaster-fixed";

function getContainer(): HTMLDivElement {
  let container = document.getElementById(CONTAINER_ID) as HTMLDivElement | null;
  if (!container) {
    container = document.createElement("div");
    container.id = CONTAINER_ID;
    container.setAttribute("role", "status");
    container.setAttribute("aria-live", "polite");
    container.className =
      "fixed bottom-4 right-4 z-[100] flex flex-col items-end gap-2 pointer-events-none";
    document.body.appendChild(container);
  }
  return container;
}

export function toast(message: string): void {
  if (typeof document === "undefined") return;
  const container = getContainer();
  const element = document.createElement("div");
  element.textContent = message;
  element.className =
    "pointer-events-auto rounded-lg border bg-background px-4 py-3 text-sm shadow-lg";
  container.appendChild(element);
  window.setTimeout(() => {
    element.remove();
  }, 3500);
}

export function Toaster() {
  return null;
}
