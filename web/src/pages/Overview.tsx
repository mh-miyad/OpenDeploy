import { useQuery } from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { Database, Globe, Layers, Loader2, MoreHorizontal, Search, Server } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { PageFrame } from "@/components/layout/AppShell";
import { DatabaseKindIcon } from "@/components/icons/ProviderIcon";
import { StatusDot } from "@/components/shared";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { apiGet } from "@/lib/api";
import { relative } from "@/lib/utils";

const SELECT_CLASS = "h-10 rounded-md border border-input bg-transparent px-3 text-sm dark:bg-input/30";
const CREATED_KEYS = ["createdEpoch", "createdAtEpoch", "createdAt", "created"];
const DEPLOYED_KEYS = ["deployedEpoch", "lastDeployEpoch", "lastDeployedEpoch", "deployedAtEpoch", "deployedAt", "lastDeployAt", "lastDeployedAt"];

type View = "services" | "backups" | "domains" | "deployments";

interface Job {
  id: string;
  title: string;
  status: string;
  email: string;
  server: string | null;
  project: string | null;
  environment: string | null;
  startedEpoch: number;
  durationSeconds: number | null;
}

function rowsFrom(data: any): any[] {
  if (Array.isArray(data)) return data;
  if (!data || typeof data !== "object") return [];
  const value = data.rows ?? data.services ?? data.backups ?? data.domains ?? data.projects ?? data.data ?? data.items;
  return Array.isArray(value) ? value : [];
}

function text(row: any, ...keys: string[]): string {
  for (const key of keys) {
    const value = row?.[key];
    if (value != null && value !== "") return String(value);
  }
  return "";
}

function epochFrom(value: any): number | undefined {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    return value > 1e12 ? Math.floor(value / 1000) : value;
  }
  if (typeof value === "string" && value.trim()) {
    const trimmed = value.trim();
    const asNumber = Number(trimmed);
    if (Number.isFinite(asNumber) && asNumber > 0 && /^\d+(\.\d+)?$/.test(trimmed)) {
      return asNumber > 1e12 ? Math.floor(asNumber / 1000) : asNumber;
    }
    let candidate = trimmed.replace(" ", "T");
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(candidate)) {
      candidate += candidate.length === 16 ? ":00Z" : "Z";
    }
    const parsed = Date.parse(candidate);
    if (!Number.isNaN(parsed)) return Math.floor(parsed / 1000);
  }
  return undefined;
}

function rowEpoch(row: any, keys: string[]): number | undefined {
  for (const key of keys) {
    const epoch = epochFrom(row?.[key]);
    if (epoch) return epoch;
  }
  return undefined;
}

function timeText(value: any): string {
  if (value == null || value === "") return "";
  if (typeof value === "number") {
    const epoch = epochFrom(value);
    return epoch ? relative(epoch) : String(value);
  }
  return String(value).replace("T", " ");
}

function viewFromTab(value: string | undefined): View {
  return value === "backups" || value === "domains" || value === "deployments" ? value : "services";
}

function jobStatusVariant(status: string): "default" | "secondary" | "destructive" | "outline" {
  switch ((status ?? "").toLowerCase()) {
    case "done":
    case "completed":
      return "default";
    case "running":
    case "active":
      return "secondary";
    case "error":
    case "failed":
      return "destructive";
    default:
      return "outline";
  }
}

function formatXs(seconds: number | null | undefined): string {
  if (seconds == null || !Number.isFinite(seconds) || seconds < 0) return "—";
  const total = Math.round(seconds);
  if (total < 60) return `${total}s`;
  return `${Math.floor(total / 60)}m ${total % 60}s`;
}

function truncateId(id: string): string {
  return id.length > 8 ? `${id.slice(0, 8)}…` : id;
}

function kindOf(row: any): string {
  return text(row, "kind", "type");
}

function serverOf(row: any): string {
  return text(row, "serverName", "server");
}

function serviceUrl(row: any): string {
  const kind = kindOf(row) || "application";
  const id = text(row, "serviceId", "id");
  if (!id) return "#";
  if (kind === "application") return `/applications/${id}`;
  if (kind === "compose") return `/compose/${id}`;
  return `/databases/${kind}/${id}`;
}

