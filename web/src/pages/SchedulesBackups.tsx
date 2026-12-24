import { useMutation, useQuery } from "@tanstack/react-query";
import { Clock, Download, FolderOpen, HardDrive, Loader2, PenBox, Play, Plus, RotateCcw, Terminal, Trash2, type LucideIcon } from "lucide-react";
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
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { toast } from "sonner";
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

const CRON_PRESETS: { label: string; value: string }[] = [
  { label: "Every minute", value: "* * * * *" },
  { label: "Every hour", value: "0 * * * *" },
  { label: "Every day at midnight", value: "0 0 * * *" },
  { label: "Every Sunday at midnight", value: "0 0 * * 0" },
  { label: "Every month on the 1st at midnight", value: "0 0 1 * *" },
  { label: "Every 15 minutes", value: "*/15 * * * *" },
  { label: "Every weekday at midnight", value: "0 0 * * 1-5" },
  { label: "Custom", value: "custom" },
];

const SCHEDULE_TIMEZONES: string[] = [
  "UTC",
  "Europe/London",
  "Europe/Berlin",
  "Europe/Madrid",
  "America/New_York",
  "America/Chicago",
  "America/Denver",
  "America/Los_Angeles",
  "America/Sao_Paulo",
  "Asia/Dubai",
  "Asia/Karachi",
  "Asia/Dhaka",
  "Asia/Bangkok",
  "Asia/Singapore",
  "Asia/Shanghai",
  "Asia/Tokyo",
  "Asia/Seoul",
  "Australia/Sydney",
  "Pacific/Auckland",
  "Africa/Cairo",
  "Africa/Lagos",
];

const DEFAULT_SCHEDULE_CRON = "0 3 * * *";

function presetForCron(cronValue: string): string {
  const hit = CRON_PRESETS.find((p) => p.value !== "custom" && p.value === cronValue.trim());
  return hit ? hit.value : "custom";
}

