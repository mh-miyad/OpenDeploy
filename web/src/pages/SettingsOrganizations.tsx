import { useQuery } from "@tanstack/react-query";
import { Building2, Loader2 } from "lucide-react";
import { useMemo, useState } from "react";
import { PageFrame } from "@/components/layout/AppShell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { apiGet, apiPost } from "@/lib/api";

type AnyRow = Record<string, any>;

interface OrgRow {
  id: string;
  name: string;
  role: string;
  isDefault: boolean;
  isActive?: boolean;
  members?: number;
  servers?: number;
  projects?: number;
  hasLogo: boolean;
}

function text(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return "";
}

function pick(row: AnyRow, ...keys: string[]): unknown {
  for (const key of keys) {
    const value = row?.[key];
    if (value !== undefined && value !== null && value !== "") return value;
  }
  return undefined;
}

function boolValue(value: unknown): boolean | undefined {
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;
  if (typeof value === "string") {
    const lowered = value.trim().toLowerCase();
    if (["true", "1", "yes"].includes(lowered)) return true;
    if (["false", "0", "no"].includes(lowered)) return false;
  }
  return undefined;
}

function countValue(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() && Number.isFinite(Number(value))) return Number(value);
  if (Array.isArray(value)) return value.length;
  return undefined;
}

function toOrg(item: AnyRow, activeOrgId: string): OrgRow {
  const id = text(pick(item, "id", "organizationId", "organisationId", "orgId"));
  const isActive = boolValue(pick(item, "isActive", "active", "isCurrent", "current"));
  const logo = pick(item, "hasLogo", "hasIcon", "logo", "icon", "iconUrl", "logoUrl");
  return {
    id,
    name: text(pick(item, "name", "organizationName", "organisationName")) || id || "Organization",
    role: text(pick(item, "role", "yourRole", "memberRole")) || "member",
    isDefault: boolValue(pick(item, "isDefault", "is_default", "default", "opensFirst", "isOpensFirst")) ?? false,
    isActive: isActive ?? (activeOrgId ? id === activeOrgId : undefined),
    members: countValue(pick(item, "members", "memberCount", "membersCount", "member_count")),
    servers: countValue(pick(item, "servers", "serverCount", "serversCount", "server_count")),
    projects: countValue(pick(item, "projects", "projectCount", "projectsCount", "project_count")),
    hasLogo: boolValue(logo) ?? (typeof logo === "string" && logo.length > 0),
  };
}

function parseOrgs(data: unknown, activeOrgId: string): OrgRow[] {
  const raw = (data ?? {}) as AnyRow;
  const items: AnyRow[] = Array.isArray(data)
    ? data
    : (raw.items ?? raw.organizations ?? raw.organisations ?? raw.orgs ?? raw.data ?? []);
  if (!Array.isArray(items)) return [];
  return items
    .filter((item) => item && typeof item === "object")
    .map((item) => toOrg(item, activeOrgId));
}

