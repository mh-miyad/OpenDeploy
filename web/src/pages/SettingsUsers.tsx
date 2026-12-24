import { useQuery } from "@tanstack/react-query";
import { Building2, Loader2, Mail, Users } from "lucide-react";
import { useMemo, useState } from "react";
import { PageFrame } from "@/components/layout/AppShell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { apiGet, apiPost } from "@/lib/api";

interface UserRow {
  id: string;
  name: string;
  email: string;
  role: string;
}

interface InvitationRow {
  id: string;
  email: string;
  role: string;
  status: string;
  expiresAt: string;
  expired: boolean;
}

function text(value: unknown): string {
  return typeof value === "string" ? value : value == null ? "" : String(value);
}

function isInvitation(item: Record<string, any>): boolean {
  if (item.isInvitation || item.invitation) return true;
  const kind = text(item.kind ?? item.type).toLowerCase();
  if (kind === "invitation" || kind === "invite") return true;
  if (item.invitationId || item.inviteId) return true;
  const status = text(item.status).toLowerCase();
  return (
    status === "pending" &&
    (item.expiresAt != null || item.expires_at != null || item.expired != null)
  );
}

function toUser(item: Record<string, any>): UserRow {
  const user = item.user ?? {};
  const email = text(item.email ?? user.email);
  const name =
    text(item.name ?? item.firstName ?? user.name ?? user.firstName) || email.split("@")[0] || "Unknown";
  return {
    id: text(item.id ?? item.memberId ?? item.userId ?? user.id),
    name,
    email,
    role: text(item.role) || "member",
  };
}

function toInvitation(item: Record<string, any>): InvitationRow {
  const expiresAt = text(item.expiresAt ?? item.expires_at ?? item.expires);
  const expiredDate = expiresAt ? new Date(expiresAt).getTime() < Date.now() : false;
  return {
    id: text(item.id ?? item.invitationId ?? item.inviteId),
    email: text(item.email),
    role: text(item.role) || "member",
    status: text(item.status) || "pending",
    expiresAt,
    expired: item.expired === true || expiredDate,
  };
}

function parseUsers(data: unknown): { users: UserRow[]; invitations: InvitationRow[] } {
  const raw = (data ?? {}) as Record<string, any>;
  const items: Record<string, any>[] = Array.isArray(data)
    ? data
    : (raw.items ?? raw.users ?? raw.members ?? []);
  const separate: Record<string, any>[] =
    raw.invitations ?? raw.pendingInvitations ?? raw.invites ?? raw.pending_invites ?? [];

  const fromItems = items.filter(isInvitation);
  const users = items.filter((item) => !isInvitation(item)).map(toUser);

  const seen = new Set<string>();
  const invitations: InvitationRow[] = [];
  for (const item of [...separate, ...fromItems]) {
    const inv = toInvitation(item);
    if (inv.status && inv.status.toLowerCase() !== "pending") continue;
    const key = inv.id || inv.email.toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    invitations.push(inv);
  }
  return { users, invitations };
}

