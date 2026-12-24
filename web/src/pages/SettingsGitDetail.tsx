import { useQuery } from "@tanstack/react-query";
import { Link, useParams } from "@tanstack/react-router";
import { GitBranch, Loader2 } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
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

type AnyItem = Record<string, any>;

function first(item: AnyItem, keys: string[]) {
  for (const key of keys) {
    const value = item?.[key];
    if (value !== undefined && value !== null && value !== "") return value;
  }
  return undefined;
}

function text(item: AnyItem, keys: string[]): string | undefined {
  const value = first(item, keys);
  return value === undefined ? undefined : String(value);
}

function kindId(item: AnyItem, keys: string[]): string | undefined {
  const value = first(item, keys);
  if (typeof value === "string") return value;
  if (value && typeof value === "object") return value.id ?? value.name;
  return undefined;
}

function kindLabel(item: AnyItem, keys: string[], labels?: Record<string, string>): string | undefined {
  const id = kindId(item, keys);
  if (!id) return undefined;
  return labels?.[id] ?? labels?.[id.toLowerCase()] ?? id;
}

function itemsOf(data: any): AnyItem[] {
  if (Array.isArray(data)) return data as AnyItem[];
  if (Array.isArray(data?.items)) return data.items as AnyItem[];
  return [];
}

const GIT_KIND_LABELS: Record<string, string> = {
  github: "GitHub",
  gitlab: "GitLab",
  bitbucket: "Bitbucket",
  gitea: "Gitea",
};

const KIND_KEYS = ["providerType", "kind", "service", "provider"];
const ID_KEYS = ["id", "githubId", "gitlabId", "giteaId", "bitbucketId", "gitProviderId", "providerId"];

function accountIdOf(item: AnyItem, routeId?: string): string {
  return text(item, ID_KEYS) ?? routeId ?? "";
}

function isReady(item: AnyItem): boolean {
  if (typeof item.ready === "boolean") return item.ready;
  if (typeof item.ready === "string") return ["true", "1"].includes(item.ready.toLowerCase());
  const status = text(item, ["status"])?.toLowerCase();
  return status ? ["active", "ready", "connected", "ok"].includes(status) : false;
}

// Maud handlers use Axum Form, which expects urlencoded bodies, not multipart.
function formBody(data: FormData) {
  return new URLSearchParams([...data.entries()].map(([k, v]) => [k, String(v)]));
}

interface CatalogItem {
  name: string;
  visibility?: string;
  private?: boolean;
  is_private?: boolean;
}

async function fetchCatalog(account: string, q: string, signal?: AbortSignal) {
  const params = new URLSearchParams({ account, q, page: "1" });
  const res = await fetch(`/deploy/catalog?${params}`, { credentials: "same-origin", signal });
  if (res.redirected || res.url.includes("/login")) throw new Error("unauthenticated");
  if (!res.ok) throw new Error("catalog unavailable");
  return (await res.json()) as { items?: CatalogItem[]; more?: boolean; default?: string };
}