function KindIcon({ kind }: { kind: string }) {
  if (kind === "application") return <Globe className="size-5 text-muted-foreground" />;
  if (kind === "compose") return <Layers className="size-5 text-muted-foreground" />;
  return <DatabaseKindIcon kind={kind} className="size-5" />;
}

export function OverviewPage() {
  const { tab: tabParam, view: viewParam } = useSearch({ strict: false }) as { tab?: string; view?: string };
  const navigate = useNavigate();
  const [view, setViewState] = useState<View>(() => viewFromTab(tabParam ?? viewParam));

  useEffect(() => {
    const next = viewFromTab(tabParam ?? viewParam);
    setViewState((current) => (current === next ? current : next));
  }, [tabParam, viewParam]);

  const setTab = (value: View) => {
    setViewState(value);
    // Routes here have no validateSearch, so TanStack's types reject arbitrary search keys.
    void (navigate as any)({
      to: "/overview",
      search: (prev: Record<string, unknown>) => {
        const nextSearch: Record<string, unknown> = { ...prev, tab: value };
        delete nextSearch.view;
        return nextSearch;
      },
      replace: true,
    });
  };
  const [search, setSearch] = useState("");
  const [project, setProject] = useState("");
  const [typeFilter, setTypeFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [serverFilter, setServerFilter] = useState("");
  const [sort, setSort] = useState("recent");

  const { data: projectsData } = useQuery({
    queryKey: ["projects"],
    queryFn: () => apiGet("/api/projects"),
  });
  const projects = useMemo(() => rowsFrom(projectsData), [projectsData]);

  const params = new URLSearchParams();
  params.set("view", view);
  params.set("q", search.trim());
  if (view === "services") {
    params.set("project", project);
    params.set("type", typeFilter);
    params.set("status", statusFilter);
    params.set("server", serverFilter);
    params.set("sort", sort);
  }

  const overviewQuery = useQuery({
    queryKey: ["overview", view, search, project, typeFilter, statusFilter, serverFilter, sort],
    queryFn: () => apiGet(`/api/overview?${params.toString()}`),
    enabled: view !== "deployments",
  });

  // The unfiltered list keeps every server in the dropdown after a server filter narrows the main rows.
  const serversQuery = useQuery({
    queryKey: ["overview-servers"],
    queryFn: () => apiGet("/api/overview?view=services"),
    enabled: view === "services",
  });

  const jobsQuery = useQuery({
    queryKey: ["jobs"],
    queryFn: () => apiGet("/api/jobs?limit=200") as Promise<{ jobs: Job[] }>,
    enabled: view === "deployments",
  });

  const deploymentRows = useMemo(() => {
    const all = jobsQuery.data?.jobs ?? [];
    const term = search.trim().toLowerCase();
    if (!term) return all;
    return all.filter((job) =>
      `${job.id ?? ""} ${job.title ?? ""} ${job.status ?? ""} ${job.email ?? ""} ${job.server ?? ""} ${job.project ?? ""} ${job.environment ?? ""}`
        .toLowerCase()
        .includes(term),
    );
  }, [jobsQuery.data, search]);

  const rawRows = useMemo(() => rowsFrom(overviewQuery.data), [overviewQuery.data]);

  // Reapply the non-search filters client-side so they still work if the backend ignores them for now.
  const serviceRows = useMemo(() => {
    if (view !== "services") return rawRows;
    let rows = [...rawRows];
    if (project) {
      rows = rows.filter((r) =>
        [text(r, "projectId"), text(r, "projectName"), text(r, "project")].includes(project),
      );
    }
    if (typeFilter === "database") {
      rows = rows.filter((r) => !["application", "compose"].includes(kindOf(r)));
    } else if (typeFilter) {
      rows = rows.filter((r) => kindOf(r) === typeFilter);
    }
    if (statusFilter) {
      rows = rows.filter((r) => (text(r, "status") || "idle") === statusFilter);
    }
    if (serverFilter) {
      rows = rows.filter((r) => serverOf(r) === serverFilter);
    }
    rows.sort((a, b) => {
      if (sort === "name") return text(a, "name").localeCompare(text(b, "name"));
      if (sort === "created") {
        const diff = (rowEpoch(b, CREATED_KEYS) ?? 0) - (rowEpoch(a, CREATED_KEYS) ?? 0);
        return diff || text(a, "name").localeCompare(text(b, "name"));
      }
      const diff = (rowEpoch(b, DEPLOYED_KEYS) ?? 0) - (rowEpoch(a, DEPLOYED_KEYS) ?? 0);
      return diff || text(a, "name").localeCompare(text(b, "name"));
    });
    return rows;
  }, [view, rawRows, project, typeFilter, statusFilter, serverFilter, sort]);

  const servers = useMemo(() => {
    const names = new Set<string>();
    for (const row of [...rowsFrom(serversQuery.data), ...(view === "services" ? serviceRows : rawRows)]) {
      const name = serverOf(row);
      if (name) names.add(name);
    }
    return [...names].sort((a, b) => a.localeCompare(b));
  }, [serversQuery.data, serviceRows, rawRows, view]);

  const rows = view === "services" ? serviceRows : rawRows;
  const isDeployments = view === "deployments";
  const count = isDeployments ? deploymentRows.length : rows.length;
  const title =
    view === "services"
      ? "Services"
      : view === "backups"
        ? "Backups"
        : view === "deployments"
          ? "Deployments"
          : "Domains";
  const searchPlaceholder =
    view === "services"
      ? "Filter services..."
      : view === "backups"
        ? "Filter backups..."
        : view === "deployments"
          ? "Filter deployments..."
          : "Filter domains...";
  const emptyText = isDeployments
    ? jobsQuery.isError
      ? "Could not load deployments."
      : jobsQuery.data?.jobs?.length
        ? "No deployments match your search."
        : "No deployments found."
    : overviewQuery.isError
      ? "Could not load overview."
      : view === "services"
        ? "No services match the current filters."
        : view === "backups"
          ? "No backups found."
          : "No domains found.";

  return (
    <PageFrame>
      <Tabs value={view} onValueChange={(value) => setTab(value as View)} className="flex flex-col gap-4">
        <TabsList>
          <TabsTrigger value="services">Services</TabsTrigger>
          <TabsTrigger value="backups">Backups</TabsTrigger>
          <TabsTrigger value="domains">Domains</TabsTrigger>
          <TabsTrigger value="deployments">Deployments</TabsTrigger>
        </TabsList>

        <div className="flex flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-base font-semibold">
              {title} ({count})
            </h2>
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder={searchPlaceholder}
                  aria-label="Search"
                  className="w-[200px] pr-9"
                />
                <Search className="absolute top-1/2 right-3 size-4 -translate-y-1/2 text-muted-foreground" />
              </div>
              {view === "services" && (
                <>
                  <select
                    aria-label="Project"
                    value={project}
                    onChange={(e) => setProject(e.target.value)}
                    className={`${SELECT_CLASS} w-[160px]`}
                  >
                    <option value="">All projects</option>
                    {projects.map((p: any, i: number) => {
                      const value = text(p, "name", "id");
                      return (
                        <option key={text(p, "id", "name") || i} value={value}>
                          {text(p, "name", "id")}
                        </option>
                      );
                    })}
                  </select>
                  <select
                    aria-label="Type"
                    value={typeFilter}
                    onChange={(e) => setTypeFilter(e.target.value)}
                    className={`${SELECT_CLASS} w-[150px]`}
                  >
                    <option value="">All types</option>
                    <option value="application">Application</option>
                    <option value="compose">Compose</option>
                    <option value="database">Database</option>
                  </select>
                  <select
                    aria-label="Status"
                    value={statusFilter}
                    onChange={(e) => setStatusFilter(e.target.value)}
                    className={`${SELECT_CLASS} w-[130px]`}
                  >
                    <option value="">All statuses</option>
                    <option value="done">Done</option>
                    <option value="running">Running</option>
                    <option value="error">Error</option>
                    <option value="idle">Idle</option>
                  </select>
                  <select
                    aria-label="Server"
                    value={serverFilter}
                    onChange={(e) => setServerFilter(e.target.value)}
                    className={`${SELECT_CLASS} w-[170px]`}
                  >
                    <option value="">All servers</option>
                    {servers.map((name) => (
                      <option key={name} value={name}>
                        {name}
                      </option>
                    ))}
                  </select>
                  <select
                    aria-label="Sort"
                    value={sort}
                    onChange={(e) => setSort(e.target.value)}
                    className={`${SELECT_CLASS} w-[190px]`}
                  >
                    <option value="recent">Recently deployed</option>
                    <option value="name">Name</option>
                    <option value="created">Recently created</option>
                  </select>
                </>
              )}
            </div>
          </div>

          {(isDeployments ? jobsQuery.isPending : overviewQuery.isPending) ? (
            <div className="flex items-center justify-center gap-2 py-16 text-sm text-muted-foreground">
              <Loader2 className="size-4 animate-spin" />
              Loading...
            </div>
          ) : count === 0 ? (
            <div className="flex flex-col items-center justify-center gap-2 py-16 text-sm text-muted-foreground">
              <span>{emptyText}</span>
            </div>
          ) : view === "deployments" ? (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Job ID</TableHead>
                  <TableHead>Label</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Server</TableHead>
                  <TableHead>Project</TableHead>
                  <TableHead>Started</TableHead>
                  <TableHead>Duration</TableHead>
                  <TableHead className="w-[160px]">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {deploymentRows.map((job) => {
                  const startedEpoch = epochFrom(job.startedEpoch);
                  const statusLabel = job.status
                    ? job.status.charAt(0).toUpperCase() + job.status.slice(1)
                    : "—";
                  return (
                    <TableRow key={job.id}>
                      <TableCell>
                        <a
                          href={`/jobs/${job.id}`}
                          title={job.id}
                          className="font-mono text-xs hover:underline"
                        >
                          {truncateId(job.id)}
                        </a>
                      </TableCell>
                      <TableCell className="max-w-[280px] truncate" title={job.title || undefined}>
                        {job.title || "—"}
                      </TableCell>
                      <TableCell>
                        <Badge variant={jobStatusVariant(job.status ?? "")}>{statusLabel}</Badge>
                      </TableCell>
                      <TableCell className="max-w-[180px] truncate" title={job.server || undefined}>
                        {job.server || "—"}
                      </TableCell>
                      <TableCell className="max-w-[220px]" title={job.project || undefined}>
                        <span className="flex min-w-0 flex-col">
                          <span className="truncate">{job.project || job.environment || "—"}</span>
                          {job.project && job.environment ? (
                            <span className="truncate text-xs font-normal text-muted-foreground">
                              {job.environment}
                            </span>
                          ) : null}
                        </span>
                      </TableCell>
                      <TableCell className="whitespace-nowrap text-muted-foreground">
                        {startedEpoch ? relative(startedEpoch) : "—"}
                      </TableCell>
                      <TableCell className="whitespace-nowrap tabular-nums">
                        {formatXs(job.durationSeconds)}
                      </TableCell>
                      <TableCell>
                        <div className="flex items-center gap-1">
                          <Button asChild variant="ghost" size="sm">
                            <a href={`/jobs/${job.id}`}>Logs →</a>
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          ) : view === "services" ? (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Service</TableHead>
                  <TableHead>Type</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Server</TableHead>
                  <TableHead>Created</TableHead>
                  <TableHead>Last Deploy</TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((row: any, i: number) => {
                  const kind = kindOf(row);
                  const name = text(row, "name") || "—";
                  const status = text(row, "status") || "idle";
                  const createdEpoch = rowEpoch(row, CREATED_KEYS);
                  const deployedEpoch = rowEpoch(row, DEPLOYED_KEYS);
                  return (
                    <TableRow key={text(row, "id", "serviceId") || `${kind}-${name}-${i}`}>
                      <TableCell>
                        <a href={serviceUrl(row)} className="flex items-center gap-2">
                          <KindIcon kind={kind} />
                          <span className="flex min-w-0 flex-col">
                            <span className="truncate font-medium">{name}</span>
                            <span className="text-xs font-normal text-muted-foreground">
                              {text(row, "projectName", "project")} / {text(row, "environmentName", "environment")}
                            </span>
                          </span>
                        </a>
                      </TableCell>
                      <TableCell className="text-muted-foreground">{kind || "—"}</TableCell>
                      <TableCell>
                        <span className="inline-flex items-center gap-2">
                          <StatusDot status={status} />
                          <span className="sr-only">{status}</span>
                        </span>
                      </TableCell>
                      <TableCell className="text-muted-foreground">
                        <span className="flex items-center gap-1.5">
                          <Server className="size-3" />
                          <span className="truncate">{serverOf(row) || "—"}</span>
                        </span>
                      </TableCell>
                      <TableCell className="text-muted-foreground">
                        {createdEpoch ? relative(createdEpoch) : "—"}
                      </TableCell>
                      <TableCell className="text-muted-foreground">
                        {deployedEpoch ? relative(deployedEpoch) : "Never"}
                      </TableCell>
                      <TableCell className="text-right">
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          className="h-8 w-8 p-0"
                          aria-label={`Actions for ${name}`}
                        >
                          <MoreHorizontal className="size-4" />
                        </Button>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          ) : view === "backups" ? (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Data</TableHead>
                  <TableHead>Service</TableHead>
                  <TableHead>Storage</TableHead>
                  <TableHead>Last run (UTC)</TableHead>
                  <TableHead>Next run</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((row: any, i: number) => {
                  const page = text(row, "page");
                  const id = text(row, "id", "backupId", "volumeBackupId");
                  const href = text(row, "href") || (page && id ? `/${page}/${id}` : "#");
                  const lastStatus = text(row, "lastStatus", "status");
                  const lastRun = row.lastRun ?? row.lastAt ?? row.lastRunAt;
                  const nextRun =
                    row.enabled === false ? "off" : timeText(row.nextRun ?? row.next_run ?? row.nextAt) || "—";
                  return (
                    <TableRow key={id || `${text(row, "what", "serviceName")}-${i}`}>
                      <TableCell>
                        <a href={href} className="font-medium hover:underline">
                          {text(row, "what", "database", "data", "name") || "—"}
                        </a>
                      </TableCell>
                      <TableCell>
                        <a href={serviceUrl(row)} className="hover:underline">
                          {text(row, "serviceName", "service") || "—"}
                        </a>
                      </TableCell>
                      <TableCell>{text(row, "destinationName", "storage", "destination") || "—"}</TableCell>
                      <TableCell>
                        {lastStatus || lastRun ? (
                          <span className="inline-flex items-center gap-2">
                            {lastStatus && (
                              <Badge variant={lastStatus === "error" ? "destructive" : "outline"}>{lastStatus}</Badge>
                            )}
                            <span className="text-muted-foreground">{timeText(lastRun)}</span>
                          </span>
                        ) : (
                          "Never"
                        )}
                      </TableCell>
                      <TableCell className="text-muted-foreground">{nextRun}</TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Address</TableHead>
                  <TableHead>Service</TableHead>
                  <TableHead>Port</TableHead>
                  <TableHead>Server</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((row: any, i: number) => {
                  const host = text(row, "host", "address", "hostname");
                  const path = text(row, "path") || "/";
                  const address =
                    text(row, "href", "url") || (host ? `${row.https ? "https" : "http"}://${host}${path}` : "#");
                  const composeService = text(row, "composeService");
                  return (
                    <TableRow key={`${address}-${text(row, "serviceId", "id")}-${i}`}>
                      <TableCell>
                        <a href={address} target="_blank" rel="noreferrer" className="hover:underline">
                          {address}
                        </a>
                        {row.enabled === false && (
                          <Badge variant="outline" className="ml-2">
                            off
                          </Badge>
                        )}
                      </TableCell>
                      <TableCell>
                        <a href={serviceUrl(row)} className="hover:underline">
                          {text(row, "serviceName", "service") || "—"}
                        </a>
                        {composeService ? <span className="text-muted-foreground"> ({composeService})</span> : null}
                      </TableCell>
                      <TableCell>{text(row, "port") || "—"}</TableCell>
                      <TableCell>{serverOf(row) || "—"}</TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </div>
      </Tabs>
    </PageFrame>
  );
}
