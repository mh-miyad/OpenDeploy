import { useMutation, useQuery } from "@tanstack/react-query";
import { Clock, HardDrive, Loader2, Play, Plus, Terminal, type LucideIcon } from "lucide-react";
import { PageFrame } from "@/components/layout/AppShell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { apiGet, apiPost } from "@/lib/api";
import { relative } from "@/lib/utils";

type Item = Record<string, any>;

// The settings endpoints are new, so read the common aliases for each field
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

function whenText(item: Item, keys: string[]): string {
  const value = firstPresent(item, keys);
  if (value === undefined) return "";
  const epoch = epochOf(value);
  const looksIso =
    typeof value === "string" && /^\d{4}-\d{2}-\d{2}T/.test(value.trim());
  if (
    epoch !== null &&
    (typeof value === "number" ||
      (typeof value === "string" && /^-?\d+(\.\d+)?$/.test(value.trim())) ||
      looksIso)
  ) {
    return `${new Date(epoch * 1000).toISOString().slice(0, 16).replace("T", " ")} UTC`;
  }
  return textOf(value);
}

function lastRunText(item: Item): string {
  const value = firstPresent(item, [
    "lastRun",
    "lastRunAt",
    "last_run",
    "last_run_at",
    "lastRunEpoch",
    "lastEpoch",
    "lastFinishedAt",
    "finishedAt",
  ]);
  if (value === undefined) return "";
  const epoch = epochOf(value);
  return epoch !== null ? relative(epoch) : textOf(value);
}

