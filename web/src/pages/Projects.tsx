import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { ArrowRight, ChevronLeft, ChevronRight, FolderInput, FolderKanban, LayoutGrid, List, Plus, Search } from "lucide-react";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { PageFrame, useMeQuery } from "@/components/layout/AppShell";
import { ProjectActions } from "@/components/projects/ProjectActions";
import { StatusDot } from "@/components/shared";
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
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { apiGet, postForm } from "@/lib/api";
import { cn, relative } from "@/lib/utils";

interface Tag {
  id: string;
  name: string;
  color: string;
}

interface ServiceSummary {
  id: string;
  kind: string;
  name: string;
  status: string;
}

interface Project {
  id: string;
  name: string;
  description: string;
  environments: number;
  tags: Tag[];
  services: number;
  applications: number;
  databases: number;
  compose: number;
  done: number;
  error: number;
  running: number;
  serviceSummaries: ServiceSummary[];
  createdEpoch: number;
  lastDeployAt: string;
}

interface RecentJob {
  id: string;
  title: string;
  status: string;
  project: string | null;
  durationSeconds: number | null;
  startedEpoch: number;
}

const PAGE_SIZE = 16;

function formatDuration(seconds: number | null) {
  if (seconds == null || !Number.isFinite(seconds)) return "—";
  const total = Math.round(seconds);
  return total < 60 ? `${total}s` : `${Math.floor(total / 60)}m ${String(total % 60).padStart(2, "0")}s`;
}

// Labels ported from Dokploy v0.32.0 dashboard/projects/status-dot.tsx
// (Apache-2.0); the dot itself is the shared StatusDot component.
const STATUS_LABEL: Record<string, string> = {
  done: "Healthy",
  running: "Deploying",
  error: "Failed",
  cancelled: "Cancelled",
  idle: "Idle",
};

type Health = "idle" | "running" | "done" | "error";

function getHealth(services: ServiceSummary[]): Health {
  if (services.some((s) => s.status === "error")) return "error";
  if (services.some((s) => s.status === "running")) return "running";
  if (services.some((s) => s.status === "done")) return "done";
  return "idle";
}

const MAX_CHIPS = 6;

function Stat({ label, value, hint, status }: { label: string; value: ReactNode; hint: string; status?: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-1 bg-card px-4 py-3">
      <span className="app-label">{label}</span>
      <div className="flex min-w-0 items-baseline gap-2">
        <span className="flex items-center gap-1.5 text-lg leading-none font-medium tabular-nums">
          {status && <StatusDot status={status} />}
          {value}
        </span>
        <span className="truncate text-xs text-muted-foreground/70">{hint}</span>
      </div>
    </div>
  );
}