export function OrganizationsPage() {
  const { data: me } = useQuery({
    queryKey: ["me"],
    queryFn: () => apiGet("/api/me") as Promise<any>,
  });
  const { data, isPending, isError, refetch } = useQuery({
    queryKey: ["settings-organizations"],
    queryFn: () => apiGet("/api/settings/organizations") as Promise<any>,
  });
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<OrgRow | null>(null);
  const [createBusy, setCreateBusy] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  const activeOrgId = useMemo(() => {
    const sources = [me, me?.user, me?.me].filter((source) => source && typeof source === "object");
    for (const source of sources) {
      const picked = text(pick(source, "orgId", "org_id", "activeOrganizationId", "currentOrganizationId", "organizationId"));
      if (picked) return picked;
    }
    return "";
  }, [me]);

  const orgs = useMemo(() => parseOrgs(data, activeOrgId), [data, activeOrgId]);

  // The Maud handlers use Axum Form, which expects urlencoded bodies, not multipart.
  const postChecked = async (path: string, body: URLSearchParams) => {
    const res = await apiPost(path, body);
    if (!res.ok || res.url.includes("/login")) throw new Error("request failed");
    return res;
  };

  const switchOrg = async (org: OrgRow) => {
    setBusy(`switch:${org.id}`);
    setError(null);
    try {
      // Same as AppShell switchOrg: POST FormData-equivalent { id } then reload.
      await postChecked("/organizations/switch", new URLSearchParams({ id: org.id }));
      window.location.reload();
    } catch {
      setBusy(null);
      setError("Could not switch organization.");
    }
  };

  const setDefault = async (org: OrgRow) => {
    setBusy(`default:${org.id}`);
    setError(null);
    try {
      await postChecked("/organizations/default", new URLSearchParams({ id: org.id }));
      await refetch();
    } catch {
      setError("Could not set this organization as default.");
    } finally {
      setBusy(null);
    }
  };

  const deleteOrg = async () => {
    if (!deleteTarget) return;
    const org = deleteTarget;
    setBusy(`delete:${org.id}`);
    setError(null);
    try {
      await postChecked(`/organizations/${encodeURIComponent(org.id)}/delete`, new URLSearchParams());
      setDeleteTarget(null);
      await refetch();
    } catch {
      setError("Could not delete this organization.");
    } finally {
      setBusy(null);
    }
  };

  const createOrg = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const name = text(new FormData(form).get("name")).trim();
    if (!name) return;
    setCreateBusy(true);
    setCreateError(null);
    try {
      await postChecked("/organizations", new URLSearchParams({ name }));
      form.reset();
      // The Maud create handler also switches the session to the new organization.
      window.location.reload();
    } catch {
      setCreateBusy(false);
      setCreateError("Could not create this organization.");
    }
  };

  return (
    <PageFrame>
      <div className="mx-auto flex w-full max-w-5xl flex-col gap-4">
        <div>
          <h1 className="flex items-center gap-2 text-xl font-semibold">
            <Building2 className="size-6 self-center text-muted-foreground" />
            Organizations
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Each organization has its own servers, SSH keys, projects and databases.
          </p>
        </div>

        <section className="rounded-xl border p-5 sm:p-6">
          {error && (
            <div
              role="alert"
              className="mb-4 rounded-lg border border-destructive/25 bg-destructive/10 px-3 py-2 text-[13px]"
            >
              {error}
            </div>
          )}
          {isPending ? (
            <div className="flex min-h-[25vh] items-center justify-center gap-2 text-sm text-muted-foreground">
              <span>Loading...</span>
              <Loader2 className="size-4 animate-spin" />
            </div>
          ) : isError ? (
            <p className="py-10 text-center text-sm text-muted-foreground">Could not load organizations.</p>
          ) : orgs.length === 0 ? (
            <div className="flex min-h-[25vh] flex-col items-center justify-center gap-3">
              <Building2 className="size-8 self-center text-muted-foreground" />
              <span className="text-base text-muted-foreground">No organizations found</span>
            </div>
          ) : (
            <div className="flex flex-col gap-3">
              {orgs.map((org) => {
                const meta = [
                  org.members !== undefined ? `${org.members} member${org.members === 1 ? "" : "s"}` : "",
                  org.servers !== undefined ? `${org.servers} server${org.servers === 1 ? "" : "s"}` : "",
                  org.projects !== undefined ? `${org.projects} project${org.projects === 1 ? "" : "s"}` : "",
                ]
                  .filter(Boolean)
                  .join(" · ");
                const switching = busy === `switch:${org.id}`;
                const settingDefault = busy === `default:${org.id}`;
                return (
                  <div
                    key={org.id || org.name}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-xl border p-4 transition-colors hover:bg-muted/40"
                  >
                    <div className="flex min-w-0 items-center gap-3">
                      <span
                        aria-hidden="true"
                        className="flex size-10 shrink-0 items-center justify-center rounded-lg border bg-muted text-muted-foreground"
                      >
                        {org.hasLogo && org.id ? (
                          <img
                            src={`/organizations/${encodeURIComponent(org.id)}/icon/image`}
                            alt=""
                            className="size-5 rounded-sm object-contain"
                          />
                        ) : (
                          <Building2 className="size-5" />
                        )}
                      </span>
                      <span className="flex min-w-0 flex-col gap-1">
                        <span className="flex flex-wrap items-center gap-2">
                          <span className="truncate font-semibold">{org.name}</span>
                          <Badge variant="outline">{org.role}</Badge>
                          {org.isDefault && <Badge variant="secondary">Default</Badge>}
                          {org.isActive && <Badge>Active</Badge>}
                        </span>
                        {meta && <span className="text-sm text-muted-foreground">{meta}</span>}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      {!org.isActive && (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={!org.id || busy !== null}
                          onClick={() => void switchOrg(org)}
                        >
                          {switching ? "Switching..." : "Switch"}
                        </Button>
                      )}
                      {!org.isDefault && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          disabled={!org.id || busy !== null}
                          title="Open first after signing in"
                          onClick={() => void setDefault(org)}
                        >
                          {settingDefault ? "Setting..." : "Set default"}
                        </Button>
                      )}
                      {org.role === "owner" && (
                        <Button
                          type="button"
                          variant="destructive"
                          size="sm"
                          disabled={!org.id || busy !== null}
                          onClick={() => setDeleteTarget(org)}
                        >
                          Delete
                        </Button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        <section className="rounded-xl border p-5 sm:p-6">
          <h2 className="text-base font-semibold">New organization</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Create a separate organization for its own servers, projects and databases.
          </p>
          <form
            method="post"
            action="/organizations"
            onSubmit={(e) => void createOrg(e)}
            className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-end"
          >
            <label className="flex flex-1 flex-col gap-1.5 text-sm font-medium">
              Name
              <Input name="name" required maxLength={100} autoComplete="off" placeholder="Organization name" />
            </label>
            <Button type="submit" disabled={createBusy}>
              {createBusy ? "Creating..." : "Create organization"}
            </Button>
          </form>
          {createError && (
            <p role="alert" className="mt-3 text-sm text-destructive">
              {createError}
            </p>
          )}
        </section>
      </div>

      <Dialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open && !busy?.startsWith("delete:")) setDeleteTarget(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete organization?</DialogTitle>
          </DialogHeader>
          <DialogDescription>
            Delete the organization {deleteTarget?.name}? This cannot be undone.
          </DialogDescription>
          <DialogFooter>
            <Button
              variant="outline"
              disabled={busy?.startsWith("delete:")}
              onClick={() => setDeleteTarget(null)}
            >
              Cancel
            </Button>
            <Button
              variant="destructive"
              disabled={!deleteTarget?.id || busy?.startsWith("delete:")}
              onClick={() => void deleteOrg()}
            >
              {busy?.startsWith("delete:") ? "Deleting..." : "Delete"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </PageFrame>
  );
}
