import { useQuery } from "@tanstack/react-query";
import { useParams } from "@tanstack/react-router";
import {
  ArrowRightLeft,
  Ban,
  ExternalLink,
  Globe,
  Loader2,
  Pencil,
  Play,
  RefreshCcw,
  Rocket,
  Terminal,
  Trash2,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { PageFrame } from "@/components/layout/AppShell";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { toast } from "sonner";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { apiGet } from "@/lib/api";
import { cn } from "@/lib/utils";

// Maud handlers read axum `Form` (application/x-www-form-urlencoded), so posts are
// urlencoded rather than multipart; field names and values are the same.
async function postForm(path: string, entries: [string, string][]) {
  const res = await fetch(path, {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(entries),
  });
  if (!res.ok) throw new Error(`Request failed (${res.status})`);
  return res;
}

interface ServiceAppData {
  kind: string;
  id: string;
  name: string;
  appName: string;
  status: string;
  serverId: string;
  server: string;
  project: { id: string; name: string };
  environment: { id: string; name: string };
  sourceType: string;
  fields: Record<string, unknown>;
}

type Fields = Record<string, unknown>;

function fieldText(fields: Fields, ...keys: string[]): string {
  for (const key of keys) {
    const value = fields[key];
    if (typeof value === "string") return value;
    if (typeof value === "number" || typeof value === "boolean") return String(value);
  }
  return "";
}

function fieldFlag(fields: Fields, ...keys: string[]): boolean {
  for (const key of keys) {
    const value = fields[key];
    if (value === undefined || value === null) continue;
    if (value === true || value === 1) return true;
    if (typeof value === "string") return ["true", "yes", "on", "1"].includes(value.toLowerCase());
    return false;
  }
  return false;
}

function fieldDisplay(fields: Fields, ...keys: string[]): string {
  for (const key of keys) {
    const value = fields[key];
    if (value === undefined || value === null || value === "") continue;
    if (Array.isArray(value)) return value.length ? value.map(String).join(", ") : "—";
    if (typeof value === "object") continue;
    return String(value);
  }
  return "—";
}

function fieldList(fields: Fields, ...keys: string[]): unknown[] {
  for (const key of keys) {
    const value = fields[key];
    if (Array.isArray(value)) return value;
  }
  return [];
}

// The Maud build form needs every field resent, so the Clean Cache switch replays the
// current build settings from `fields` with only no_cache toggled.
function buildEntries(fields: Fields, cleanCache: boolean): [string, string][] {
  const entries: [string, string][] = [
    ["build_type", fieldText(fields, "buildType", "build_type") || "auto"],
    ["dockerfile", fieldText(fields, "dockerfile")],
    ["context", fieldText(fields, "dockerContextPath", "context", "dockerContext")],
    ["stage", fieldText(fields, "dockerBuildStage", "stage")],
    ["publish", fieldText(fields, "publishDirectory", "publish")],
    ["railpack", fieldText(fields, "railpackVersion", "railpack")],
    ["heroku", fieldText(fields, "herokuVersion", "heroku")],
  ];
  if (fieldFlag(fields, "isStaticSpa", "spa")) entries.push(["spa", "yes"]);
  if (fieldFlag(fields, "createEnvFile", "env_file")) entries.push(["env_file", "yes"]);
  if (fieldFlag(fields, "services")) entries.push(["services", "yes"]);
  if (cleanCache) entries.push(["no_cache", "yes"]);
  entries.push(["build_args", fieldText(fields, "buildArgs", "build_args")]);
  entries.push(["build_secrets", fieldText(fields, "buildSecrets", "build_secrets")]);
  return entries;
}

const PROVIDERS = [
  { label: "Github", value: "github" },
  { label: "Gitlab", value: "gitlab" },
  { label: "Bitbucket", value: "bitbucket" },
  { label: "Gitea", value: "gitea" },
  { label: "Docker", value: "docker" },
  { label: "Git", value: "git" },
  { label: "Drop", value: "drop" },
];

const OWN_SOURCES = new Set(["git", "docker", "drop"]);
const PROVIDER_KINDS = new Set(["github", "gitlab", "bitbucket", "gitea"]);

function providerLabel(sourceType: string): string {
  return PROVIDERS.find((p) => p.value === sourceType)?.label ?? sourceType;
}

function providerRepo(sourceType: string, fields: Fields): { repo: string; branch: string } {
  const keys: Record<string, { owner: string; repo: string; branch: string }> = {
    github: { owner: "owner", repo: "repository", branch: "branch" },
    gitlab: { owner: "gitlabOwner", repo: "gitlabRepository", branch: "gitlabBranch" },
    gitea: { owner: "giteaOwner", repo: "giteaRepository", branch: "giteaBranch" },
    bitbucket: { owner: "bitbucketOwner", repo: "bitbucketRepository", branch: "bitbucketBranch" },
  };
  const found = keys[sourceType];
  if (!found) return { repo: "", branch: "" };
  const owner = fieldText(fields, found.owner, "owner");
  const repo = fieldText(fields, found.repo, "repository");
  const branch = fieldText(fields, found.branch, "branch");
  return { repo: owner && repo ? `${owner}/${repo}` : repo || owner, branch };
}

function sourceRepo(sourceType: string, fields: Fields): string {
  if (PROVIDER_KINDS.has(sourceType)) return providerRepo(sourceType, fields).repo;
  if (sourceType === "git") return fieldText(fields, "customGitUrl");
  if (sourceType === "docker") return fieldText(fields, "dockerImage");
  if (sourceType === "drop") return "Uploaded zip file";
  return "";
}

const dotClass: Record<string, string> = {
  done: "bg-emerald-500",
  running: "bg-amber-500 animate-pulse",
  queued: "bg-amber-500 animate-pulse",
  error: "bg-red-500",
  failed: "bg-red-500",
  cancelled: "bg-yellow-500",
};

function StatusDot({ status }: { status: string }) {
  return (
    <span
      className={cn("absolute -top-1 -right-1 size-2.5 rounded-full ring-2 ring-background", dotClass[status] ?? "bg-muted-foreground/40")}
      aria-hidden
    />
  );
}

function SectionCard({
  title,
  description,
  children,
  className,
}: {
  title: string;
  description?: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={cn("rounded-xl border p-5", className)}>
      <h2 className="text-base font-semibold">{title}</h2>
      {description && <p className="mt-1 text-sm text-muted-foreground">{description}</p>}
      <div className="mt-4">{children}</div>
    </section>
  );
}

function FactRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-1.5 text-sm">
      <dt className="shrink-0 text-muted-foreground">{label}</dt>
      <dd className="min-w-0 font-medium break-all">{value}</dd>
    </div>
  );
}

