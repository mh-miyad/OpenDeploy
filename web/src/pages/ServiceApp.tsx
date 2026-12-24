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
import { useState, type ReactNode } from "react";
import { PageFrame } from "@/components/layout/AppShell";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { toast } from "@/components/ui/sonner";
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

const LINK_TABS = [
  {
    value: "domains",
    label: "Domains",
    title: "Domains",
    description: "Public addresses that route traffic to this application.",
    cta: "Open domains",
    path: (base: string) => `${base}/domains`,
  },
  {
    value: "deployments",
    label: "Deployments",
    title: "Deployments",
    description: "Deployment history for this application, with status and logs.",
    cta: "Open deployments",
    path: (base: string) => base,
  },
  {
    value: "preview-deployments",
    label: "Preview Deployments",
    title: "Preview Deployments",
    description: "Automatic preview deployments for pull requests, when enabled.",
    cta: "Open preview deployments",
    path: (base: string) => `${base}/previews`,
  },
  {
    value: "logs",
    label: "Logs",
    title: "Logs",
    description: "Runtime logs of this application's containers.",
    cta: "Open logs",
    path: (base: string) => `${base}/logs`,
  },
  {
    value: "patches",
    label: "Patches",
    title: "Patches",
    description: "Change files of the repository with every deployment, without a commit.",
    cta: "Open patches",
    path: (base: string) => `${base}/patches`,
  },
  {
    value: "monitoring",
    label: "Monitoring",
    title: "Monitoring",
    description: "CPU, memory and network charts for this application.",
    cta: "Open monitoring",
    path: (base: string) => `${base}/monitoring`,
  },
];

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
  const { repo: providerRepoPath, branch: providerBranch } = providerRepo(sourceType, fields);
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

              {isProvider ? (
                <div className="flex flex-col gap-3">
                  {providerRepoPath ? (
                    <dl>
                      <FactRow label="Repository" value={providerRepoPath} />
                      {providerBranch && <FactRow label="Branch" value={providerBranch} />}
                    </dl>
                  ) : (
                    <p className="text-sm text-muted-foreground">No repository has been chosen yet.</p>
                  )}
                  <div>
                    <Button asChild variant="outline">
                      <a href={`${base}/repository`}>Choose a repository</a>
                    </Button>
                  </div>
                </div>
              ) : sourceType === "git" ? (
                <div className="flex flex-col gap-3">
                  <dl>
                    <FactRow label="Repository address" value={fieldDisplay(fields, "customGitUrl")} />
                    <FactRow label="Branch" value={fieldDisplay(fields, "customGitBranch")} />
                    {fieldText(fields, "customGitBuildPath") && (
                      <FactRow label="Folder" value={fieldText(fields, "customGitBuildPath")} />
                    )}
                  </dl>
                  <div>
                    <Button asChild variant="outline">
                      <a href={`${base}#source`}>Edit Git source</a>
                    </Button>
                  </div>
                </div>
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

        {LINK_TABS.map((t) => (
          <TabsContent key={t.value} value={t.value}>
            <LinkOutCard title={t.title} description={t.description} href={t.path(base)} cta={t.cta} />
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
