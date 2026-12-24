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

export async function login(email: string, password: string): Promise<boolean> {
  const body = new URLSearchParams({ email, password });
  const res = await apiPost("/login", body);
  return res.ok && !res.url.includes("/login");
}
