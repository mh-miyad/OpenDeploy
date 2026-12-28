export interface Me {
  id: string;
  email: string;
  firstName: string;
  role: string;
  orgId: string;
  orgs: { id: string; name: string }[];
  local: boolean;
  isAdmin: boolean;
  version: string;
  permissions: Record<string, boolean>;
}

export class UnauthenticatedError extends Error {}

async function responseJson(res: Response) {
  if (res.url.includes("/login")) throw new UnauthenticatedError("unauthenticated");
  if (!res.ok) throw new Error(`Request failed (${res.status})`);
  return res.json();
}

export async function apiGet(path: string) {
  const res = await fetch(path, { credentials: "same-origin" });
  return responseJson(res);
}

export async function apiPostJson<T = unknown>(
  operation: string,
  body: Record<string, unknown> = {},
): Promise<T> {
  const op = operation.replace(/^\/?api\//, "").replace(/^\//, "");
  const res = await fetch(`/api/${op}`, {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (res.url.includes("/login")) throw new UnauthenticatedError("unauthenticated");
  if (!res.ok) {
    let message = `Request failed (${res.status})`;
    try {
      const data: unknown = await res.json();
      const serverMessage = recordMessage(data);
      if (serverMessage) message = serverMessage;
    } catch {
      // Keep the status-based message when the body is not JSON.
    }
    throw new Error(message);
  }
  return res.json() as Promise<T>;
}

function recordMessage(value: unknown): string | null {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const message = (value as Record<string, unknown>).message;
    return typeof message === "string" && message ? message : null;
  }
  return null;
}

export async function apiPost(path: string, body: URLSearchParams) {
  const res = await fetch(path, {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
  });
  return res;
}

function errorMessageFromText(text: string, status: number): string {
  const trimmed = text.trim();
  // An HTML error/SPA page is not a server message; never surface markup.
  if (!trimmed || trimmed.startsWith("<")) return `Request failed (${status})`;
  return trimmed.slice(0, 300);
}

/**
 * Form POST for the legacy Axum handlers, with redirect/HTML handling:
 * a redirect to /login (or a 401) means the session is gone, and a non-2xx
 * response throws the server's own message instead of letting callers treat
 * an HTML page as success. Successful responses are returned raw because
 * several handlers answer with a redirect whose target URL carries the new
 * entity id; callers must still verify persistence through the JSON API.
 */
export async function postForm(path: string, body: URLSearchParams): Promise<Response> {
  const res = await fetch(path, {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
  });
  if (res.url.includes("/login") || res.status === 401) throw new UnauthenticatedError("unauthenticated");
  if (!res.ok) {
    throw new Error(errorMessageFromText(await res.text().catch(() => ""), res.status));
  }
  return res;
}

/** Multipart variant of {@link postForm} (e.g. organization logo upload). */
export async function postMultipart(path: string, body: FormData): Promise<Response> {
  const res = await fetch(path, {
    method: "POST",
    credentials: "same-origin",
    body,
  });
  if (res.url.includes("/login") || res.status === 401) throw new UnauthenticatedError("unauthenticated");
  if (!res.ok) {
    throw new Error(errorMessageFromText(await res.text().catch(() => ""), res.status));
  }
  return res;
}

export async function login(email: string, password: string): Promise<boolean> {
  const body = new URLSearchParams({ email, password });
  const res = await apiPost("/login", body);
  return res.ok && !res.url.includes("/login");
}
