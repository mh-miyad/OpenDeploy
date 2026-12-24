import { useQuery } from "@tanstack/react-query";
import { Link, useParams } from "@tanstack/react-router";
import {
  ArrowDownUp,
  Blocks,
  Boxes,
  Command,
  Cpu,
  Flame,
  Folder,
  Globe,
  HardDrive,
  HeartPulse,
  Loader2,
  MemoryStick,
  Network,
  Package,
  Server,
  Settings,
  ShieldCheck,
  Terminal,
  type LucideIcon,
} from "lucide-react";
import { useState, type FormEvent, type ReactNode } from "react";
import { toast } from "sonner";
import { PageFrame } from "@/components/layout/AppShell";
import { StatCard, StatusDot } from "@/components/shared";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { apiGet, apiPost } from "@/lib/api";
import { cn } from "@/lib/utils";

interface ServerLoad {
  cpu: number | null;
  memory: number | null;
  disk: number | null;
  received: number | null;
  sent: number | null;
}

interface ServerSummary {
  id: string;
  name: string;
  address: string;
  local: boolean;
  load: ServerLoad | null;
}

function num(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function pick(source: any, keys: string[]): number | null {
  for (const key of keys) {
    const value = num(source?.[key]);
    if (value !== null) return value;
  }
  return null;
}

function clampPercent(value: number): number {
  return Math.min(100, Math.max(0, value));
}

function fmtPercent(value: number | null): string {
  return value === null ? "—" : `${Math.round(clampPercent(value))}%`;
}

function fmtRate(value: number | null): string {
  if (value === null || value < 0) return "—";
  const units = ["B/s", "KB/s", "MB/s", "GB/s", "TB/s"];
  let unit = 0;
  let current = value;
  while (current >= 1024 && unit < units.length - 1) {
    current /= 1024;
    unit += 1;
  }
  return `${current >= 100 || unit === 0 ? Math.round(current) : current.toFixed(1)} ${units[unit]}`;
}

function normalizeServer(raw: any): ServerSummary {
  const load = raw?.load ?? null;
  return {
    id: String(raw?.id ?? raw?.serverId ?? ""),
    name: String(raw?.name ?? "Server"),
    address: String(raw?.address ?? raw?.ipAddress ?? ""),
    local: Boolean(raw?.local ?? raw?.isLocal),
    load: load
      ? {
          cpu: pick(load, ["cpu", "cpuPercent"]),
          memory: pick(load, ["memory", "memoryPercent"]),
          disk: pick(load, ["disk", "diskPercent"]),
          received: pick(load, ["received", "receivedPerSecond"]),
          sent: pick(load, ["sent", "sentPerSecond"]),
        }
      : null,
  };
}

function normalizeServers(data: any): ServerSummary[] {
  const rows = Array.isArray(data) ? data : (data?.servers ?? data?.data ?? []);
  if (!Array.isArray(rows)) return [];
  return rows.map(normalizeServer).filter((s) => s.id);
}

function normalizePoints(data: any): any[] {
  const rows = Array.isArray(data)
    ? data
    : (data?.points ?? data?.monitoring ?? data?.data ?? data?.series ?? []);
  return Array.isArray(rows) ? rows : [];
}

function latestValue(points: any[], keys: string[]): number | null {
  for (let i = points.length - 1; i >= 0; i -= 1) {
    const value = pick(points[i], keys);
    if (value !== null) return value;
  }
  return null;
}

function bucketize(
  points: any[],
  pickValue: (point: any) => number | null,
  maxBuckets = 120,
): (number | null)[] {
  if (points.length <= maxBuckets) return points.map(pickValue);
  const out: (number | null)[] = [];
  const size = Math.ceil(points.length / maxBuckets);
  for (let i = 0; i < points.length; i += size) {
    const values = points
      .slice(i, i + size)
      .map(pickValue)
      .filter((v): v is number => v !== null);
    out.push(values.length ? values.reduce((sum, v) => sum + v, 0) / values.length : null);
  }
  return out;
}

function fmtTime(value: unknown): string {
  if (value === null || value === undefined || value === "") return "";
  const numeric = num(value);
  const date =
    numeric !== null ? new Date(numeric > 1e11 ? numeric : numeric * 1000) : new Date(String(value));
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(date);
}

function ProgressBar({ value }: { value: number | null }) {
  return (
    <div
      className="h-1.5 w-full overflow-hidden rounded bg-muted"
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={value === null ? undefined : Math.round(clampPercent(value))}
    >
      <div
        className="h-full rounded bg-primary"
        style={{ width: `${value === null ? 0 : clampPercent(value)}%` }}
      />
    </div>
  );
}

interface ChartSeries {
  label: string;
  values: (number | null)[];
  strokeClass: string;
  dotClass: string;
}

function seriesPath(values: (number | null)[], max: number): string {
  const height = 120;
  const pad = 6;
  let d = "";
  let pen = false;
  values.forEach((value, i) => {
    if (value === null) {
      pen = false;
      return;
    }
    const x = values.length === 1 ? 300 : (i / (values.length - 1)) * 600;
    const ratio = max > 0 ? Math.min(1, Math.max(0, value / max)) : 0;
    const y = height - pad - ratio * (height - pad * 2);
    d += `${pen ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`;
    pen = true;
  });
  return d;
}

function ChartCard({
  title,
  description,
  series,
  max,
}: {
  title: string;
  description: string;
  series: ChartSeries[];
  max?: number;
}) {
  const computedMax =
    max ??
    Math.max(
      1,
      ...series.flatMap((s) => s.values.filter((v): v is number => v !== null)),
    );
  const hasData = series.some((s) => s.values.some((v) => v !== null));
  const gridFractions = [0, 0.25, 0.5, 0.75, 1];

  return (
    <div className="rounded-xl border bg-transparent p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-sm font-medium">{title}</h3>
        <p className="text-xs text-muted-foreground">{description}</p>
      </div>
      {!hasData ? (
        <div className="mt-4 flex h-32 items-center justify-center text-sm text-muted-foreground">
          No data for this range yet.
        </div>
      ) : (
        <>
          <svg
            viewBox="0 0 600 120"
            preserveAspectRatio="none"
            role="img"
            aria-label={title}
            className="mt-4 h-32 w-full"
          >
            {gridFractions.map((fraction) => {
              const y = 114 - fraction * 108;
              return (
                <line
                  key={fraction}
                  x1={0}
                  x2={600}
                  y1={y}
                  y2={y}
                  stroke="currentColor"
                  strokeWidth={1}
                  opacity={0.15}
                  className="text-muted-foreground"
                />
              );
            })}
            {series.map((s) => (
              <path
                key={s.label}
                d={seriesPath(s.values, computedMax)}
                fill="none"
                stroke="currentColor"
                strokeWidth={2}
                strokeLinejoin="round"
                strokeLinecap="round"
                vectorEffect="non-scaling-stroke"
                className={s.strokeClass}
              />
            ))}
          </svg>
          {series.length > 1 && (
            <div className="mt-3 flex flex-wrap gap-4 text-xs text-muted-foreground">
              {series.map((s) => (
                <span key={s.label} className="inline-flex items-center gap-1.5">
                  <span className={cn("size-2 rounded-full", s.dotClass)} aria-hidden />
                  {s.label}
                </span>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}

function StatLabel({ icon: Icon, children }: { icon: LucideIcon; children: ReactNode }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <Icon className="size-3.5" aria-hidden />
      {children}
    </span>
  );
}

export function ServersPage() {
  const { data, isPending, isError } = useQuery({
    queryKey: ["servers"],
    queryFn: () => apiGet("/api/servers"),
  });
  const servers = normalizeServers(data);

  return (
    <PageFrame>
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="flex items-center gap-2 text-xl font-semibold">
            <Server className="size-6 self-center text-muted-foreground" />
            Remote Servers
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Add servers to deploy your applications remotely.
          </p>
        </div>
        <Button asChild>
          <a href="/servers#new">+ Add Server</a>
        </Button>
      </div>

      <div className="flex min-h-[60vh] flex-col gap-4 border-t pt-8">
        {isPending ? (
          <div className="flex min-h-[50vh] items-center justify-center gap-2 text-sm text-muted-foreground">
            <span>Loading...</span>
            <Loader2 className="size-4 animate-spin" />
          </div>
        ) : isError ? (
          <div className="flex min-h-[50vh] items-center justify-center text-sm text-muted-foreground">
            Could not load servers.
          </div>
        ) : servers.length === 0 ? (
          <div className="flex min-h-[50vh] flex-col items-center justify-center gap-4">
            <Server className="size-8 self-center text-muted-foreground" />
            <span className="text-center font-medium text-muted-foreground">
              No servers yet. Add a server to deploy your applications remotely.
            </span>
          </div>
        ) : (
          <div className="grid w-full grid-cols-[repeat(auto-fill,minmax(300px,1fr))] gap-5">
            {servers.map((server) => (
              <div
                key={server.id}
                className="relative flex h-full w-full flex-col rounded-xl border bg-transparent p-5"
              >
                <div className="flex min-w-0 flex-col gap-1.5">
                  <span className="flex min-w-0 items-center gap-2">
                    <StatusDot status={server.load ? "done" : "idle"} />
                    <Link
                      to="/servers/$id"
                      params={{ id: server.id }}
                      className="truncate text-base leading-none font-medium hover:underline"
                    >
                      {server.name}
                    </Link>
                    {server.local && (
                      <Badge variant="outline" className="shrink-0">
                        This server
                      </Badge>
                    )}
                  </span>
                  {server.address && (
                    <span className="truncate text-sm text-muted-foreground">{server.address}</span>
                  )}
                </div>
                {server.load ? (
                  <div className="mt-auto flex flex-wrap gap-x-4 gap-y-1 pt-6 text-xs text-muted-foreground">
                    <span>
                      CPU <span className="font-medium text-foreground">{fmtPercent(server.load.cpu)}</span>
                    </span>
                    <span>
                      Memory{" "}
                      <span className="font-medium text-foreground">{fmtPercent(server.load.memory)}</span>
                    </span>
                    <span>
                      Disk <span className="font-medium text-foreground">{fmtPercent(server.load.disk)}</span>
                    </span>
                  </div>
                ) : (
                  <div className="mt-auto pt-6 text-xs text-muted-foreground">Load unavailable</div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </PageFrame>
  );
}

const RANGES = [
  { label: "1 hour", hours: 1 },
  { label: "12 hours", hours: 12 },
  { label: "24 hours", hours: 24 },
  { label: "7 days", hours: 168 },
  { label: "30 days", hours: 720 },
];

interface ServerSettingsInitial {
  name: string;
  host: string;
  port: string;
  username: string;
  sshKeyId: string;
  kind: string;
}

const SELECT_CLS =
  "h-10 w-full rounded-md border border-input bg-transparent px-3 text-sm dark:bg-input/30";

function normalizeSshKeys(data: any): { id: string; name: string }[] {
  const rows = Array.isArray(data)
    ? data
    : (data?.items ?? data?.sshKeys ?? data?.keys ?? data?.data ?? []);
  if (!Array.isArray(rows)) return [];
  return rows
    .map((key: any) => ({
      id: String(key?.id ?? key?.sshKeyId ?? ""),
      name: String(key?.name ?? key?.id ?? key?.sshKeyId ?? ""),
    }))
    .filter((key: { id: string }) => key.id);
}

function ServerSettingsForm({
  id,
  initial,
  onSaved,
}: {
  id: string;
  initial: ServerSettingsInitial;
  onSaved?: () => void;
}) {
  const [name, setName] = useState(initial.name);
  const [host, setHost] = useState(initial.host);
  const [port, setPort] = useState(initial.port);
  const [username, setUsername] = useState(initial.username);
  const [sshKey, setSshKey] = useState(initial.sshKeyId);
  const [kind, setKind] = useState(initial.kind);
  const [busy, setBusy] = useState(false);

  const sshKeysQuery = useQuery({
    queryKey: ["server-settings-ssh-keys"],
    queryFn: () => apiGet("/api/settings/ssh-keys"),
  });
  const sshKeys = normalizeSshKeys(sshKeysQuery.data);
  const sshKeyOptions =
    sshKey && !sshKeys.some((key) => key.id === sshKey)
      ? [{ id: sshKey, name: sshKey }, ...sshKeys]
      : sshKeys;

  const save = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setBusy(true);
    const body = new URLSearchParams({
      name: name.trim(),
      host: host.trim(),
      port: port.trim(),
      username: username.trim(),
      ssh_key: sshKey,
      kind,
    });
    const res = await apiPost(
      `/servers/${encodeURIComponent(id)}/settings`,
      body,
    ).catch(() => null);
    setBusy(false);
    if (res?.ok) {
      toast.success("Server settings saved.");
      onSaved?.();
    } else {
      toast.error("Could not save server settings.");
    }
  };

  return (
    <section
      id="server-settings"
      aria-labelledby="server-settings-title"
      className="flex scroll-mt-6 flex-col gap-4 rounded-xl border bg-transparent p-5"
    >
      <div>
        <h2 id="server-settings-title" className="flex items-center gap-2 text-base font-semibold">
          <Settings className="size-4 text-muted-foreground" aria-hidden />
          Settings
        </h2>
        <p className="mt-0.5 text-sm text-muted-foreground">
          Connection details OpenDeploy uses to sign in to this server.
        </p>
      </div>
      <form onSubmit={(e) => void save(e)} className="flex flex-col gap-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="flex flex-col gap-1.5 text-sm font-medium">
            Name
            <Input
              name="name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
              maxLength={100}
            />
          </label>
          <label className="flex flex-col gap-1.5 text-sm font-medium">
            IP address or hostname
            <Input
              name="host"
              value={host}
              onChange={(e) => setHost(e.target.value)}
              required
            />
          </label>
          <label className="flex flex-col gap-1.5 text-sm font-medium">
            SSH port
            <Input
              name="port"
              type="number"
              min={1}
              max={65535}
              step={1}
              value={port}
              onChange={(e) => setPort(e.target.value)}
              required
            />
          </label>
          <label className="flex flex-col gap-1.5 text-sm font-medium">
            User (root, or a user with passwordless sudo)
            <Input
              name="username"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              required
            />
          </label>
          <label className="flex flex-col gap-1.5 text-sm font-medium">
            SSH key
            <select
              name="ssh_key"
              value={sshKey}
              onChange={(e) => setSshKey(e.target.value)}
              required
              className={SELECT_CLS}
              disabled={sshKeysQuery.isPending}
            >
              <option value="" disabled>
                {sshKeysQuery.isPending ? "Loading SSH keys…" : "Select an SSH key"}
              </option>
              {sshKeyOptions.map((key) => (
                <option key={key.id} value={key.id}>
                  {key.name}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1.5 text-sm font-medium">
            Purpose
            <select
              name="kind"
              value={kind}
              onChange={(e) => setKind(e.target.value)}
              className={SELECT_CLS}
            >
              <option value="deploy">Runs applications and databases</option>
              <option value="build">Only builds images for other servers</option>
            </select>
          </label>
        </div>
        {!sshKeysQuery.isPending && sshKeyOptions.length === 0 && (
          <p className="text-xs text-muted-foreground">
            No SSH keys could be loaded. Use the classic settings below to create or select one.
          </p>
        )}
        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" disabled={busy}>
            {busy ? "Saving…" : "Save"}
          </Button>
        </div>
      </form>
      <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-4">
        <p className="min-w-0 text-sm text-muted-foreground">
          SSH host key, monitor-only mode, replacing the key, disconnecting and removing the
          server are in the classic settings.
        </p>
        <Button asChild variant="outline" size="sm" className="shrink-0">
          <a href={`/servers/${encodeURIComponent(id)}/settings`}>Open classic settings</a>
        </Button>
      </div>
    </section>
  );
}

export function ServerDetailPage() {
  const { id } = useParams({ from: "/servers/$id" });
  const [hours, setHours] = useState(24);

  const serverQuery = useQuery({
    queryKey: ["server", id],
    queryFn: () => apiGet(`/api/servers/${encodeURIComponent(id)}`),
  });
  const monitorQuery = useQuery({
    queryKey: ["server-monitoring", id, hours],
    queryFn: () => apiGet(`/api/monitoring/server/${encodeURIComponent(id)}?hours=${hours}`),
  });

  if (serverQuery.isPending) {
    return (
      <PageFrame>
        <div className="flex min-h-[50vh] items-center justify-center gap-2 text-sm text-muted-foreground">
          <span>Loading...</span>
          <Loader2 className="size-4 animate-spin" />
        </div>
      </PageFrame>
    );
  }

  if (serverQuery.isError || !serverQuery.data) {
    return (
      <PageFrame>
        <div className="flex min-h-[50vh] items-center justify-center text-sm text-muted-foreground">
          Could not load this server.
        </div>
      </PageFrame>
    );
  }

  const rawServer: any = (serverQuery.data as any)?.server ?? serverQuery.data;
  const server = normalizeServer(rawServer);
  const load = server.load;
  const points = normalizePoints(monitorQuery.data);

  const cpu = load?.cpu ?? latestValue(points, ["cpu", "cpuPercent"]);
  const memory = load?.memory ?? latestValue(points, ["memory", "memoryPercent"]);
  const disk = load?.disk ?? latestValue(points, ["disk", "diskPercent"]);
  const received =
    latestValue(points, ["receivedPerSecond", "received"]) ?? load?.received ?? null;
  const sent = latestValue(points, ["sentPerSecond", "sent"]) ?? load?.sent ?? null;

  const facts =
    rawServer?.facts && typeof rawServer.facts === "object" && !Array.isArray(rawServer.facts)
      ? Object.entries(rawServer.facts).filter(([, v]) =>
          ["string", "number", "boolean"].includes(typeof v),
        )
      : [];

  const rawAddress = String(rawServer?.address ?? "");
  const addressUser = rawAddress.includes("@") ? rawAddress.split("@")[0] : "";
  const addressHostPort = rawAddress.includes("@")
    ? rawAddress.slice(rawAddress.indexOf("@") + 1)
    : rawAddress;
  const addressColon = addressHostPort.lastIndexOf(":");
  const addressPort = addressColon > 0 ? addressHostPort.slice(addressColon + 1) : "";
  const settingsInitial: ServerSettingsInitial = {
    name: String(rawServer?.name ?? server.name ?? ""),
    host: String(
      rawServer?.ipAddress ??
        rawServer?.host ??
        (addressColon > 0 ? addressHostPort.slice(0, addressColon) : addressHostPort),
    ),
    port: String(num(rawServer?.port) ?? num(addressPort) ?? 22),
    username: String(rawServer?.username ?? addressUser ?? ""),
    sshKeyId: String(rawServer?.sshKeyId ?? rawServer?.ssh_key ?? ""),
    kind:
      rawServer?.serverType === "build" || rawServer?.kind === "build" ? "build" : "deploy",
  };
  const settingsKey = [
    settingsInitial.name,
    settingsInitial.host,
    settingsInitial.port,
    settingsInitial.username,
    settingsInitial.sshKeyId,
    settingsInitial.kind,
  ].join("|");

  const firstTime = points.length ? fmtTime(points[0]?.at ?? points[0]?.timestamp ?? points[0]?.time) : "";
  const lastTime = points.length
    ? fmtTime(points[points.length - 1]?.at ?? points[points.length - 1]?.timestamp ?? points[points.length - 1]?.time)
    : "";

  const links: {
    label: string;
    icon: LucideIcon;
    to?:
      | "/servers/$id/docker"
      | "/servers/$id/files"
      | "/servers/$id/web"
      | "/servers/$id/networks"
      | "/servers/$id/security"
      | "/servers/$id/health"
      | "/servers/$id/packages"
      | "/servers/$id/firewall"
      | "/servers/$id/nodes"
      | "/servers/$id/command"
      | "/servers/$id/terminal";
    href?: string;
  }[] = [
    { label: "Docker", to: "/servers/$id/docker", icon: Blocks },
    { label: "Networks", to: "/servers/$id/networks", icon: Network },
    { label: "Web Server", to: "/servers/$id/web", icon: Globe },
    { label: "Terminal", to: "/servers/$id/terminal", icon: Terminal },
    { label: "Files", to: "/servers/$id/files", icon: Folder },
    { label: "Packages", to: "/servers/$id/packages", icon: Package },
    { label: "Firewall", to: "/servers/$id/firewall", icon: Flame },
    { label: "Security", to: "/servers/$id/security", icon: ShieldCheck },
    { label: "Health", to: "/servers/$id/health", icon: HeartPulse },
    { label: "Nodes", to: "/servers/$id/nodes", icon: Boxes },
    { label: "Command", to: "/servers/$id/command", icon: Command },
    { label: "Settings", href: "#server-settings", icon: Settings },
  ];

  return (
    <PageFrame>
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="flex items-center gap-2 text-xl font-semibold">
            <StatusDot status={load ? "done" : "idle"} />
            <Server className="size-6 self-center text-muted-foreground" />
            <span className="truncate">{server.name}</span>
            {server.local && (
              <Badge variant="outline" className="shrink-0">
                This server
              </Badge>
            )}
          </h1>
          {server.address && <p className="mt-1 text-sm text-muted-foreground">{server.address}</p>}
        </div>
        <Button asChild variant="outline">
          <Link to="/servers">Remote Servers</Link>
        </Button>
      </div>

      <div className="flex flex-col gap-6 border-t pt-6">
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <StatCard
            label={
              <StatLabel icon={Cpu}>CPU</StatLabel>
            }
            value={fmtPercent(cpu)}
            delta={<ProgressBar value={cpu} />}
          />
          <StatCard
            label={<StatLabel icon={MemoryStick}>Memory</StatLabel>}
            value={fmtPercent(memory)}
            delta={<ProgressBar value={memory} />}
          />
          <StatCard
            label={<StatLabel icon={HardDrive}>Disk</StatLabel>}
            value={fmtPercent(disk)}
            delta={<ProgressBar value={disk} />}
          />
          <StatCard
            label={<StatLabel icon={ArrowDownUp}>Network</StatLabel>}
            value={fmtRate(received)}
            delta={`↑ ${fmtRate(sent)} sent`}
          />
        </div>

        {facts.length > 0 && (
          <div>
            <h2 className="text-sm font-medium">Server facts</h2>
            <dl className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {facts.slice(0, 8).map(([key, value]) => (
                <div key={key} className="min-w-0">
                  <dt className="truncate text-xs text-muted-foreground">
                    {key.replace(/([a-z])([A-Z])/g, "$1 $2")}
                  </dt>
                  <dd className="truncate text-sm font-medium">{String(value)}</dd>
                </div>
              ))}
            </dl>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold">Monitoring</h2>
            {firstTime && lastTime && (
              <p className="mt-0.5 text-xs text-muted-foreground">
                {firstTime} → {lastTime}
              </p>
            )}
          </div>
          <select
            aria-label="Monitoring range"
            value={hours}
            onChange={(e) => setHours(Number(e.target.value))}
            className="h-10 rounded-md border border-input bg-transparent px-3 text-sm dark:bg-input/30"
          >
            {RANGES.map((range) => (
              <option key={range.hours} value={range.hours}>
                {range.label}
              </option>
            ))}
          </select>
        </div>

        {monitorQuery.isPending ? (
          <div className="flex min-h-40 items-center justify-center gap-2 text-sm text-muted-foreground">
            <span>Loading...</span>
            <Loader2 className="size-4 animate-spin" />
          </div>
        ) : (
          <div className="grid gap-4 xl:grid-cols-2">
            <ChartCard
              title="CPU"
              description={cpu === null ? "No data" : `Current ${fmtPercent(cpu)}`}
              max={100}
              series={[
                {
                  label: "CPU",
                  values: bucketize(points, (p) => pick(p, ["cpu", "cpuPercent"])),
                  strokeClass: "text-primary",
                  dotClass: "bg-primary",
                },
              ]}
            />
            <ChartCard
              title="Memory"
              description={memory === null ? "No data" : `Current ${fmtPercent(memory)}`}
              max={100}
              series={[
                {
                  label: "Memory",
                  values: bucketize(points, (p) => pick(p, ["memory", "memoryPercent"])),
                  strokeClass: "text-emerald-500",
                  dotClass: "bg-emerald-500",
                },
              ]}
            />
            <ChartCard
              title="Disk"
              description={disk === null ? "No data" : `Current ${fmtPercent(disk)}`}
              max={100}
              series={[
                {
                  label: "Disk",
                  values: bucketize(points, (p) => pick(p, ["disk", "diskPercent"])),
                  strokeClass: "text-amber-500",
                  dotClass: "bg-amber-500",
                },
              ]}
            />
            <ChartCard
              title="Network"
              description={`↓ ${fmtRate(received)} · ↑ ${fmtRate(sent)}`}
              series={[
                {
                  label: "Received",
                  values: bucketize(points, (p) => pick(p, ["receivedPerSecond", "received"])),
                  strokeClass: "text-primary",
                  dotClass: "bg-primary",
                },
                {
                  label: "Sent",
                  values: bucketize(points, (p) => pick(p, ["sentPerSecond", "sent"])),
                  strokeClass: "text-violet-500",
                  dotClass: "bg-violet-500",
                },
              ]}
            />
          </div>
        )}

        <ServerSettingsForm
          key={settingsKey}
          id={id}
          initial={settingsInitial}
          onSaved={() => void serverQuery.refetch()}
        />

        <nav aria-label="Server tools" className="flex flex-wrap gap-2 border-t pt-6">
          {links.map((link) => {
            const Icon = link.icon;
            return (
              <Button key={link.label} asChild variant="outline" size="sm">
                {link.to ? (
                  <Link to={link.to} params={{ id }}>
                    <Icon className="size-4" />
                    {link.label}
                  </Link>
                ) : (
                  <a href={link.href}>
                    <Icon className="size-4" />
                    {link.label}
                  </a>
                )}
              </Button>
            );
          })}
        </nav>
      </div>
    </PageFrame>
  );
}
