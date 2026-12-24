import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useParams } from "@tanstack/react-router";
import { ArrowRightLeft, ArrowUpRight, Layers, Loader2, Pencil, Terminal, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { PageFrame } from "@/components/layout/AppShell";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { apiGet, apiPost } from "@/lib/api";
import { cn } from "@/lib/utils";

function Card({ children, className }: { children: React.ReactNode; className?: string }) {
  return <div className={cn("rounded-xl border", className)}>{children}</div>;
}

function CardHeader({ children, className }: { children: React.ReactNode; className?: string }) {
  return <div className={cn("flex flex-col gap-1.5 px-6 pt-6", className)}>{children}</div>;
}

function CardTitle({ children, className }: { children: React.ReactNode; className?: string }) {
  return <div className={cn("text-base leading-none font-semibold", className)}>{children}</div>;
}

function CardDescription({ children, className }: { children: React.ReactNode; className?: string }) {
  return <div className={cn("text-sm text-muted-foreground", className)}>{children}</div>;
}

function CardContent({ children, className }: { children: React.ReactNode; className?: string }) {
  return <div className={cn("px-6 pt-4 pb-6", className)}>{children}</div>;
}

type Fields = Record<string, unknown>;

interface ComposeService {
  kind: string;
  id: string;
  name: string;
  appName: string;
  status: string;
  serverId: string | null;
  server: string | { name?: string } | null;
  project: string | { id?: string; name?: string } | null;
  environment: string | { id?: string; name?: string } | null;
  sourceType: string;
  fields: Fields;
}

const dotClass: Record<string, string> = {
  done: "bg-emerald-500",
  running: "bg-amber-500 animate-pulse",
  error: "bg-red-500",
  failed: "bg-red-500",
  cancelled: "bg-yellow-500",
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
  if (v == null) return "";
  if (typeof v === "string") return v;
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  return "";
}

function fieldBool(fields: Fields, key: string): boolean {
  const v = fields[key];
  return v === true || v === "true" || v === "yes";
}

function nameOf(value: ComposeService["project"]): string {
  if (!value) return "";
  if (typeof value === "string") return value;
  return value.name ?? "";
}

interface JoinedNetwork {
  serviceName: string;
  networkIds: string[];
  detachDokployNetwork: boolean;
}

function joinedNetworks(fields: Fields): JoinedNetwork[] {
  let raw: unknown = fields.serviceNetworks;
  if (typeof raw === "string") {
    try {
      raw = JSON.parse(raw);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(raw)) return [];
  return raw.map((j) => {
    const row = (j ?? {}) as Record<string, unknown>;
    const ids = Array.isArray(row.networkIds) ? row.networkIds.map(String) : [];
    return {
      serviceName: typeof row.serviceName === "string" ? row.serviceName : "",
      networkIds: ids,
      detachDokployNetwork: row.detachDokployNetwork === true,
    };
  });
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-1.5 text-sm">
      <span className="shrink-0 text-muted-foreground">{label}</span>
      <span className="truncate text-right font-medium" title={value || undefined}>
        {value || "—"}
      </span>
    </div>
  );
}

function SummaryRows({ rows }: { rows: [string, string][] }) {
  return (
    <div className="divide-y">
      {rows.map(([label, value]) => (
        <Row key={label} label={label} value={value} />
      ))}
    </div>
  );
}

function LinkOutCard({
  title,
  description,
  href,
  children,
}: {
  title: string;
  description: string;
  href: string;
  children?: React.ReactNode;
}) {
  return (
    <div className="flex flex-col gap-4 pt-2.5">
      <Card>
        <CardHeader>
          <CardTitle>{title}</CardTitle>
          <CardDescription>{description}</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col items-start gap-3">
          {children}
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

export function ServiceComposePage() {
  const { id } = useParams({ from: "/services/compose/$id" });
  const queryClient = useQueryClient();
  const { data, isPending } = useQuery({
    queryKey: ["service-compose", id],
    queryFn: () => apiGet(`/api/services/compose/${id}`) as Promise<ComposeService>,
  });
  const [tab, setTab] = useState("general");
  const [busy, setBusy] = useState<string | null>(null);
  const [provider, setProvider] = useState<string | null>(null);
  const [envText, setEnvText] = useState("");
  const [autodeploy, setAutodeploy] = useState(false);
  const [envBusy, setEnvBusy] = useState(false);

  useEffect(() => {
    if (!data) return;
    setEnvText(fieldStr(data.fields ?? {}, "env"));
    setAutodeploy(fieldBool(data.fields ?? {}, "autoDeploy"));
  }, [data]);

  if (isPending || !data) {
    return (
      <PageFrame>
        <div className="flex min-h-[50vh] items-center justify-center gap-2 text-sm text-muted-foreground">
          <span>{isPending ? "Loading..." : "Could not load this Compose service."}</span>
          {isPending && <Loader2 className="size-4 animate-spin" />}
        </div>
      </PageFrame>
    );
  }

  const fields = data.fields ?? {};
  const base = `/compose/${data.id || id}`;
  const sourceType = data.sourceType || fieldStr(fields, "sourceType");
  const isStack = fieldStr(fields, "composeType") === "stack";
  const composePath = fieldStr(fields, "composePath");
  const composeFile = fieldStr(fields, "composeFile");
  const serverName =
    typeof data.server === "string" ? data.server : (data.server?.name ?? "This server");
  const running = data.status === "done";
  const activeProvider = provider ?? (sourceType === "raw" ? "raw" : sourceType === "git" ? "git" : "github");
  const networks = joinedNetworks(fields);
  const isolationMode = fieldBool(fields, "isolatedDeployment")
    ? "Yes, with a network of its own"
    : fieldBool(fields, "randomize")
      ? "Yes, with a suffix on all names"
      : "No, use the shared network for domains";

  const post = async (path: string, body = new URLSearchParams()) => {
    setBusy(path);
    try {
      await apiPost(path, body);
    } catch {
      // The classic endpoints redirect; a failed call still refreshes the data below.
    } finally {
      setBusy(null);
      void queryClient.invalidateQueries({ queryKey: ["service-compose", id] });
    }
  };

  const setAuto = async (on: boolean) => {
    setAutodeploy(on);
    const body = new URLSearchParams();
    if (on) body.set("on", "yes");
    await post(`${base}/auto`, body);
  };

  const saveEnv = async (e: React.FormEvent) => {
    e.preventDefault();
    setEnvBusy(true);
    try {
      await apiPost(`${base}/env`, new URLSearchParams({ env: envText }));
    } catch {
      // Refreshed below either way.
    } finally {
      setEnvBusy(false);
      void queryClient.invalidateQueries({ queryKey: ["service-compose", id] });
    }
  };

  const providerButton = (value: string, label: string) => (
    <button
      key={value}
      type="button"
      role="tab"
      aria-selected={activeProvider === value}
      onClick={() => setProvider(value)}
      className={cn(
        "rounded-md px-3 py-1.5 text-sm font-medium whitespace-nowrap transition-colors",
        activeProvider === value ? "bg-background shadow-sm" : "text-muted-foreground hover:text-foreground"
      )}
    >
      {label}
    </button>
  );

  return (
    <PageFrame>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex min-w-0 items-start gap-3">
          <div className="relative flex size-11 shrink-0 items-center justify-center rounded-xl border bg-muted/40">
            <Layers className="size-5 text-muted-foreground" />
            <StatusDot status={data.status} />
          </div>
          <div className="min-w-0">
            <h1 className="truncate text-xl font-semibold" title={data.name}>
              {data.name}
            </h1>
            <p className="truncate text-sm text-muted-foreground">{data.appName}</p>
            <p className="mt-0.5 truncate text-xs text-muted-foreground">
              {isStack ? "Swarm stack" : "Docker Compose"}
              {nameOf(data.project) ? ` in ${nameOf(data.project)}` : ""}
              {nameOf(data.environment) ? ` / ${nameOf(data.environment)}` : ""}
            </p>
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
            <span className="inline-flex max-w-full items-center overflow-hidden rounded-full border px-2.5 py-0.5 text-xs font-medium whitespace-nowrap" title={serverName}>
              <span className="truncate">{serverName}</span>
            </span>
          )}
          <div className="flex items-center gap-1">
            <Button asChild variant="ghost" size="icon-sm" aria-label="Configure source">
              <a href={`${base}#source`} title="Configure source">
                <Pencil className="size-4" />
              </a>
            </Button>
            <Button asChild variant="ghost" size="icon-sm" aria-label="Transfer service">
              <a href={`${base}#advanced`} title="Transfer service">
                <ArrowRightLeft className="size-4" />
              </a>
            </Button>
            <Button asChild variant="ghost" size="icon-sm" className="text-destructive hover:text-destructive" aria-label="Delete service">
              <a href={`${base}#advanced`} title="Delete service">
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
            <TabsTrigger value="domains">Domains</TabsTrigger>
            <TabsTrigger value="deployments">Deployments</TabsTrigger>
            <TabsTrigger value="logs">Logs</TabsTrigger>
            <TabsTrigger value="patches">Patches</TabsTrigger>
            <TabsTrigger value="monitoring">Monitoring</TabsTrigger>
            <TabsTrigger value="advanced">Advanced</TabsTrigger>
          </TabsList>
        </div>

        <TabsContent value="general">
          <div className="flex flex-col gap-4 pt-2.5">
            <Card>
              <CardHeader>
                <CardTitle>Deploy Settings</CardTitle>
                <CardDescription>Create a compose file to deploy your compose</CardDescription>
              </CardHeader>
              <CardContent className="flex flex-col gap-4">
                <div className="flex flex-wrap items-center gap-2">
                  <Button disabled={busy !== null} onClick={() => void post(`${base}/deploy`)}>
                    Deploy
                  </Button>
                  {running ? (
                    <Button variant="outline" disabled={busy !== null} onClick={() => void post(`${base}/stop`)}>
                      Stop
                    </Button>
                  ) : (
                    <Button variant="outline" disabled={busy !== null} onClick={() => void post(`${base}/start`)}>
                      Start
                    </Button>
                  )}
                  <Button asChild variant="outline">
                    <a href={`/servers/${data.serverId ?? "local"}/terminal`}>
                      <Terminal className="size-4" />
                      Open Terminal
                    </a>
                  </Button>
                </div>
                <div className="flex items-center justify-between gap-4 border-t pt-4">
                  <div className="flex flex-col">
                    <span className="text-sm font-medium">Autodeploy</span>
                    <span className="text-sm text-muted-foreground">Deploy by itself</span>
                  </div>
                  <Switch aria-label="Autodeploy" checked={autodeploy} onCheckedChange={(on) => void setAuto(on)} />
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>Provider</CardTitle>
                <CardDescription>Select the source of your code</CardDescription>
              </CardHeader>
              <CardContent className="flex flex-col gap-4">
                <div className="inline-flex w-fit max-w-full gap-1 overflow-x-auto rounded-lg border bg-muted/40 p-1" role="tablist" aria-label="Source provider">
                  {providerButton("raw", "Written here")}
                  {providerButton("git", "Git repository")}
                  {providerButton("github", "GitHub")}
                </div>

                {activeProvider === "raw" && (
                  <div className="flex flex-col gap-3">
                    <SummaryRows
                      rows={[
                        ["Source", "Written here"],
                        ["Configuration", isStack ? "Swarm stack" : "Docker Compose"],
                        ["Compose file", "docker-compose.yml"],
                      ]}
                    />
                    {composeFile ? (
                      <pre className="max-h-64 overflow-auto rounded-lg border bg-muted/40 p-3 font-mono text-xs whitespace-pre">{composeFile}</pre>
                    ) : (
                      <p className="text-sm text-muted-foreground">No Compose file written yet.</p>
                    )}
                  </div>
                )}

                {activeProvider === "git" && (
                  <SummaryRows
                    rows={[
                      ["Source", "Git repository"],
                      ["Repository address", fieldStr(fields, "customGitUrl")],
                      ["Branch", fieldStr(fields, "customGitBranch")],
                      ["Compose file", composePath],
                      ["SSH key", fieldStr(fields, "customGitSSHKeyId")],
                      ["Submodules", fieldBool(fields, "enableSubmodules") ? "Yes" : "No"],
                    ]}
                  />
                )}

                {activeProvider === "github" && (
                  <div className="flex flex-col items-start gap-3">
                    <p className="text-sm text-muted-foreground">
                      This service can be connected to a GitHub repository in the classic UI.
                    </p>
                    <Button asChild variant="outline">
                      <a href={`${base}/repository`}>
                        GitHub source settings
                        <ArrowUpRight className="size-4" />
                      </a>
                    </Button>
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-2 border-t pt-4">
                  <Button asChild variant="outline" size="sm">
                    <a href={`${base}#source`}>Configure source</a>
                  </Button>
                  {composePath && (
                    <a href={`${base}/result`} className="text-sm text-muted-foreground hover:text-foreground hover:underline">
                      Show the file as it will be deployed
                    </a>
                  )}
                </div>
              </CardContent>
            </Card>
          </div>
        </TabsContent>

        <TabsContent value="environment">
          <div className="flex flex-col gap-4 pt-2.5">
            <Card>
              <CardHeader>
                <CardTitle>Environment variables</CardTitle>
                <CardDescription>One NAME=value per line. The Compose file reads them as ${"NAME"}.</CardDescription>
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
                    Save variables
                  </Button>
                </form>
              </CardContent>
            </Card>
          </div>
        </TabsContent>

        <TabsContent value="domains">
          <LinkOutCard
            title="Domains"
            description="Attach domains to a service in the Compose file and point them at a port."
            href={`${base}#domains`}
          />
        </TabsContent>

        <TabsContent value="deployments">
          <LinkOutCard
            title="Deployments"
            description="See the deployments of this service, their versions and logs."
            href={`${base}#deployments`}
          />
        </TabsContent>

        <TabsContent value="logs">
          <LinkOutCard
            title="Logs"
            description="Read the logs of the containers of this service."
            href={`${base}/logs`}
          />
        </TabsContent>

        <TabsContent value="patches">
          <LinkOutCard
            title="Patches"
            description="Change files of the repository with every deployment, without a commit."
            href={`${base}/patches`}
          >
            {sourceType === "raw" && <p className="text-sm text-muted-foreground">Patches apply to repository sources.</p>}
          </LinkOutCard>
        </TabsContent>

        <TabsContent value="monitoring">
          <LinkOutCard
            title="Monitoring"
            description="CPU, memory and network usage of the containers of this service."
            href={`${base}/monitoring`}
          />
        </TabsContent>

        <TabsContent value="advanced">
          <div className="flex flex-col gap-4 pt-2.5">
            <Card>
              <CardHeader>
                <CardTitle>Source</CardTitle>
                <CardDescription>Where the Compose file comes from.</CardDescription>
              </CardHeader>
              <CardContent className="flex flex-col gap-3">
                <SummaryRows
                  rows={[
                    ["Source", sourceType],
                    ["Configuration", isStack ? "Swarm stack" : "Docker Compose"],
                    ["Repository address", fieldStr(fields, "customGitUrl")],
                    ["Branch", fieldStr(fields, "customGitBranch")],
                    ["Compose file", composePath],
                    ["SSH key", fieldStr(fields, "customGitSSHKeyId")],
                    ["Submodules", fieldBool(fields, "enableSubmodules") ? "Yes" : "No"],
                  ]}
                />
                <Button asChild variant="outline" size="sm" className="w-fit">
                  <a href={`${base}#source`}>Configure source</a>
                </Button>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>Isolation and names</CardTitle>
                <CardDescription>How this service is kept apart from the others.</CardDescription>
              </CardHeader>
              <CardContent>
                <SummaryRows
                  rows={[
                    ["Keep apart", isolationMode],
                    ["Suffix", fieldStr(fields, "suffix")],
                    ["Suffix on volumes", fieldBool(fields, "isolatedDeploymentsVolume") ? "Yes" : "No"],
                    ["Own command", fieldStr(fields, "command")],
                  ]}
                />
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>Networks</CardTitle>
                <CardDescription>Extra networks joined by a service in the Compose file.</CardDescription>
              </CardHeader>
              <CardContent className="flex flex-col gap-3">
                {networks.length === 0 ? (
                  <p className="text-sm text-muted-foreground">No extra networks.</p>
                ) : (
                  <SummaryRows
                    rows={networks.map((n) => [
                      n.serviceName || "Service",
                      `${n.networkIds.join(", ") || "—"}${n.detachDokployNetwork ? " (left the shared one)" : ""}`,
                    ])}
                  />
                )}
                <Button asChild variant="outline" size="sm" className="w-fit">
                  <a href={`${base}#advanced`}>Networks</a>
                </Button>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>Name and place</CardTitle>
                <CardDescription>The project, environment and server of this service.</CardDescription>
              </CardHeader>
              <CardContent className="flex flex-col gap-3">
                <SummaryRows
                  rows={[
                    ["Name", data.name],
                    ["App name", data.appName],
                    ["Project", nameOf(data.project)],
                    ["Environment", nameOf(data.environment)],
                    ["Server", serverName],
                  ]}
                />
                <Button asChild variant="outline" size="sm" className="w-fit">
                  <a href={base}>Name and place in the classic UI</a>
                </Button>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>Delete</CardTitle>
                <CardDescription>Delete this service and its containers.</CardDescription>
              </CardHeader>
              <CardContent>
                <Button asChild variant="destructive" className="w-fit">
                  <a href={`${base}#advanced`}>
                    <Trash2 className="size-4" />
                    Delete service
                  </a>
                </Button>
              </CardContent>
            </Card>
          </div>
        </TabsContent>
      </Tabs>
    </PageFrame>
  );
}
