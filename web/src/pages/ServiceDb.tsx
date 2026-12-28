import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useParams } from "@tanstack/react-router";
import { ArrowUpRight, Database, Loader2, Pencil, Trash2 } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { PageFrame } from "@/components/layout/AppShell";
import { DatabaseKindIcon } from "@/components/icons/ProviderIcon";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { apiGet, apiPost } from "@/lib/api";
import { cn } from "@/lib/utils";

function Card({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("rounded-xl border", className)}>{children}</div>;
}

function CardHeader({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("flex flex-col gap-1.5 px-6 pt-6", className)}>{children}</div>;
}

function CardTitle({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("text-base leading-none font-semibold", className)}>{children}</div>;
}

function CardDescription({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("text-sm text-muted-foreground", className)}>{children}</div>;
}

function CardContent({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("px-6 pt-4 pb-6", className)}>{children}</div>;
}

type Fields = Record<string, unknown>;

interface ServiceDbDetail {
  kind: string;
  id: string;
  name: string;
  appName?: string;
  status: string;
  serverId?: string | null;
  server?: string | { name?: string } | null;
  description?: string;
  env?: string;
  fields?: Fields;
}

const INTERNAL_PORT: Record<string, number> = {
  postgres: 5432,
  mysql: 3306,
  mariadb: 3306,
  mongo: 27017,
  redis: 6379,
  libsql: 8080,
};

const MASKED = "••••";

const dotClass: Record<string, string> = {
  done: "bg-emerald-500",
  running: "bg-amber-500 animate-pulse",
  error: "bg-red-500",
  failed: "bg-red-500",
  cancelled: "bg-yellow-500",
  idle: "bg-muted-foreground/40",
};

function StatusDot({ status }: { status: string }) {
  return (
    <span
      className={cn("absolute -top-1 -right-1 size-2.5 rounded-full ring-2 ring-background", dotClass[status] ?? "bg-muted-foreground/40")}
      title={status}
      aria-hidden
    />
  );
}

function fieldStr(fields: Fields, key: string): string {
  const v = fields[key];
  if (typeof v === "string") return v;
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  return "";
}

function fieldNum(fields: Fields, key: string): number | undefined {
  const v = fields[key];
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() !== "") {
    const parsed = Number(v);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
}

// Presence only: the value itself is never read into the UI.
function hasSecret(value: unknown): boolean {
  return typeof value === "string" && value.length > 0;
}

function maskUrlPassword(url: string): string {
  return url.replace(/^([a-z][a-z0-9+.-]*:\/\/[^:/@\s]*):([^@\s]*)(@)/i, `$1${MASKED}$3`);
}

function connectionUrl(
  kindSlug: string,
  host: string,
  port: number | undefined,
  user: string,
  dbName: string,
  replicaSets: boolean,
  internal: boolean
): string | null {
  if (!host || !port) return null;
  const scheme =
    kindSlug === "postgres"
      ? "postgresql"
      : kindSlug === "mongo"
        ? "mongodb"
        : kindSlug === "libsql"
          ? "http"
          : kindSlug;
  const displayUser = kindSlug === "redis" ? "default" : user;
  const userinfo = displayUser ? `${displayUser}:${MASKED}@` : `${MASKED}@`;
  const path =
    ["postgres", "mysql", "mariadb"].includes(kindSlug) && dbName ? `/${dbName}` : "";
  const query =
    kindSlug === "mongo"
      ? internal && replicaSets
        ? "?authSource=admin&replicaSet=rs0"
        : "?authSource=admin&directConnection=true"
      : "";
  return `${scheme}://${userinfo}${host}:${port}${path}${query}`;
}

function formatMemory(fields: Fields): string {
  const bytes = fieldNum(fields, "memoryLimit");
  if (bytes === undefined) return "Unlimited";
  const mb = bytes / (1024 * 1024);
  return `${Number.isInteger(mb) ? mb : Number(mb.toFixed(2))} MB`;
}