export function SettingsGitDetailPage() {
  const { id: routeId } = useParams({ strict: false }) as { id?: string };
  const [repoQ, setRepoQ] = useState("");
  const [debouncedQ, setDebouncedQ] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveStatus, setSaveStatus] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [shareBusy, setShareBusy] = useState(false);
  const [shareChecked, setShareChecked] = useState<boolean | null>(null);
  const [shareError, setShareError] = useState<string | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const accountsQuery = useQuery({
    queryKey: ["settings", "/api/settings/git-accounts"],
    queryFn: () => apiGet("/api/settings/git-accounts"),
  });

  const item = itemsOf(accountsQuery.data).find((candidate) =>
    routeId ? ID_KEYS.map((key) => text(candidate, [key])).filter(Boolean).includes(routeId) : false,
  );

  // The settings API exposes the kind-specific id as `id`; the Maud routes key on it.
  const accountId = item ? accountIdOf(item, routeId) : (routeId ?? "");
  const base = `/git-accounts/${accountId}`;
  const kind = item ? (kindId(item, KIND_KEYS)?.toLowerCase() ?? "") : "";
  const kindName = item ? (text(item, ["kindName"]) ?? kindLabel(item, KIND_KEYS, GIT_KIND_LABELS)) : undefined;
  const url = item ? text(item, ["url", "githubUrl", "gitlabUrl", "giteaUrl", "bitbucketUrl", "host", "endpoint"]) : undefined;
  const ready = item ? isReady(item) : false;
  const shared = item ? first(item, ["sharedWithOrganization", "shared"]) === true : false;

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedQ(repoQ), 280);
    return () => clearTimeout(timer);
  }, [repoQ]);

  useEffect(() => {
    setShareChecked(null);
  }, [shared]);

  const reposQuery = useQuery({
    queryKey: ["git-repositories", accountId, debouncedQ],
    enabled: !!item && !!accountId && ready,
    queryFn: ({ signal }) => fetchCatalog(accountId, debouncedQ, signal),
  });

  const save = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!item) return;
    setSaving(true);
    setSaveStatus(null);
    setSaveError(null);
    const res = await apiPost(base, formBody(new FormData(e.currentTarget))).catch(() => null);
    setSaving(false);
    if (res?.ok) {
      setSaveStatus("Saved.");
      await accountsQuery.refetch();
    } else {
      setSaveError("Could not save this account.");
    }
  };

  const onShareChange = async (checked: boolean) => {
    setShareChecked(checked);
    setShareBusy(true);
    setShareError(null);
    const res = await apiPost(`${base}/share`, new URLSearchParams({ on: checked ? "yes" : "" })).catch(() => null);
    setShareBusy(false);
    if (res?.ok) {
      await accountsQuery.refetch();
    } else {
      setShareChecked(null);
      setShareError("Could not update sharing.");
    }
  };

  const doDelete = async () => {
    setDeleting(true);
    setDeleteError(null);
    const res = await apiPost(`${base}/delete`, new URLSearchParams()).catch(() => null);
    if (res?.ok) {
      window.location.href = "/settings/git";
      return;
    }
    setDeleting(false);
    setConfirmOpen(false);
    setDeleteError("Could not delete this account.");
  };

  if (accountsQuery.isPending) {
    return (
      <PageFrame>
        <div className="flex min-h-[50vh] items-center justify-center gap-2 text-sm text-muted-foreground">
          <span>Loading...</span>
          <Loader2 className="size-4 animate-spin" />
        </div>
      </PageFrame>
    );
  }

  if (!item) {
    return (
      <PageFrame>
        <div className="flex min-h-[50vh] flex-col items-center justify-center gap-3">
          <span className="text-sm text-muted-foreground">Git account not found.</span>
          <Button asChild variant="outline">
            <Link to="/settings/git">Git providers</Link>
          </Button>
        </div>
      </PageFrame>
    );
  }

  const name = text(item, ["name"]) ?? "Unnamed";
  // The settings API omits secrets, so readiness is the saved-secret signal available here.
  const savedSecretPlaceholder = ready ? "Saved. Leave empty to keep it." : undefined;
  const clientValue =
    text(
      item,
      kind === "bitbucket"
        ? ["bitbucketUsername", "username"]
        : kind === "gitlab"
          ? ["application_id", "applicationId"]
          : ["client_id", "clientId"],
    ) ?? "";
  const groupsValue = text(item, ["group_name", "groupName", "bitbucketWorkspaceName", "workspace"]) ?? "";
  const repoItems = reposQuery.data?.items ?? [];
  const rowClass =
    "flex w-full items-center justify-between gap-3 rounded-lg border bg-background px-4 py-3.5 transition-colors hover:border-foreground/20 hover:bg-muted/40";
  const subtitle = [kindName, url].filter(Boolean).join(" · ");

  return (
    <PageFrame>
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="flex flex-wrap items-center gap-2 text-xl font-semibold">
            <GitBranch className="size-6 self-center text-muted-foreground" />
            <span className="truncate">{name}</span>
            <Badge variant={ready ? "green" : "outline"}>{ready ? "Active" : "Not connected"}</Badge>
          </h1>
          {subtitle && <p className="mt-1 text-sm text-muted-foreground">{subtitle}</p>}
        </div>
        <Button asChild variant="outline">
          <Link to="/settings/git">Git providers</Link>
        </Button>
      </div>

      <section className="flex flex-col gap-4 rounded-xl border p-5">
        <div>
          <h2 className="text-lg font-semibold">Edit account</h2>
        </div>
        <form
          method="post"
          action={base}
          onSubmit={(e) => void save(e)}
          className="flex max-w-xl flex-col gap-4 border-t pt-6"
        >
          <label className="flex flex-col gap-1.5 text-sm font-medium">
            Name
            <Input name="name" required maxLength={100} defaultValue={name} />
          </label>
          {(kind === "gitlab" || kind === "gitea") && (
            <>
              <label className="flex flex-col gap-1.5 text-sm font-medium">
                {kind === "gitlab" ? "GitLab" : "Gitea"} address
                <Input name="url" type="url" required defaultValue={url ?? `https://${kind}.com`} />
              </label>
              <label className="flex flex-col gap-1.5 text-sm font-medium">
                Address inside the server&apos;s network (usually empty)
                <Input
                  name="internal"
                  type="url"
                  defaultValue={text(item, ["gitlabInternalUrl", "giteaInternalUrl", "internalUrl", "internal"]) ?? ""}
                  placeholder={`http://${kind}:80`}
                />
              </label>
              <label className="flex flex-col gap-1.5 text-sm font-medium">
                {kind === "gitlab" ? "Application ID" : "Client ID"}
                <Input name="client" required autoComplete="off" defaultValue={clientValue} />
              </label>
              <label className="flex flex-col gap-1.5 text-sm font-medium">
                Secret
                <Input
                  name="secret"
                  type="password"
                  autoComplete="new-password"
                  placeholder={savedSecretPlaceholder}
                />
              </label>
              {kind === "gitlab" && (
                <label className="flex flex-col gap-1.5 text-sm font-medium">
                  Groups, separated by commas (empty for your own projects)
                  <Input name="groups" autoCapitalize="off" defaultValue={groupsValue} />
                </label>
              )}
            </>
          )}
          {kind === "bitbucket" && (
            <>
              <label className="flex flex-col gap-1.5 text-sm font-medium">
                Bitbucket user name
                <Input name="client" required autoCapitalize="off" autoComplete="off" defaultValue={clientValue} />
              </label>
              <label className="flex flex-col gap-1.5 text-sm font-medium">
                Email of the Atlassian account
                <Input
                  name="email"
                  type="email"
                  required
                  defaultValue={text(item, ["bitbucketEmail", "email"]) ?? ""}
                />
              </label>
              <label className="flex flex-col gap-1.5 text-sm font-medium">
                API token
                <Input
                  name="secret"
                  type="password"
                  autoComplete="new-password"
                  placeholder={savedSecretPlaceholder}
                />
              </label>
              <label className="flex flex-col gap-1.5 text-sm font-medium">
                Workspace (empty for your own)
                <Input name="groups" autoCapitalize="off" defaultValue={groupsValue} />
              </label>
            </>
          )}
          {saveStatus && <p className="text-sm text-emerald-500">{saveStatus}</p>}
          {saveError && (
            <p role="alert" className="text-sm text-destructive">
              {saveError}
            </p>
          )}
          <div className="flex justify-end">
            <Button type="submit" disabled={saving}>
              {saving ? "Saving..." : "Save"}
            </Button>
          </div>
        </form>
      </section>

      <section className="flex flex-col gap-4 rounded-xl border p-5">
        <div>
          <h2 className="text-lg font-semibold">Sharing</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Let every member of the organization use the repositories of this account?
          </p>
        </div>
        <form
          method="post"
          action={`${base}/share`}
          onSubmit={(e) => e.preventDefault()}
          className="flex flex-col gap-3 border-t pt-6"
        >
          <label className="flex items-center gap-2 text-sm font-medium">
            <input
              type="checkbox"
              name="on"
              value="yes"
              className="size-4"
              checked={shareChecked ?? shared}
              disabled={shareBusy}
              onChange={(e) => void onShareChange(e.target.checked)}
            />
            Shared with the organization
          </label>
          {shareError && (
            <p role="alert" className="text-sm text-destructive">
              {shareError}
            </p>
          )}
        </form>
      </section>

      <section className="flex flex-col gap-4 rounded-xl border p-5">
        <div>
          <h2 className="text-lg font-semibold">Repositories</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            {ready
              ? "Choose a repository to configure a deployment from it."
              : "Connect this account to list its repositories."}
          </p>
        </div>
        <div className="flex flex-col gap-4 border-t pt-6">
          <label className="flex max-w-xl flex-col gap-1.5 text-sm font-medium">
            Search repositories
            <Input
              name="q"
              value={repoQ}
              onChange={(e) => setRepoQ(e.target.value)}
              autoCapitalize="off"
              autoComplete="off"
              placeholder="owner/name"
              disabled={!ready}
            />
          </label>
          {!ready ? (
            <p className="text-sm text-muted-foreground">Not connected yet. Finish connecting this account first.</p>
          ) : reposQuery.isPending ? (
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <span>Loading...</span>
              <Loader2 className="size-4 animate-spin" />
            </div>
          ) : reposQuery.isError ? (
            <p role="alert" className="text-sm text-destructive">
              Could not load repositories.
            </p>
          ) : repoItems.length === 0 ? (
            <p className="text-sm text-muted-foreground">No matching repositories.</p>
          ) : (
            <ul className="flex flex-col gap-2">
              {repoItems.map((repo) => {
                const visibility =
                  repo.visibility ||
                  (repo.private === true || repo.is_private === true
                    ? "Private"
                    : repo.private === false || repo.is_private === false
                      ? "Public"
                      : undefined);
                return (
                  <li key={repo.name}>
                    <a href={`${base}/repositories`} className={rowClass}>
                      <span className="flex min-w-0 flex-col gap-1">
                        <span className="truncate text-sm font-semibold">{repo.name}</span>
                        {visibility && (
                          <span className="truncate text-xs text-muted-foreground">{visibility}</span>
                        )}
                      </span>
                    </a>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </section>

      <section className="flex flex-col gap-4 rounded-xl border p-5">
        <div>
          <h2 className="text-lg font-semibold">Delete account</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Delete the account {name}? Services that use it keep running, but cannot be deployed until you choose
            another source.
          </p>
        </div>
        <div className="flex flex-col items-start gap-3 border-t pt-6">
          <Button type="button" variant="destructive" onClick={() => setConfirmOpen(true)}>
            Delete
          </Button>
          {deleteError && (
            <p role="alert" className="text-sm text-destructive">
              {deleteError}
            </p>
          )}
        </div>
        <Dialog open={confirmOpen} onOpenChange={setConfirmOpen}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Delete account?</DialogTitle>
              <DialogDescription>
                Delete the account {name}? Services that use it keep running, but cannot be deployed until you choose
                another source.
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setConfirmOpen(false)} disabled={deleting}>
                Cancel
              </Button>
              <Button type="button" variant="destructive" onClick={() => void doDelete()} disabled={deleting}>
                {deleting ? "Deleting..." : "Delete"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </section>
    </PageFrame>
  );
}
