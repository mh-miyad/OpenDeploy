import { useMutation, useQuery } from "@tanstack/react-query";
import { useLocation, useParams } from "@tanstack/react-router";
import { ArrowUpRight, FileDiff, GitBranch, Loader2, type LucideIcon } from "lucide-react";
import { toast } from "sonner";
import { PageFrame } from "@/components/layout/AppShell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { apiGet, apiPost } from "@/lib/api";
import { relative } from "@/lib/utils";

type Item = Record<string, any>;

// The endpoints are new, so read the common aliases for each field
// instead of trusting one exact shape.
function textOf(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (value && typeof value === "object") {
    const name = (value as Record<string, any>).name ?? (value as Record<string, any>).label;
    if (typeof name === "string") return name.trim();
  }
  return "";
}

function field(item: Item, ...keys: string[]): string {
  for (const key of keys) {
    const text = textOf(item[key]);
    if (text) return text;
  }
  return "";
}

function firstPresent(item: Item, keys: string[]): unknown {
  for (const key of keys) {
    const value = item[key];
    if (value !== undefined && value !== null && value !== "") return value;
  }
  return undefined;
}

function boolField(item: Item, ...keys: string[]): boolean | undefined {
  for (const key of keys) {
    if (!(key in item)) continue;
    const value = item[key];
    if (typeof value === "boolean") return value;
    if (typeof value === "number") return value !== 0;
    if (typeof value === "string") {
      const text = value.trim().toLowerCase();
      if (text === "true" || text === "1" || text === "yes") return true;
      if (text === "false" || text === "0" || text === "no") return false;
    }
  }
  return undefined;
}

function epochOf(value: unknown): number | null {
  let n: number | null = null;
  if (typeof value === "number" && Number.isFinite(value)) {
    n = value;
  } else if (typeof value === "string" && value.trim()) {
    const text = value.trim();
    if (/^-?\d+(\.\d+)?$/.test(text)) n = Number(text);
    else {
      const parsed = Date.parse(text);
      return Number.isNaN(parsed) ? null : parsed / 1000;
    }
  }
  if (n === null) return null;
  return Math.abs(n) > 1e11 ? n / 1000 : n;
}

function itemsOf(data: unknown): Item[] {
  const onlyObjects = (rows: any[]) => rows.filter((r) => r && typeof r === "object");
  if (Array.isArray(data)) return onlyObjects(data);
  if (data && typeof data === "object") {
    const obj = data as Record<string, any>;
    for (const key of ["items", "previews", "patches", "data", "results"]) {
      if (Array.isArray(obj[key])) return onlyObjects(obj[key]);
    }
  }
  return [];
}

function domainText(item: Item): string {
  const domain = item.domain;
  if (typeof domain === "string" && domain.trim()) return domain.trim();
  if (domain && typeof domain === "object") {
    const host = field(domain as Item, "host", "hostname", "domain", "name");
    if (host) return host;
  }
  const host = field(item, "host", "hostname", "domainHost", "domainName", "previewDomain", "address", "previewUrl");
  if (host) return host;
  const url = field(item, "url");
  return /^https?:\/\/[^/\s]+/.test(url) ? url : "";
}

function createdText(item: Item): string {
  const value = firstPresent(item, [
    "createdEpoch",
    "createdAt",
    "created_at",
    "created",
    "startedAt",
    "startedEpoch",
    "createdTime",
  ]);
  if (value === undefined) return "";
  const epoch = epochOf(value);
  return epoch ? relative(epoch) : textOf(value);
}

function statusBadge(status: string): {
  label: string;
  variant: "default" | "secondary" | "destructive" | "outline";
} {
  switch ((status ?? "").toLowerCase()) {
    case "done":
    case "completed":
    case "success":
    case "succeeded":
      return { label: "Done", variant: "default" };
    case "running":
    case "active":
    case "pending":
    case "queued":
    case "building":
      return { label: status.charAt(0).toUpperCase() + status.slice(1), variant: "secondary" };
    case "error":
    case "failed":
      return { label: "Failed", variant: "destructive" };
    case "idle":
      return { label: "Idle", variant: "outline" };
    default:
      return {
        label: status ? status.charAt(0).toUpperCase() + status.slice(1) : "—",
        variant: "outline",
      };
  }
}