function LinkOutCard({
  title,
  description,
  href,
  cta,
}: {
  title: string;
  description: string;
  href: string;
  cta: string;
}) {
  return (
    <SectionCard title={title} description={description}>
      <Button asChild variant="outline">
        <a href={href}>
          {cta}
          <ExternalLink className="size-4" />
        </a>
      </Button>
    </SectionCard>
  );
}

const LINK_TABS: {
  value: string;
  label: string;
  title: string;
  description: string;
  cta: string;
  path: (base: string, spaBase: string, id: string) => string;
}[] = [
  {
    value: "deployments",
    label: "Deployments",
    title: "Deployments",
    description: "Deployment jobs for all services. Search deployments by this application's name.",
    cta: "Open deployments",
    path: () => "/jobs",
  },
  {
    value: "preview-deployments",
    label: "Preview Deployments",
    title: "Preview Deployments",
    description: "Automatic preview deployments for pull requests, when enabled.",
    cta: "Open preview deployments",
    path: (_base: string, spaBase: string) => `${spaBase}/previews`,
  },
  {
    value: "logs",
    label: "Logs",
    title: "Logs",
    description: "Runtime logs of this application's containers.",
    cta: "Open logs",
    path: (_base: string, _spaBase: string, id: string) => `/logs/service/application/${id}`,
  },
  {
    value: "patches",
    label: "Patches",
    title: "Patches",
    description: "Change files of the repository with every deployment, without a commit.",
    cta: "Open patches",
    path: (_base: string, spaBase: string) => `${spaBase}/patches`,
  },
  {
    value: "monitoring",
    label: "Monitoring",
    title: "Monitoring",
    description: "CPU, memory and network charts for this application.",
    cta: "Open monitoring",
    path: (_base: string, _spaBase: string, id: string) => `/monitoring/service/application/${id}`,
  },
];

const SELECT_CLS =
  "h-10 w-full rounded-md border border-input bg-transparent px-3 text-sm dark:bg-input/30";

interface GitAccountOption {
  id: string;
  label: string;
  kindId: string;
}

interface CatalogItem {
  name: string;
  visibility?: string;
}

function pickerText(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return "";
}

function accountListOf(d: unknown): Record<string, unknown>[] {
  if (Array.isArray(d)) return d as Record<string, unknown>[];
  if (d && typeof d === "object") {
    const o = d as Record<string, unknown>;
    for (const key of ["items", "gitAccounts", "accounts"]) {
      if (Array.isArray(o[key])) return o[key] as Record<string, unknown>[];
    }
  }
  return [];
}

function pickerAccountId(a: Record<string, unknown>): string {
  for (const key of ["id", "githubId", "gitlabId", "giteaId", "bitbucketId"]) {
    const v = pickerText(a[key]);
    if (v) return v;
  }
  return "";
}

