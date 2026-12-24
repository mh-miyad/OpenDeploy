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