export function ProjectsPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { q = "" } = useSearch({ from: "/projects" });
  const { data, isPending, isError, refetch } = useQuery({
    queryKey: ["projects"],
    queryFn: () => apiGet("/api/projects") as Promise<{ projects: Project[] }>,
  });
  const { data: jobsData } = useQuery({
    queryKey: ["jobs-recent"],
    queryFn: () => apiGet("/api/jobs?limit=5") as Promise<{ jobs: RecentJob[] }>,
  });
  const { data: serversData } = useQuery({
    queryKey: ["servers"],
    queryFn: () => apiGet("/api/servers") as Promise<{ servers: { id: string; status: string }[] }>,
  });
  const { data: me } = useMeQuery();
  const canCreate = Boolean(me?.permissions?.createProjects);
  const canDelete = Boolean(me?.permissions?.deleteProjects);
  const [searchInput, setSearchInput] = useState(q);
  const [sort, setSort] = useState("createdAt-desc");
  const [tagId, setTagId] = useState("");
  const [filter, setFilter] = useState<"all" | "deploying" | "failing">("all");
  const [view, setView] = useState<"grid" | "list">("grid");
  const [page, setPage] = useState(0);
  const [createOpen, setCreateOpen] = useState(false);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    setSearchInput(q);
  }, [q]);

  const onSearchChange = (value: string) => {
    setSearchInput(value);
    setPage(0);
    void navigate({ to: "/projects", search: { q: value.trim() || undefined }, replace: true });
  };

  const onCreate = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    // POST /projects (projects::create) takes urlencoded name + description and
    // redirects to /projects/{id}; `initial` is optional server-side (defaults
    // to "production") and tags are set afterwards on the project page.
    const trimmedName = name.trim();
    const trimmedDescription = description.trim();
    const body = new URLSearchParams({ name: trimmedName, description: trimmedDescription });
    setCreating(true);
    try {
      const res = await postForm("/projects", body);
      const match = res.url ? new URL(res.url).pathname.match(/^\/projects\/([^/]+)$/) : null;
      // A 200 alone is not proof (the SPA fallback also returns 200): confirm
      // the project really persisted in the API before claiming success.
      const list = (await apiGet("/api/projects")) as { projects: Project[] };
      const found =
        list.projects.find((p) => match && p.id === decodeURIComponent(match[1])) ??
        list.projects.find((p) => p.name === trimmedName && p.description === trimmedDescription);
      if (!found) throw new Error("Project was not persisted");
      setCreateOpen(false);
      setName("");
      setDescription("");
      await queryClient.invalidateQueries({ queryKey: ["projects"] });
      void navigate({ to: "/projects/$id", params: { id: found.id } });
    } catch {
      toast.error("Could not create project.");
    } finally {
      setCreating(false);
    }
  };

  const allTags = useMemo(() => {
    const map = new Map<string, Tag>();
    for (const p of data?.projects ?? []) for (const t of p.tags) map.set(t.id, t);
    return [...map.values()];
  }, [data]);

  const filtered = useMemo(() => {
    let rows = [...(data?.projects ?? [])];
    const term = q.trim().toLowerCase();
    if (term) rows = rows.filter((p) => `${p.name} ${p.description}`.toLowerCase().includes(term));
    if (tagId) rows = rows.filter((p) => p.tags.some((t) => t.id === tagId));
    if (filter === "deploying") rows = rows.filter((p) => (p.serviceSummaries ?? []).some((s) => s.status === "running"));
    if (filter === "failing") rows = rows.filter((p) => (p.serviceSummaries ?? []).some((s) => s.status === "error"));
    const [field, dir] = sort.split("-");
    rows.sort((a, b) => {
      let c = 0;
      if (field === "name") c = a.name.localeCompare(b.name);
      else if (field === "services") c = a.services - b.services;
      else c = a.createdEpoch - b.createdEpoch;
      return dir === "asc" ? c : -c;
    });
    return rows;
  }, [data, q, sort, tagId, filter]);

  const totals = useMemo(() => {
    const projects = data?.projects ?? [];
    const allServices = projects.flatMap((p) =>
      (p.serviceSummaries ?? []).map((s) => ({ ...s, project: p.name })),
    );
    return {
      projects: projects.length,
      services: allServices,
      deploying: allServices.filter((s) => s.status === "running"),
      failed: allServices.filter((s) => s.status === "error"),
    };
  }, [data]);
  const servers = serversData?.servers;
  const activeServers = servers?.filter((s) => s.status === "done").length ?? 0;

  const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const currentPage = Math.min(page, pageCount - 1);
  const pageStart = currentPage * PAGE_SIZE;
  const pageRows = filtered.slice(pageStart, pageStart + PAGE_SIZE);
  const pad = (n: number) => String(n).padStart(2, "0");
  const jobs = jobsData?.jobs ?? [];

  return (
    <PageFrame>
      <div className="relative">
        <div
          aria-hidden
          className="pointer-events-none absolute inset-y-0 -left-4 border-l border-dashed border-border sm:-left-8"
        />
        <div
          aria-hidden
          className="pointer-events-none absolute inset-y-0 -right-4 border-r border-dashed border-border sm:-right-8"
        />
        <section className="relative isolate flex flex-col gap-8 px-3.5 pt-2">
          <div className="flex flex-wrap items-end gap-5 sm:px-3.5">
            <div className="flex flex-[1_1_280px] flex-col gap-1.5">
              <span className="app-label">Workspace</span>
              <h1 className="text-[28px] leading-[1.05] font-medium tracking-[-0.03em]">Your projects</h1>
            </div>
            {canCreate && (
              <div className="flex flex-wrap gap-2">
                <Button asChild variant="outline">
                  <Link to="/templates/import">
                    <FolderInput className="size-4" />
                    Import
                  </Link>
                </Button>
                <Button type="button" onClick={() => setCreateOpen(true)}>
                  <Plus className="size-4" />
                  Create Project
                </Button>
              </div>
            )}
          </div>

          <div className="sm:px-3.5">
            <div className="grid grid-cols-[repeat(auto-fit,minmax(180px,1fr))] gap-px overflow-hidden rounded-lg border border-border bg-border">
              <Stat
                label="Services"
                value={totals.services.length}
                hint={`Across ${totals.projects} ${totals.projects === 1 ? "project" : "projects"}`}
              />
              <Stat
                label="Deploying"
                status={totals.deploying.length ? "running" : undefined}
                value={totals.deploying.length}
                hint={totals.deploying.map((s) => s.name).join(", ") || "Nothing in progress"}
              />
              <Stat
                label="Failed"
                status={totals.failed.length ? "error" : undefined}
                value={totals.failed.length}
                hint={totals.failed.map((s) => `${s.name} · ${s.project}`).join(", ") || "No failing services"}
              />
              {servers && (
                <Stat
                  label="Servers"
                  status={activeServers === servers.length ? undefined : "error"}
                  value={
                    <>
                      {activeServers}
                      <span className="text-sm text-muted-foreground/70">/{servers.length}</span>
                    </>
                  }
                  hint={
                    servers.length === 0
                      ? "No remote servers"
                      : activeServers === servers.length
                        ? "All active"
                        : `${servers.length - activeServers} not checked`
                  }
                />
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3 sm:px-3.5">
            <label className="app-field flex h-10 max-w-[380px] flex-[1_1_280px] items-center gap-2.5 border px-3">
              <Search className="size-4 flex-none text-muted-foreground" />
              <span className="sr-only">Search projects</span>
              <input
                type="search"
                value={searchInput}
                onChange={(e) => onSearchChange(e.target.value)}
                placeholder="Search projects"
                aria-label="Search projects"
                autoComplete="off"
                className="min-w-0 flex-1 bg-transparent text-foreground outline-none placeholder:text-muted-foreground/70 [&::-webkit-search-cancel-button]:hidden"
              />
            </label>
            <div className="flex flex-wrap gap-1.5" role="group" aria-label="Filter projects">
              {(
                [
                  { id: "all", label: "All" },
                  { id: "deploying", label: "Deploying" },
                  { id: "failing", label: "Failing" },
                ] as const
              ).map((f) => (
                <button
                  key={f.id}
                  type="button"
                  aria-pressed={filter === f.id}
                  onClick={() => {
                    setFilter(f.id);
                    setPage(0);
                  }}
                  className={cn(
                    "h-9 rounded-md border px-3 font-sans text-[11px] tracking-[0.08em] uppercase transition-colors",
                    filter === f.id
                      ? "border-border bg-foreground/10 text-foreground"
                      : "border-input text-muted-foreground hover:border-muted-foreground/40 hover:text-foreground",
                  )}
                >
                  {f.label}
                </button>
              ))}
            </div>
            <select
              aria-label="Filter by tag"
              value={tagId}
              onChange={(e) => {
                setTagId(e.target.value);
                setPage(0);
              }}
              className="h-9 rounded-md border border-input bg-transparent px-2 text-sm dark:bg-input/30"
            >
              <option value="">Tags</option>
              {allTags.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
            <select
              aria-label="Sort projects"
              value={sort}
              onChange={(e) => setSort(e.target.value)}
              className="h-9 rounded-md border border-input bg-transparent px-2 text-sm dark:bg-input/30"
            >
              <option value="name-asc">Name (A-Z)</option>
              <option value="name-desc">Name (Z-A)</option>
              <option value="createdAt-desc">Newest first</option>
              <option value="createdAt-asc">Oldest first</option>
              <option value="services-desc">Most services</option>
              <option value="services-asc">Least services</option>
            </select>
            <span className="flex-1" />
            <div className="flex overflow-hidden rounded-lg border border-input" role="group" aria-label="View">
              <button
                type="button"
                aria-label="Grid view"
                aria-pressed={view === "grid"}
                onClick={() => setView("grid")}
                className={cn(
                  "inline-flex h-[34px] w-10 items-center justify-center transition-colors",
                  view === "grid" ? "bg-foreground/10 text-foreground" : "text-muted-foreground hover:text-foreground",
                )}
              >
                <LayoutGrid className="size-4" />
              </button>
              <button
                type="button"
                aria-label="List view"
                aria-pressed={view === "list"}
                onClick={() => setView("list")}
                className={cn(
                  "inline-flex h-[34px] w-10 items-center justify-center transition-colors",
                  view === "list" ? "bg-foreground/10 text-foreground" : "text-muted-foreground hover:text-foreground",
                )}
              >
                <List className="size-4" />
              </button>
            </div>
          </div>

          {isPending ? (
            <div aria-busy="true" className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 sm:px-3.5 xl:grid-cols-4">
              {Array.from({ length: 3 }, (_, i) => (
                <div key={i} className="flex h-[180px] flex-col gap-4 rounded-lg border border-border p-5">
                  <div className="flex items-center gap-3">
                    <Skeleton className="size-10" />
                    <Skeleton className="h-4 w-32" />
                  </div>
                  <Skeleton className="h-6 w-24" />
                  <Skeleton className="mt-auto h-3 w-full" />
                </div>
              ))}
            </div>
          ) : isError ? (
            <div className="flex flex-col items-center gap-3 rounded-lg border border-dashed border-border px-4 py-12 text-center sm:mx-3.5">
              <p className="text-sm text-muted-foreground">Could not load projects.</p>
              <Button variant="outline" size="sm" onClick={() => void refetch()}>
                Retry
              </Button>
            </div>
          ) : totals.projects === 0 ? (
            <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed border-border px-4 py-16 text-center sm:mx-3.5">
              <FolderKanban className="size-8 text-muted-foreground" />
              <p className="font-medium">No projects</p>
              <p className="max-w-md text-sm text-muted-foreground">
                Create a project to group your apps, databases and environments.
              </p>
              {canCreate && (
                <Button type="button" className="mt-2" onClick={() => setCreateOpen(true)}>
                  <Plus className="size-4" />
                  Create Project
                </Button>
              )}
            </div>
          ) : filtered.length === 0 ? (
            <p className="rounded-lg border border-dashed border-border px-4 py-8 text-center text-sm text-muted-foreground sm:mx-3.5">
              No projects match this search.
            </p>
          ) : (
            <div className="flex flex-col gap-5 sm:px-3.5">
              {view === "grid" ? (
                <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 xl:grid-cols-4">
                  {pageRows.map((project) => {
                    const summaries = project.serviceSummaries ?? [];
                    const health = getHealth(summaries);
                    return (
                    <article
                      key={project.id}
                      className="relative flex flex-col gap-[18px] rounded-lg border border-border bg-card p-[22px] transition-[border-color,transform] duration-200 ease-[cubic-bezier(.22,1,.36,1)] hover:-translate-y-0.5 hover:border-muted-foreground/40"
                    >
                      <div className="flex items-start gap-3">
                        <span className="flex size-10 flex-none items-center justify-center rounded-md bg-muted text-[15px] font-medium uppercase ring-1 ring-input ring-inset">
                          {project.name.slice(0, 2)}
                        </span>
                        <div className="flex min-w-0 flex-1 flex-col gap-1">
                          <Link
                            to="/projects/$id"
                            params={{ id: project.id }}
                            className="truncate text-base font-semibold tracking-[-0.01em] after:absolute after:inset-0"
                          >
                            {project.name}
                          </Link>
                          {project.description && (
                            <p className="line-clamp-2 text-[13px] leading-[1.45] text-muted-foreground">{project.description}</p>
                          )}
                        </div>
                        {health !== "done" && health !== "idle" && (
                          <span className="flex flex-none items-center gap-1.5 text-xs text-foreground/85">
                            <StatusDot status={health} className="size-2" />
                            {STATUS_LABEL[health]}
                          </span>
                        )}
                        <ProjectActions
                          project={project}
                          canDelete={canDelete}
                          onChanged={async () => {
                            await queryClient.invalidateQueries({ queryKey: ["projects"] });
                          }}
                        />
                      </div>

                      <div className="flex flex-wrap gap-1.5">
                        {summaries.length === 0 && (
                          <span className="inline-flex h-[26px] items-center rounded-md px-2 text-xs text-muted-foreground/70 ring-1 ring-border ring-inset">
                            No services yet
                          </span>
                        )}
                        {summaries.slice(0, MAX_CHIPS).map((service) => (
                          <span
                            key={service.id}
                            className="inline-flex h-[26px] items-center gap-1.5 rounded-md px-2 text-xs text-foreground/85 ring-1 ring-border ring-inset"
                          >
                            <StatusDot status={service.status || "idle"} />
                            {service.name}
                          </span>
                        ))}
                        {summaries.length > MAX_CHIPS && (
                          <span className="inline-flex h-[26px] items-center rounded-md px-2 text-xs text-muted-foreground ring-1 ring-border ring-inset">
                            +{summaries.length - MAX_CHIPS}
                          </span>
                        )}
                      </div>

                      {project.tags.length > 0 && (
                        <div className="flex flex-wrap gap-1.5">
                          {project.tags.map((t) => (
                            <span
                              key={t.id}
                              className="inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium"
                              style={
                                t.color.startsWith("#")
                                  ? { borderColor: `${t.color}59`, backgroundColor: `${t.color}1a` }
                                  : undefined
                              }
                            >
                              {t.name}
                            </span>
                          ))}
                        </div>
                      )}

                      <div className="app-label mt-auto flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-dashed border-border pt-3.5">
                        <span>
                          {project.services} {project.services === 1 ? "service" : "services"}
                        </span>
                        <span>
                          {project.environments} {project.environments === 1 ? "env" : "envs"}
                        </span>
                        <span className="flex-1" />
                        <span>{relative(project.createdEpoch)}</span>
                      </div>
                    </article>
                    );
                  })}
                </div>
              ) : (
                <div className="overflow-x-auto rounded-lg border border-border bg-card">
                  <table className="w-full min-w-[640px] border-collapse text-sm">
                    <thead>
                      <tr className="text-left">
                        <th className="app-label border-b border-border px-[18px] py-3 font-normal">Project</th>
                        <th className="app-label border-b border-border px-[18px] py-3 font-normal">Services</th>
                        <th className="app-label border-b border-border px-[18px] py-3 font-normal">Environments</th>
                        <th className="app-label border-b border-border px-[18px] py-3 text-right font-normal">Created</th>
                      </tr>
                    </thead>
                    <tbody>
                      {pageRows.map((project) => (
                        <tr key={project.id} className="transition-colors hover:bg-muted">
                          <td className="border-b border-accent px-[18px] py-[13px]">
                            <Link to="/projects/$id" params={{ id: project.id }} className="font-semibold hover:underline">
                              {project.name}
                            </Link>
                            {project.description && (
                              <span className="block max-w-[420px] truncate text-xs text-muted-foreground">
                                {project.description}
                              </span>
                            )}
                          </td>
                          <td className="border-b border-accent px-[18px] py-[13px] tabular-nums">{project.services}</td>
                          <td className="border-b border-accent px-[18px] py-[13px] tabular-nums">{project.environments}</td>
                          <td className="border-b border-accent px-[18px] py-[13px] text-right text-xs text-muted-foreground">
                            {relative(project.createdEpoch)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              {pageCount > 1 && (
                <div className="flex items-center gap-3">
                  <span className="text-sm text-muted-foreground tabular-nums">
                    {pad(pageStart + 1)} - {pad(pageStart + pageRows.length)} of {filtered.length}
                  </span>
                  <span className="flex-1" />
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={currentPage === 0}
                    onClick={() => setPage((p) => Math.max(0, p - 1))}
                  >
                    <ChevronLeft className="size-4" />
                    Previous
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={currentPage >= pageCount - 1}
                    onClick={() => setPage((p) => Math.min(pageCount - 1, p + 1))}
                  >
                    Next
                    <ChevronRight className="size-4" />
                  </Button>
                </div>
              )}
            </div>
          )}
        </section>

        <section aria-labelledby="recent-deployments" className="relative isolate mt-10 flex flex-col gap-3.5 px-3.5 pt-10">
          <div aria-hidden className="pointer-events-none absolute top-0 -right-4 -left-4 border-t border-dashed border-input sm:-right-8 sm:-left-8" />
          <div className="flex items-center gap-3 sm:px-3.5">
            <h2 id="recent-deployments" className="text-lg font-medium tracking-[-0.02em]">
              Recent deployments
            </h2>
            <span className="flex-1" />
            <Button size="sm" variant="outline" asChild>
              <Link to="/jobs">
                View all
                <ArrowRight className="size-3.5" />
              </Link>
            </Button>
          </div>
          <div className="relative overflow-x-auto rounded-lg border border-border bg-card sm:mx-3.5">
            <table className="w-full min-w-[760px] border-collapse text-sm">
              <thead>
                <tr className="text-left">
                  <th className="app-label border-b border-border px-[18px] py-3 font-normal">Deployment</th>
                  <th className="app-label border-b border-border px-[18px] py-3 font-normal">Project</th>
                  <th className="app-label border-b border-border px-[18px] py-3 font-normal">Status</th>
                  <th className="app-label border-b border-border px-[18px] py-3 font-normal">Duration</th>
                  <th className="app-label border-b border-border px-[18px] py-3 text-right font-normal">When</th>
                </tr>
              </thead>
              <tbody>
                {jobs.length === 0 && (
                  <tr>
                    <td colSpan={5} className="px-[18px] py-8 text-center text-muted-foreground">
                      No deployments yet.
                    </td>
                  </tr>
                )}
                {jobs.map((job) => (
                  <tr key={job.id} className="transition-colors hover:bg-muted">
                    <td className="max-w-[420px] truncate border-b border-accent px-[18px] py-[13px] font-semibold text-foreground/85">
                      <Link to="/jobs/$id" params={{ id: job.id }} className="hover:underline">
                        {job.title}
                      </Link>
                    </td>
                    <td className="border-b border-accent px-[18px] py-[13px] whitespace-nowrap text-muted-foreground/70">
                      {job.project ?? "—"}
                    </td>
                    <td className="border-b border-accent px-[18px] py-[13px]">
                      <span className="inline-flex items-center gap-1.5 text-[13px]">
                        <StatusDot status={job.status} className="size-2" />
                        {job.status}
                      </span>
                    </td>
                    <td className="border-b border-accent px-[18px] py-[13px] font-sans text-xs text-muted-foreground tabular-nums">
                      {formatDuration(job.durationSeconds)}
                    </td>
                    <td className="border-b border-accent px-[18px] py-[13px] text-right font-sans text-xs text-muted-foreground">
                      {relative(job.startedEpoch)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      </div>

      <Dialog
        open={createOpen}
        onOpenChange={(next) => {
          if (creating) return;
          setCreateOpen(next);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Add a project</DialogTitle>
            <DialogDescription>The home of something big!</DialogDescription>
          </DialogHeader>
          <form onSubmit={(e) => void onCreate(e)} className="flex flex-col gap-4">
            <label htmlFor="project-name" className="flex flex-col gap-1.5 text-sm font-medium">
              Name
              <Input
                id="project-name"
                name="name"
                required
                maxLength={100}
                autoComplete="off"
                placeholder="Storefront"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            <label htmlFor="project-description" className="flex flex-col gap-1.5 text-sm font-medium">
              Description
              <Textarea
                id="project-description"
                name="description"
                maxLength={500}
                rows={3}
                placeholder="Description about your project..."
                value={description}
                onChange={(e) => setDescription(e.target.value)}
              />
            </label>
            <DialogFooter>
              <Button type="button" variant="outline" disabled={creating} onClick={() => setCreateOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={creating || !name.trim()}>
                {creating ? "Creating..." : "Create Project"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </PageFrame>
  );
}
