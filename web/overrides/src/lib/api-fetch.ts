export const apiFetch = (path: string, init?: RequestInit) =>
	fetch(path, { credentials: "same-origin", ...init });