export function SettingsUsersPage() {
  const { data, isPending, isError, refetch } = useQuery({
    queryKey: ["settings-users"],
    queryFn: () => apiGet("/api/settings/users"),
  });
  const [sending, setSending] = useState(false);
  const [inviteError, setInviteError] = useState<string | null>(null);
  const [inviteSent, setInviteSent] = useState(false);

  const { users, invitations } = useMemo(() => parseUsers(data), [data]);

  const onInvite = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const formData = new FormData(form);
    // The Maud invite handler (POST /members) expects urlencoded form fields.
    const body = new URLSearchParams({
      email: text(formData.get("email")),
      role: text(formData.get("role")) || "member",
    });
    setSending(true);
    setInviteError(null);
    setInviteSent(false);
    try {
      const res = await apiPost("/members", body);
      if (!res.ok) throw new Error("Could not send invitation.");
      form.reset();
      setInviteSent(true);
      await refetch();
    } catch {
      setInviteError("Could not send invitation.");
    } finally {
      setSending(false);
    }
  };

  return (
    <PageFrame>
      <div className="mx-auto flex w-full max-w-5xl flex-col gap-4">
        <section className="rounded-xl border p-2.5">
          <div className="rounded-xl bg-background">
            <div className="flex items-start justify-between gap-3 p-4">
              <div className="flex flex-col gap-1">
                <h1 className="flex items-center gap-2 text-xl font-semibold">
                  <Users className="size-6 self-center text-muted-foreground" />
                  Users
                </h1>
                <p className="text-sm text-muted-foreground">
                  Add your users to your OpenDeploy account.
                </p>
              </div>
              <Button asChild variant="outline" size="sm">
                <a href="/settings/organizations">
                  <Building2 className="size-4" />
                  Organizations
                </a>
              </Button>
            </div>
            <div className="border-t px-4 py-8">
              {isPending ? (
                <div className="flex min-h-[25vh] items-center justify-center gap-2 text-sm text-muted-foreground">
                  <span>Loading...</span>
                  <Loader2 className="size-4 animate-spin" />
                </div>
              ) : isError ? (
                <p className="text-sm text-muted-foreground">Could not load users.</p>
              ) : users.length === 0 ? (
                <div className="flex min-h-[25vh] flex-col items-center justify-center gap-3">
                  <Users className="size-8 self-center text-muted-foreground" />
                  <span className="text-base text-muted-foreground">
                    Invite users to your OpenDeploy account
                  </span>
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b text-left text-muted-foreground">
                        <th className="px-2 py-2 font-medium">User</th>
                        <th className="px-2 py-2 text-center font-medium">Role</th>
                        <th className="px-2 py-2 text-right font-medium">Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {users.map((user) => {
                        const initial = (user.name || user.email || "?")
                          .charAt(0)
                          .toUpperCase();
                        return (
                          <tr key={user.id || user.email} className="border-b last:border-0">
                            <td className="px-2 py-3">
                              <span className="flex items-center gap-3">
                                <span
                                  aria-hidden="true"
                                  className="avatar-sm flex size-8 shrink-0 items-center justify-center rounded-full bg-muted text-sm font-medium"
                                >
                                  {initial}
                                </span>
                                <span className="flex min-w-0 flex-col">
                                  <span className="truncate font-medium">{user.name}</span>
                                  <span className="truncate text-muted-foreground">{user.email}</span>
                                </span>
                              </span>
                            </td>
                            <td className="px-2 py-3 text-center">
                              <Badge variant="outline">{user.role}</Badge>
                            </td>
                            <td className="px-2 py-3 text-right">
                              {user.id ? (
                                <Button asChild variant="outline" size="sm">
                                  <a href={`/settings/users/${encodeURIComponent(user.id)}`}>Manage</a>
                                </Button>
                              ) : null}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        </section>

        <section className="rounded-xl border p-2.5">
          <div className="rounded-xl bg-background">
            <div className="flex flex-col gap-1 p-4">
              <h2 className="flex items-center gap-2 text-xl font-semibold">
                <Mail className="size-6 self-center text-muted-foreground" />
                Invitations
              </h2>
              <p className="text-sm text-muted-foreground">
                Create invitations to your organization.
              </p>
            </div>
            <div className="border-t px-4 py-8">
              {isPending ? (
                <div className="flex items-center justify-center gap-2 text-sm text-muted-foreground">
                  <span>Loading...</span>
                  <Loader2 className="size-4 animate-spin" />
                </div>
              ) : invitations.length === 0 ? (
                <p className="text-sm text-muted-foreground">No pending invitations.</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b text-left text-muted-foreground">
                        <th className="px-2 py-2 font-medium">Email</th>
                        <th className="px-2 py-2 text-center font-medium">Role</th>
                        <th className="px-2 py-2 text-center font-medium">Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {invitations.map((inv) => (
                        <tr key={inv.id || inv.email} className="border-b last:border-0">
                          <td className="px-2 py-3">{inv.email}</td>
                          <td className="px-2 py-3 text-center">
                            <Badge variant="outline">{inv.role}</Badge>
                          </td>
                          <td className="px-2 py-3 text-center">
                            <Badge variant="outline">
                              {inv.status}
                              {inv.expired ? " (Expired)" : ""}
                            </Badge>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              <form
                method="post"
                action="/members"
                onSubmit={(e) => void onInvite(e)}
                className="mt-6 flex flex-col gap-3 sm:flex-row sm:items-end"
              >
                <label className="flex flex-1 flex-col gap-1.5 text-sm font-medium">
                  Email
                  <Input
                    name="email"
                    type="email"
                    required
                    autoComplete="off"
                    placeholder="you@example.com"
                  />
                </label>
                <label className="flex flex-col gap-1.5 text-sm font-medium">
                  Role
                  <select
                    name="role"
                    aria-label="Role"
                    defaultValue="member"
                    className="h-10 rounded-md border border-input bg-transparent px-3 text-sm dark:bg-input/30"
                  >
                    <option value="member">Member</option>
                    <option value="admin">Admin</option>
                  </select>
                </label>
                <Button type="submit" disabled={sending}>
                  {sending ? "Sending..." : "Send"}
                </Button>
              </form>
              {inviteSent && (
                <p className="mt-3 text-sm text-muted-foreground">Invitation created.</p>
              )}
              {inviteError && (
                <p role="alert" className="mt-3 text-sm text-destructive">
                  {inviteError}
                </p>
              )}
            </div>
          </div>
        </section>
      </div>
    </PageFrame>
  );
}