function formatCpu(fields: Fields): string {
  const nano = fieldNum(fields, "cpuLimit");
  if (nano === undefined) return "Unlimited";
  const cores = nano / 1e9;
  return `${Number.isInteger(cores) ? cores : Number(cores.toFixed(3))} cores`;
}

const DEFAULT_IMAGE: Record<string, string> = {
  postgres: "postgres:18",
  mysql: "mysql:8",
  mariadb: "mariadb:11",
  mongo: "mongo:8",
  redis: "redis:8",
  libsql: "ghcr.io/tursodatabase/libsql-server:v0.24.32",
};

function mbInput(fields: Fields, key: string): string {
  const bytes = fieldNum(fields, key);
  if (bytes === undefined) return "";
  const mb = bytes / (1024 * 1024);
  return Number.isInteger(mb) ? String(mb) : String(Number(mb.toFixed(2)));
}

function coresInput(fields: Fields, key: string): string {
  const nano = fieldNum(fields, key);
  if (nano === undefined) return "";
  const cores = nano / 1e9;
  return Number.isInteger(cores) ? String(cores) : String(Number(cores.toFixed(3)));
}

function argsText(fields: Fields): string {
  const args = fields.args;
  if (Array.isArray(args)) return args.map(String).join("\n");
  return fieldStr(fields, "args");
}

function stringList(fields: Fields, key: string): string[] {
  const value = fields[key];
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) =>
    typeof item === "string" || typeof item === "number" ? [String(item)] : []
  );
}

interface OverlayNetwork {
  id: string;
  name: string;
}

function overlayNetworks(data: unknown): OverlayNetwork[] {
  if (!data || typeof data !== "object" || Array.isArray(data)) return [];
  const rows = (data as Record<string, unknown>).items;
  if (!Array.isArray(rows)) return [];
  return rows.flatMap((row) => {
    if (!row || typeof row !== "object" || Array.isArray(row)) return [];
    const record = row as Record<string, unknown>;
    if (record.overlay !== true && record.driver !== "overlay") return [];
    const id =
      typeof record.id === "string"
        ? record.id
        : typeof record.networkId === "string"
          ? record.networkId
          : "";
    const name = typeof record.name === "string" ? record.name : "";
    return id && name ? [{ id, name }] : [];
  });
}

const TEXTAREA_CLS =
  "min-h-40 w-full rounded-md border border-input bg-transparent px-3 py-2 font-mono text-sm shadow-xs outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50 dark:bg-input/30";
const SELECT_CLS =
  "h-10 w-full rounded-md border border-input bg-transparent px-3 text-sm dark:bg-input/30";

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4 border-b py-3 text-sm last:border-b-0">
      <dt className="shrink-0 text-muted-foreground">{label}</dt>
      <dd className="min-w-0 text-right font-medium break-all">{children}</dd>
    </div>
  );
}

function CodeFact({
  label,
  children,
  note,
}: {
  label: string;
  children: ReactNode;
  note?: string;
}) {
  return (
    <div className="border-b py-3 last:border-b-0">
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className="mt-1.5 flex flex-wrap items-center gap-2">
        <code className="min-w-0 flex-1 rounded-md bg-muted px-3 py-2 font-mono text-sm break-all">
          {children}
        </code>
        {note && <span className="text-xs text-muted-foreground">{note}</span>}
      </dd>
    </div>
  );
}