function LoadingBlock({ label }: { label: string }) {
  return (
    <div className="flex min-h-[40vh] items-center justify-center gap-2 text-sm text-muted-foreground">
      <span>{label}</span>
      <Loader2 className="size-4 animate-spin" />
    </div>
  );
}

function ErrorBlock({ label, onRetry }: { label: string; onRetry: () => void }) {
  return (
    <div className="flex min-h-[40vh] flex-col items-center justify-center gap-3 text-center">
      <p className="text-sm text-muted-foreground">{label}</p>
      <Button type="button" variant="outline" size="sm" onClick={onRetry}>
        Retry
      </Button>
    </div>
  );
}

function EmptyBlock({ icon: Icon, label }: { icon: LucideIcon; label: string }) {
  return (
    <div className="flex min-h-[40vh] flex-col items-center justify-center gap-3 text-center">
      <Icon className="size-8 text-muted-foreground" />
      <span className="text-sm font-medium text-muted-foreground">{label}</span>
    </div>
  );
}

// The patches routes carry kind as a literal segment, not a $kind param, so read it from the path.
function serviceKindId(pathname: string): { kind: string; idFromPath: string } {
  const parts = pathname.split("/").filter(Boolean);
  const at = parts.indexOf("services");
  if (at < 0) return { kind: "", idFromPath: "" };
  return { kind: parts[at + 1] ?? "", idFromPath: parts[at + 2] ?? "" };
}