export function SchedulesPage() {
  const { data, isPending, isError, refetch } = useQuery({
    queryKey: ["settings-schedules"],
    queryFn: () => apiGet("/api/settings/schedules"),
  });
  const items = itemsOf(data);

  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<Item | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Item | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [taskName, setTaskName] = useState("");
  const [description, setDescription] = useState("");
  const [preset, setPreset] = useState<string>("custom");
  const [cron, setCron] = useState(DEFAULT_SCHEDULE_CRON);
  const [zone, setZone] = useState("UTC");
  const [shell, setShell] = useState("bash");
  const [commandText, setCommandText] = useState("");
  const [service, setService] = useState("");
  const [enabled, setEnabled] = useState(true);

  const saveMutation = useMutation({
    mutationFn: async ({ path, body }: { path: string; body: URLSearchParams }) => {
      const res = await apiPost(path, body);
      if (!res.ok) throw new Error(`Request failed (${res.status})`);
      return res;
    },
    onSuccess: async () => {
      setDialogOpen(false);
      await refetch();
    },
    onError: () => setFormError("Could not save the schedule. Check the fields and try again."),
  });

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => {
      const res = await apiPost(
        `/schedules/${encodeURIComponent(id)}/delete`,
        new URLSearchParams(),
      );
      if (!res.ok) throw new Error(`Request failed (${res.status})`);
      return res;
    },
    onSuccess: async () => {
      setDeleteTarget(null);
      await refetch();
    },
  });

  const runMutation = useMutation({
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

  const openCreate = () => {
    setEditing(null);
    setFormError(null);
    setTaskName("");
    setDescription("");
    setCron(DEFAULT_SCHEDULE_CRON);
    setPreset(presetForCron(DEFAULT_SCHEDULE_CRON));
    setZone("UTC");
    setShell("bash");
    setCommandText("");
    setService("");
    setEnabled(true);
    setDialogOpen(true);
  };

  const openEdit = (item: Item) => {
    const itemCron = field(item, "cronExpression", "cron", "schedule") || DEFAULT_SCHEDULE_CRON;
    setEditing(item);
    setFormError(null);
    setTaskName(field(item, "name", "title"));
    setDescription(field(item, "description"));
    setCron(itemCron);
    setPreset(presetForCron(itemCron));
    setZone(field(item, "timezone", "timeZone", "zone") || "UTC");
    setShell(field(item, "shellType", "shell") === "sh" ? "sh" : "bash");
    setCommandText(field(item, "command", "script"));
    setService(field(item, "serviceName", "service"));
    setEnabled(boolField(item, "enabled", "isEnabled", "active") ?? true);
    setDialogOpen(true);
  };

  const onPresetChange = (value: string) => {
    setPreset(value);
    if (value !== "custom") setCron(value);
  };

  const onCronChange = (value: string) => {
    setCron(value);
    setPreset(presetForCron(value));
  };

  const onSave = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const editingId = editing ? field(editing, "scheduleId", "id") : "";
    if (editing && !editingId) {
      setFormError("This schedule has no id, so it cannot be updated.");
      return;
    }
    // Maud create requires target ("kind:id"); the schedules JSON exposes no targets.
    const body = new URLSearchParams({
      name: taskName.trim(),
      service: service.trim(),
      command: commandText,
      shell,
      cron: cron.trim(),
      zone: zone.trim() || "UTC",
    });
    if (!editing) body.set("target", "server:local");
    // The Maud handler has no description field; sent for parity and currently ignored.
    if (description.trim()) body.set("description", description.trim());
    if (enabled) body.set("enabled", "yes");
    saveMutation.mutate({
      path: editing ? `/schedules/${encodeURIComponent(editingId)}` : "/schedules",
      body,
    });
  };

  const zoneOptions =
    zone && !SCHEDULE_TIMEZONES.includes(zone) ? [zone, ...SCHEDULE_TIMEZONES] : SCHEDULE_TIMEZONES;
  const deleteId = deleteTarget ? field(deleteTarget, "scheduleId", "id") : "";
  const deleteName = deleteTarget
    ? field(deleteTarget, "name", "title") || "this schedule"
    : "this schedule";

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
        <Button type="button" onClick={openCreate}>
          <Plus />
          Add Schedule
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
            const runPending = Boolean(id) && runMutation.isPending && runMutation.variables?.id === id;
            const runPath = `/schedules/${encodeURIComponent(id)}/run`;

            return (
              <div
                key={id || `${name}-${index}`}
                className="flex flex-wrap items-start gap-3 rounded-xl border p-4 transition-colors hover:bg-muted/40"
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
                <div className="ml-auto flex shrink-0 flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={!id || runPending}
                    aria-label={`Run ${name} manually`}
                    onClick={() => runMutation.mutate({ id, path: runPath })}
                  >
                    {runPending ? <Loader2 className="animate-spin" /> : <Play />}
                    Run manually
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="icon-sm"
                    disabled={!id}
                    aria-label={`Edit ${name}`}
                    title={`Edit ${name}`}
                    onClick={() => openEdit(item)}
                  >
                    <PenBox />
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="icon-sm"
                    className="text-destructive hover:text-destructive"
                    disabled={!id}
                    aria-label={`Delete ${name}`}
                    title={`Delete ${name}`}
                    onClick={() => setDeleteTarget(item)}
                  >
                    <Trash2 />
                  </Button>
                </div>
              </div>
            );
          })
        )}
      </div>
      <Dialog
        open={dialogOpen}
        onOpenChange={(open) => {
          if (open) setDialogOpen(true);
          else if (!saveMutation.isPending) setDialogOpen(false);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{editing ? "Edit Schedule" : "Create Schedule"}</DialogTitle>
            <DialogDescription>
              Create/Manage a schedule to run a task at a specific time or interval.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={onSave} className="flex flex-col gap-4">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="schedule-name">Task Name</Label>
              <Input
                id="schedule-name"
                name="name"
                required
                maxLength={100}
                placeholder="Daily Database Backup"
                value={taskName}
                onChange={(e) => setTaskName(e.target.value)}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="schedule-description">
                Description <span className="text-muted-foreground">(optional)</span>
              </Label>
              <Input
                id="schedule-description"
                name="description"
                placeholder="Optional description"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="schedule-preset">Schedule</Label>
              <Select value={preset} onValueChange={onPresetChange}>
                <SelectTrigger id="schedule-preset">
                  <SelectValue placeholder="Select a schedule" />
                </SelectTrigger>
                <SelectContent>
                  {CRON_PRESETS.map((p) => (
                    <SelectItem key={p.label} value={p.value}>
                      {p.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Input
                id="schedule-cron"
                name="cron"
                required
                placeholder={DEFAULT_SCHEDULE_CRON}
                autoComplete="off"
                className="font-mono"
                value={cron}
                onChange={(e) => onCronChange(e.target.value)}
              />
              <p className="text-xs text-muted-foreground">
                Cron expression: minute, hour, day of month, month, day of week. Choosing a
                preset fills this in; editing it switches the preset to Custom.
              </p>
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="schedule-zone">
                Timezone <span className="text-muted-foreground">(optional)</span>
              </Label>
              <Select value={zone || "UTC"} onValueChange={setZone}>
                <SelectTrigger id="schedule-zone">
                  <SelectValue placeholder="Select a timezone" />
                </SelectTrigger>
                <SelectContent>
                  {zoneOptions.map((z) => (
                    <SelectItem key={z} value={z}>
                      {z}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="schedule-shell">Shell Type</Label>
              <Select value={shell} onValueChange={setShell}>
                <SelectTrigger id="schedule-shell">
                  <SelectValue placeholder="Select a shell" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="bash">bash</SelectItem>
                  <SelectItem value="sh">sh</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="schedule-command">Command</Label>
              <Input
                id="schedule-command"
                name="command"
                required
                placeholder="npm run backup"
                autoComplete="off"
                value={commandText}
                onChange={(e) => setCommandText(e.target.value)}
              />
            </div>
            <div className="flex items-center justify-between gap-3">
              <div className="flex flex-col gap-1">
                <Label htmlFor="schedule-enabled">Enabled</Label>
                <span className="text-xs text-muted-foreground">Run on this timetable</span>
              </div>
              <Switch id="schedule-enabled" checked={enabled} onCheckedChange={setEnabled} />
            </div>
            {formError && (
              <p role="alert" className="text-sm text-destructive">
                {formError}
              </p>
            )}
            <Button type="submit" className="w-full" disabled={saveMutation.isPending}>
              {saveMutation.isPending ? <Loader2 className="animate-spin" /> : null}
              {editing ? "Save Schedule" : "Create Schedule"}
            </Button>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open && !deleteMutation.isPending) setDeleteTarget(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete schedule?</DialogTitle>
            <DialogDescription>
              Delete {deleteName}? This cannot be undone.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={deleteMutation.isPending}
              onClick={() => setDeleteTarget(null)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={deleteMutation.isPending || !deleteId}
              onClick={() => {
                if (deleteId) deleteMutation.mutate(deleteId);
              }}
            >
              {deleteMutation.isPending ? <Loader2 className="animate-spin" /> : <Trash2 />}
              Delete
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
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

type BackupTarget = {
  id: string;
  base: string;
  title: string;
  isVolume: boolean;
  database: string;
  destinationName: string;
};

type BackupFile = { name: string; size: unknown; modified: unknown };

function backupFilesOf(data: unknown): BackupFile[] {
  return itemsOf(data)
    .map((item) => ({
      name: field(item, "name", "path", "file", "key"),
      size: firstPresent(item, ["size", "sizeBytes", "bytes"]),
      modified: firstPresent(item, [
        "modified",
        "modifiedAt",
        "lastModified",
        "date",
        "time",
        "timestamp",
        "createdAt",
      ]),
    }))
    .filter((file) => Boolean(file.name));
}

function formatSize(value: unknown): string {
  if (value === undefined || value === null || value === "") return "";
  const numeric =
    typeof value === "number"
      ? value
      : typeof value === "string" && /^-?\d+(\.\d+)?$/.test(value.trim())
        ? Number(value)
        : Number.NaN;
  if (!Number.isFinite(numeric)) return textOf(value);
  let size = numeric;
  for (const unit of ["B", "KB", "MB", "GB"]) {
    if (size < 1024) return `${Math.round(size)} ${unit}`;
    size /= 1024;
  }
  return `${size.toFixed(1)} TB`;
}

function fileDateText(value: unknown): string {
  if (value === undefined || value === null || value === "") return "";
  const epoch = epochOf(value);
  return epoch !== null ? relative(epoch) : textOf(value);
}

async function fetchBackupFiles(id: string, isVolume: boolean, destinationId?: string) {
  const suffix = destinationId
    ? `?destinationId=${encodeURIComponent(destinationId)}&storage=${encodeURIComponent(destinationId)}`
    : "";
  try {
    return await apiGet(`/api/settings/backups/${encodeURIComponent(id)}/files${suffix}`);
  } catch (err) {
    if (!isVolume) throw err;
    return apiGet(`/api/settings/volume-backups/${encodeURIComponent(id)}/files${suffix}`);
  }
}

function BackupFilesDialog({
  target,
  onClose,
}: {
  target: BackupTarget | null;
  onClose: () => void;
}) {
  const [downloading, setDownloading] = useState("");
  const [downloadError, setDownloadError] = useState("");

  useEffect(() => {
    setDownloading("");
    setDownloadError("");
  }, [target?.base]);

  const { data, isPending, isError, refetch } = useQuery({
    queryKey: ["backup-files", target?.id ?? "", ""],
    queryFn: () => fetchBackupFiles(target!.id, target!.isVolume),
    enabled: target !== null && Boolean(target.id),
  });
  const files = backupFilesOf(data);

  async function download(fileName: string) {
    if (!target) return;
    setDownloading(fileName);
    setDownloadError("");
    try {
      const res = await apiPost(`${target.base}/download`, new URLSearchParams({ file: fileName }));
      if (!res.ok) throw new Error(`Request failed (${res.status})`);
      const html = await res.text();
      const match =
        html.match(/href="([^"]+)"[^>]*>\s*Download the file/i) ??
        html.match(/href="(https?:\/\/[^"]+)"/i);
      if (!match?.[1]) throw new Error("Download link not found");
      window.open(match[1].replace(/&amp;/g, "&"), "_blank", "noopener,noreferrer");
    } catch {
      setDownloadError("Could not get a download link for this file.");
    } finally {
      setDownloading("");
    }
  }

  return (
    <Dialog
      open={target !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{target ? `Backup files — ${target.title}` : "Backup files"}</DialogTitle>
          <DialogDescription>
            Files written by this backup, newest first. Download links are valid for 15 minutes.
          </DialogDescription>
        </DialogHeader>
        {isPending ? (
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin" /> Loading backup files...
          </p>
        ) : isError ? (
          <div className="flex flex-col items-start gap-2">
            <p className="text-sm text-muted-foreground">Could not load backup files.</p>
            <Button type="button" variant="outline" size="sm" onClick={() => void refetch()}>
              Retry
            </Button>
          </div>
        ) : files.length === 0 ? (
          <p className="text-sm text-muted-foreground">No backup files were found.</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>File</TableHead>
                <TableHead>Date</TableHead>
                <TableHead>Size</TableHead>
                <TableHead>
                  <span className="sr-only">Download</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {files.map((file, index) => (
                <TableRow key={`${file.name}-${index}`}>
                  <TableCell className="max-w-72 whitespace-normal">
                    <span className="font-mono text-xs break-all">{file.name}</span>
                  </TableCell>
                  <TableCell className="text-muted-foreground">
                    {fileDateText(file.modified) || "—"}
                  </TableCell>
                  <TableCell className="text-muted-foreground">
                    {formatSize(file.size) || "—"}
                  </TableCell>
                  <TableCell>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label={`Download ${file.name}`}
                      title="Download"
                      disabled={downloading === file.name}
                      onClick={() => void download(file.name)}
                    >
                      {downloading === file.name ? (
                        <Loader2 className="animate-spin" />
                      ) : (
                        <Download />
                      )}
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
        {downloadError && <p className="text-sm text-destructive">{downloadError}</p>}
      </DialogContent>
    </Dialog>
  );
}

function BackupRestoreDialog({
  target,
  onClose,
}: {
  target: BackupTarget | null;
  onClose: () => void;
}) {
  const [destinationId, setDestinationId] = useState("");
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [selectedFile, setSelectedFile] = useState("");
  const [databaseName, setDatabaseName] = useState("");
  const [result, setResult] = useState("");
  const [resultError, setResultError] = useState(false);
  const [jobHref, setJobHref] = useState("");
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    setDestinationId("");
    setSearch("");
    setDebouncedSearch("");
    setSelectedFile("");
    setDatabaseName(target?.database ?? "");
    setResult("");
    setResultError(false);
    setJobHref("");
    setSubmitting(false);
  }, [target?.base, target?.database]);

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(search.trim()), 300);
    return () => clearTimeout(timer);
  }, [search]);

  const { data: storageData } = useQuery({
    queryKey: ["settings-storage"],
    queryFn: () => apiGet("/api/settings/storage"),
    enabled: target !== null,
  });
  const storages = itemsOf(storageData)
    .map((item) => ({
      id: field(item, "destinationId", "id", "storageId"),
      label: field(item, "name", "label") || field(item, "destinationId", "id", "storageId"),
    }))
    .filter((storage) => Boolean(storage.id));

  useEffect(() => {
    if (!destinationId && storages.length > 0) {
      const match = storages.find(
        (storage) => target?.destinationName && storage.label === target.destinationName,
      );
      setDestinationId((match ?? storages[0]).id);
    }
  }, [storages, destinationId, target?.destinationName]);

  const { data: filesData, isPending: filesPending, isError: filesError } = useQuery({
    queryKey: ["backup-files", target?.id ?? "", destinationId],
    queryFn: () => fetchBackupFiles(target!.id, target!.isVolume, destinationId || undefined),
    enabled: target !== null && Boolean(target.id),
  });
  const files = backupFilesOf(filesData);
  const visibleFiles = debouncedSearch
    ? files.filter((file) => file.name.toLowerCase().includes(debouncedSearch.toLowerCase()))
    : files;

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (!target || !selectedFile || submitting) return;
    if (!target.isVolume && !databaseName.trim()) return;
    setSubmitting(true);
    setResult("");
    setResultError(false);
    setJobHref("");
    try {
      const body = new URLSearchParams({ file: selectedFile });
      if (!target.isVolume) body.set("database", databaseName.trim());
      // The Maud restore handler reads only file (+database); storage/destination carry the selected destination for a destination-aware handler.
      if (destinationId) {
        body.set("storage", destinationId);
        body.set("destination", destinationId);
      }
      const res = await apiPost(`${target.base}/restore`, body);
      if (!res.ok) throw new Error(`Request failed (${res.status})`);
      setResult(`Restore started for ${selectedFile}.`);
      setJobHref(res.url.match(/\/jobs\/[^/?#]+/)?.[0] ?? "");
    } catch {
      setResult("Restore could not be started. Check the selected file and try again.");
      setResultError(true);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Dialog
      open={target !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{target ? `Restore — ${target.title}` : "Restore"}</DialogTitle>
          <DialogDescription>
            {target?.isVolume
              ? "Everything in the volume is deleted and replaced by the backup. Stop the service first."
              : "Tables and collections that are in the backup replace the current ones. Changes made since then are lost."}
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={(event) => void onSubmit(event)} className="flex flex-col gap-4">
          <label className="flex flex-col gap-1.5 text-sm font-medium">
            Destination
            <select
              name="destination"
              value={destinationId}
              required={storages.length > 0}
              disabled={storages.length === 0}
              onChange={(event) => {
                setDestinationId(event.target.value);
                setSelectedFile("");
              }}
              className="h-9 rounded-md border border-input bg-background px-3 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px] disabled:cursor-not-allowed disabled:opacity-50"
            >
              {storages.length === 0 && <option value="">No storage available</option>}
              {storages.map((storage) => (
                <option key={storage.id} value={storage.id}>
                  {storage.label}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1.5 text-sm font-medium">
            Search backup files
            <Input
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Filter by file name"
              autoComplete="off"
              autoCapitalize="off"
            />
          </label>
          <div className="flex max-h-56 flex-col gap-1 overflow-y-auto">
            {filesPending ? (
              <p className="flex items-center gap-2 text-sm text-muted-foreground">
                <Loader2 className="size-4 animate-spin" /> Loading backup files...
              </p>
            ) : filesError ? (
              <p className="text-sm text-muted-foreground">Could not load backup files.</p>
            ) : visibleFiles.length === 0 ? (
              <p className="text-sm text-muted-foreground">No backup files match.</p>
            ) : (
              visibleFiles.map((file, index) => (
                <Button
                  key={`${file.name}-${index}`}
                  type="button"
                  variant={selectedFile === file.name ? "default" : "outline"}
                  className="h-auto justify-start px-3 py-2 text-left whitespace-normal"
                  aria-pressed={selectedFile === file.name}
                  onClick={() => setSelectedFile(file.name)}
                >
                  <span className="min-w-0 flex-1">
                    <span className="block font-mono text-xs break-all">{file.name}</span>
                    <span className="block text-[11px] opacity-70">
                      {[fileDateText(file.modified), formatSize(file.size)]
                        .filter(Boolean)
                        .join(" • ")}
                    </span>
                  </span>
                </Button>
              ))
            )}
          </div>
          {!target?.isVolume && (
            <label className="flex flex-col gap-1.5 text-sm font-medium">
              Database Name
              <Input
                value={databaseName}
                onChange={(event) => setDatabaseName(event.target.value)}
                required
                placeholder="Database name, exactly as it exists"
                autoComplete="off"
                autoCapitalize="off"
                maxLength={63}
              />
            </label>
          )}
          {result && (
            <p className={resultError ? "text-sm text-destructive" : "text-sm text-muted-foreground"}>
              {result}{" "}
              {jobHref && (
                <a href={jobHref} className="underline underline-offset-3 hover:text-foreground">
                  View job
                </a>
              )}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={
                !selectedFile ||
                (!target?.isVolume && !databaseName.trim()) ||
                (storages.length > 0 && !destinationId) ||
                submitting
              }
            >
              {submitting ? <Loader2 className="animate-spin" /> : <RotateCcw />}
              Restore
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

type BackupServiceOption = { target: string; kind: string; name: string };

const BACKUP_DB_KINDS = ["postgres", "mysql", "mariadb", "mongo", "libsql"];

const BACKUP_ENGINES: { value: string; label: string }[] = [
  { value: "postgres", label: "PostgreSQL" },
  { value: "mysql", label: "MySQL" },
  { value: "mariadb", label: "MariaDB" },
  { value: "mongo", label: "MongoDB" },
];

// The backups list payload has no service id or kind, so the create target
// ("kind:id") is built from the project service lists instead.
async function fetchBackupServiceOptions(): Promise<BackupServiceOption[]> {
  const d = (await apiGet("/api/projects")) as { projects?: { id: string }[] };
  const details = await Promise.all(
    (d.projects ?? []).map(async (p) => {
      try {
        return (await apiGet(`/api/projects/${p.id}`)) as {
          environments?: { services?: { id: string; kind: string; name: string }[] }[];
        };
      } catch {
        return null;
      }
    }),
  );
  const options: BackupServiceOption[] = [];
  for (const detail of details) {
    for (const env of detail?.environments ?? []) {
      for (const s of env.services ?? []) {
        if (!s.id || !s.kind) continue;
        if (s.kind !== "compose" && !BACKUP_DB_KINDS.includes(s.kind)) continue;
        const target = `${s.kind}:${s.id}`;
        if (!options.some((option) => option.target === target)) {
          options.push({ target, kind: s.kind, name: s.name || s.id });
        }
      }
    }
  }
  return options.sort((a, b) => a.name.localeCompare(b.name));
}

function BackupCreateDialog({
  open,
  onClose,
  onCreated,
}: {
  open: boolean;
  onClose: () => void;
  onCreated: () => void;
}) {
  const [source, setSource] = useState<"database" | "compose">("database");
  const [target, setTarget] = useState("");
  const [database, setDatabase] = useState("");
  const [storageId, setStorageId] = useState("");
  const [schedule, setSchedule] = useState("0 3 * * *");
  const [keep, setKeep] = useState("");
  const [prefix, setPrefix] = useState("/");
  const [fileName, setFileName] = useState("");
  const [composeService, setComposeService] = useState("");
  const [engine, setEngine] = useState("postgres");
  const [dbUser, setDbUser] = useState("");
  const [dbPassword, setDbPassword] = useState("");
  const [enabled, setEnabled] = useState(true);
  const [formError, setFormError] = useState<string | null>(null);

  const isCompose = source === "compose";

  useEffect(() => {
    if (!open) return;
    setSource("database");
    setTarget("");
    setDatabase("");
    setStorageId("");
    setSchedule("0 3 * * *");
    setKeep("");
    setPrefix("/");
    setFileName("");
    setComposeService("");
    setEngine("postgres");
    setDbUser("");
    setDbPassword("");
    setEnabled(true);
    setFormError(null);
  }, [open]);

  const { data: storageData, isPending: storagePending } = useQuery({
    queryKey: ["settings-storage"],
    queryFn: () => apiGet("/api/settings/storage"),
    enabled: open,
  });
  const storages = itemsOf(storageData)
    .map((item) => ({
      id: field(item, "destinationId", "id", "storageId"),
      label: field(item, "name", "label") || field(item, "destinationId", "id", "storageId"),
    }))
    .filter((storage) => Boolean(storage.id));

  const { data: serviceOptions, isPending: servicesPending } = useQuery({
    queryKey: ["backup-service-options"],
    queryFn: fetchBackupServiceOptions,
    enabled: open,
  });
  const targets = (serviceOptions ?? []).filter((option) =>
    isCompose ? option.kind === "compose" : BACKUP_DB_KINDS.includes(option.kind),
  );

  useEffect(() => {
    if (!open) return;
    if (!storageId && storages.length > 0) setStorageId(storages[0].id);
  }, [open, storages, storageId]);

  useEffect(() => {
    if (!open) return;
    if (!targets.some((option) => option.target === target)) {
      setTarget(targets[0]?.target ?? "");
    }
  }, [open, targets, target]);

  const createMutation = useMutation({
    mutationFn: async (body: URLSearchParams) => {
      const res = await apiPost("/backups", body);
      if (!res.ok) throw new Error(`Request failed (${res.status})`);
      return res;
    },
    onSuccess: () => {
      toast.success("Backup created");
      onCreated();
    },
    onError: () => {
      setFormError("Could not create the backup. Check the fields and try again.");
      toast.error("Could not create the backup. Check the fields and try again.");
    },
  });

  const onSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setFormError(null);
    // Field names follow the Maud create handler: storage (not destinationId),
    // schedule (not cron) and keep hold the destination, timetable and retention.
    const body = new URLSearchParams({
      target,
      database: database.trim(),
      storage: storageId,
      schedule: schedule.trim(),
      keep: keep.trim(),
      prefix: prefix.trim() || "/",
      name: fileName.trim(),
    });
    if (isCompose) {
      body.set("service", composeService.trim());
      body.set("engine", engine);
      body.set("user", dbUser.trim());
      body.set("password", dbPassword);
    }
    if (enabled) body.set("enabled", "yes");
    createMutation.mutate(body);
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(dialogOpen) => {
        if (!dialogOpen && !createMutation.isPending) onClose();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>New Backup</DialogTitle>
          <DialogDescription>
            Save a database to a storage destination on a schedule. Times are in UTC.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={onSubmit} className="flex flex-col gap-4">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="backup-source">Back up</Label>
            <Select
              value={source}
              onValueChange={(value) => setSource(value as "database" | "compose")}
            >
              <SelectTrigger id="backup-source">
                <SelectValue placeholder="Select what to back up" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="database">A database</SelectItem>
                <SelectItem value="compose">A database inside a Compose service</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="backup-target">{isCompose ? "Compose service" : "Database"}</Label>
            <Select
              value={target}
              onValueChange={setTarget}
              disabled={servicesPending || targets.length === 0}
            >
              <SelectTrigger id="backup-target">
                <SelectValue
                  placeholder={
                    servicesPending ? "Loading services..." : "Select a service"
                  }
                />
              </SelectTrigger>
              <SelectContent>
                {targets.map((option) => (
                  <SelectItem key={option.target} value={option.target}>
                    {option.name} ({option.kind})
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {!servicesPending && targets.length === 0 && (
              <p className="text-xs text-muted-foreground">
                No {isCompose ? "Compose services" : "databases"} found.{" "}
                <a href="/backups#new" className="underline underline-offset-3 hover:text-foreground">
                  Open the classic backups page
                </a>
                .
              </p>
            )}
          </div>
          {isCompose && (
            <>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="backup-compose-service">Service name in the Compose file</Label>
                <Input
                  id="backup-compose-service"
                  name="service"
                  required
                  placeholder="db"
                  autoComplete="off"
                  autoCapitalize="off"
                  value={composeService}
                  onChange={(e) => setComposeService(e.target.value)}
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="backup-engine">Database type</Label>
                <Select value={engine} onValueChange={setEngine}>
                  <SelectTrigger id="backup-engine">
                    <SelectValue placeholder="Select a database type" />
                  </SelectTrigger>
                  <SelectContent>
                    {BACKUP_ENGINES.map((item) => (
                      <SelectItem key={item.value} value={item.value}>
                        {item.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="backup-user">Database user (MySQL always uses root)</Label>
                <Input
                  id="backup-user"
                  name="user"
                  required={engine !== "mysql"}
                  autoComplete="off"
                  autoCapitalize="off"
                  value={dbUser}
                  onChange={(e) => setDbUser(e.target.value)}
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="backup-password">Password (not needed for PostgreSQL)</Label>
                <Input
                  id="backup-password"
                  name="password"
                  type="password"
                  autoComplete="new-password"
                  value={dbPassword}
                  onChange={(e) => setDbPassword(e.target.value)}
                />
              </div>
            </>
          )}
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="backup-database">Database name</Label>
            <Input
              id="backup-database"
              name="database"
              required
              maxLength={63}
              placeholder="Database name, exactly as it exists (iku.db for libSQL)"
              autoComplete="off"
              autoCapitalize="off"
              value={database}
              onChange={(e) => setDatabase(e.target.value)}
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="backup-storage">Storage</Label>
            <Select
              value={storageId}
              onValueChange={setStorageId}
              disabled={storagePending || storages.length === 0}
            >
              <SelectTrigger id="backup-storage">
                <SelectValue
                  placeholder={storagePending ? "Loading storage..." : "Select a storage"}
                />
              </SelectTrigger>
              <SelectContent>
                {storages.map((storage) => (
                  <SelectItem key={storage.id} value={storage.id}>
                    {storage.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {!storagePending && storages.length === 0 && (
              <p className="text-xs text-muted-foreground">
                No storage destinations are available.{" "}
                <a href="/storage" className="underline underline-offset-3 hover:text-foreground">
                  Add a storage destination
                </a>{" "}
                first.
              </p>
            )}
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="backup-schedule">Schedule</Label>
            <Input
              id="backup-schedule"
              name="schedule"
              required
              placeholder="0 3 * * *"
              autoComplete="off"
              className="font-mono"
              value={schedule}
              onChange={(e) => setSchedule(e.target.value)}
            />
            <p className="text-xs text-muted-foreground">
              Cron expression: minute, hour, day of month, month, day of week. For example, 0 3 *
              * * runs every day at 03:00 UTC.
            </p>
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="backup-keep">
              Keep only the newest files <span className="text-muted-foreground">(optional)</span>
            </Label>
            <Input
              id="backup-keep"
              name="keep"
              type="number"
              min={1}
              max={10000}
              placeholder="Keep all"
              value={keep}
              onChange={(e) => setKeep(e.target.value)}
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="backup-prefix">Folder in the bucket</Label>
            <Input
              id="backup-prefix"
              name="prefix"
              placeholder="/"
              autoComplete="off"
              autoCapitalize="off"
              value={prefix}
              onChange={(e) => setPrefix(e.target.value)}
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="backup-name">
              Start of the file name <span className="text-muted-foreground">(optional)</span>
            </Label>
            <Input
              id="backup-name"
              name="name"
              autoComplete="off"
              autoCapitalize="off"
              value={fileName}
              onChange={(e) => setFileName(e.target.value)}
            />
          </div>
          <div className="flex items-center justify-between gap-3">
            <div className="flex flex-col gap-1">
              <Label htmlFor="backup-enabled">Enabled</Label>
              <span className="text-xs text-muted-foreground">Run on this timetable</span>
            </div>
            <Switch id="backup-enabled" checked={enabled} onCheckedChange={setEnabled} />
          </div>
          {formError && (
            <p role="alert" className="text-sm text-destructive">
              {formError}
            </p>
          )}
          <Button
            type="submit"
            className="w-full"
            disabled={
              createMutation.isPending || !target || !storageId || servicesPending || storagePending
            }
          >
            {createMutation.isPending ? <Loader2 className="animate-spin" /> : null}
            Create Backup
          </Button>
          <p className="text-xs text-muted-foreground">
            Need to back up a Docker volume instead?{" "}
            <a href="/backups#new" className="underline underline-offset-3 hover:text-foreground">
              Open the classic backups page
            </a>
            .
          </p>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function BackupsPage() {
  const { data, isPending, isError, refetch } = useQuery({
    queryKey: ["settings-backups"],
    queryFn: () => apiGet("/api/settings/backups"),
  });
  const items = itemsOf(data);
  const [filesTarget, setFilesTarget] = useState<BackupTarget | null>(null);
  const [restoreTarget, setRestoreTarget] = useState<BackupTarget | null>(null);
  const [createOpen, setCreateOpen] = useState(false);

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
        <Button type="button" onClick={() => setCreateOpen(true)}>
          <Plus />
          Add Backup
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
            const rawPath = field(item, "path", "href", "url");
            const base = rawPath.startsWith("/") ? rawPath.replace(/\/+$/, "") : "";
            const id =
              field(item, "backupId", "id", "volumeBackupId") ||
              base.split("/").filter(Boolean).pop() ||
              "";
            const isVolume =
              base.startsWith("/volume-backups") ||
              Boolean(item.volumeBackupId) ||
              /volume/i.test(field(item, "kind", "type"));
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
            const detail = base || (id ? (isVolume ? `/volume-backups/${id}` : `/backups/${id}`) : "");
            const backupBase =
              base || (id ? (isVolume ? `/volume-backups/${id}` : `/backups/${id}`) : "");
            const path = base
              ? `${base}/run`
              : isVolume && id
                ? `/volume-backups/${id}/run`
                : `/backups/${id}/run`;
            const actionTarget: BackupTarget = {
              id,
              base: backupBase,
              title,
              isVolume,
              database: isVolume
                ? ""
                : database || (/^\S+\s+\S/.test(what) ? what.replace(/^\S+\s+/, "").trim() : ""),
              destinationName: destination,
            };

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
                    disabled={!id}
                    aria-label={`Backup files for ${title}`}
                    onClick={() => setFilesTarget(actionTarget)}
                  >
                    <FolderOpen />
                    Files
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={!id}
                    aria-label={`Restore backup for ${title}`}
                    onClick={() => setRestoreTarget(actionTarget)}
                  >
                    <RotateCcw />
                    Restore
                  </Button>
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

      <BackupFilesDialog target={filesTarget} onClose={() => setFilesTarget(null)} />
      <BackupRestoreDialog target={restoreTarget} onClose={() => setRestoreTarget(null)} />
      <BackupCreateDialog
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        onCreated={() => {
          setCreateOpen(false);
          void refetch();
        }}
      />
    </PageFrame>
  );
}
