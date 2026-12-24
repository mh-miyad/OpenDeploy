import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Loader2, Rocket, Search } from "lucide-react";
import { useMemo, useState } from "react";
import { PageFrame } from "@/components/layout/AppShell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { apiGet, apiPost } from "@/lib/api";
import { relative } from "@/lib/utils";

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

type StatusFilter = "all" | "building" | "failed";

function statusBadge(status: string): {
  label: string;
  variant: "default" | "secondary" | "destructive" | "outline";
} {
  switch ((status ?? "").toLowerCase()) {
    case "done":
    case "completed":
      return { label: "Done", variant: "default" };
    case "running":
    case "active":
      return { label: "Building", variant: "secondary" };
    case "error":
    case "failed":
      return { label: "Failed", variant: "destructive" };
    case "interrupted":
      return { label: "Interrupted", variant: "outline" };
    default:
      return {
        label: status ? status.charAt(0).toUpperCase() + status.slice(1) : "—",
        variant: "outline",
      };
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

export function JobsPage() {
  const { data, isPending, isError, refetch } = useQuery({
    queryKey: ["jobs"],
    queryFn: () => apiGet("/api/jobs?limit=200") as Promise<{ jobs: Job[] }>,
  });
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [stopTarget, setStopTarget] = useState<Job | null>(null);

  const stopMutation = useMutation({
    mutationFn: (id: string) => apiPost(`/jobs/${id}/stop`, new URLSearchParams()),
    onSettled: async () => {
      setStopTarget(null);
      await refetch();
    },
  });

  const jobs = data?.jobs ?? [];

  const filtered = useMemo(() => {
    let rows = [...jobs];
    const term = search.trim().toLowerCase();
    if (term) {
      rows = rows.filter((job) =>
        `${job.title ?? ""} ${job.project ?? ""} ${job.server ?? ""}`
          .toLowerCase()
          .includes(term),
      );
    }
    if (statusFilter === "building") {
      rows = rows.filter((job) => (job.status ?? "").toLowerCase() === "running");
    } else if (statusFilter === "failed") {
      rows = rows.filter((job) => {
        const status = (job.status ?? "").toLowerCase();
        return status === "error" || status === "failed" || status === "interrupted";
      });
    }
    return rows;
  }, [jobs, search, statusFilter]);

  return (
    <PageFrame>
      <div>
        <h1 className="text-xl font-semibold">Deployments</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Deployment jobs and their build logs.
        </p>
      </div>

      <div className="flex flex-col gap-4 border-t pt-6">
        {isPending ? (
          <div className="flex min-h-[50vh] items-center justify-center gap-2 text-sm text-muted-foreground">
            <span>Loading...</span>
            <Loader2 className="size-4 animate-spin" />
          </div>
        ) : isError ? (
          <div className="flex min-h-[50vh] items-center justify-center text-sm text-muted-foreground">
            Could not load deployments.
          </div>
        ) : (
          <>
            <div className="flex w-full flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
              <div className="relative w-full max-w-sm flex-1">
                <Input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search deployments..."
                  aria-label="Search deployments"
                  className="pr-10"
                />
                <Search className="absolute top-1/2 right-3 size-4 -translate-y-1/2 text-muted-foreground" />
              </div>
              <Tabs
                value={statusFilter}
                onValueChange={(value) => setStatusFilter(value as StatusFilter)}
              >
                <TabsList aria-label="Filter by status">
                  <TabsTrigger value="all">All</TabsTrigger>
                  <TabsTrigger value="building">Building</TabsTrigger>
                  <TabsTrigger value="failed">Failed</TabsTrigger>
                </TabsList>
              </Tabs>
            </div>

            {filtered.length === 0 ? (
              <div className="flex min-h-[40vh] flex-col items-center justify-center gap-3 text-muted-foreground">
                <Rocket className="size-8" />
                <p className="text-sm">
                  {jobs.length === 0
                    ? "No deployments yet."
                    : "No deployments match your filters."}
                </p>
              </div>
            ) : (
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
                  {filtered.map((job) => {
                    const badge = statusBadge(job.status ?? "");
                    const running = (job.status ?? "").toLowerCase() === "running";
                    return (
                      <TableRow key={job.id}>
                        <TableCell>
                          <Link
                            to={"/jobs/$id" as any}
                            params={{ id: job.id } as any}
                            title={job.id}
                            className="font-mono text-xs hover:underline"
                          >
                            {truncateId(job.id)}
                          </Link>
                        </TableCell>
                        <TableCell
                          className="max-w-[280px] truncate"
                          title={job.title || undefined}
                        >
                          {job.title || "—"}
                        </TableCell>
                        <TableCell>
                          <Badge variant={badge.variant}>{badge.label}</Badge>
                        </TableCell>
                        <TableCell
                          className="max-w-[180px] truncate"
                          title={job.server || undefined}
                        >
                          {job.server || "—"}
                        </TableCell>
                        <TableCell
                          className="max-w-[180px] truncate"
                          title={job.project || undefined}
                        >
                          {job.project || "—"}
                        </TableCell>
                        <TableCell className="whitespace-nowrap text-muted-foreground">
                          {job.startedEpoch ? relative(job.startedEpoch) : "—"}
                        </TableCell>
                        <TableCell className="whitespace-nowrap tabular-nums">
                          {formatXs(job.durationSeconds)}
                        </TableCell>
                        <TableCell>
                          <div className="flex items-center gap-1">
                            <Button asChild variant="ghost" size="sm">
                              <Link to={"/jobs/$id" as any} params={{ id: job.id } as any}>
                                Logs →
                              </Link>
                            </Button>
                            {running && (
                              <Button
                                variant="ghost"
                                size="sm"
                                className="text-destructive hover:text-destructive"
                                onClick={() => setStopTarget(job)}
                              >
                                Stop
                              </Button>
                            )}
                          </div>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            )}
          </>
        )}
      </div>

      <Dialog
        open={stopTarget !== null}
        onOpenChange={(open) => {
          if (!open && !stopMutation.isPending) setStopTarget(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Stop deployment?</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">
            Stop {stopTarget?.title || "this deployment"} now? What it was changing may
            stay half done.
          </p>
          <DialogFooter>
          <Button
            variant="outline"
            disabled={stopMutation.isPending}
            onClick={() => setStopTarget(null)}
          >
            Cancel
          </Button>
          <Button
            variant="destructive"
            disabled={stopMutation.isPending}
            onClick={() => {
              if (stopTarget) stopMutation.mutate(stopTarget.id);
            }}
          >
            Stop
          </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </PageFrame>
  );
}