export function ServicePreviewsPage() {
  const params = useParams({ strict: false }) as unknown as { id?: string };
  const { pathname } = useLocation();
  const { idFromPath } = serviceKindId(pathname);
  const id = params.id ?? idFromPath ?? "";

  const { data, isPending, isError, refetch } = useQuery({
    queryKey: ["service-previews", id],
    queryFn: () => apiGet(`/api/services/application/${id}/previews`),
    enabled: !!id,
  });
  const items = itemsOf(data);
  const maudPreviews = `/applications/${id}/previews`;
  const logsHref = `/logs/service/application/${encodeURIComponent(id)}`;

  // previews::deploy/delete are POSTs with ids in the path and no form fields.
  // There is no manual create route: POSTing to the previews path saves settings.
  const previewActionMutation = useMutation({
    mutationFn: async ({ action, previewId }: { action: "deploy" | "delete"; previewId: string }) => {
      const res = await apiPost(
        `/applications/${id}/previews/${encodeURIComponent(previewId)}/${action}`,
        new URLSearchParams(),
      );
      if (!res.ok) throw new Error(`Request failed (${res.status})`);
      return res;
    },
    onError: (_error, variables) => {
      toast.error(
        variables.action === "delete"
          ? "Could not delete preview. Please try again."
          : "Could not redeploy preview. Please try again.",
      );
    },
    onSettled: () => {
      void refetch();
    },
  });

  return (
    <PageFrame>
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="flex items-center gap-2 text-xl font-semibold">
            <GitBranch className="size-6 self-center text-muted-foreground" />
            Preview Deployments
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Preview deployments of pull requests for this application.
          </p>
        </div>
        <Button asChild variant="outline">
          <a href={maudPreviews}>
            Open in classic UI
            <ArrowUpRight className="size-4" />
          </a>
        </Button>
      </div>

      <p className="text-sm text-muted-foreground">
        A preview is created automatically when a pull request is opened or updated, and removed
        when it is closed. There is no manual create here because the backend has no create
        endpoint — open a pull request instead. Settings live in the classic UI.
      </p>

      <div className="flex flex-col gap-3 border-t pt-6">
        {isPending ? (
          <LoadingBlock label="Loading preview deployments..." />
        ) : isError && items.length === 0 ? (
          <ErrorBlock label="Could not load preview deployments." onRetry={() => void refetch()} />
        ) : items.length === 0 ? (
          <EmptyBlock icon={GitBranch} label="No preview deployments yet." />
        ) : (
          items.map((item, index) => {
            const itemId = field(item, "id", "previewDeploymentId", "deploymentId");
            const domain = domainText(item);
            const rawUrl = field(item, "url", "previewUrl");
            const domainIsHttps = (item.domain as Item | undefined)?.https === true;
            const previewUrl = /^https?:\/\/[^/\s]+/.test(rawUrl)
              ? rawUrl
              : domain
                ? `${domainIsHttps ? "https" : "http"}://${domain}`
                : "";
            const pullNumber = field(item, "pullRequestNumber", "prNumber", "number");
            const pullTitle = field(item, "pullRequestTitle", "title", "prTitle");
            const branch = field(item, "branch", "pullRequestBranch");
            const pullUrlRaw = field(item, "pullRequestURL", "pullRequestUrl", "prUrl");
            const pullUrl = pullUrlRaw.startsWith("https://") ? pullUrlRaw : "";
            const prLabel = [pullNumber ? `#${pullNumber}` : "", pullTitle]
              .filter(Boolean)
              .join(" ");
            const title =
              prLabel ||
              domain ||
              field(item, "name", "label") ||
              (itemId ? itemId.slice(0, 8) + "…" : "") ||
              "Preview deployment";
            const status = field(item, "status", "previewStatus", "deploymentStatus", "state");
            const badge = statusBadge(status);
            const created = createdText(item);
            const deployPending =
              previewActionMutation.isPending &&
              previewActionMutation.variables?.previewId === itemId &&
              previewActionMutation.variables?.action === "deploy";
            const deletePending =
              previewActionMutation.isPending &&
              previewActionMutation.variables?.previewId === itemId &&
              previewActionMutation.variables?.action === "delete";

            return (
              <div
                key={itemId || `${title}-${index}`}
                className="flex flex-wrap items-center gap-3 rounded-xl border p-4 transition-colors hover:bg-muted/40"
              >
                <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-primary/5">
                  <GitBranch className="size-4 text-primary/70" />
                </span>
                <div className="min-w-0 flex-1 space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2">
                    {pullUrl ? (
                      <a
                        href={pullUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="min-w-0 font-medium break-all hover:underline"
                        title={title}
                      >
                        {title}
                      </a>
                    ) : (
                      <span className="min-w-0 font-medium break-all" title={title}>
                        {title}
                      </span>
                    )}
                    <Badge variant={badge.variant}>{badge.label}</Badge>
                  </div>
                  {(branch || created) && (
                    <p className="text-xs text-muted-foreground">
                      {branch && (
                        <>
                          Branch <code className="font-mono">{branch}</code>
                          {created ? " · " : ""}
                        </>
                      )}
                      {created && <>Created {created}</>}
                    </p>
                  )}
                </div>
                <div className="ml-auto flex shrink-0 flex-wrap items-center gap-2">
                  {previewUrl && (
                    <Button asChild variant="outline" size="sm">
                      <a href={previewUrl} target="_blank" rel="noreferrer">
                        Open
                        <ArrowUpRight className="size-4" />
                      </a>
                    </Button>
                  )}
                  {id && (
                    <Button asChild variant="ghost" size="sm">
                      <a href={logsHref}>Logs</a>
                    </Button>
                  )}
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={!itemId || deployPending || deletePending}
                    aria-label={`Deploy ${title} again`}
                    onClick={() => previewActionMutation.mutate({ action: "deploy", previewId: itemId })}
                  >
                    {deployPending ? <Loader2 className="size-4 animate-spin" /> : null}
                    Deploy again
                  </Button>
                  <Button
                    type="button"
                    variant="destructive"
                    size="sm"
                    disabled={!itemId || deployPending || deletePending}
                    aria-label={`Delete ${title}`}
                    onClick={() => {
                      if (
                        window.confirm(
                          "Delete this preview? The next push to the pull request creates it again.",
                        )
                      ) {
                        previewActionMutation.mutate({ action: "delete", previewId: itemId });
                      }
                    }}
                  >
                    {deletePending ? <Loader2 className="size-4 animate-spin" /> : null}
                    Delete
                  </Button>
                </div>
              </div>
            );
          })
        )}
      </div>
    </PageFrame>
  );
}

export function ServicePatchesPage() {
  const params = useParams({ strict: false }) as unknown as { id?: string };
  const { pathname } = useLocation();
  const { kind: kindFromPath, idFromPath } = serviceKindId(pathname);
  const kind = kindFromPath === "compose" ? "compose" : "application";
  const id = params.id ?? idFromPath ?? "";
  const base = kind === "compose" ? `/compose/${id}` : `/applications/${id}`;

  const { data, isPending, isError, refetch } = useQuery({
    queryKey: ["service-patches", kind, id],
    queryFn: () => apiGet(`/api/services/${kind}/${id}/patches`),
    enabled: !!id,
  });
  const items = itemsOf(data);

  // patches.rs toggle reads the Form field `id` (IdInput), so post it urlencoded.
  const toggleMutation = useMutation({
    mutationFn: async (patchId: string) => {
      const res = await apiPost(`${base}/patches/toggle`, new URLSearchParams({ id: patchId }));
      if (!res.ok) throw new Error(`Request failed (${res.status})`);
      return res;
    },
    onError: () => {
      toast.error("Could not toggle patch. Please try again.");
    },
    onSettled: () => {
      void refetch();
    },
  });

  // patches.rs delete reads the same Form field `id` as toggle.
  const deleteMutation = useMutation({
    mutationFn: async (patchId: string) => {
      const res = await apiPost(`${base}/patches/delete`, new URLSearchParams({ id: patchId }));
      if (!res.ok) throw new Error(`Request failed (${res.status})`);
      return res;
    },
    onError: () => {
      toast.error("Could not delete patch. Please try again.");
    },
    onSettled: () => {
      void refetch();
    },
  });

  return (
    <PageFrame>
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="flex items-center gap-2 text-xl font-semibold">
            <FileDiff className="size-6 self-center text-muted-foreground" />
            Patches
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Changes to files of the repository that are made again after every fetch.
          </p>
        </div>
        <Button asChild variant="outline">
          <a href={`${base}/patches`}>
            Open in classic UI
            <ArrowUpRight className="size-4" />
          </a>
        </Button>
      </div>

      <div className="flex flex-col gap-3 border-t pt-6">
        {isPending ? (
          <LoadingBlock label="Loading patches..." />
        ) : isError && items.length === 0 ? (
          <ErrorBlock label="Could not load patches." onRetry={() => void refetch()} />
        ) : items.length === 0 ? (
          <EmptyBlock icon={FileDiff} label="No patches yet." />
        ) : (
          items.map((item, index) => {
            const patchId = field(item, "id", "patchId");
            const filePath = field(item, "file", "filePath", "file_path", "path");
            const file =
              filePath || (patchId ? patchId.slice(0, 8) + "…" : "Unnamed patch");
            const editHref = filePath
              ? `${base}/patches?file=${encodeURIComponent(filePath)}`
              : `${base}/patches`;
            const enabledField = boolField(item, "enabled", "isEnabled", "active");
            const enabled = enabledField !== false;
            const pending = toggleMutation.isPending && toggleMutation.variables === patchId;
            const deleting = deleteMutation.isPending && deleteMutation.variables === patchId;

            return (
              <div
                key={patchId || `${file}-${index}`}
                className="flex flex-wrap items-center gap-3 rounded-xl border p-4 transition-colors hover:bg-muted/40"
              >
                <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-primary/5">
                  <FileDiff className="size-4 text-primary/70" />
                </span>
                <div className="min-w-0 flex-1 space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <a href={editHref} className="min-w-0 hover:underline" title={file}>
                      <code className="font-mono text-sm break-all">{file}</code>
                    </a>
                    {enabledField === undefined ? (
                      <Badge variant="outline">—</Badge>
                    ) : (
                      <Badge variant={enabled ? "default" : "secondary"}>
                        {enabled ? "Enabled" : "Disabled"}
                      </Badge>
                    )}
                  </div>
                </div>
                <div className="ml-auto flex shrink-0 flex-wrap items-center gap-2">
                  <Button asChild variant="ghost" size="sm">
                    <a href={editHref}>Edit</a>
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={!patchId || pending || deleting}
                    aria-label={`Toggle ${file}`}
                    onClick={() => toggleMutation.mutate(patchId)}
                  >
                    {pending ? <Loader2 className="size-4 animate-spin" /> : null}
                    {enabled ? "Turn off" : "Turn on"}
                  </Button>
                  <Button
                    type="button"
                    variant="destructive"
                    size="sm"
                    disabled={!patchId || pending || deleting}
                    aria-label={`Delete ${file}`}
                    onClick={() => {
                      if (
                        window.confirm(
                          "Forget this change? The next deployment uses the file from the repository.",
                        )
                      ) {
                        deleteMutation.mutate(patchId);
                      }
                    }}
                  >
                    {deleting ? <Loader2 className="size-4 animate-spin" /> : null}
                    Delete
                  </Button>
                </div>
              </div>
            );
          })
        )}
      </div>
    </PageFrame>
  );
}
