import { useQuery } from "@tanstack/react-query";
import { Loader2, Search, Smartphone, User } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import { PageFrame } from "@/components/layout/AppShell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { apiGet, apiPost } from "@/lib/api";

type AnyRow = Record<string, any>;

function field(row: AnyRow, ...keys: string[]): unknown {
  const sources = [row, row?.user, row?.User];
  for (const source of sources) {
    if (!source || typeof source !== "object") continue;
    for (const key of keys) {
      const value = source[key];
      if (value !== undefined && value !== null && value !== "") return value;
    }
  }
  return undefined;
}

function asText(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return "";
}

function formatDate(value: unknown): string {
  const text = asText(value);
  if (!text) return "-";
  const date = typeof value === "number" ? new Date(value < 1e12 ? value * 1000 : value) : new Date(text);
  if (Number.isNaN(date.getTime())) return text;
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

async function postForm(
  e: React.FormEvent<HTMLFormElement>,
  action: string,
  setBusy: (busy: boolean) => void,
  setError: (error: string | null) => void,
) {
  e.preventDefault();
  const body = new URLSearchParams();
  for (const [key, value] of new FormData(e.currentTarget).entries()) {
    if (typeof value === "string") body.set(key, value);
  }
  setBusy(true);
  setError(null);
  try {
    const res = await apiPost(action, body);
    if (!res.ok || res.url.includes("/login")) throw new Error("request failed");
    window.location.reload();
  } catch {
    setBusy(false);
    setError("Could not save. Check your details and try again.");
  }
}

function Card({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="rounded-xl border bg-background p-5 sm:p-6">
      <h2 className="text-base font-semibold">{title}</h2>
      <div className="mt-4">{children}</div>
    </section>
  );
}

function normalizeApiKeys(data: any): AnyRow[] {
  const list = Array.isArray(data)
    ? data
    : (data?.items ?? data?.apiKeys ?? data?.keys ?? data?.data ?? data?.rows ?? []);
  return Array.isArray(list) ? list.filter((row) => row && typeof row === "object") : [];
}

function apiKeyId(row: AnyRow): string {
  return asText(field(row, "id", "_id"));
}

export function SettingsProfilePage() {
  const { data: me } = useQuery({
    queryKey: ["me"],
    queryFn: () => apiGet("/api/me") as Promise<any>,
  });
  const [profileBusy, setProfileBusy] = useState(false);
  const [profileError, setProfileError] = useState<string | null>(null);
  const [passwordBusy, setPasswordBusy] = useState(false);
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const {
    data: apiKeysData,
    isPending: apiKeysPending,
    isError: apiKeysError,
    refetch: refetchApiKeys,
  } = useQuery({
    queryKey: ["settings-api-keys"],
    queryFn: () => apiGet("/api/settings/api-keys") as Promise<any>,
  });
  const [creatingKey, setCreatingKey] = useState(false);
  const [createKeyError, setCreateKeyError] = useState<string | null>(null);
  const [createdKey, setCreatedKey] = useState<string | null>(null);
  const [createKeyFallback, setCreateKeyFallback] = useState(false);
  const [keyCopied, setKeyCopied] = useState(false);
  const [deleteKeyTarget, setDeleteKeyTarget] = useState<AnyRow | null>(null);
  const [deletingKey, setDeletingKey] = useState(false);
  const [deleteKeyError, setDeleteKeyError] = useState<string | null>(null);
  const apiKeyRows = useMemo(() => normalizeApiKeys(apiKeysData), [apiKeysData]);

  const createApiKey = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const body = new URLSearchParams();
    for (const [key, value] of new FormData(form).entries()) {
      if (typeof value === "string") body.set(key, value);
    }
    setCreatingKey(true);
    setCreateKeyError(null);
    setCreatedKey(null);
    setCreateKeyFallback(false);
    setKeyCopied(false);
    try {
      const res = await apiPost("/account/api-keys", body);
      if (!res.ok || res.url.includes("/login")) throw new Error("request failed");
      const doc = new DOMParser().parseFromString(await res.text(), "text/html");
      const codeEl = doc.querySelector('section[role="status"] code, [role="status"] code');
      const parsedKey = codeEl?.textContent?.trim() ?? "";
      if (parsedKey) {
        setCreatedKey(parsedKey);
      } else {
        setCreateKeyFallback(true);
      }
      form.reset();
      await refetchApiKeys();
    } catch {
      setCreateKeyError("Could not create this key. Check your details and try again.");
    } finally {
      setCreatingKey(false);
    }
  };

  const deleteApiKey = async () => {
    const id = deleteKeyTarget ? apiKeyId(deleteKeyTarget) : "";
    if (!id) return;
    setDeletingKey(true);
    setDeleteKeyError(null);
    try {
      const res = await apiPost("/account/api-keys/delete", new URLSearchParams({ id }));
      if (!res.ok || res.url.includes("/login")) throw new Error("request failed");
      setDeleteKeyTarget(null);
      await refetchApiKeys();
    } catch {
      setDeleteKeyError("Could not delete this key.");
    } finally {
      setDeletingKey(false);
    }
  };

  const user: AnyRow = me?.user && typeof me.user === "object" ? me.user : (me ?? {});
  const name = asText(field(user, "firstName", "name"));
  const email = asText(field(user, "email"));
  const twoFactor = field(
    user,
    "twoFactorEnabled",
    "two_factor_enabled",
    "hasTwoFactor",
    "twoFactor",
    "isTwoFactorEnabled",
    "twoFactorActivated",
  );
  const twoFactorKnown = twoFactor === true || twoFactor === false;

  return (
    <PageFrame>
      <div>
        <h1 className="flex items-center gap-2 text-xl font-semibold">
          <User className="size-6 self-center text-muted-foreground" />
          Account
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">Change the details of your profile here.</p>
      </div>

      <Card title="Profile">
        {profileError && (
          <div role="alert" className="mb-4 rounded-lg border border-destructive/25 bg-destructive/10 px-3 py-2 text-[13px]">
            {profileError}
          </div>
        )}
        <form
          key={`${name}-${email}`}
          className="flex flex-col gap-4"
          onSubmit={(e) => void postForm(e, "/account", setProfileBusy, setProfileError)}
        >
          <label className="flex flex-col gap-1.5 text-sm font-medium">
            Name
            <Input name="name" defaultValue={name} required maxLength={100} autoComplete="name" />
          </label>
          <label className="flex flex-col gap-1.5 text-sm font-medium">
            Email
            <Input name="email" type="email" defaultValue={email} required autoComplete="email" />
          </label>
          <label className="flex flex-col gap-1.5 text-sm font-medium">
            Current password
            <Input name="password" type="password" required autoComplete="current-password" />
          </label>
          <div className="flex justify-end">
            <Button type="submit" disabled={profileBusy}>
              {profileBusy ? "Saving..." : "Save"}
            </Button>
          </div>
        </form>
      </Card>

      <Card title="Password">
        {passwordError && (
          <div role="alert" className="mb-4 rounded-lg border border-destructive/25 bg-destructive/10 px-3 py-2 text-[13px]">
            {passwordError}
          </div>
        )}
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => void postForm(e, "/account/password", setPasswordBusy, setPasswordError)}
        >
          <label className="flex flex-col gap-1.5 text-sm font-medium">
            Current password
            <Input name="password" type="password" required autoComplete="current-password" />
          </label>
          <label className="flex flex-col gap-1.5 text-sm font-medium">
            New password
            <Input name="new" type="password" required minLength={8} autoComplete="new-password" />
          </label>
          <p className="text-sm text-muted-foreground">Changing it signs you out everywhere else.</p>
          <div className="flex justify-end">
            <Button type="submit" disabled={passwordBusy}>
              {passwordBusy ? "Changing..." : "Change password"}
            </Button>
          </div>
        </form>
      </Card>

      <Card title="Two-factor authentication">
        <div className="flex flex-wrap items-center gap-2">
          <p className="text-sm text-muted-foreground">
            {twoFactor === true
              ? "Two-factor authentication is enabled for your account."
              : twoFactor === false
                ? "Two-factor authentication is not enabled for your account."
                : "Manage two-factor authentication on the account page."}
          </p>
          <Badge variant={twoFactor === true ? "secondary" : "outline"}>
            {twoFactor === true ? "Enabled" : twoFactor === false ? "Disabled" : "Unknown"}
          </Badge>
        </div>
        {!twoFactorKnown && (
          <p className="mt-2 text-sm text-muted-foreground">
            Your current sign-in details do not include a two-factor status.
          </p>
        )}
        <div className="mt-4">
          <Button asChild variant="outline">
            <a href="/account">Manage two-factor authentication</a>
          </Button>
        </div>
      </Card>

      <Card title="Passkeys">
        <p className="text-sm text-muted-foreground">
          Sign in with your fingerprint, face or security key instead of your password.
        </p>
        <div className="mt-4">
          <Button asChild variant="outline">
            <a href="/account">Manage passkeys</a>
          </Button>
        </div>
      </Card>

      <Card title="API keys">
        <p className="text-sm text-muted-foreground">
          Keys let scripts and other programs use OpenDeploy in your name.
        </p>
        {(createKeyError || deleteKeyError) && (
          <div role="alert" className="mt-4 rounded-lg border border-destructive/25 bg-destructive/10 px-3 py-2 text-[13px]">
            {createKeyError ?? deleteKeyError}
          </div>
        )}
        {createdKey && (
          <div role="status" className="mt-4 rounded-lg border bg-secondary/50 px-3 py-3">
            <p className="text-sm">
              <strong>Your new key. Copy it now, because it is not shown again.</strong>
            </p>
            <code className="mt-2 block font-mono text-sm break-all select-all">{createdKey}</code>
            <div className="mt-3">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(createdKey);
                    setKeyCopied(true);
                  } catch {
                    setKeyCopied(false);
                  }
                }}
              >
                {keyCopied ? "Copied" : "Copy key"}
              </Button>
            </div>
          </div>
        )}
        {createKeyFallback && (
          <p className="mt-4 text-sm text-muted-foreground">
            Created. Open the classic API keys page to copy the key.{" "}
            <a href="/account/api-keys" className="underline">
              /account/api-keys
            </a>
          </p>
        )}
        <div className="mt-4">
          {apiKeysPending ? (
            <p className="flex items-center gap-2 text-sm text-muted-foreground">
              <span>Loading...</span>
              <Loader2 className="size-4 animate-spin" />
            </p>
          ) : apiKeysError ? (
            <p className="text-sm text-muted-foreground">
              Could not load API keys.{" "}
              <a href="/account/api-keys" className="underline">
                Manage API keys
              </a>
            </p>
          ) : apiKeyRows.length === 0 ? (
            <p className="text-sm text-muted-foreground">No keys yet.</p>
          ) : (
            <ul className="divide-y rounded-md border">
              {apiKeyRows.map((row, index) => {
                const id = apiKeyId(row);
                const created = field(row, "createdAt", "created_at", "created");
                const lastUsed = field(row, "lastUsedAt", "last_used_at", "lastUsed", "last_used");
                return (
                  <li key={id || index} className="flex items-center justify-between gap-4 px-3 py-2.5">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium">
                        {asText(field(row, "name")) || "Unnamed key"}
                      </p>
                      {(created !== undefined || lastUsed !== undefined) && (
                        <p className="text-xs text-muted-foreground">
                          {created !== undefined && <>Created {formatDate(created)}</>}
                          {created !== undefined && lastUsed !== undefined && " · "}
                          {lastUsed !== undefined && <>Last used {formatDate(lastUsed)}</>}
                        </p>
                      )}
                    </div>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={!id}
                      onClick={() => setDeleteKeyTarget(row)}
                    >
                      Delete
                    </Button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
        <form onSubmit={(e) => void createApiKey(e)} className="mt-6 flex flex-col gap-4 border-t pt-6">
          <label className="flex flex-col gap-1.5 text-sm font-medium">
            Name
            <Input name="name" required maxLength={32} placeholder="GitHub Actions" autoComplete="off" />
          </label>
          <label className="flex flex-col gap-1.5 text-sm font-medium">
            Expires
            <select
              name="days"
              defaultValue="90"
              className="h-9 rounded-md border border-input bg-background px-3 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px]"
            >
              <option value="90">In 90 days</option>
              <option value="30">In 30 days</option>
              <option value="365">In a year</option>
              <option value="0">Never</option>
            </select>
          </label>
          <p className="text-sm text-muted-foreground">
            A key works for this organization only and can do what you can do in it.
          </p>
          <div className="flex justify-end">
            <Button type="submit" disabled={creatingKey}>
              {creatingKey ? "Creating..." : "Create key"}
            </Button>
          </div>
        </form>

        <Dialog
          open={deleteKeyTarget !== null}
          onOpenChange={(open) => {
            if (!open && !deletingKey) setDeleteKeyTarget(null);
          }}
        >
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Delete API key?</DialogTitle>
            </DialogHeader>
            <p className="text-sm text-muted-foreground">
              Delete the key {asText(field(deleteKeyTarget ?? {}, "name")) || "this key"}? Programs that use it
              stop working.
            </p>
            <DialogFooter>
              <Button variant="outline" disabled={deletingKey} onClick={() => setDeleteKeyTarget(null)}>
                Cancel
              </Button>
              <Button variant="destructive" disabled={deletingKey} onClick={() => void deleteApiKey()}>
                {deletingKey ? "Deleting..." : "Delete"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </Card>
    </PageFrame>
  );
}

interface Column {
  id: string;
  label: string;
  className?: string;
  render: (row: AnyRow) => ReactNode;
}

function normalizeSessions(data: any): AnyRow[] {
  const list = Array.isArray(data)
    ? data
    : (data?.items ?? data?.sessions ?? data?.data ?? data?.rows ?? []);
  return Array.isArray(list) ? list.filter((row) => row && typeof row === "object") : [];
}

function sessionId(row: AnyRow): string {
  return asText(field(row, "id", "sessionId", "session_id", "_id"));
}

function isCurrentSession(row: AnyRow): boolean {
  return field(row, "isCurrent", "current", "is_current", "currentSession") === true;
}

export function SettingsSessionsPage() {
  const { data, isPending, isError, refetch } = useQuery({
    queryKey: ["settings-sessions"],
    queryFn: () => apiGet("/api/settings/sessions") as Promise<any>,
  });
  const [search, setSearch] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const rows = useMemo(() => normalizeSessions(data), [data]);

  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase();
    if (!term) return rows;
    return rows.filter((row) => {
      try {
        return JSON.stringify(row).toLowerCase().includes(term);
      } catch {
        return false;
      }
    });
  }, [rows, search]);

  const columns = useMemo<Column[]>(() => {
    const has = (...keys: string[]) => rows.some((row) => field(row, ...keys) !== undefined);
    const cols: Column[] = [];

    if (has("email", "firstName", "lastName", "userId", "user_id", "user")) {
      cols.push({
        id: "user",
        label: "User",
        render: (row) => {
          const person = [asText(field(row, "firstName", "first_name")), asText(field(row, "lastName", "last_name"))]
            .filter(Boolean)
            .join(" ");
          const mail = asText(field(row, "email"));
          const label = person && mail ? `${person} (${mail})` : person || mail || asText(field(row, "userId", "user_id")) || "-";
          return (
            <span className="flex items-center gap-2">
              <span>{label}</span>
              {isCurrentSession(row) && (
                <Badge variant="secondary" className="text-xs">
                  Current
                </Badge>
              )}
            </span>
          );
        },
      });
    }
    if (has("createdAt", "created_at", "created", "signedInAt", "signed_in_at")) {
      cols.push({
        id: "createdAt",
        label: "Signed in",
        className: "whitespace-nowrap",
        render: (row) => (
          <span className="text-sm whitespace-nowrap text-muted-foreground">
            {formatDate(field(row, "createdAt", "created_at", "created", "signedInAt", "signed_in_at"))}
          </span>
        ),
      });
    }
    const hasLastSeen = has("lastSeenAt", "last_seen_at", "lastSeen", "last_seen");
    const hasExpires = has("expiresAt", "expires_at", "expires");
    if (hasLastSeen || hasExpires) {
      const keys = hasLastSeen
        ? ["lastSeenAt", "last_seen_at", "lastSeen", "last_seen"]
        : ["expiresAt", "expires_at", "expires"];
      cols.push({
        id: "lastSeenOrExpires",
        label: hasLastSeen ? "Last seen" : "Expires",
        className: "whitespace-nowrap",
        render: (row) => (
          <span className="text-sm whitespace-nowrap text-muted-foreground">{formatDate(field(row, ...keys))}</span>
        ),
      });
    }
    if (has("ipAddress", "ip_address", "ip", "address")) {
      cols.push({
        id: "ipAddress",
        label: "IP Address",
        render: (row) => (
          <span className="font-mono text-sm">{asText(field(row, "ipAddress", "ip_address", "ip", "address")) || "-"}</span>
        ),
      });
    }
    if (has("userAgent", "user_agent", "device", "browser")) {
      cols.push({
        id: "userAgent",
        label: "Device",
        render: (row) => (
          <span className="block max-w-[220px] truncate text-sm text-muted-foreground" title={asText(field(row, "userAgent", "user_agent", "device", "browser"))}>
            {asText(field(row, "userAgent", "user_agent", "device", "browser")) || "-"}
          </span>
        ),
      });
    }

    if (cols.length === 0 && rows.length > 0) {
      for (const key of Object.keys(rows[0]).slice(0, 4)) {
        cols.push({
          id: key,
          label: key,
          render: (row) => <span className="text-sm">{asText(field(row, key)) || "-"}</span>,
        });
      }
    }
    return cols;
  }, [rows]);

  const revoke = async (row: AnyRow) => {
    const id = sessionId(row);
    if (!id || !window.confirm("Sign this browser out?")) return;
    setBusyId(id);
    setError(null);
    try {
      const res = await apiPost("/account/sessions/end", new URLSearchParams({ id }));
      if (!res.ok || res.url.includes("/login")) throw new Error("request failed");
      await refetch();
    } catch {
      setError("Could not revoke this session.");
    } finally {
      setBusyId(null);
    }
  };

  return (
    <PageFrame>
      <div>
        <h1 className="flex items-center gap-2 text-xl font-semibold">
          <Smartphone className="size-6 self-center text-muted-foreground" />
          Sessions
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Manage active sessions across your organization. Revoke sessions to force logout.
        </p>
      </div>

      <section className="rounded-xl border bg-background p-5 sm:p-6">
        {error && (
          <div role="alert" className="mb-4 rounded-lg border border-destructive/25 bg-destructive/10 px-3 py-2 text-[13px]">
            {error}
          </div>
        )}
        {isPending ? (
          <div className="flex min-h-[25vh] items-center justify-center gap-2 text-sm text-muted-foreground">
            <span>Loading...</span>
            <Loader2 className="size-4 animate-spin" />
          </div>
        ) : isError ? (
          <p className="py-10 text-center text-sm text-muted-foreground">Could not load sessions.</p>
        ) : rows.length === 0 ? (
          <div className="flex min-h-[25vh] flex-col items-center justify-center gap-3">
            <Smartphone className="size-8 self-center text-muted-foreground" />
            <span className="text-base text-muted-foreground">No sessions found</span>
          </div>
        ) : (
          <div className="flex flex-col gap-4">
            <div className="relative w-full max-w-xs">
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search by IP, device..."
                aria-label="Search sessions"
                className="pr-10"
              />
              <Search className="absolute top-1/2 right-3 size-4 -translate-y-1/2 text-muted-foreground" />
            </div>

            <div className="overflow-x-auto rounded-md border">
              <table className="w-full caption-bottom text-sm">
                <thead className="[&_tr]:border-b">
                  <tr className="border-b transition-colors hover:bg-muted/50">
                    {columns.map((column) => (
                      <th
                        key={column.id}
                        className="h-12 px-4 text-left align-middle font-medium whitespace-nowrap text-muted-foreground"
                      >
                        {column.label}
                      </th>
                    ))}
                    <th className="h-12 px-4 text-right align-middle font-medium whitespace-nowrap text-muted-foreground">
                      Actions
                    </th>
                  </tr>
                </thead>
                <tbody className="[&_tr:last-child]:border-0">
                  {filtered.length === 0 ? (
                    <tr className="border-b transition-colors hover:bg-muted/50">
                      <td colSpan={columns.length + 1} className="h-24 p-4 text-center align-middle text-muted-foreground">
                        No sessions match your filters.
                      </td>
                    </tr>
                  ) : (
                    filtered.map((row, index) => {
                      const id = sessionId(row);
                      return (
                        <tr key={id || index} className="border-b transition-colors hover:bg-muted/50">
                          {columns.map((column) => (
                            <td key={column.id} className={`p-4 align-middle ${column.className ?? ""}`}>
                              {column.render(row)}
                            </td>
                          ))}
                          <td className="p-4 text-right align-middle">
                            {isCurrentSession(row) ? (
                              <span className="text-sm text-muted-foreground">This one</span>
                            ) : id ? (
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                disabled={busyId === id}
                                onClick={() => void revoke(row)}
                              >
                                {busyId === id ? "Revoking..." : "Revoke"}
                              </Button>
                            ) : (
                              <Button type="button" variant="outline" size="sm" disabled title="Session id is unavailable">
                                Revoke
                              </Button>
                            )}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </section>
    </PageFrame>
  );
}