function LinkOutCard({
  title,
  description,
  href,
}: {
  title: string;
  description: string;
  href: string;
}) {
  return (
    <div className="flex flex-col gap-4 pt-2.5">
      <Card>
        <CardHeader>
          <CardTitle>{title}</CardTitle>
          <CardDescription>{description}</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col items-start gap-3">
          <Button asChild variant="outline">
            <a href={href}>
              Open in classic UI
              <ArrowUpRight className="size-4" />
            </a>
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}

export function ServiceDbPage() {
  const { kind, id } = useParams({ from: "/services/database/$kind/$id" });
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { data, isPending } = useQuery({
    queryKey: ["service-db", kind, id],
    queryFn: () => apiGet(`/api/services/${kind}/${id}`) as Promise<ServiceDbDetail>,
  });
  const serverIdForNetworks = data?.serverId ?? "";
  const { data: networksData, isPending: networksPending } = useQuery({
    queryKey: ["server-networks-for-db", serverIdForNetworks],
    queryFn: () => apiGet(`/api/servers/${serverIdForNetworks}/networks`),
    enabled: !!serverIdForNetworks,
  });
  const [tab, setTab] = useState("general");
  const [envText, setEnvText] = useState("");
  const [envBusy, setEnvBusy] = useState(false);
  const [newPassword, setNewPassword] = useState("");
  const [rootPassword, setRootPassword] = useState(false);
  const [pwBusy, setPwBusy] = useState(false);
  const [resImage, setResImage] = useState("");
  const [resMemory, setResMemory] = useState("");
  const [resMemoryKept, setResMemoryKept] = useState("");
  const [resCpu, setResCpu] = useState("");
  const [resCpuKept, setResCpuKept] = useState("");
  const [resCommand, setResCommand] = useState("");
  const [resArgs, setResArgs] = useState("");
  const [resBusy, setResBusy] = useState(false);
  const [mountKind, setMountKind] = useState("volume");
  const [mountSource, setMountSource] = useState("");
  const [mountTarget, setMountTarget] = useState("");
  const [mountContent, setMountContent] = useState("");
  const [mountBusy, setMountBusy] = useState(false);
  const [selectedNetworks, setSelectedNetworks] = useState<string[]>([]);
  const [detachShared, setDetachShared] = useState(false);
  const [netBusy, setNetBusy] = useState(false);
  const [actionBusy, setActionBusy] = useState("");
  const [deleteVolumes, setDeleteVolumes] = useState(false);

  useEffect(() => {
    if (!data) return;
    const f = data.fields ?? {};
    setEnvText(fieldStr(f, "env") || data.env || "");
    setResImage(fieldStr(f, "dockerImage") || DEFAULT_IMAGE[kind] || "");
    setResMemory(mbInput(f, "memoryLimit"));
    setResMemoryKept(mbInput(f, "memoryReservation"));
    setResCpu(coresInput(f, "cpuLimit"));
    setResCpuKept(coresInput(f, "cpuReservation"));
    setResCommand(fieldStr(f, "command"));
    setResArgs(argsText(f));
    setSelectedNetworks(stringList(f, "networkIds"));
    setDetachShared(f.detachDokployNetwork === true);
  }, [data, kind]);

  if (isPending || !data) {
    return (
      <PageFrame>
        <div className="flex min-h-[50vh] items-center justify-center gap-2 text-sm text-muted-foreground">
          <span>{isPending ? "Loading..." : "Could not load this database."}</span>
          {isPending && <Loader2 className="size-4 animate-spin" />}
        </div>
      </PageFrame>
    );
  }

  const fields = data.fields ?? {};
  const base = `/databases/${kind}/${id}`;
  const appName = fieldStr(fields, "appName") || data.appName || "";
  const user = fieldStr(fields, "databaseUser");
  const dbName = fieldStr(fields, "databaseName");
  const internalPort = INTERNAL_PORT[kind] ?? fieldNum(fields, "port");
  const replicaSets = fields.replicaSets === true;
  const internalUrl = connectionUrl(kind, appName, internalPort, user, dbName, replicaSets, true);
  const externalPort = fieldNum(fields, "externalPort");
  const externalUrlRaw = fieldStr(fields, "externalUrl");
  const externalUrl = externalUrlRaw
    ? maskUrlPassword(externalUrlRaw)
    : externalPort !== undefined
      ? connectionUrl(
          kind,
          fieldStr(fields, "serverIp") || fieldStr(fields, "serverHost") || "SERVER_IP",
          externalPort,
          user,
          dbName,
          replicaSets,
          false
        )
      : null;
  const displayUser = kind === "redis" ? "default" : user;
  const server = data.server;
  const serverName = (typeof server === "string" ? server : server?.name) || "This server";

  const saveEnv = async (e: React.FormEvent) => {
    e.preventDefault();
    setEnvBusy(true);
    try {
      await apiPost(`${base}/env`, new URLSearchParams({ env: envText }));
    } catch {
      // Refreshed below either way.
    } finally {
      setEnvBusy(false);
      void queryClient.invalidateQueries({ queryKey: ["service-db", kind, id] });
    }
  };

  const changePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setPwBusy(true);
    const body = new URLSearchParams({ password: newPassword });
    if (rootPassword) body.set("root", "yes");
    try {
      await apiPost(`${base}/password`, body);
    } catch {
      // Refreshed below either way.
    } finally {
      setPwBusy(false);
      setNewPassword("");
      setRootPassword(false);
      void queryClient.invalidateQueries({ queryKey: ["service-db", kind, id] });
    }
  };

  const networks = overlayNetworks(networksData);

  async function postAndToast(path: string, body: URLSearchParams, success: string): Promise<boolean> {
    try {
      const res = await apiPost(path, body);
      if (!res.ok || res.url.includes("/login")) throw new Error(`Request failed (${res.status})`);
      toast(success);
      return true;
    } catch {
      toast.error("Something went wrong. Please try again.");
      return false;
    } finally {
      void queryClient.invalidateQueries({ queryKey: ["service-db", kind, id] });
    }
  }

  const saveResources = async (e: React.FormEvent) => {
    e.preventDefault();
    if (
      !window.confirm(
        "Save and restart this database? A newer version may change its files so that the old version cannot read them anymore. Make a backup first when you change the image."
      )
    ) {
      return;
    }
    setResBusy(true);
    await postAndToast(
      `${base}/resources`,
      new URLSearchParams({
        image: resImage,
        memory: resMemory,
        memory_kept: resMemoryKept,
        cpu: resCpu,
        cpu_kept: resCpuKept,
        command: resCommand,
        args: resArgs,
      }),
      "Resources saved"
    );
    setResBusy(false);
  };

  const addMount = async (e: React.FormEvent) => {
    e.preventDefault();
    setMountBusy(true);
    const done = await postAndToast(
      `${base}/mounts`,
      new URLSearchParams({
        kind: mountKind,
        source: mountSource,
        target: mountTarget,
        content: mountKind === "file" ? mountContent : "",
      }),
      "Storage added"
    );
    setMountBusy(false);
    if (done) {
      setMountSource("");
      setMountTarget("");
      setMountContent("");
    }
  };

  const saveNetworks = async (e: React.FormEvent) => {
    e.preventDefault();
    const body = new URLSearchParams();
    for (const networkId of selectedNetworks) body.append("network", networkId);
    if (detachShared) body.append("detach", "yes");
    setNetBusy(true);
    await postAndToast(`${base}/networks`, body, "Networks saved");
    setNetBusy(false);
  };

  const runDangerAction = async (name: string, path: string, success: string, confirmMsg?: string) => {
    if (confirmMsg && !window.confirm(confirmMsg)) return;
    setActionBusy(name);
    await postAndToast(path, new URLSearchParams(), success);
    setActionBusy("");
  };

  const deleteDb = async () => {
    if (!window.confirm(`Delete the database ${data.name}?`)) return;
    const body = new URLSearchParams();
    if (deleteVolumes) body.set("volumes", "yes");
    setActionBusy("delete");
    const done = await postAndToast(`${base}/delete`, body, "Database deleted");
    setActionBusy("");
    if (done) void navigate({ to: "/projects" });
  };

  return (
    <PageFrame>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex min-w-0 items-start gap-3">
          <div
            role="img"
            aria-label={`${kind} database`}
            className="relative flex size-11 shrink-0 items-center justify-center rounded-xl border bg-muted/40"
          >
            <DatabaseKindIcon kind={kind} className="size-6" />
            <StatusDot status={data.status} />
          </div>
          <div className="min-w-0">
            <h1 className="truncate text-xl font-semibold" title={data.name}>
              {data.name}
            </h1>
            {appName && <p className="truncate text-sm text-muted-foreground">{appName}</p>}
            {data.description && (
              <p className="mt-0.5 text-sm text-muted-foreground">{data.description}</p>
            )}
          </div>
        </div>
        <div className="flex flex-col items-end gap-2">
          {data.serverId ? (
            <a
              href={`/servers/${data.serverId}`}
              className="inline-flex max-w-full items-center overflow-hidden rounded-full border px-2.5 py-0.5 text-xs font-medium whitespace-nowrap hover:bg-muted"
              title={serverName}
            >
              <span className="truncate">{serverName}</span>
            </a>
          ) : (
            <span
              className="inline-flex max-w-full items-center overflow-hidden rounded-full border px-2.5 py-0.5 text-xs font-medium whitespace-nowrap"
              title={serverName}
            >
              <span className="truncate">{serverName}</span>
            </span>
          )}
          <div className="flex items-center gap-1">
            <Button asChild variant="ghost" size="icon-sm" aria-label="Edit in classic UI">
              <a href={`${base}#advanced`} title="Edit in classic UI">
                <Pencil className="size-4" />
              </a>
            </Button>
            <Button
              asChild
              variant="ghost"
              size="icon-sm"
              className="text-destructive hover:text-destructive"
              aria-label="Delete in classic UI"
            >
              <a href={`${base}#advanced`} title="Delete in classic UI">
                <Trash2 className="size-4" />
              </a>
            </Button>
          </div>
        </div>
      </div>

      <Tabs value={tab} onValueChange={setTab} className="w-full">
        <div className="w-full overflow-x-auto pb-1">
          <TabsList>
            <TabsTrigger value="general">General</TabsTrigger>
            <TabsTrigger value="environment">Environment</TabsTrigger>
            <TabsTrigger value="logs">Logs</TabsTrigger>
            <TabsTrigger value="monitoring">Monitoring</TabsTrigger>
            <TabsTrigger value="advanced">Advanced</TabsTrigger>
          </TabsList>
        </div>

        <TabsContent value="general">
          <div className="flex flex-col gap-4 pt-2.5">
            <Card>
              <CardHeader>
                <CardTitle>Connection</CardTitle>
                <CardDescription>From other services on the same server:</CardDescription>
              </CardHeader>
              <CardContent>
                <dl>
                  {appName && <Fact label="Host">{appName}</Fact>}
                  {internalPort !== undefined && <Fact label="Port">{internalPort}</Fact>}
                  {displayUser && <Fact label="User">{displayUser}</Fact>}
                  {["postgres", "mysql", "mariadb"].includes(kind) && dbName && (
                    <Fact label="Database">{dbName}</Fact>
                  )}
                  {internalUrl && <CodeFact label="URL">{internalUrl}</CodeFact>}
                  {externalUrl && <CodeFact label="External URL">{externalUrl}</CodeFact>}
                  {hasSecret(fields.rootPassword) && (
                    <CodeFact label="Root password" note="Saved">
                      {MASKED}
                    </CodeFact>
                  )}
                </dl>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>Change password</CardTitle>
                <CardDescription>
                  The database restarts, and services that use the old password lose their
                  connection until you change it there too.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <form onSubmit={changePassword} className="flex max-w-md flex-col gap-3">
                  <label className="flex flex-col gap-1.5 text-sm font-medium">
                    New password (empty for a generated one)
                    <Input
                      name="password"
                      type="password"
                      autoComplete="new-password"
                      value={newPassword}
                      onChange={(e) => setNewPassword(e.target.value)}
                    />
                  </label>
                  {(kind === "mysql" || kind === "mariadb") && (
                    <label className="flex items-center gap-2 text-sm font-normal">
                      <input
                        type="checkbox"
                        name="root"
                        value="yes"
                        checked={rootPassword}
                        onChange={(e) => setRootPassword(e.target.checked)}
                      />
                      Change the root password instead
                    </label>
                  )}
                  <div>
                    <Button type="submit" disabled={pwBusy}>
                      Change password
                    </Button>
                  </div>
                </form>
              </CardContent>
            </Card>
          </div>
        </TabsContent>

        <TabsContent value="environment">
          <div className="flex flex-col gap-4 pt-2.5">
            <Card>
              <CardHeader>
                <CardTitle>Environment variables</CardTitle>
                <CardDescription>One NAME=value per line.</CardDescription>
              </CardHeader>
              <CardContent>
                <form onSubmit={saveEnv} className="flex flex-col items-start gap-3">
                  <textarea
                    value={envText}
                    onChange={(e) => setEnvText(e.target.value)}
                    rows={14}
                    spellCheck={false}
                    aria-label="Environment variables"
                    className="min-h-40 w-full rounded-md border border-input bg-transparent px-3 py-2 font-mono text-sm shadow-xs outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50 dark:bg-input/30"
                    placeholder={"NAME=value"}
                  />
                  <Button type="submit" disabled={envBusy}>
                    Save and redeploy
                  </Button>
                </form>
              </CardContent>
            </Card>
          </div>
        </TabsContent>

        <TabsContent value="logs">
          <LinkOutCard
            title="Logs"
            description="Docker logs for this database."
            href={`/logs/service/${kind}/${id}`}
          />
        </TabsContent>

        <TabsContent value="monitoring">
          <LinkOutCard
            title="Monitoring"
            description="Container monitoring for this database."
            href={`/monitoring/service/${kind}/${id}`}
          />
        </TabsContent>

        <TabsContent value="advanced">
          <div className="flex flex-col gap-4 pt-2.5">
            <Card>
              <CardHeader>
                <CardTitle>Resources</CardTitle>
                <CardDescription>
                  Memory limit now: {formatMemory(fields)}. CPU limit now: {formatCpu(fields)}.
                  Saving restarts this database.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <form onSubmit={saveResources} className="flex max-w-xl flex-col gap-3">
                  <label className="flex flex-col gap-1.5 text-sm font-medium">
                    Image
                    <Input
                      name="image"
                      required
                      autoCapitalize="off"
                      value={resImage}
                      onChange={(e) => setResImage(e.target.value)}
                    />
                  </label>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <label className="flex flex-col gap-1.5 text-sm font-medium">
                      Memory limit in MB (empty for none)
                      <Input
                        name="memory"
                        type="number"
                        min="6"
                        value={resMemory}
                        onChange={(e) => setResMemory(e.target.value)}
                      />
                    </label>
                    <label className="flex flex-col gap-1.5 text-sm font-medium">
                      CPU limit in cores (empty for none)
                      <Input
                        name="cpu"
                        type="number"
                        min="0.01"
                        step="0.01"
                        value={resCpu}
                        onChange={(e) => setResCpu(e.target.value)}
                      />
                    </label>
                    <label className="flex flex-col gap-1.5 text-sm font-medium">
                      Memory kept free for this service in MB
                      <Input
                        name="memory_kept"
                        type="number"
                        min="6"
                        value={resMemoryKept}
                        onChange={(e) => setResMemoryKept(e.target.value)}
                      />
                    </label>
                    <label className="flex flex-col gap-1.5 text-sm font-medium">
                      Cores kept free for this service
                      <Input
                        name="cpu_kept"
                        type="number"
                        min="0.01"
                        step="0.01"
                        value={resCpuKept}
                        onChange={(e) => setResCpuKept(e.target.value)}
                      />
                    </label>
                  </div>
                  <label className="flex flex-col gap-1.5 text-sm font-medium">
                    Start command (empty for the image&apos;s own)
                    <Input
                      name="command"
                      autoCapitalize="off"
                      value={resCommand}
                      onChange={(e) => setResCommand(e.target.value)}
                    />
                  </label>
                  <label className="flex flex-col gap-1.5 text-sm font-medium">
                    Arguments, one per line
                    <textarea
                      name="args"
                      spellCheck={false}
                      autoCapitalize="off"
                      rows={4}
                      value={resArgs}
                      onChange={(e) => setResArgs(e.target.value)}
                      className={TEXTAREA_CLS}
                    />
                  </label>
                  <div>
                    <Button type="submit" disabled={resBusy}>
                      Save and redeploy
                    </Button>
                  </div>
                </form>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>Storage</CardTitle>
                <CardDescription>
                  Volumes, folders and files mounted into this database. Changes take effect with
                  the next deployment.
                </CardDescription>
              </CardHeader>
              <CardContent className="flex flex-col gap-4">
                <form onSubmit={addMount} className="flex max-w-xl flex-col gap-3">
                  <label className="flex flex-col gap-1.5 text-sm font-medium">
                    Type
                    <select
                      name="kind"
                      value={mountKind}
                      onChange={(e) => setMountKind(e.target.value)}
                      className={SELECT_CLS}
                    >
                      <option value="volume">Docker volume</option>
                      <option value="bind">Folder on the server</option>
                      <option value="file">File with the content below</option>
                    </select>
                  </label>
                  <label className="flex flex-col gap-1.5 text-sm font-medium">
                    Volume name, server folder or file name
                    <Input
                      name="source"
                      required
                      autoCapitalize="off"
                      value={mountSource}
                      onChange={(e) => setMountSource(e.target.value)}
                    />
                  </label>
                  <label className="flex flex-col gap-1.5 text-sm font-medium">
                    Path in the container
                    <Input
                      name="target"
                      required
                      autoCapitalize="off"
                      placeholder="/data"
                      value={mountTarget}
                      onChange={(e) => setMountTarget(e.target.value)}
                    />
                  </label>
                  {mountKind === "file" && (
                    <label className="flex flex-col gap-1.5 text-sm font-medium">
                      File content
                      <textarea
                        name="content"
                        spellCheck={false}
                        autoCapitalize="off"
                        rows={6}
                        value={mountContent}
                        onChange={(e) => setMountContent(e.target.value)}
                        className={TEXTAREA_CLS}
                      />
                    </label>
                  )}
                  <div>
                    <Button type="submit" disabled={mountBusy}>
                      Add storage
                    </Button>
                  </div>
                </form>
                <div className="flex flex-col items-start gap-2 border-t pt-3">
                  <p className="text-sm text-muted-foreground">
                    Existing mounts can be changed or detached in the classic UI.
                  </p>
                  <Button asChild variant="outline" size="sm" className="w-fit">
                    <a href={`${base}#advanced`}>
                      Open in classic UI
                      <ArrowUpRight className="size-4" />
                    </a>
                  </Button>
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>Networks</CardTitle>
                <CardDescription>
                  Docker networks this database is attached to. Networks take effect with the next
                  deployment.
                </CardDescription>
              </CardHeader>
              <CardContent className="flex flex-col items-start gap-3">
                {!serverIdForNetworks || (!networksPending && networks.length === 0) ? (
                  <>
                    <p className="text-sm text-muted-foreground">
                      No overlay networks are available here.
                    </p>
                    <Button asChild variant="outline" size="sm" className="w-fit">
                      <a href={`${base}#advanced`}>
                        Open in classic UI
                        <ArrowUpRight className="size-4" />
                      </a>
                    </Button>
                  </>
                ) : networksPending ? (
                  <p className="flex items-center gap-2 text-sm text-muted-foreground">
                    Loading networks...
                    <Loader2 className="size-4 animate-spin" />
                  </p>
                ) : (
                  <form onSubmit={saveNetworks} className="flex w-full max-w-xl flex-col gap-3">
                    {networks.map((network) => (
                      <label key={network.id} className="flex items-center gap-2 text-sm">
                        <input
                          type="checkbox"
                          name="network"
                          value={network.id}
                          checked={selectedNetworks.includes(network.id)}
                          onChange={(e) =>
                            setSelectedNetworks((current) =>
                              e.target.checked
                                ? [...current, network.id]
                                : current.filter((id) => id !== network.id)
                            )
                          }
                        />
                        {network.name}
                      </label>
                    ))}
                    <label className="flex items-center gap-2 text-sm">
                      <input
                        type="checkbox"
                        name="detach"
                        checked={detachShared}
                        onChange={(e) => setDetachShared(e.target.checked)}
                      />
                      Leave the shared network. Domains and other services then no longer reach
                      it.
                    </label>
                    <div>
                      <Button type="submit" disabled={netBusy}>
                        Save networks
                      </Button>
                    </div>
                  </form>
                )}
              </CardContent>
            </Card>

            <LinkOutCard
              title="Name and place"
              description="Rename this database or move it to another project."
              href={base}
            />

            <Card className="border-destructive/30">
              <CardHeader>
                <CardTitle className="text-destructive">Danger zone</CardTitle>
              </CardHeader>
              <CardContent className="flex flex-col gap-5">
                <div>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      type="button"
                      size="sm"
                      disabled={actionBusy !== ""}
                      onClick={() =>
                        void runDangerAction(
                          "deploy",
                          `${base}/deploy`,
                          data.status === "done" ? "Redeploy started" : "Database started",
                          data.status === "done"
                            ? "Redeploy? The database is offline for a few seconds."
                            : undefined
                        )
                      }
                    >
                      {actionBusy === "deploy" && <Loader2 className="size-4 animate-spin" />}
                      {data.status === "done" ? "Redeploy" : "Start"}
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={actionBusy !== ""}
                      onClick={() =>
                        void runDangerAction(
                          "restart",
                          `${base}/restart`,
                          "Restart started",
                          "Restart this database? Applications lose their connections for a moment."
                        )
                      }
                    >
                      {actionBusy === "restart" && <Loader2 className="size-4 animate-spin" />}
                      Restart
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={actionBusy !== ""}
                      onClick={() =>
                        void runDangerAction(
                          "stop",
                          `${base}/stop`,
                          "Database stopped",
                          "Stop this database? Its data is kept."
                        )
                      }
                    >
                      {actionBusy === "stop" && <Loader2 className="size-4 animate-spin" />}
                      Stop
                    </Button>
                  </div>
                </div>
                <div>
                  <h3 className="text-sm font-medium">Start again empty</h3>
                  <p className="mt-1 text-sm text-muted-foreground">
                    Deletes all data of this database for good and creates it again with the same
                    settings.
                  </p>
                  <Button
                    type="button"
                    variant="destructive"
                    size="sm"
                    className="mt-3"
                    disabled={actionBusy !== ""}
                    onClick={() =>
                      void runDangerAction(
                        "rebuild",
                        `${base}/rebuild`,
                        "Rebuilding started",
                        `Delete all data of ${data.name}? This cannot be undone.`
                      )
                    }
                  >
                    {actionBusy === "rebuild" && <Loader2 className="size-4 animate-spin" />}
                    Delete the data
                  </Button>
                </div>
                <div>
                  <h3 className="text-sm font-medium">Delete</h3>
                  <p className="mt-1 text-sm text-muted-foreground">
                    Deletes this database. Its data volumes are kept unless you choose otherwise.
                  </p>
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      void deleteDb();
                    }}
                    className="mt-3 flex flex-col items-start gap-3"
                  >
                    <label className="flex items-center gap-2 text-sm">
                      <input
                        type="checkbox"
                        name="volumes"
                        value="yes"
                        checked={deleteVolumes}
                        onChange={(e) => setDeleteVolumes(e.target.checked)}
                      />
                      Also delete its data for good
                    </label>
                    <Button type="submit" variant="destructive" size="sm" disabled={actionBusy !== ""}>
                      {actionBusy === "delete" ? (
                        <Loader2 className="size-4 animate-spin" />
                      ) : (
                        <Trash2 className="size-4" />
                      )}
                      Delete database
                    </Button>
                  </form>
                </div>
              </CardContent>
            </Card>
          </div>
        </TabsContent>
      </Tabs>
    </PageFrame>
  );
}