function itemsOf(data: unknown): Item[] {
  const onlyObjects = (rows: any[]) => rows.filter((r) => r && typeof r === "object");
  if (Array.isArray(data)) return onlyObjects(data);
  if (data && typeof data === "object") {
    const obj = data as Record<string, any>;
    for (const key of ["items", "schedules", "backups", "data", "results"]) {
      if (Array.isArray(obj[key])) return onlyObjects(obj[key]);
    }
  }
  return [];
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

export function SchedulesPage() {
  const { data, isPending, isError, refetch } = useQuery({
    queryKey: ["settings-schedules"],
    queryFn: () => apiGet("/api/settings/schedules"),
  });
  const items = itemsOf(data);

  return (
    <PageFrame>
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="flex items-center gap-2 text-xl font-semibold">
            <Clock className="size-6 self-center text-muted-foreground" />
            Schedules
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Run a command on a server or inside a service at fixed times.
          </p>
        </div>
        <Button asChild>
          <a href="/schedules#new">
            <Plus />
            Add Schedule
          </a>
        </Button>
      </div>

      <div className="flex flex-col gap-3 border-t pt-6">
        {isPending ? (
          <LoadingBlock label="Loading schedules..." />
        ) : isError && items.length === 0 ? (
          <ErrorBlock label="Could not load schedules." onRetry={() => void refetch()} />
        ) : items.length === 0 ? (
          <EmptyBlock icon={Clock} label="No schedules yet." />
        ) : (
          items.map((item, index) => {
            const id = field(item, "scheduleId", "id");
            const name = field(item, "name", "title") || "Unnamed schedule";
            const command = field(item, "command", "script");
            const cron = field(item, "cronExpression", "cron", "schedule");
            const shell = field(item, "shellType", "shell");
            const enabled = boolField(item, "enabled", "isEnabled", "active");
            const nextRun =
              whenText(item, ["nextRun", "next_run", "nextRunAt", "next_run_at", "nextAt"]) ||
              (enabled === false ? "off" : "");
            const runsIn = field(
              item,
              "runsIn",
              "runs_in",
              "targetName",
              "place",
              "serviceName",
              "service",
              "applicationName",
              "composeName",
              "serverName",
              "server",
            );
            const href = field(item, "href", "url");
            const detail = href.startsWith("/") ? href : id ? `/schedules/${id}` : "";

            return (
              <div
                key={id || `${name}-${index}`}
                className="flex items-start gap-3 rounded-xl border p-4 transition-colors hover:bg-muted/40"
              >
                <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-primary/5">
                  <Clock className="size-4 text-primary/70" />
                </span>
                <div className="min-w-0 flex-1 space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2">
                    {detail ? (
                      <a href={detail} className="font-medium wrap-anywhere hover:underline">
                        {name}
                      </a>
                    ) : (
                      <span className="font-medium wrap-anywhere">{name}</span>
                    )}
                    {enabled === undefined ? (
                      <Badge variant="outline" className="text-[10px] px-1 py-0">
                        —
                      </Badge>
                    ) : (
                      <Badge
                        variant={enabled ? "default" : "secondary"}
                        className="text-[10px] px-1 py-0"
                      >
                        {enabled ? "Enabled" : "Disabled"}
                      </Badge>
                    )}
                  </div>
                  {command && (
                    <div className="flex items-start gap-2">
                      <Terminal className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
                      <code
                        title={command}
                        className="line-clamp-2 font-mono text-[11px] break-all text-muted-foreground"
                      >
                        {command}
                      </code>
                    </div>
                  )}
                  {(cron || shell) && (
                    <div className="flex flex-wrap items-center gap-2">
                      {cron && (
                        <Badge variant="outline" className="bg-transparent font-mono text-[10px]">
                          Cron: {cron}
                        </Badge>
                      )}
                      {shell && (
                        <Badge variant="outline" className="bg-transparent font-mono text-[10px]">
                          {shell}
                        </Badge>
                      )}
                    </div>
                  )}
                  {(runsIn || nextRun) && (
                    <p className="text-xs text-muted-foreground">
                      {runsIn ? `Runs in ${runsIn}` : ""}
                      {runsIn && nextRun ? " • " : ""}
                      {nextRun ? `Next run: ${nextRun}` : ""}
                    </p>
                  )}
                </div>
              </div>
            );
          })
        )}
      </div>
    </PageFrame>
  );
}

function StatusBadge({ status, hasLastRun }: { status: string; hasLastRun: boolean }) {
  const key = status.toLowerCase();
  let variant: "default" | "destructive" | "secondary" | "outline" = "outline";
  if (/error|fail/.test(key)) variant = "destructive";
  else if (/done|finish|success|complet/.test(key)) variant = "default";
  else if (/running|pending|queued|progress/.test(key)) variant = "secondary";
  const label = status
    ? status.charAt(0).toUpperCase() + status.slice(1)
    : hasLastRun
      ? "Unknown"
      : "No runs yet";
  return (
    <Badge variant={variant} className={variant === "secondary" && status ? "animate-pulse" : ""}>
      {label}
    </Badge>
  );
}

export function BackupsPage() {
  const { data, isPending, isError, refetch } = useQuery({
    queryKey: ["settings-backups"],
    queryFn: () => apiGet("/api/settings/backups"),
  });
  const items = itemsOf(data);

  const runNow = useMutation({
    mutationFn: async ({ id, path }: { id: string; path: string }) => {
      const res = await apiPost(path, new URLSearchParams());
      if (!res.ok) throw new Error(`Request failed (${res.status}) for ${id}`);
      return res;
    },
    retry: 1,
    onSettled: () => {
      void refetch();
    },
  });

  return (
    <PageFrame>
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="flex items-center gap-2 text-xl font-semibold">
            <HardDrive className="size-6 self-center text-muted-foreground" />
            Backups
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Save databases and volumes to a storage destination on a schedule.
          </p>
        </div>
        <Button asChild>
          <a href="/backups#new">
            <Plus />
            Add Backup
          </a>
        </Button>
      </div>

      <div className="flex flex-col gap-3 border-t pt-6">
        {isPending ? (
          <LoadingBlock label="Loading backups..." />
        ) : isError && items.length === 0 ? (
          <ErrorBlock label="Could not load backups." onRetry={() => void refetch()} />
        ) : items.length === 0 ? (
          <EmptyBlock icon={HardDrive} label="No backups yet." />
        ) : (
          items.map((item, index) => {
            const id = field(item, "backupId", "id", "volumeBackupId");
            const isVolume = Boolean(item.volumeBackupId) || /volume/i.test(field(item, "kind", "type"));
            const database = field(item, "database", "databaseName", "volumeName", "customName");
            const what = field(item, "what");
            const title = what || database || field(item, "name", "title") || "Backup";
            const databaseType = field(item, "databaseType", "engine");
            const service = field(
              item,
              "serviceName",
              "service_name",
              "service",
              "applicationName",
              "composeName",
              "serverName",
              "sourceName",
              "ownerName",
            );
            const destination = field(
              item,
              "destinationName",
              "storageName",
              "destination",
              "storageDestination",
              "storage",
            );
            const cron = field(item, "schedule", "cronExpression", "cron");
            const lastRun = lastRunText(item);
            const status = field(item, "status", "lastStatus", "lastRunStatus", "last_run_status");
            const href = field(item, "href", "url");
            const detail = href.startsWith("/")
              ? href
              : id
                ? isVolume
                  ? `/volume-backups/${id}`
                  : `/backups/${id}`
                : "";
            const path = href.startsWith("/")
              ? `${href.replace(/\/+$/, "")}/run`
              : isVolume && id
                ? `/volume-backups/${id}/run`
                : `/backups/${id}/run`;

            const meta = [
              service && service !== title ? service : "",
              destination && destination !== title ? `Storage: ${destination}` : "",
              cron ? `Cron: ${cron}` : "",
            ].filter((part, i, all) => part && all.indexOf(part) === i);

            const pending = runNow.isPending && runNow.variables?.id === id;

            return (
              <div
                key={id || `${title}-${index}`}
                className="flex flex-wrap items-start gap-3 rounded-xl border p-4 transition-colors hover:bg-muted/40"
              >
                <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-primary/5">
                  <HardDrive className="size-4 text-primary/70" />
                </span>
                <div className="min-w-0 flex-1 space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2">
                    {detail ? (
                      <a href={detail} className="font-medium wrap-anywhere hover:underline">
                        {title}
                      </a>
                    ) : (
                      <span className="font-medium wrap-anywhere">{title}</span>
                    )}
                    {databaseType && !what && (
                      <Badge variant="outline" className="text-[10px] px-1.5 py-0 capitalize">
                        {databaseType}
                      </Badge>
                    )}
                  </div>
                  {meta.length > 0 && (
                    <p className="text-xs text-muted-foreground">{meta.join(" • ")}</p>
                  )}
                  <p className="text-xs text-muted-foreground">
                    {lastRun ? `Last run: ${lastRun}` : "Never run"}
                  </p>
                </div>
                <div className="ml-auto flex shrink-0 flex-wrap items-center gap-2">
                  <StatusBadge status={status} hasLastRun={Boolean(lastRun)} />
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={!id || pending}
                    aria-label={`Run backup now for ${title}`}
                    onClick={() => runNow.mutate({ id, path })}
                  >
                    {pending ? <Loader2 className="animate-spin" /> : <Play />}
                    Run now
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
