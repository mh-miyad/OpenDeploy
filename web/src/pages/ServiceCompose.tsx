import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useParams } from "@tanstack/react-router";
import { ArrowRightLeft, ArrowUpRight, Layers, Loader2, Pencil, Terminal, Trash2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { PageFrame } from "@/components/layout/AppShell";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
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

const SELECT_CLS =
  "h-10 w-full rounded-md border border-input bg-transparent px-3 text-sm dark:bg-input/30";

const GIT_PROVIDER_KINDS = ["github", "gitlab", "gitea", "bitbucket"] as const;

interface GitAccountOption {
  id: string;
  label: string;
}

interface CatalogItem {
  name: string;
  visibility?: string;
}

type AnyRecord = Record<string, unknown>;

function str(v: unknown): string {
  if (typeof v === "string") return v;
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  return "";
}

function domainRows(fields: Fields): Record<string, unknown>[] {
  const raw = fields.domains;
  if (!Array.isArray(raw)) return [];
  return raw.filter((d): d is Record<string, unknown> => typeof d === "object" && d !== null);
}

// The catalog and choose endpoints key accounts by their kind-specific id
// (githubId, gitlabId, ...), which /api/settings/git-accounts exposes as `id`.
function accountId(a: AnyRecord): string {
  for (const key of ["id", "githubId", "gitlabId", "giteaId", "bitbucketId"]) {
    const v = a[key];
    if (typeof v === "string" && v) return v;
    if (typeof v === "number") return String(v);
  }
  return "";
}

function itemsOf(d: unknown): AnyRecord[] {
  if (Array.isArray(d)) return d as AnyRecord[];
  if (d && typeof d === "object") {
    const o = d as AnyRecord;
    for (const key of ["items", "gitAccounts", "accounts"]) {
      if (Array.isArray(o[key])) return o[key] as AnyRecord[];
    }
  }
  return [];
}

async function fetchJsonOrNull(path: string): Promise<unknown> {
  try {
    const res = await fetch(path, { credentials: "same-origin" });
    if (!res.ok || res.redirected || res.url.includes("/login")) return null;
    return await res.json();
  } catch {
    return null;
  }
}

// Same request deploy.js makes, plus repository= for branches. The Maud catalog
// path is absolute.
async function fetchCatalog(params: URLSearchParams, signal: AbortSignal) {
  const res = await fetch(`/deploy/catalog?${params}`, { credentials: "same-origin", signal });
  if (res.redirected || res.url.includes("/login")) {
    throw new Error("Sign in again to load repositories.");
  }
  if (!res.ok) throw new Error("Account unavailable. Check access.");
  return (await res.json()) as { items?: CatalogItem[]; more?: boolean; default?: string };
}

function isAbort(e: unknown): boolean {
  return (e as { name?: string } | null)?.name === "AbortError";
}

const GIT_KIND_FIELDS: Record<
  string,
  { account: string; owner: string; repository: string; branch: string }
> = {
  github: { account: "githubId", owner: "owner", repository: "repository", branch: "branch" },
  gitlab: {
    account: "gitlabId",
    owner: "gitlabOwner",
    repository: "gitlabRepository",
    branch: "gitlabBranch",
  },
  gitea: {
    account: "giteaId",
    owner: "giteaOwner",
    repository: "giteaRepository",
    branch: "giteaBranch",
  },
  bitbucket: {
    account: "bitbucketId",
    owner: "bitbucketOwner",
    repository: "bitbucketRepository",
    branch: "bitbucketBranch",
  },
};

function pickerDefaults(
  fields: Fields,
  sourceType: string
): { account: string; repository: string; branch: string } {
  if (sourceType === "git") {
    return {
      account: "",
      repository: fieldStr(fields, "customGitUrl"),
      branch: fieldStr(fields, "customGitBranch"),
    };
  }
  const kind = GIT_KIND_FIELDS[sourceType];
  if (!kind) return { account: "", repository: "", branch: "" };
  const owner = fieldStr(fields, kind.owner);
  const repoName =
    sourceType === "bitbucket"
      ? fieldStr(fields, "bitbucketRepositorySlug") || fieldStr(fields, kind.repository)
      : fieldStr(fields, kind.repository);
  const repository =
    sourceType === "gitlab" && fieldStr(fields, "gitlabPathNamespace")
      ? fieldStr(fields, "gitlabPathNamespace")
      : owner && repoName
        ? `${owner}/${repoName}`
        : owner || repoName;
  return {
    account: fieldStr(fields, kind.account),
    repository,
    branch: fieldStr(fields, kind.branch),
  };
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
  cta,
  children,
}: {
  title: string;
  description: string;
  href: string;
  cta?: string;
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
              {cta ?? "Open in the classic UI"}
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
  const accountsQuery = useQuery({
    queryKey: ["compose-git-accounts"],
    queryFn: async (): Promise<GitAccountOption[]> => {
      const d = await fetchJsonOrNull("/api/settings/git-accounts");
      return itemsOf(d)
        .filter((a) => a.ready !== false)
        .map((a) => {
          const kind = str(a.kindName) || str(a.kind) || str(a.providerType);
          const label = str(a.name);
          return {
            id: accountId(a),
            label: kind && label ? `${kind} · ${label}` : label || kind,
          };
        })
        .filter((a) => a.id);
    },
  });
  const accounts = accountsQuery.data ?? [];
  const [tab, setTab] = useState("general");
  const [busy, setBusy] = useState<string | null>(null);
  const [provider, setProvider] = useState<string | null>(null);
  const [envText, setEnvText] = useState("");
  const [autodeploy, setAutodeploy] = useState(false);
  const [envBusy, setEnvBusy] = useState(false);
  const [pickerAccount, setPickerAccount] = useState("");
  const [pickerRepository, setPickerRepository] = useState("");
  const [pickerBranch, setPickerBranch] = useState("");
  const [pickerFolder, setPickerFolder] = useState("");
  const [pickerSubmodules, setPickerSubmodules] = useState(false);
  const [repoItems, setRepoItems] = useState<CatalogItem[]>([]);
  const [repoMsg, setRepoMsg] = useState("");
  const [repoOpen, setRepoOpen] = useState(false);
  const [branchItems, setBranchItems] = useState<CatalogItem[]>([]);
  const [branchMsg, setBranchMsg] = useState("");
  const [branchOpen, setBranchOpen] = useState(false);
  const repoTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const repoAbort = useRef<AbortController | null>(null);
  const branchTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const branchAbort = useRef<AbortController | null>(null);
  const pickerAccountRef = useRef(pickerAccount);
  pickerAccountRef.current = pickerAccount;
  const [domainHost, setDomainHost] = useState("");
  const [domainPort, setDomainPort] = useState("3000");
  const [domainHttps, setDomainHttps] = useState("letsencrypt");
  const [domainPath, setDomainPath] = useState("/");
  const [domainInternal, setDomainInternal] = useState("/");
  const [domainService, setDomainService] = useState("");
  const [domainStrip, setDomainStrip] = useState(false);
  const [domainBusy, setDomainBusy] = useState("");
  const [domainMsg, setDomainMsg] = useState("");

  const loadRepos = useCallback((q: string, immediate = false) => {
    const run = async () => {
      const acct = pickerAccountRef.current;
      if (!acct) return;
      repoAbort.current?.abort();
      const controller = new AbortController();
      repoAbort.current = controller;
      setRepoOpen(true);
      setRepoMsg("Loading repositories…");
      try {
        const params = new URLSearchParams({ account: acct, q, page: "1", owner: "" });
        const data = await fetchCatalog(params, controller.signal);
        if (controller.signal.aborted || pickerAccountRef.current !== acct) return;
        const items = data.items ?? [];
        setRepoItems(items);
        setRepoMsg(items.length ? `${items.length} matches` : "No matching repositories.");
      } catch (e) {
        if (isAbort(e) || controller.signal.aborted) return;
        setRepoItems([]);
        setRepoMsg(e instanceof Error ? e.message : "Account unavailable. Check access.");
      }
    };
    clearTimeout(repoTimer.current);
    if (immediate) void run();
    else repoTimer.current = setTimeout(() => void run(), 280);
  }, []);

  const loadBranches = useCallback((repo: string, q: string, applyDefault = false, immediate = false) => {
    const run = async () => {
      const acct = pickerAccountRef.current;
      if (!acct || !repo) return;
      branchAbort.current?.abort();
      const controller = new AbortController();
      branchAbort.current = controller;
      setBranchOpen(true);
      setBranchMsg("Loading branches…");
      try {
        const params = new URLSearchParams({ account: acct, q, page: "1", owner: "" });
        params.set("repository", repo);
        const data = await fetchCatalog(params, controller.signal);
        if (controller.signal.aborted || pickerAccountRef.current !== acct) return;
        const items = data.items ?? [];
        setBranchItems(items);
        setBranchMsg(items.length ? `${items.length} matches` : "No matching branches.");
        if (applyDefault && !q && data.default) setPickerBranch(data.default);
      } catch (e) {
        if (isAbort(e) || controller.signal.aborted) return;
        setBranchItems([]);
        setBranchMsg(e instanceof Error ? e.message : "Account unavailable. Check access.");
      }
    };
    clearTimeout(branchTimer.current);
    if (immediate) void run();
    else branchTimer.current = setTimeout(() => void run(), 280);
  }, []);

  const onPickerAccountChange = (v: string) => {
    clearTimeout(repoTimer.current);
    clearTimeout(branchTimer.current);
    repoAbort.current?.abort();
    branchAbort.current?.abort();
    setPickerAccount(v);
    setPickerRepository("");
    setPickerBranch("");
    setRepoItems([]);
    setBranchItems([]);
    setRepoMsg("");
    setBranchMsg("");
    setRepoOpen(false);
    setBranchOpen(false);
  };

  const onPickerRepositoryChange = (v: string) => {
    setPickerRepository(v);
    if (pickerAccount) {
      setPickerBranch("");
      setBranchItems([]);
      setBranchOpen(false);
      setBranchMsg("");
      loadRepos(v);
    }
  };

  const selectRepository = (value: string) => {
    clearTimeout(repoTimer.current);
    repoAbort.current?.abort();
    setPickerRepository(value);
    setRepoMsg(`Selected ${value}`);
    setRepoItems([]);
    setRepoOpen(false);
    setPickerBranch("");
    if (pickerAccount) loadBranches(value, "", true, true);
  };

  const onPickerBranchChange = (v: string) => {
    setPickerBranch(v);
    if (pickerAccount && pickerRepository) loadBranches(pickerRepository, v, false);
  };

  const selectBranch = (value: string) => {
    clearTimeout(branchTimer.current);
    branchAbort.current?.abort();
    setPickerBranch(value);
    setBranchMsg(`Selected ${value}`);
    setBranchItems([]);
    setBranchOpen(false);
  };

  useEffect(
    () => () => {
      clearTimeout(repoTimer.current);
      clearTimeout(branchTimer.current);
      repoAbort.current?.abort();
      branchAbort.current?.abort();
    },
    []
  );

  useEffect(() => {
    if (!data) return;
    const f = data.fields ?? {};
    setEnvText(fieldStr(f, "env"));
    setAutodeploy(fieldBool(f, "autoDeploy"));
    const d = pickerDefaults(f, data.sourceType || fieldStr(f, "sourceType"));
    setPickerAccount(d.account);
    setPickerRepository(d.repository);
    setPickerBranch(d.branch);
    setPickerFolder(fieldStr(f, "composePath"));
    setPickerSubmodules(fieldBool(f, "enableSubmodules"));
  }, [data]);

  useEffect(() => {
    if (!pickerAccount && accounts.length) setPickerAccount(accounts[0].id);
  }, [pickerAccount, accounts]);

  useEffect(() => {
    if (pickerAccount && accountsQuery.data && !accounts.some((a) => a.id === pickerAccount)) {
      setPickerAccount("");
    }
  }, [pickerAccount, accounts, accountsQuery.data]);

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
  const isGitProviderSource =
    sourceType === "git" || (GIT_PROVIDER_KINDS as readonly string[]).includes(sourceType);
  const networks = joinedNetworks(fields);
  const domains = domainRows(fields);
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

  const saveRepository = async (e: React.FormEvent) => {
    e.preventDefault();
    const body = new URLSearchParams();
    body.set("account", pickerAccount);
    body.set("repository", pickerRepository.trim());
    body.set("branch", pickerBranch.trim());
    body.set("folder", pickerFolder.trim());
    if (pickerSubmodules) body.set("submodules", "yes");
    await post(`${base}/repository`, body);
  };

  const addDomain = async (e: React.FormEvent) => {
    e.preventDefault();
    if (domainBusy) return;
    setDomainBusy("add");
    setDomainMsg("");
    const body = new URLSearchParams({
      service: domainService.trim(),
      host: domainHost.trim(),
      port: domainPort.trim() || "3000",
      https: domainHttps,
      path: domainPath.trim() || "/",
      internal: domainInternal.trim() || "/",
    });
    if (domainStrip) body.set("strip", "yes");
    try {
      const res = await apiPost(`${base}/domains`, body);
      if (!res.ok || res.url.includes("/login")) throw new Error("failed");
      setDomainMsg("Domain added.");
      void queryClient.invalidateQueries({ queryKey: ["service-compose", id] });
    } catch {
      setDomainMsg("Could not add this domain. Check the service name and retry.");
    } finally {
      setDomainBusy("");
    }
  };

  const deleteDomain = async (domainId: string) => {
    if (domainBusy) return;
    setDomainBusy(domainId);
    setDomainMsg("");
    try {
      const res = await apiPost(`${base}/domains/${domainId}/delete`, new URLSearchParams());
      if (!res.ok || res.url.includes("/login")) throw new Error("failed");
      setDomainMsg("Domain deleted.");
      void queryClient.invalidateQueries({ queryKey: ["service-compose", id] });
    } catch {
      setDomainMsg("Could not delete this domain. Try again.");
    } finally {
      setDomainBusy("");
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

                {isGitProviderSource && activeProvider !== "raw" ? (
                  accountsQuery.isPending ? (
                    <p className="flex items-center gap-2 text-sm text-muted-foreground">
                      <Loader2 className="size-4 animate-spin" /> Loading Git accounts…
                    </p>
                  ) : accounts.length === 0 ? (
                    <p className="text-sm text-muted-foreground">
                      No Git account is connected.{" "}
                      <a href="/git-accounts" className="underline underline-offset-4">
                        Connect one
                      </a>{" "}
                      first.
                    </p>
                  ) : (
                    <form onSubmit={saveRepository} className="flex flex-col gap-4">
                      <label className="flex flex-col gap-1.5 text-sm font-medium">
                        Account
                        <select
                          aria-label="Account"
                          name="account"
                          required
                          value={pickerAccount}
                          onChange={(e) => onPickerAccountChange(e.target.value)}
                          disabled={accountsQuery.isPending}
                          className={SELECT_CLS}
                        >
                          {accounts.map((a) => (
                            <option key={a.id} value={a.id}>
                              {a.label}
                            </option>
                          ))}
                        </select>
                      </label>

                      <div className="flex flex-col gap-1.5">
                        <label className="flex flex-col gap-1.5 text-sm font-medium">
                          Repository
                          <Input
                            name="repository"
                            value={pickerRepository}
                            onChange={(e) => onPickerRepositoryChange(e.target.value)}
                            onFocus={() => pickerAccount && loadRepos(pickerRepository, true)}
                            required
                            autoCapitalize="off"
                            autoComplete="off"
                            spellCheck={false}
                            placeholder="owner/name"
                          />
                        </label>
                        {pickerAccount && repoOpen && repoItems.length > 0 && (
                          <div
                            role="listbox"
                            aria-label="Repositories"
                            className="max-h-64 overflow-y-auto rounded-md border"
                          >
                            {repoItems.map((item) => (
                              <button
                                key={item.name}
                                type="button"
                                role="option"
                                aria-selected={item.name === pickerRepository}
                                onClick={() => selectRepository(item.name)}
                                className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-sm hover:bg-accent"
                              >
                                <span className="truncate">{item.name}</span>
                                {item.visibility && (
                                  <span className="shrink-0 text-xs text-muted-foreground">
                                    {item.visibility}
                                  </span>
                                )}
                              </button>
                            ))}
                          </div>
                        )}
                        {pickerAccount && repoMsg && (
                          <span role="status" className="text-sm text-muted-foreground">
                            {repoMsg}
                          </span>
                        )}
                      </div>

                      <div className="flex flex-col gap-1.5">
                        <label className="flex flex-col gap-1.5 text-sm font-medium">
                          Branch
                          <Input
                            name="branch"
                            value={pickerBranch}
                            onChange={(e) => onPickerBranchChange(e.target.value)}
                            onFocus={() =>
                              pickerAccount &&
                              pickerRepository &&
                              loadBranches(pickerRepository, pickerBranch, true, true)
                            }
                            required
                            autoCapitalize="off"
                            autoComplete="off"
                            spellCheck={false}
                            placeholder="Default branch"
                          />
                        </label>
                        {pickerAccount && branchOpen && branchItems.length > 0 && (
                          <div
                            role="listbox"
                            aria-label="Branches"
                            className="max-h-64 overflow-y-auto rounded-md border"
                          >
                            {branchItems.map((item) => (
                              <button
                                key={item.name}
                                type="button"
                                role="option"
                                aria-selected={item.name === pickerBranch}
                                onClick={() => selectBranch(item.name)}
                                className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-sm hover:bg-accent"
                              >
                                <span className="truncate">{item.name}</span>
                                {item.visibility && (
                                  <span className="shrink-0 text-xs text-muted-foreground">
                                    {item.visibility}
                                  </span>
                                )}
                              </button>
                            ))}
                          </div>
                        )}
                        {pickerAccount && branchMsg && (
                          <span role="status" className="text-sm text-muted-foreground">
                            {branchMsg}
                          </span>
                        )}
                      </div>

                      <label className="flex flex-col gap-1.5 text-sm font-medium">
                        Compose file
                        <Input
                          name="folder"
                          required
                          value={pickerFolder}
                          onChange={(e) => setPickerFolder(e.target.value)}
                          autoCapitalize="off"
                          autoComplete="off"
                          spellCheck={false}
                          placeholder="docker-compose.yml"
                        />
                      </label>

                      <div className="flex items-center justify-between gap-4">
                        <span className="text-sm font-medium">Include submodules</span>
                        <Switch
                          aria-label="Include submodules"
                          checked={pickerSubmodules}
                          onCheckedChange={(on) => setPickerSubmodules(on)}
                        />
                      </div>

                      <Button type="submit" disabled={busy !== null || !pickerAccount} className="w-fit">
                        Use this repository
                      </Button>
                    </form>
                  )
                ) : (
                  <>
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
                  </>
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
          <div className="flex flex-col gap-4 pt-2.5">
            <Card>
              <CardHeader>
                <CardTitle>Domains</CardTitle>
                <CardDescription>
                  Public addresses that route traffic to a service in the Compose file. Leave the domain empty for a free test address.
                </CardDescription>
              </CardHeader>
              <CardContent className="flex flex-col gap-4">
                {domains.length === 0 ? (
                  <p className="text-sm text-muted-foreground">No domains yet.</p>
                ) : (
                  <ul className="flex flex-col gap-3">
                    {domains.map((d) => {
                      const domainId = str(d.domainId);
                      const host = str(d.host);
                      const path = str(d.path) || "/";
                      const https = d.https === true;
                      return (
                        <li
                          key={domainId || host}
                          className="flex flex-wrap items-center justify-between gap-2 rounded-md border px-4 py-3"
                        >
                          <div className="min-w-0">
                            <a
                              href={`${https ? "https" : "http"}://${host}${path}`}
                              target="_blank"
                              rel="noreferrer"
                              className="text-sm font-medium break-all hover:underline"
                            >
                              {host}
                              {path === "/" ? "" : path.replace(/\/$/, "")}
                            </a>
                            <p className="text-sm text-muted-foreground">
                              Service {str(d.serviceName) || "—"} · Port {str(d.port) || "—"} · {https ? "HTTPS" : "HTTP only"} ·{" "}
                              {d.enabled === false ? "Off" : "Active"}
                            </p>
                          </div>
                          {domainId && (
                            <Button
                              variant="outline"
                              size="sm"
                              disabled={domainBusy !== ""}
                              onClick={() => void deleteDomain(domainId)}
                            >
                              {domainBusy === domainId ? (
                                <Loader2 className="size-4 animate-spin" />
                              ) : (
                                <Trash2 className="size-4" />
                              )}
                              Delete
                            </Button>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}

                <form onSubmit={addDomain} className="flex flex-col gap-4">
                  <div className="grid gap-4 sm:grid-cols-2">
                    <label className="flex flex-col gap-1.5 text-sm font-medium">
                      Service name in the Compose file
                      <Input
                        name="service"
                        required
                        value={domainService}
                        onChange={(e) => setDomainService(e.target.value)}
                        autoCapitalize="off"
                        autoComplete="off"
                        spellCheck={false}
                        disabled={domainBusy !== ""}
                      />
                    </label>
                    <label className="flex flex-col gap-1.5 text-sm font-medium">
                      Domain
                      <Input
                        name="host"
                        value={domainHost}
                        onChange={(e) => setDomainHost(e.target.value)}
                        autoCapitalize="off"
                        autoComplete="off"
                        spellCheck={false}
                        placeholder="shop.example.com"
                        disabled={domainBusy !== ""}
                      />
                    </label>
                    <label className="flex flex-col gap-1.5 text-sm font-medium">
                      Container port
                      <Input
                        name="port"
                        type="number"
                        min={1}
                        max={65535}
                        required
                        value={domainPort}
                        onChange={(e) => setDomainPort(e.target.value)}
                        disabled={domainBusy !== ""}
                      />
                    </label>
                    <label className="flex flex-col gap-1.5 text-sm font-medium">
                      HTTPS
                      <select
                        name="https"
                        aria-label="HTTPS"
                        value={domainHttps}
                        onChange={(e) => setDomainHttps(e.target.value)}
                        disabled={domainBusy !== ""}
                        className={SELECT_CLS}
                      >
                        <option value="letsencrypt">Free certificate from Let&apos;s Encrypt</option>
                        <option value="own">My own certificate</option>
                        <option value="off">Off, only HTTP</option>
                      </select>
                    </label>
                    <label className="flex flex-col gap-1.5 text-sm font-medium">
                      Only answer under this path
                      <Input
                        name="path"
                        value={domainPath}
                        onChange={(e) => setDomainPath(e.target.value)}
                        autoCapitalize="off"
                        autoComplete="off"
                        spellCheck={false}
                        disabled={domainBusy !== ""}
                      />
                    </label>
                    <label className="flex flex-col gap-1.5 text-sm font-medium">
                      Path inside the application
                      <Input
                        name="internal"
                        value={domainInternal}
                        onChange={(e) => setDomainInternal(e.target.value)}
                        autoCapitalize="off"
                        autoComplete="off"
                        spellCheck={false}
                        disabled={domainBusy !== ""}
                      />
                    </label>
                  </div>

                  <div className="flex items-center justify-between gap-4">
                    <span className="text-sm font-medium">Remove that path before the application sees it</span>
                    <Switch
                      aria-label="Remove that path before the application sees it"
                      checked={domainStrip}
                      disabled={domainBusy !== ""}
                      onCheckedChange={setDomainStrip}
                    />
                  </div>

                  {domainMsg && (
                    <p role="status" className="text-sm text-muted-foreground">
                      {domainMsg}
                    </p>
                  )}

                  <div>
                    <Button type="submit" disabled={domainBusy !== ""}>
                      {domainBusy === "add" ? <Loader2 className="size-4 animate-spin" /> : null}
                      Add domain
                    </Button>
                  </div>
                </form>

                <a href={`${base}#domains`} className="text-sm text-muted-foreground underline-offset-4 hover:underline">
                  Edit, check DNS and turn domains off in the classic UI
                </a>
              </CardContent>
            </Card>
          </div>
        </TabsContent>

        <TabsContent value="deployments">
          <LinkOutCard
            title="Deployments"
            description="Deployment jobs for all services. Search deployments by this service's name."
            href="/jobs"
            cta="Open deployments"
          />
        </TabsContent>

        <TabsContent value="logs">
          <LinkOutCard
            title="Logs"
            description="Read the logs of the containers of this service."
            href={`/logs/service/compose/${data.id || id}`}
            cta="Open logs"
          />
        </TabsContent>

        <TabsContent value="patches">
          <LinkOutCard
            title="Patches"
            description="Change files of the repository with every deployment, without a commit."
            href={`/services/compose/${data.id || id}/patches`}
            cta="Open patches"
          >
            {sourceType === "raw" && <p className="text-sm text-muted-foreground">Patches apply to repository sources.</p>}
          </LinkOutCard>
        </TabsContent>

        <TabsContent value="monitoring">
          <LinkOutCard
            title="Monitoring"
            description="CPU, memory and network usage of the containers of this service."
            href={`/monitoring/service/compose/${data.id || id}`}
            cta="Open monitoring"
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
