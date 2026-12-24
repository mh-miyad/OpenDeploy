import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useParams } from "@tanstack/react-router";
import { ArrowUpRight, Database, Loader2, Pencil, Trash2 } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { PageFrame } from "@/components/layout/AppShell";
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
              Open in the classic UI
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
  const queryClient = useQueryClient();
  const { data, isPending } = useQuery({
    queryKey: ["service-db", kind, id],
    queryFn: () => apiGet(`/api/services/${kind}/${id}`) as Promise<ServiceDbDetail>,
  });
  const [tab, setTab] = useState("general");
  const [envText, setEnvText] = useState("");
  const [envBusy, setEnvBusy] = useState(false);
  const [newPassword, setNewPassword] = useState("");
  const [rootPassword, setRootPassword] = useState(false);
  const [pwBusy, setPwBusy] = useState(false);

  useEffect(() => {
    if (!data) return;
    setEnvText(fieldStr(data.fields ?? {}, "env") || data.env || "");
  }, [data]);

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

  return (
    <PageFrame>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex min-w-0 items-start gap-3">
          <div
            role="img"
            aria-label={`${kind} database`}
            className="relative flex size-11 shrink-0 items-center justify-center rounded-xl border bg-muted/40"
          >
            <Database className="size-5 text-muted-foreground" />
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
            description="Docker logs for this database are shown in the classic UI."
            href={`${base}/logs`}
          />
        </TabsContent>

        <TabsContent value="monitoring">
          <LinkOutCard
            title="Monitoring"
            description="Container monitoring for this database is shown in the classic UI."
            href={`${base}/monitoring`}
          />
        </TabsContent>

        <TabsContent value="advanced">
          <div className="flex flex-col gap-4 pt-2.5">
            <Card>
              <CardHeader>
                <CardTitle>Resources</CardTitle>
              </CardHeader>
              <CardContent className="flex flex-col gap-3">
                <dl>
                  <Fact label="Memory limit">{formatMemory(fields)}</Fact>
                  <Fact label="CPU limit">{formatCpu(fields)}</Fact>
                </dl>
                <Button asChild variant="outline" size="sm" className="w-fit">
                  <a href={`${base}#advanced`}>Edit resources</a>
                </Button>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>Storage</CardTitle>
                <CardDescription>Volumes, folders and files mounted into this database.</CardDescription>
              </CardHeader>
              <CardContent>
                <Button asChild variant="outline" size="sm" className="w-fit">
                  <a href={`${base}#advanced`}>Manage mounts</a>
                </Button>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>Networks</CardTitle>
                <CardDescription>Docker networks this database is attached to.</CardDescription>
              </CardHeader>
              <CardContent>
                <Button asChild variant="outline" size="sm" className="w-fit">
                  <a href={`${base}#advanced`}>Manage networks</a>
                </Button>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>Name and place</CardTitle>
                <CardDescription>Rename this database or move it to another project.</CardDescription>
              </CardHeader>
              <CardContent>
                <Button asChild variant="outline" size="sm" className="w-fit">
                  <a href={base}>Name and place in the classic UI</a>
                </Button>
              </CardContent>
            </Card>

            <Card className="border-destructive/30">
              <CardHeader>
                <CardTitle className="text-destructive">Danger zone</CardTitle>
              </CardHeader>
              <CardContent className="flex flex-col gap-5">
                <div>
                  <h3 className="text-sm font-medium">Start again empty</h3>
                  <p className="mt-1 text-sm text-muted-foreground">
                    Deletes all data of this database for good and creates it again with the same
                    settings.
                  </p>
                  <Button asChild variant="destructive" size="sm" className="mt-3">
                    <a href={`${base}#advanced`}>Delete the data</a>
                  </Button>
                </div>
                <div>
                  <h3 className="text-sm font-medium">Delete</h3>
                  <p className="mt-1 text-sm text-muted-foreground">
                    Delete this database in the classic UI.
                  </p>
                  <Button asChild variant="destructive" size="sm" className="mt-3">
                    <a href={`${base}#advanced`}>
                      <Trash2 className="size-4" />
                      Delete database
                    </a>
                  </Button>
                </div>
              </CardContent>
            </Card>
          </div>
        </TabsContent>
      </Tabs>
    </PageFrame>
  );
}