function pickerAccountKind(a: Record<string, unknown>): { id: string; label: string } {
  const kind = a.kind;
  if (kind && typeof kind === "object") {
    const o = kind as Record<string, unknown>;
    const name = pickerText(o.name);
    const id = pickerText(o.id) || name;
    return { id: id.toLowerCase(), label: name || pickerText(o.id) };
  }
  const kindText = pickerText(kind);
  const kindName = pickerText(a.kindName);
  return { id: (kindText || kindName).toLowerCase(), label: kindName || kindText };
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

// Same request deploy.js makes; /deploy/catalog is absolute.
async function fetchCatalog(params: URLSearchParams, signal: AbortSignal) {
  const res = await fetch(`/deploy/catalog?${params}`, { credentials: "same-origin", signal });
  if (res.redirected || res.url.includes("/login")) {
    throw new Error("Sign in again to load this list.");
  }
  if (!res.ok) throw new Error("Account unavailable. Check access.");
  return (await res.json()) as { items?: CatalogItem[]; more?: boolean; default?: string };
}

function isAbortError(e: unknown): boolean {
  return (e as { name?: string } | null)?.name === "AbortError";
}

function pickerRepository(sourceType: string, fields: Fields): string {
  if (sourceType === "git") return fieldText(fields, "customGitUrl", "repository");
  // service_path in git.rs: GitLab stores the full namespace, Bitbucket the owner/slug pair.
  if (sourceType === "gitlab") {
    const path = fieldText(fields, "gitlabPathNamespace");
    if (path) return path;
  }
  if (sourceType === "bitbucket") {
    const slug = fieldText(fields, "bitbucketRepositorySlug");
    const owner = fieldText(fields, "bitbucketOwner", "owner");
    if (slug) return owner ? `${owner}/${slug}` : slug;
  }
  const columns: Record<string, { owner: string[]; repo: string[] }> = {
    github: { owner: ["owner", "githubOwner"], repo: ["repository", "githubRepository"] },
    gitlab: { owner: ["gitlabOwner", "owner"], repo: ["gitlabRepository", "repository"] },
    gitea: { owner: ["giteaOwner", "owner"], repo: ["giteaRepository", "repository"] },
    bitbucket: { owner: ["bitbucketOwner", "owner"], repo: ["bitbucketRepository", "repository"] },
  };
  const found = columns[sourceType];
  if (found) {
    const owner = fieldText(fields, ...found.owner);
    const repo = fieldText(fields, ...found.repo);
    if (owner && repo) return `${owner}/${repo}`;
    if (repo || owner) return repo || owner;
  }
  return fieldText(fields, `${sourceType}Repository`, "repository");
}

function pickerBranch(sourceType: string, fields: Fields): string {
  if (sourceType === "git") return fieldText(fields, "customGitBranch", "branch");
  return fieldText(fields, `${sourceType}Branch`, "branch");
}

function pickerFolder(sourceType: string, fields: Fields): string {
  const columns: Record<string, string> = {
    github: "buildPath",
    gitlab: "gitlabBuildPath",
    gitea: "giteaBuildPath",
    bitbucket: "bitbucketBuildPath",
  };
  const keys = [
    `${sourceType}Folder`,
    columns[sourceType] ?? "",
    "folder",
    sourceType === "git" ? "customGitBuildPath" : "",
    "buildPath",
  ].filter(Boolean);
  return fieldText(fields, ...keys);
}

function pickerAccount(sourceType: string, fields: Fields): string {
  if (PROVIDER_KINDS.has(sourceType)) return fieldText(fields, `${sourceType}Id`, "account", "accountId");
  return fieldText(fields, "account", "accountId", "gitAccountId");
}

// git.rs choose_page splits this across a GET stage (account, repository) and a POST stage
// (hidden account/repository, branch, folder, trigger, submodules); inline, one POST carries all of them.
function GitRepoPicker({
  base,
  sourceType,
  fields,
  onSaved,
}: {
  base: string;
  sourceType: string;
  fields: Fields;
  onSaved: () => void | Promise<void>;
}) {
  const [account, setAccount] = useState(() => pickerAccount(sourceType, fields));
  const [repository, setRepository] = useState(() => pickerRepository(sourceType, fields));
  const [branch, setBranch] = useState(() => pickerBranch(sourceType, fields));
  const [folder, setFolder] = useState(() => pickerFolder(sourceType, fields));
  const [trigger, setTrigger] = useState(() =>
    fieldText(fields, "triggerType", "trigger") === "tag" ? "tag" : "push"
  );
  const [submodules, setSubmodules] = useState(() => fieldFlag(fields, "enableSubmodules"));
  const [repoItems, setRepoItems] = useState<CatalogItem[]>([]);
  const [repoMsg, setRepoMsg] = useState("");
  const [repoOpen, setRepoOpen] = useState(false);
  const [branchItems, setBranchItems] = useState<CatalogItem[]>([]);
  const [branchMsg, setBranchMsg] = useState("");
  const [branchOpen, setBranchOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState("");

  const repoTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const repoAbort = useRef<AbortController | null>(null);
  const branchTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const branchAbort = useRef<AbortController | null>(null);
  const accountRef = useRef(account);
  accountRef.current = account;

  const accountsQuery = useQuery({
    queryKey: ["service-git-accounts"],
    queryFn: async (): Promise<GitAccountOption[]> => {
      const d = await fetchJsonOrNull("/api/settings/git-accounts");
      return accountListOf(d)
        .filter((a) => a.ready !== false)
        .map((a) => {
          const kind = pickerAccountKind(a);
          const name = pickerText(a.name);
          return {
            id: pickerAccountId(a),
            label: name && kind.label ? `${name} (${kind.label})` : name || kind.label,
            kindId: kind.id,
          };
        })
        .filter((a) => a.id);
    },
  });
  const accounts = accountsQuery.data ?? [];

  useEffect(() => {
    const list = accountsQuery.data;
    if (!list?.length) return;
    if (list.some((a) => a.id === account)) return;
    const prefilled = pickerAccount(sourceType, fields);
    setAccount(list.find((a) => a.id === prefilled)?.id ?? list[0].id);
  }, [account, accountsQuery.data, fields, sourceType]);

  useEffect(
    () => () => {
      clearTimeout(repoTimer.current);
      clearTimeout(branchTimer.current);
      repoAbort.current?.abort();
      branchAbort.current?.abort();
    },
    []
  );

  const loadRepos = useCallback((q: string, immediate = false) => {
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
        if (isAbortError(e) || controller.signal.aborted) return;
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
        if (isAbortError(e) || controller.signal.aborted) return;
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
    setRepoItems([]);
    setBranchItems([]);
    setRepoMsg("");
    setBranchMsg("");
    setRepoOpen(false);
    setBranchOpen(false);
  };

  const onRepositoryChange = (v: string) => {
    setRepository(v);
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

  const selectedAccount = accounts.find((a) => a.id === account);
  const showTrigger =
    selectedAccount?.kindId === "github" || (!selectedAccount?.kindId && sourceType === "github");

  const submit = async () => {
    if (submitting) return;
    setSubmitting(true);
    setSubmitError("");
    const entries: [string, string][] = [
      ["account", account],
      ["repository", repository.trim()],
      ["branch", branch.trim()],
      ["folder", folder.trim()],
    ];
    if (showTrigger) entries.push(["trigger", trigger]);
    if (submodules) entries.push(["submodules", "yes"]);
    try {
      await postForm(`${base}/repository`, entries);
      toast("Repository saved");
      await onSaved();
    } catch {
      setSubmitError("Could not save this repository. Check the account and retry.");
      toast("Something went wrong. Please try again.");
    } finally {
      setSubmitting(false);
    }
  };

  if (accountsQuery.isPending) {
    return <p className="text-sm text-muted-foreground">Loading Git accounts…</p>;
  }

  if (accounts.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        No Git account is connected.{" "}
        <a href="/git-accounts" className="underline underline-offset-4">
          Connect one
        </a>{" "}
        first.
      </p>
    );
  }

  return (
    <form
      method="post"
      action={`${base}/repository`}
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
      className="flex flex-col gap-4"
    >
      <label className="flex flex-col gap-1.5 text-sm font-medium">
        Account
        <select
          name="account"
          aria-label="Account"
          value={account}
          onChange={(e) => onAccountChange(e.target.value)}
          disabled={submitting}
          required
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
            value={repository}
            onChange={(e) => onRepositoryChange(e.target.value)}
            onFocus={() => account && loadRepos(repository, true)}
            required
            autoCapitalize="off"
            autoComplete="off"
            spellCheck={false}
            placeholder="owner/name"
            disabled={submitting}
          />
        </label>
        {account && repoOpen && repoItems.length > 0 && (
          <div role="listbox" aria-label="Repositories" className="max-h-64 overflow-y-auto rounded-md border">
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
                  <span className="shrink-0 text-xs text-muted-foreground">{item.visibility}</span>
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
            name="branch"
            value={branch}
            onChange={(e) => onBranchChange(e.target.value)}
            onFocus={() => account && repository && loadBranches(repository, branch, true, true)}
            required
            autoComplete="off"
            autoCapitalize="off"
            placeholder="Default branch"
            disabled={submitting}
          />
        </label>
        {account && branchOpen && branchItems.length > 0 && (
          <div role="listbox" aria-label="Branches" className="max-h-64 overflow-y-auto rounded-md border">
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
                  <span className="shrink-0 text-xs text-muted-foreground">{item.visibility}</span>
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

      <label className="flex flex-col gap-1.5 text-sm font-medium">
        Folder in the repository
        <Input
          name="folder"
          value={folder}
          onChange={(e) => setFolder(e.target.value)}
          autoCapitalize="off"
          placeholder="/"
          disabled={submitting}
        />
      </label>

      {showTrigger && (
        <label className="flex flex-col gap-1.5 text-sm font-medium">
          Deploy by itself
          <select
            name="trigger"
            aria-label="Deploy by itself"
            value={trigger}
            onChange={(e) => setTrigger(e.target.value)}
            disabled={submitting}
            className={SELECT_CLS}
          >
            <option value="push">When someone pushes to the branch</option>
            <option value="tag">When a tag is created</option>
          </select>
        </label>
      )}

      <div className="flex items-center justify-between gap-2 rounded-md border px-4 py-2">
        <span className="text-sm font-medium">Include submodules</span>
        <Switch
          aria-label="Include submodules"
          name="submodules"
          value="yes"
          checked={submodules}
          disabled={submitting}
          onCheckedChange={setSubmodules}
        />
      </div>

      {submitError && (
        <p
          role="alert"
          className="rounded-md border border-destructive/50 bg-destructive/10 px-3 py-2 text-sm text-destructive"
        >
          {submitError}
        </p>
      )}

      <div>
        <Button type="submit" disabled={submitting || !account}>
          {submitting ? <Loader2 className="size-4 animate-spin" /> : null}
          Use this repository
        </Button>
      </div>
    </form>
  );
}

export function ServiceAppPage() {
  const { id } = useParams({ from: "/services/application/$id" });
  const { data, isPending, refetch } = useQuery({
    queryKey: ["service", "application", id],
    queryFn: () => apiGet(`/api/services/application/${id}`) as Promise<ServiceAppData>,
  });
  const [tab, setTab] = useState("general");
  const [busy, setBusy] = useState("");
  const [envText, setEnvText] = useState<string | null>(null);
  const [nameText, setNameText] = useState<string | null>(null);
  const [descriptionText, setDescriptionText] = useState<string | null>(null);
  const [domainHost, setDomainHost] = useState("");
  const [domainPort, setDomainPort] = useState("3000");
  const [domainHttps, setDomainHttps] = useState("letsencrypt");
  const [domainPath, setDomainPath] = useState("/");
  const [domainInternal, setDomainInternal] = useState("/");
  const [domainStrip, setDomainStrip] = useState(false);

  if (isPending) {
    return (
      <PageFrame>
        <div className="flex min-h-[50vh] items-center justify-center gap-2 text-sm text-muted-foreground">
          <span>Loading...</span>
          <Loader2 className="size-4 animate-spin" />
        </div>
      </PageFrame>
    );
  }

  if (!data) {
    return (
      <PageFrame>
        <p className="text-sm text-muted-foreground">Could not load this application.</p>
      </PageFrame>
    );
  }

  const fields = data.fields ?? {};
  const base = `/applications/${data.id}`;
  const sourceType = data.sourceType;
  const stopped = data.status === "idle" || data.status === "";
  const isProvider = PROVIDER_KINDS.has(sourceType);
  const { branch: providerBranch } = providerRepo(sourceType, fields);
  const envValue = envText ?? fieldText(fields, "env");
  const nameValue = nameText ?? data.name;
  const descriptionValue = descriptionText ?? fieldText(fields, "description");
  const mounts = fieldList(fields, "mounts");
  const mountCount = Array.isArray(fields.mounts)
    ? String(mounts.length)
    : typeof fields.mountCount === "number"
      ? String(fields.mountCount)
      : "—";
  const networkNames = fieldList(fields, "networks", "networkNames")
    .map(String)
    .join(", ");
  const networkIds = fieldList(fields, "networkIds").map(String).join(", ");
  const domains = fieldList(fields, "domains").filter(
    (d): d is Record<string, unknown> => typeof d === "object" && d !== null
  );

  async function act(name: string, path: string, entries: [string, string][], success: string) {
    setBusy(name);
    try {
      await postForm(path, entries);
      toast(success);
      await refetch();
    } catch {
      toast("Something went wrong. Please try again.");
    } finally {
      setBusy("");
    }
  }

  const switchRow = (
    label: string,
    ariaLabel: string,
    checked: boolean,
    onChange: (enabled: boolean) => void
  ) => (
    <div className="flex items-center justify-between gap-2 rounded-md border px-4 py-2">
      <span className="text-sm font-medium">{label}</span>
      <Switch aria-label={ariaLabel} checked={checked} disabled={busy !== ""} onCheckedChange={onChange} />
    </div>
  );

  const buildRows: [string, string][] = [
    ["Build type", fieldDisplay(fields, "buildType", "build_type")],
    ["Dockerfile", fieldDisplay(fields, "dockerfile")],
    ["Docker context", fieldDisplay(fields, "dockerContextPath", "context")],
    ["Build stage", fieldDisplay(fields, "dockerBuildStage", "stage")],
    ["Publish directory", fieldDisplay(fields, "publishDirectory", "publish")],
    ["Railpack version", fieldDisplay(fields, "railpackVersion", "railpack")],
    ["Heroku version", fieldDisplay(fields, "herokuVersion", "heroku")],
    ["Single-page app", fieldFlag(fields, "isStaticSpa", "spa") ? "Yes" : "No"],
    ["Create .env file", fieldFlag(fields, "createEnvFile", "env_file") ? "Yes" : "No"],
    ["Clean cache", fieldFlag(fields, "cleanCache") ? "Yes" : "No"],
    ["Build arguments", fieldText(fields, "buildArgs", "build_args") ? "Set" : "Not set"],
    ["Build secrets", fieldText(fields, "buildSecrets", "build_secrets") ? "Set" : "Not set"],
  ];
  if (fields.services !== undefined) {
    buildRows.splice(9, 0, ["Automatic services", fieldFlag(fields, "services") ? "Yes" : "No"]);
  }

  return (
    <PageFrame>
      <div className="flex flex-wrap items-center gap-3">
        <div className="relative flex size-12 shrink-0 items-center justify-center rounded-xl border">
          <Globe className="size-6 text-muted-foreground" />
          <StatusDot status={data.status} />
        </div>
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-xl font-semibold">{data.name}</h1>
          <p className="truncate text-sm text-muted-foreground">{data.appName}</p>
        </div>
        <span className="inline-flex items-center rounded-full border px-3 py-1 text-sm font-medium">{data.server}</span>
        <div className="flex items-center gap-1">
          <Button asChild variant="ghost" size="icon" title="Configure source" aria-label="Configure source">
            <a href={`${base}#source`}>
              <Pencil className="size-4" />
            </a>
          </Button>
          <Button asChild variant="ghost" size="icon" title="Name and place" aria-label="Name and place">
            <a href={`${base}#advanced`}>
              <ArrowRightLeft className="size-4" />
            </a>
          </Button>
          <Button
            asChild
            variant="ghost"
            size="icon"
            className="text-muted-foreground hover:text-destructive"
            title="Delete"
            aria-label="Delete"
          >
            <a href={`${base}#advanced`}>
              <Trash2 className="size-4" />
            </a>
          </Button>
        </div>
      </div>

      <Tabs value={tab} onValueChange={setTab} className="flex flex-col gap-6">
        <TabsList>
          <TabsTrigger value="general">General</TabsTrigger>
          <TabsTrigger value="environment">Environment</TabsTrigger>
          <TabsTrigger value="domains">Domains</TabsTrigger>
          {LINK_TABS.map((t) => (
            <TabsTrigger key={t.value} value={t.value}>
              {t.label}
            </TabsTrigger>
          ))}
          <TabsTrigger value="advanced">Advanced</TabsTrigger>
        </TabsList>

        <TabsContent value="general" className="flex flex-col gap-6">
          <SectionCard title="Deploy Settings">
            <div className="grid grid-cols-2 gap-4 lg:flex lg:flex-row lg:flex-wrap">
              <Button
                disabled={busy !== ""}
                title="Downloads the source code and performs a complete build"
                onClick={() => void act("deploy", `${base}/deploy`, [], "Deployment started")}
              >
                {busy === "deploy" ? <Loader2 className="size-4 animate-spin" /> : <Rocket className="size-4" />}
                Deploy
              </Button>
              <Button
                variant="secondary"
                disabled={busy !== ""}
                title="Reload the application without rebuilding it"
                onClick={() => void act("reload", `${base}/restart`, [], "Application reloaded")}
              >
                {busy === "reload" ? <Loader2 className="size-4 animate-spin" /> : <RefreshCcw className="size-4" />}
                Reload
              </Button>
              {stopped ? (
                <Button
                  variant="secondary"
                  disabled={busy !== ""}
                  title="Start the application (requires a previous successful build)"
                  onClick={() => void act("start", `${base}/start`, [], "Application started")}
                >
                  {busy === "start" ? <Loader2 className="size-4 animate-spin" /> : <Play className="size-4" />}
                  Start
                </Button>
              ) : (
                <Button
                  variant="destructive"
                  disabled={busy !== ""}
                  title="Stop the currently running application"
                  onClick={() => void act("stop", `${base}/stop`, [], "Application stopped")}
                >
                  {busy === "stop" ? <Loader2 className="size-4 animate-spin" /> : <Ban className="size-4" />}
                  Stop
                </Button>
              )}
              <Button asChild variant="outline" className="col-span-2 lg:col-span-1">
                <a href={`/servers/${data.serverId || "local"}/terminal`}>
                  <Terminal className="size-4" />
                  Open Terminal
                </a>
              </Button>
              {switchRow("Autodeploy", "Toggle autodeploy", fieldFlag(fields, "autoDeploy", "auto_deploy"), (enabled) =>
                // The handler reads the presence of `on`, so turning it off omits the field.
                void act("autodeploy", `${base}/auto`, enabled ? [["on", "yes"]] : [], enabled ? "Autodeploy on" : "Autodeploy off")
              )}
              {switchRow("Clean Cache", "Toggle clean cache", fieldFlag(fields, "cleanCache"), (enabled) =>
                void act("clean-cache", `${base}/build`, buildEntries(fields, enabled), "Clean Cache Updated")
              )}
            </div>
          </SectionCard>

          <SectionCard title="Provider" description="Select the source of your code">
            <div className="flex flex-col gap-4">
              <nav aria-label="Provider" className="flex flex-wrap gap-2">
                {PROVIDERS.map((provider) => {
                  if (provider.value === sourceType) {
                    return (
                      <span
                        key={provider.value}
                        aria-current="page"
                        className="inline-flex h-9 items-center rounded-md border bg-muted px-3 text-sm font-medium"
                      >
                        {provider.label}
                      </span>
                    );
                  }
                  if (OWN_SOURCES.has(provider.value)) {
                    return (
                      <Button
                        key={provider.value}
                        variant="outline"
                        size="sm"
                        disabled={busy !== ""}
                        onClick={() =>
                          void act("source", `${base}/source`, [["source", provider.value]], "Source updated")
                        }
                      >
                        {provider.label}
                      </Button>
                    );
                  }
                  return (
                    <Button key={provider.value} asChild variant="outline" size="sm">
                      <a href={`${base}/repository`}>{provider.label}</a>
                    </Button>
                  );
                })}
              </nav>

              {isProvider || sourceType === "git" ? (
                <GitRepoPicker
                  key={`${sourceType}:${pickerRepository(sourceType, fields)}:${pickerBranch(sourceType, fields)}`}
                  base={base}
                  sourceType={sourceType}
                  fields={fields}
                  onSaved={async () => {
                    await refetch();
                  }}
                />
              ) : sourceType === "docker" ? (
                <div className="flex flex-col gap-3">
                  <dl>
                    <FactRow label="Docker image" value={fieldDisplay(fields, "dockerImage")} />
                    {fieldText(fields, "registryUrl") && <FactRow label="Registry" value={fieldText(fields, "registryUrl")} />}
                  </dl>
                  <div>
                    <Button asChild variant="outline">
                      <a href={`${base}#source`}>Edit Docker source</a>
                    </Button>
                  </div>
                </div>
              ) : sourceType === "drop" ? (
                <div className="flex flex-col gap-3">
                  <p className="text-sm text-muted-foreground">This application runs from an uploaded zip file.</p>
                  <div>
                    <Button asChild variant="outline">
                      <a href={`${base}#source`}>Edit source</a>
                    </Button>
                  </div>
                </div>
              ) : (
                <div className="flex flex-col gap-3">
                  <p className="text-sm text-muted-foreground">This application uses {sourceType} as its source.</p>
                  <div>
                    <Button asChild variant="outline">
                      <a href={`${base}#source`}>Edit source</a>
                    </Button>
                  </div>
                </div>
              )}
            </div>
          </SectionCard>
        </TabsContent>

        <TabsContent value="environment" className="flex flex-col gap-6">
          <SectionCard
            title="Environment variables"
            description="One NAME=value per line. Use ${project.NAME} or ${environment.NAME} for shared variables."
          >
            <div className="flex flex-col gap-3">
              <textarea
                aria-label="Environment variables"
                value={envValue}
                onChange={(e) => setEnvText(e.target.value)}
                spellCheck={false}
                className="min-h-64 w-full rounded-md border border-input bg-transparent px-3 py-2 font-mono text-sm shadow-xs transition-[color,box-shadow] outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50 dark:bg-input/30"
              />
              <div>
                <Button
                  disabled={busy !== ""}
                  onClick={() => void act("env", `${base}/env`, [["env", envValue]], "Environment variables saved")}
                >
                  {busy === "env" ? <Loader2 className="size-4 animate-spin" /> : null}
                  Save variables
                </Button>
              </div>
            </div>
          </SectionCard>
        </TabsContent>

        <TabsContent value="domains" className="flex flex-col gap-6">
          <SectionCard
            title="Domains"
            description="Public addresses that route traffic to this application. Leave the domain empty for a free test address."
          >
            <div className="flex flex-col gap-4">
              {domains.length === 0 ? (
                <p className="text-sm text-muted-foreground">No domains yet.</p>
              ) : (
                <ul className="flex flex-col gap-3">
                  {domains.map((d) => {
                    const domainId = fieldText(d, "domainId");
                    const enabled = fieldFlag(d, "enabled");
                    const https = fieldFlag(d, "https");
                    const host = fieldText(d, "host");
                    const path = fieldText(d, "path") || "/";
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
                            Port {fieldDisplay(d, "port")} · {https ? "HTTPS" : "HTTP only"} · {enabled ? "Active" : "Off"}
                          </p>
                        </div>
                        {domainId && (
                          <Button
                            variant="outline"
                            size="sm"
                            disabled={busy !== ""}
                            onClick={() =>
                              void act(`domain-${domainId}`, `${base}/domains/${domainId}/delete`, [], "Domain deleted")
                            }
                          >
                            {busy === `domain-${domainId}` ? (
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

              <form
                method="post"
                action={`${base}/domains`}
                onSubmit={(e) => {
                  e.preventDefault();
                  const entries: [string, string][] = [
                    ["host", domainHost.trim()],
                    ["port", domainPort.trim() || "3000"],
                    ["https", domainHttps],
                    ["path", domainPath.trim() || "/"],
                    ["internal", domainInternal.trim() || "/"],
                  ];
                  if (domainStrip) entries.push(["strip", "yes"]);
                  void act("domain-add", `${base}/domains`, entries, "Domain added");
                }}
                className="flex flex-col gap-4"
              >
                <div className="grid gap-4 sm:grid-cols-2">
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
                      disabled={busy !== ""}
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
                      disabled={busy !== ""}
                    />
                  </label>
                  <label className="flex flex-col gap-1.5 text-sm font-medium">
                    HTTPS
                    <select
                      name="https"
                      aria-label="HTTPS"
                      value={domainHttps}
                      onChange={(e) => setDomainHttps(e.target.value)}
                      disabled={busy !== ""}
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
                      disabled={busy !== ""}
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
                      disabled={busy !== ""}
                    />
                  </label>
                </div>

                <div className="flex items-center justify-between gap-2 rounded-md border px-4 py-2">
                  <span className="text-sm font-medium">Remove that path before the application sees it</span>
                  <Switch
                    aria-label="Remove that path before the application sees it"
                    checked={domainStrip}
                    disabled={busy !== ""}
                    onCheckedChange={setDomainStrip}
                  />
                </div>

                <div>
                  <Button type="submit" disabled={busy !== ""}>
                    {busy === "domain-add" ? <Loader2 className="size-4 animate-spin" /> : null}
                    Add domain
                  </Button>
                </div>
              </form>

              <a href={`${base}/domains`} className="text-sm text-muted-foreground underline-offset-4 hover:underline">
                Edit, check DNS, password protection and redirects in the classic UI
              </a>
            </div>
          </SectionCard>
        </TabsContent>

        {LINK_TABS.map((t) => (
          <TabsContent key={t.value} value={t.value}>
            <LinkOutCard title={t.title} description={t.description} href={t.path(base, `/services/application/${data.id}`, data.id)} cta={t.cta} />
          </TabsContent>
        ))}

        <TabsContent value="advanced" className="flex flex-col gap-6">
          <SectionCard title="Source">
            <dl>
              <FactRow label="Provider" value={providerLabel(sourceType)} />
              {sourceRepo(sourceType, fields) && <FactRow label="Repository" value={sourceRepo(sourceType, fields)} />}
              {isProvider && providerBranch && <FactRow label="Branch" value={providerBranch} />}
              {sourceType === "git" && fieldText(fields, "customGitBranch") && (
                <FactRow label="Branch" value={fieldText(fields, "customGitBranch")} />
              )}
            </dl>
          </SectionCard>

          <SectionCard title="Build">
            <dl>
              {buildRows.map(([label, value]) => (
                <FactRow key={label} label={label} value={value} />
              ))}
            </dl>
          </SectionCard>

          <SectionCard title="Storage">
            <dl>
              <FactRow label="Mounts" value={mountCount} />
            </dl>
          </SectionCard>

          <SectionCard title="Networks">
            <dl>
              <FactRow label="Networks" value={networkNames || networkIds || "—"} />
            </dl>
          </SectionCard>

          <SectionCard title="Resources">
            <dl>
              <FactRow label="Replicas" value={fieldDisplay(fields, "replicas")} />
              <FactRow label="Memory limit" value={fieldDisplay(fields, "memoryLimit")} />
              <FactRow label="Memory reservation" value={fieldDisplay(fields, "memoryReservation")} />
              <FactRow label="CPU limit" value={fieldDisplay(fields, "cpuLimit")} />
              <FactRow label="CPU reservation" value={fieldDisplay(fields, "cpuReservation")} />
            </dl>
          </SectionCard>

          <SectionCard title="Name and place">
            <div className="flex flex-col gap-3">
              <label className="flex flex-col gap-1.5 text-sm">
                Name
                <Input value={nameValue} onChange={(e) => setNameText(e.target.value)} maxLength={100} required />
              </label>
              <label className="flex flex-col gap-1.5 text-sm">
                Description
                <Input value={descriptionValue} onChange={(e) => setDescriptionText(e.target.value)} maxLength={500} />
              </label>
              <div>
                <Button
                  disabled={busy !== ""}
                  onClick={() =>
                    void act(
                      "rename",
                      `${base}/rename`,
                      [
                        ["name", nameValue],
                        ["description", descriptionValue],
                        ["environment", data.environment.id],
                      ],
                      "Saved"
                    )
                  }
                >
                  {busy === "rename" ? <Loader2 className="size-4 animate-spin" /> : null}
                  Save
                </Button>
              </div>
            </div>
          </SectionCard>

          <SectionCard title="Danger zone" className="border-destructive/40">
            <div className="flex flex-col gap-3">
              <p className="text-sm text-muted-foreground">Deleting this application stops it and removes its configuration.</p>
              <div>
                <Button asChild variant="destructive">
                  <a href={`${base}#advanced`}>Delete application</a>
                </Button>
              </div>
            </div>
          </SectionCard>
        </TabsContent>
      </Tabs>
    </PageFrame>
  );
}
