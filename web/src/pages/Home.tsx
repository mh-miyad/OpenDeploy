import { useQueries, useQuery } from "@tanstack/react-query";
import { ArrowRight, Rocket, Server } from "lucide-react";
import { useMemo } from "react";
import { PageFrame } from "@/components/layout/AppShell";
import { StatCard, StatusDot } from "@/components/shared";
import { Button } from "@/components/ui/button";
import { apiGet, type Me } from "@/lib/api";
import { relative } from "@/lib/utils";

interface ProjectSummary {
  id: string;
  environments: number;
  services: number;
  applications: number;
  databases: number;
  compose: number;
}

interface Job {
  id: string;
  title: string;
  status: string;
  email: string;
  server: string;
  project: string | null;
  environment: string | null;
  startedEpoch: number;
  durationSeconds: number;
}

interface ProjectDetailLite {
  environments: { services: { status: string }[] }[];
}

function StatusListCard({
  label,
  items,
}: {
  label: string;
  items: { status: string; label: string; count: number }[];
}) {
  return (
    <div className="rounded-xl border bg-background p-5 min-h-[140px] flex flex-col gap-3">
      <span className="text-xs uppercase tracking-wider text-muted-foreground">{label}</span>
      <ul className="flex flex-col gap-1.5">
        {items.map((item) => (
          <li key={item.label} className="flex items-center gap-2.5 text-sm">
            <StatusDot status={item.status} />
            <span className="font-semibold tabular-nums w-8">{item.count}</span>
            <span className="text-muted-foreground">{item.label}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function HomePage() {
  const { data: me } = useQuery({
    queryKey: ["me"],
    queryFn: () => apiGet("/api/me") as Promise<Me>,
  });
  const { data: projectsData } = useQuery({
    queryKey: ["projects"],
    queryFn: () => apiGet("/api/projects") as Promise<{ projects: ProjectSummary[] }>,
  });
  const { data: jobs } = useQuery({
    queryKey: ["jobs", 50],
    queryFn: async () => {
      const data = (await apiGet("/api/jobs?limit=50")) as { jobs?: Job[] } | Job[];
      return (Array.isArray(data) ? data : data.jobs) ?? [];
    },
    refetchInterval: 10000,
  });

  const projects = useMemo(() => projectsData?.projects ?? [], [projectsData]);

  const detailQueries = useQueries({
    queries: projects.map((p) => ({
      queryKey: ["project", p.id],
      queryFn: () => apiGet(`/api/projects/${p.id}`) as Promise<ProjectDetailLite>,
    })),
  });

  const firstName = me?.firstName?.trim()?.split(/\s+/)[0];

  const totals = useMemo(
    () => ({
      projects: projects.length,
      environments: projects.reduce((sum, p) => sum + p.environments, 0),
      applications: projects.reduce((sum, p) => sum + p.applications, 0),
      compose: projects.reduce((sum, p) => sum + p.compose, 0),
      databases: projects.reduce((sum, p) => sum + p.databases, 0),
      services: projects.reduce((sum, p) => sum + p.services, 0),
    }),
    [projects],
  );

  const statusBreakdown = useMemo(() => {
    let running = 0;
    let errored = 0;
    let idle = 0;
    for (const q of detailQueries) {
      for (const env of q.data?.environments ?? []) {
        for (const s of env.services) {
          if (s.status === "done" || s.status === "running") running += 1;
          else if (s.status === "error" || s.status === "failed") errored += 1;
          else idle += 1;
        }
      }
    }
    return { running, errored, idle };
  }, [detailQueries]);

  const recentDeployments = useMemo(
    () => [...(jobs ?? [])].sort((a, b) => b.startedEpoch - a.startedEpoch).slice(0, 10),
    [jobs],
  );

  const deployStats = useMemo(() => {
    const now = Date.now() / 1000;
    const week = 7 * 24 * 60 * 60;
    let lastCount = 0;
    let prevCount = 0;
    for (const j of jobs ?? []) {
      if (j.startedEpoch >= now - week) lastCount += 1;
      else if (j.startedEpoch >= now - 2 * week) prevCount += 1;
    }
    let delta: string;
    if (prevCount > 0) {
      const pct = Math.round(((lastCount - prevCount) / prevCount) * 100);
      delta = `${pct >= 0 ? "+" : ""}${pct}% vs prev 7d`;
    } else if (lastCount > 0) {
      delta = "no prior data";
    } else {
      delta = "no activity yet";
    }
    return { value: String(lastCount), delta };
  }, [jobs]);

  return (
    <PageFrame>
      <div className="flex flex-col gap-6 sm:flex-row sm:items-end sm:justify-between">
        <h1 className="text-3xl font-semibold tracking-tight">
          {firstName ? `Welcome back, ${firstName}` : "Welcome back"}
        </h1>
        <Button asChild variant="secondary" className="w-fit">
          <a href="/v2/projects">
            Go to projects
            <ArrowRight className="size-4" />
          </a>
        </Button>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <StatCard
          label="Projects"
          value={String(totals.projects)}
          delta={`${totals.environments} ${totals.environments === 1 ? "environment" : "environments"}`}
          href="/v2/projects"
        />
        <StatCard
          label="Services"
          value={String(totals.services)}
          delta={`${totals.applications} apps · ${totals.compose} compose · ${totals.databases} db`}
        />
        <StatCard label="Deploys / 7d" value={deployStats.value} delta={deployStats.delta} />
        <StatusListCard
          label="Status"
          items={[
            { status: "done", label: "running", count: statusBreakdown.running },
            { status: "error", label: "errored", count: statusBreakdown.errored },
            { status: "idle", label: "idle", count: statusBreakdown.idle },
          ]}
        />
      </div>

      <div className="rounded-xl border bg-background">
        <div className="flex items-center justify-between px-5 py-4 border-b">
          <div className="flex items-center gap-2">
            <Rocket className="size-4 text-muted-foreground" />
            <h2 className="text-sm font-semibold">Recent deployments</h2>
          </div>
          <a
            href="/jobs"
            className="text-xs text-muted-foreground hover:text-foreground transition-colors"
          >
            view all →
          </a>
        </div>
        {recentDeployments.length === 0 ? (
          <div className="min-h-[400px] flex flex-col items-center justify-center gap-3 text-center text-sm text-muted-foreground p-10">
            <Rocket className="size-8 opacity-40" />
            <span>No deployments yet.</span>
          </div>
        ) : (
          <ul className="divide-y">
            {recentDeployments.map((job) => {
              const sub =
                job.project && job.environment ? `${job.project} · ${job.environment}` : job.email;
              return (
                <li key={job.id} title={`${job.durationSeconds}s`}>
                  <a
                    href={`/jobs/${job.id}`}
                    className="flex items-center gap-4 px-5 py-4 hover:bg-muted/40 transition-colors"
                  >
                    <StatusDot status={job.status === "interrupted" ? "error" : job.status} />
                    <div className="flex flex-col min-w-0 flex-1">
                      <span className="text-sm truncate">{job.title || "Deployment"}</span>
                      <span className="text-xs text-muted-foreground truncate">{sub}</span>
                    </div>
                    <span className="text-xs text-muted-foreground w-36 hidden lg:flex items-center justify-end gap-1.5 truncate">
                      <Server className="size-3 shrink-0" />
                      <span className="truncate">{job.server}</span>
                    </span>
                    <span className="text-xs text-muted-foreground w-20 text-right hidden sm:inline">
                      {job.status}
                    </span>
                    <span className="text-xs text-muted-foreground w-24 text-right hidden md:inline">
                      {relative(job.startedEpoch)}
                    </span>
                    <span className="text-xs text-muted-foreground hover:text-foreground transition-colors">
                      logs →
                    </span>
                  </a>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </PageFrame>
  );
}
