import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { ArrowLeft, ArrowRight, Box, Check, GitBranch, Loader2, Rocket, Upload } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { PageFrame, useMeQuery } from "@/components/layout/AppShell";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { apiGet } from "@/lib/api";
import { cn } from "@/lib/utils";

const STAGES = ["Source", "Repository", "Configuration", "Review"] as const;

// build::TYPES in src/build.rs, in the order the Maud wizard renders them.
const BUILD_TYPES: readonly (readonly [string, string])[] = [
  ["auto", "Automatic (detects the framework)"],
  ["dockerfile", "Dockerfile"],
  ["nixpacks", "Nixpacks (detects the language)"],
  ["railpack", "Railpack (detects the language)"],
  ["heroku_buildpacks", "Heroku buildpacks"],
  ["paketo_buildpacks", "Paketo buildpacks"],
  ["static", "Static files"],
];

const SELECT_CLS =
  "h-10 w-full rounded-md border border-input bg-transparent px-3 text-sm dark:bg-input/30";
const TEXTAREA_CLS =
  "w-full rounded-md border border-input bg-transparent px-3 py-2 text-sm shadow-xs outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-3 dark:bg-input/30";
const EMPTY_PROJECTS: ProjectRow[] = [];

interface ProjectRow {
  id: string;
  name: string;
}

interface EnvRow {
  id: string;
  name: string;
  isDefault?: boolean;
}

interface ProjectDetailRow {
  id: string;
  name: string;
  environments: EnvRow[];
}

interface GitAccount {
  id: string;
  label: string;
}

interface ServerOption {
  id: string;
  name: string;
}

interface KeyOption {
  id: string;
  name: string;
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

// The catalog and launch endpoints key accounts by their kind-specific id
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
    for (const key of ["items", "servers", "gitAccounts", "accounts"]) {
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

// Same request deploy.js makes: GET {page}/catalog?account=&q=&page=&owner=
// plus repository= for branches. The SPA lives at the root, so the Maud path
// is absolute rather than derived from location.pathname.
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

export function DeployWizardPage() {
  const navigate = useNavigate();
  const search = useSearch({ strict: false }) as unknown as Record<string, unknown>;
  const presetEnvironment = str(search.environment);
  const presetRepository = str(search.repository);
  const presetAccount = str(search.account);

  const [stage, setStage] = useState(presetRepository ? 1 : 0);
  const [projectId, setProjectId] = useState("");
  const [environmentId, setEnvironmentId] = useState(presetEnvironment);
  const [account, setAccount] = useState(presetAccount);
  const [repository, setRepository] = useState(presetRepository);
  const [branch, setBranch] = useState("");
  const [sshKey, setSshKey] = useState("");
  const [name, setName] = useState("");
  const [server, setServer] = useState("");
  const [folder, setFolder] = useState("");
  const [buildType, setBuildType] = useState("auto");
  const [port, setPort] = useState("");
  const [envVars, setEnvVars] = useState("");
  const [services, setServices] = useState(true);
  const [address, setAddress] = useState(true);
  const [stageError, setStageError] = useState("");
  const [submitError, setSubmitError] = useState("");
  const [submitting, setSubmitting] = useState(false);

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
  const accountRef = useRef(account);
  accountRef.current = account;
  const presetResolved = useRef(false);

  const me = useMeQuery();
  const isAdmin = me.data?.isAdmin ?? false;

  const projectsQuery = useQuery({
    queryKey: ["projects"],
    queryFn: async () => {
      const d = (await apiGet("/api/projects")) as { projects?: ProjectRow[] };
      return d.projects ?? EMPTY_PROJECTS;
    },
  });
  const projects = projectsQuery.data ?? EMPTY_PROJECTS;

  const projectDetailQuery = useQuery({
    queryKey: ["project", projectId],
    enabled: !!projectId,
    queryFn: () => apiGet(`/api/projects/${projectId}`) as Promise<ProjectDetailRow>,
  });
  const environments = projectDetailQuery.data?.environments ?? [];

  const accountsQuery = useQuery({
    queryKey: ["deploy-git-accounts"],
    queryFn: async (): Promise<GitAccount[]> => {
      const d = await fetchJsonOrNull("/api/settings/git-accounts");
      return itemsOf(d)
        .filter((a) => a.ready !== false)
        .map((a) => {
          const kind = str(a.kindName) || str(a.kind);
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

  const serversQuery = useQuery({
    queryKey: ["deploy-servers"],
    queryFn: async (): Promise<ServerOption[]> => {
      const d = await fetchJsonOrNull("/api/servers");
      return itemsOf(d)
        .filter((s) => {
          const t = str(s.serverType) || str(s.type);
          return (!t || t === "deploy") && s.watched !== true;
        })
        .map((s) => ({ id: str(s.id), name: str(s.name) || str(s.id) }))
        .filter((s) => s.id);
    },
  });
  const servers = serversQuery.data ?? [];

  const sshKeysQuery = useQuery({
    queryKey: ["deploy-ssh-keys"],
    queryFn: async (): Promise<KeyOption[]> => {
      const d = await fetchJsonOrNull("/api/settings/ssh-keys");
      return itemsOf(d)
        .map((k) => ({ id: str(k.id), name: str(k.name) || str(k.id) }))
        .filter((k) => k.id);
    },
  });
  const sshKeys = sshKeysQuery.data ?? [];

  useEffect(() => {
    if (!server && servers.length) setServer(servers[0].id);
  }, [server, servers]);

  useEffect(() => {
    if (account && accountsQuery.data && !accounts.some((a) => a.id === account)) {
      setAccount("");
    }
  }, [account, accounts, accountsQuery.data]);

  // ?environment= names an environment but not its project; walk project
  // details only in that prefilled case to find the owning project.
  useEffect(() => {
    if (!presetEnvironment || projectId || presetResolved.current || !projects.length) return;
    let cancelled = false;
    void (async () => {
      for (const p of projects) {
        if (cancelled) return;
        const d = await fetchJsonOrNull(`/api/projects/${p.id}`);
        const envs = (d as ProjectDetailRow | null)?.environments ?? [];
        if (envs.some((e) => e.id === presetEnvironment)) {
          presetResolved.current = true;
          setProjectId(p.id);
          setEnvironmentId(presetEnvironment);
          return;
        }
      }
      presetResolved.current = true;
    })();
    return () => {
      cancelled = true;
    };
  }, [presetEnvironment, projectId, projects]);

  useEffect(() => {
    if (!projectId || !environments.length) return;
    if (environments.some((e) => e.id === environmentId)) return;
    const fallback =
      environments.find((e) => e.id === presetEnvironment) ??
      environments.find((e) => e.isDefault) ??
      environments[0];
    setEnvironmentId(fallback.id);
  }, [projectId, environments, environmentId, presetEnvironment]);

  useEffect(
    () => () => {
      clearTimeout(repoTimer.current);
      clearTimeout(branchTimer.current);
      repoAbort.current?.abort();
      branchAbort.current?.abort();
    },
    []
  );

  const loadRepos = useCallback(
    (q: string, immediate = false) => {
      const run = async () => {
        const acct = accountRef.current;
        if (!acct) return;
        repoAbort.current?.abort();
        const controller = new AbortController();
        repoAbort.current = controller;
        setRepoOpen(true);
        setRepoMsg("Loading repositories…");
        try {
          const params = new URLSearchParams({ account: acct, q, page: "1", owner: "" });
          const data = await fetchCatalog(params, controller.signal);
          if (controller.signal.aborted || accountRef.current !== acct) return;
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
    },
    []
  );

  const loadBranches = useCallback((repo: string, q: string, applyDefault = false, immediate = false) => {
    const run = async () => {
      const acct = accountRef.current;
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
        if (controller.signal.aborted || accountRef.current !== acct) return;
        const items = data.items ?? [];
        setBranchItems(items);
        setBranchMsg(items.length ? `${items.length} matches` : "No matching branches.");
        if (applyDefault && !q && data.default) setBranch(data.default);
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

  const onAccountChange = (v: string) => {
    clearTimeout(repoTimer.current);
    clearTimeout(branchTimer.current);
    repoAbort.current?.abort();
    branchAbort.current?.abort();
    setAccount(v);
    setRepository("");
    setBranch("");
    setSshKey("");
    setRepoItems([]);
    setBranchItems([]);
    setRepoMsg("");
    setBranchMsg("");
    setRepoOpen(false);
    setBranchOpen(false);
  };

  const onRepositoryChange = (v: string) => {
    setRepository(v);
    setStageError("");
    if (account) {
      setBranch("");
      setBranchItems([]);
      setBranchOpen(false);
      setBranchMsg("");
      loadRepos(v);
    }
  };

  const selectRepository = (value: string) => {
    clearTimeout(repoTimer.current);
    repoAbort.current?.abort();
    setRepository(value);
    setRepoMsg(`Selected ${value}`);
    setRepoItems([]);
    setRepoOpen(false);
    setBranch("");
    if (account) loadBranches(value, "", true, true);
  };

  const onBranchChange = (v: string) => {
    setBranch(v);
    if (account && repository) loadBranches(repository, v, false);
  };

  const selectBranch = (value: string) => {
    clearTimeout(branchTimer.current);
    branchAbort.current?.abort();
    setBranch(value);
    setBranchMsg(`Selected ${value}`);
    setBranchItems([]);
    setBranchOpen(false);
  };

  const onProjectChange = (v: string) => {
    setProjectId(v);
    if (!v) setEnvironmentId("");
    else setEnvironmentId(presetEnvironment);
  };

  const advance = () => {
    setStageError("");
    setSubmitError("");
    if (stage === 1 && !repository.trim()) {
      setStageError(account ? "Enter a repository or choose one." : "Enter a repository address.");
      document.getElementById("deploy-repository")?.focus();
      return;
    }
    if (stage === 2) {
      if (port.trim()) {
        const n = Number(port.trim());
        if (!Number.isInteger(n) || n < 1 || n > 65535) {
          setStageError("Enter a port from 1 to 65535.");
          document.getElementById("deploy-port")?.focus();
          return;
        }
      }
      const f = folder.trim();
      if (f && (f.startsWith("-") || f.split("/").includes("..") || /[\u0000-\u001F]/u.test(f))) {
        setStageError("Enter a folder inside the repository.");
        document.getElementById("deploy-folder")?.focus();
        return;
      }
      if (servers.length && !server) {
        setStageError("Choose a server.");
        return;
      }
    }
    setStage((s) => Math.min(s + 1, STAGES.length - 1));
  };

  const submit = async () => {
    if (submitting) return;
    if (projectId && !environmentId) {
      setStage(0);
      setStageError("Choose an environment for the selected project.");
      return;
    }
    setSubmitting(true);
    setSubmitError("");
    const body = new URLSearchParams();
    body.set("account", account);
    body.set("repository", repository.trim());
    body.set("branch", branch.trim());
    body.set("key", account ? "" : sshKey);
    body.set("name", name.trim());
    body.set("environment", projectId ? environmentId : "");
    body.set("server", server);
    body.set("folder", folder.trim());
    body.set("build_type", buildType);
    body.set("port", port.trim());
    body.set("env", envVars);
    if (buildType === "auto" && services) body.set("services", "yes");
    if (address) body.set("address", "yes");
    try {
      const res = await fetch("/deploy", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body,
      });
      if (res.redirected && res.url.includes("/login")) {
        setSubmitError("Your session expired. Sign in again and retry.");
        return;
      }
      if (!res.ok) {
        const text = await res.text().catch(() => "");
        let msg = "Deployment could not start. Check the settings and retry.";
        try {
          const doc = new DOMParser().parseFromString(text, "text/html");
          const alert = doc.querySelector("[role=alert]")?.textContent?.trim();
          if (alert) msg = alert;
        } catch {
          // keep the generic message
        }
        setSubmitError(msg);
        return;
      }
      if (!res.redirected) {
        setSubmitError("Deployment could not start. Check the settings and retry.");
        return;
      }
      const pathname = new URL(res.url, window.location.href).pathname;
      const jobId = pathname.match(/\/jobs\/([^/]+)/)?.[1];
      const applicationId = pathname.match(/\/applications\/([^/]+)/)?.[1];
      const composeId = pathname.match(/\/compose\/([^/]+)/)?.[1];
      const databaseMatch = pathname.match(/\/databases\/([^/]+)\/([^/]+)/);
      const databaseKind = databaseMatch?.[1];
      const databaseId = databaseMatch?.[2];
      if (jobId) {
        void navigate({ to: "/jobs/$id", params: { id: jobId } });
      } else if (applicationId) {
        void navigate({ to: "/services/application/$id", params: { id: applicationId } });
      } else if (composeId) {
        void navigate({ to: "/services/compose/$id", params: { id: composeId } });
      } else if (databaseKind && databaseId) {
        void navigate({
          to: "/services/database/$kind/$id",
          params: { kind: databaseKind, id: databaseId },
        });
      } else {
        toast("Deployment started.");
      }
    } catch {
      setSubmitError("Deployment could not start. Check your connection and retry.");
    } finally {
      setSubmitting(false);
    }
  };

  const accountLabelText = account
    ? (accounts.find((a) => a.id === account)?.label ?? account)
    : "Git URL or SSH";
  const buildLabel =
    BUILD_TYPES.find(([v]) => v === buildType)?.[1] ?? buildType;
  const envLabelText = projectId
    ? `${projectDetailQuery.data?.name ?? projects.find((p) => p.id === projectId)?.name ?? "Project"} / ${
        environments.find((e) => e.id === environmentId)?.name ?? environmentId
      }`
    : "New project / production";
  const serverLabelText =
    servers.find((s) => s.id === server)?.name ?? (server ? server : "First server");
  const facts: [string, string][] = [
    ["Source", accountLabelText],
    [
      "Repository",
      repository.replace(/(https?:\/\/)[^/]*@/i, "$1…@").split(/[?#]/)[0] || "—",
    ],
    ["Branch", branch.trim() || "Repository default"],
    ["Application", name.trim() || "Repository name"],
    ["Project / environment", envLabelText],
    ["Server", serverLabelText],
    ["Build", buildLabel],
    ["Directory", folder.trim() || "/"],
    ["Port", port.trim() || "Automatic"],
    ["Variables", envVars.trim() ? "Configured (hidden)" : "None"],
    ["Automatic databases", buildType === "auto" && services ? "Enabled" : "Off"],
    ["Web address", address ? "Requested" : "Off"],
  ];

  const cardCls =
    "flex flex-col gap-2 rounded-xl border p-4 text-left transition-colors hover:bg-muted/40";

  return (
    <PageFrame>
      <div>
        <h1 className="text-xl font-semibold">Deploy application</h1>
        <p className="mt-1 text-sm text-muted-foreground">Put a repository online from its address.</p>
      </div>

      <ol aria-label="Progress" className="flex gap-2">
        {STAGES.map((s, i) => {
          const state = i < stage ? "done" : i === stage ? "current" : "todo";
          return (
            <li key={s} className="flex-1">
              <button
                type="button"
                disabled={state !== "done"}
                aria-current={state === "current" ? "step" : undefined}
                aria-label={s}
                onClick={() => {
                  if (i < stage) {
                    setStage(i);
                    setStageError("");
                    setSubmitError("");
                  }
                }}
                className={cn(
                  "flex h-9 w-full items-center justify-center gap-1.5 rounded-md border px-2 text-sm font-medium",
                  state === "current" && "border-transparent bg-primary text-primary-foreground",
                  state === "done" && "cursor-pointer bg-muted hover:bg-muted/70",
                  state === "todo" && "cursor-default text-muted-foreground"
                )}
              >
                {state === "done" && <Check className="size-4" />}
                <span className="truncate">{s}</span>
              </button>
            </li>
          );
        })}
      </ol>

      <div
        className="flex flex-col gap-6"
        onKeyDown={(e) => {
          if (
            e.key === "Enter" &&
            !e.defaultPrevented &&
            !e.nativeEvent.isComposing &&
            (e.target as HTMLElement).tagName === "INPUT" &&
            stage < STAGES.length - 1
          ) {
            e.preventDefault();
            advance();
          }
        }}
      >
        {stageError && (
          <p
            role="alert"
            className="rounded-md border border-destructive/50 bg-destructive/10 px-3 py-2 text-sm text-destructive"
          >
            {stageError}
          </p>
        )}

        {stage === 0 && (
          <section aria-label="Source">
            <h2 className="text-lg font-semibold">Choose a source</h2>
            <div className="mt-4 grid gap-3 sm:grid-cols-3">
              <button
                type="button"
                aria-pressed="true"
                className={cn(cardCls, "border-primary bg-primary/5 ring-1 ring-primary")}
              >
                <GitBranch className="size-5 text-muted-foreground" />
                <span className="font-medium">Git repository</span>
                <span className="text-sm text-muted-foreground">
                  Deploy from a Git account or a plain Git address.
                </span>
              </button>
              <a
                href={`/applications?source=docker&environment=${environmentId}#new`}
                className={cardCls}
              >
                <Box className="size-5 text-muted-foreground" />
                <span className="font-medium">Docker image</span>
                <span className="text-sm text-muted-foreground">
                  Create an application first, then configure the image under Source.
                </span>
              </a>
              <a
                href={`/applications?source=drop&environment=${environmentId}#new`}
                className={cardCls}
              >
                <Upload className="size-5 text-muted-foreground" />
                <span className="font-medium">ZIP upload</span>
                <span className="text-sm text-muted-foreground">
                  Create an application first, then upload the archive under Source.
                </span>
              </a>
            </div>
            <p className="mt-3 text-sm text-muted-foreground">
              Use an account for private repositories or paste a Git address in the next step.
            </p>

            <div className="mt-6 grid max-w-2xl gap-4 sm:grid-cols-2">
              <label className="flex flex-col gap-1.5 text-sm font-medium">
                Project
                <select
                  aria-label="Project"
                  value={projectId}
                  onChange={(e) => onProjectChange(e.target.value)}
                  disabled={projectsQuery.isPending}
                  className={SELECT_CLS}
                >
                  <option value="">New project / production</option>
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="flex flex-col gap-1.5 text-sm font-medium">
                Environment
                <select
                  aria-label="Environment"
                  value={environmentId}
                  onChange={(e) => setEnvironmentId(e.target.value)}
                  disabled={!projectId || projectDetailQuery.isPending}
                  className={SELECT_CLS}
                >
                  <option value="">{projectId ? "Choose environment" : "New project / production"}</option>
                  {!projectId && presetEnvironment && (
                    <option value={presetEnvironment}>Selected environment</option>
                  )}
                  {environments.map((e) => (
                    <option key={e.id} value={e.id}>
                      {e.name}
                    </option>
                  ))}
                </select>
                {!projectId && (
                  <span className="text-sm font-normal text-muted-foreground">
                    A new project and production environment will be created.
                  </span>
                )}
              </label>
            </div>
            {projectsQuery.isPending && (
              <p className="mt-3 flex items-center gap-2 text-sm text-muted-foreground">
                <Loader2 className="size-4 animate-spin" /> Loading projects…
              </p>
            )}
          </section>
        )}

        {stage === 1 && (
          <section aria-label="Repository">
            <h2 className="text-lg font-semibold">Repository &amp; branch</h2>
            <div className="mt-4 flex max-w-2xl flex-col gap-4">
              <label className="flex flex-col gap-1.5 text-sm font-medium">
                Source account
                <select
                  aria-label="Source account"
                  value={account}
                  onChange={(e) => onAccountChange(e.target.value)}
                  disabled={accountsQuery.isPending}
                  className={SELECT_CLS}
                >
                  <option value="">Git URL or SSH</option>
                  {accounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.label}
                    </option>
                  ))}
                </select>
                {accounts.length === 0 && !accountsQuery.isPending && (
                  <span className="text-sm font-normal text-muted-foreground">
                    No Git account connected. Paste a Git address below, or connect one in{" "}
                    <Link to="/settings/git" className="underline underline-offset-4">
                      Git providers
                    </Link>
                    .
                  </span>
                )}
              </label>

              <div className="flex flex-col gap-1.5">
                <label className="flex flex-col gap-1.5 text-sm font-medium">
                  Repository
                  <Input
                    id="deploy-repository"
                    name="repository"
                    value={repository}
                    onChange={(e) => onRepositoryChange(e.target.value)}
                    onFocus={() => account && loadRepos(repository, true)}
                    required
                    autoCapitalize="off"
                    autoComplete="off"
                    spellCheck={false}
                    placeholder={account ? "owner/name" : "https://github.com/owner/name"}
                  />
                </label>
                {account && repoOpen && repoItems.length > 0 && (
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
                        aria-selected={item.name === repository}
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
                {account && repoMsg && (
                  <span role="status" className="text-sm text-muted-foreground">
                    {repoMsg}
                  </span>
                )}
              </div>

              <div className="flex flex-col gap-1.5">
                <label className="flex flex-col gap-1.5 text-sm font-medium">
                  Branch
                  <Input
                    id="deploy-branch"
                    name="branch"
                    value={branch}
                    onChange={(e) => onBranchChange(e.target.value)}
                    onFocus={() => account && repository && loadBranches(repository, branch, true, true)}
                    autoComplete="off"
                    autoCapitalize="off"
                    placeholder="Default branch"
                  />
                </label>
                {account && branchOpen && branchItems.length > 0 && (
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
                        aria-selected={item.name === branch}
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
                {account && branchMsg && (
                  <span role="status" className="text-sm text-muted-foreground">
                    {branchMsg}
                  </span>
                )}
              </div>

              {!account && (
                <label className="flex flex-col gap-1.5 text-sm font-medium">
                  SSH key
                  <select
                    aria-label="SSH key"
                    value={sshKey}
                    onChange={(e) => setSshKey(e.target.value)}
                    className={SELECT_CLS}
                  >
                    <option value="">None</option>
                    {sshKeys.map((k) => (
                      <option key={k.id} value={k.id}>
                        {k.name}
                      </option>
                    ))}
                  </select>
                </label>
              )}

              <p className="text-sm text-muted-foreground">
                Keep credentials out of the URL. A blank branch uses the repository default.
              </p>
            </div>
          </section>
        )}

        {stage === 2 && (
          <section aria-label="Configuration">
            <h2 className="text-lg font-semibold">Configure application</h2>
            <div className="mt-4 flex max-w-2xl flex-col gap-4">
              <label className="flex flex-col gap-1.5 text-sm font-medium">
                Application name
                <Input
                  name="name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  maxLength={100}
                  placeholder="Repository name"
                />
              </label>
              <label className="flex flex-col gap-1.5 text-sm font-medium">
                Server
                <select
                  aria-label="Server"
                  value={server}
                  onChange={(e) => setServer(e.target.value)}
                  disabled={servers.length === 0}
                  className={SELECT_CLS}
                >
                  {servers.length === 0 && <option value="">No server available</option>}
                  {servers.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
                {servers.length === 0 && !serversQuery.isPending && (
                  <span className="text-sm font-normal text-muted-foreground">
                    {isAdmin ? (
                      <Link to="/servers" className="underline underline-offset-4">
                        Connect a server
                      </Link>
                    ) : (
                      "An administrator needs to connect a deployment server."
                    )}
                  </span>
                )}
              </label>
              <label className="flex flex-col gap-1.5 text-sm font-medium">
                Root directory
                <Input
                  id="deploy-folder"
                  name="folder"
                  value={folder}
                  onChange={(e) => setFolder(e.target.value)}
                  autoCapitalize="off"
                  placeholder="/"
                />
              </label>
              <label className="flex flex-col gap-1.5 text-sm font-medium">
                Build method
                <select
                  aria-label="Build method"
                  value={buildType}
                  onChange={(e) => setBuildType(e.target.value)}
                  className={SELECT_CLS}
                >
                  {BUILD_TYPES.map(([v, l]) => (
                    <option key={v} value={v}>
                      {l}
                    </option>
                  ))}
                </select>
              </label>
              <label className="flex flex-col gap-1.5 text-sm font-medium">
                Application port (PORT)
                <Input
                  id="deploy-port"
                  name="port"
                  type="number"
                  min={1}
                  max={65535}
                  value={port}
                  onChange={(e) => setPort(e.target.value)}
                  placeholder="Auto-detect"
                />
              </label>
              <label className="flex flex-col gap-1.5 text-sm font-medium">
                Environment variables
                <textarea
                  name="env"
                  rows={5}
                  value={envVars}
                  onChange={(e) => setEnvVars(e.target.value)}
                  placeholder="NAME=value"
                  autoComplete="off"
                  spellCheck={false}
                  autoCapitalize="off"
                  className={TEXTAREA_CLS}
                />
              </label>
              {buildType === "auto" && (
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    name="services"
                    value="yes"
                    checked={services}
                    onChange={(e) => setServices(e.target.checked)}
                    className="size-4"
                  />
                  Detect and create databases with automatic builds
                </label>
              )}
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  name="address"
                  value="yes"
                  checked={address}
                  onChange={(e) => setAddress(e.target.checked)}
                  className="size-4"
                />
                Request a free web address
              </label>
            </div>
          </section>
        )}

        {stage === 3 && (
          <section aria-label="Review">
            <h2 className="text-lg font-semibold">Review deployment</h2>
            <dl className="mt-4 grid max-w-3xl gap-x-8 gap-y-3 sm:grid-cols-2">
              {facts.map(([k, v]) => (
                <div key={k} className="flex flex-col">
                  <dt className="text-sm text-muted-foreground">{k}</dt>
                  <dd className="text-sm font-medium break-words">{v}</dd>
                </div>
              ))}
            </dl>
            <p className="mt-4 text-sm text-muted-foreground">
              This creates an application and starts its first deployment. Follow the build in
              Activity.
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              After deploying, you will be taken to the job page for this deployment.
            </p>
          </section>
        )}

        {submitError && stage === 3 && (
          <p
            role="alert"
            className="rounded-md border border-destructive/50 bg-destructive/10 px-3 py-2 text-sm text-destructive"
          >
            {submitError}
          </p>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2">
          <Button asChild variant="outline">
            <Link to="/projects">Cancel</Link>
          </Button>
          <div className="flex items-center gap-2">
            {stage > 0 && (
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setStage((s) => Math.max(s - 1, 0));
                  setStageError("");
                }}
              >
                <ArrowLeft /> Back
              </Button>
            )}
            {stage < STAGES.length - 1 && (
              <Button type="button" onClick={advance}>
                Continue <ArrowRight />
              </Button>
            )}
            {stage === STAGES.length - 1 && (
              <Button type="button" disabled={submitting} onClick={() => void submit()}>
                {submitting ? <Loader2 className="animate-spin" /> : <Rocket />}
                {submitting ? "Deploying…" : "Deploy Application"}
              </Button>
            )}
          </div>
        </div>
      </div>
    </PageFrame>
  );
}
