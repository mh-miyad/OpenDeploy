import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useParams } from "@tanstack/react-router";
import { ArrowLeft, Copy, Download, Loader2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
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
import { apiGet, apiPost } from "@/lib/api";

interface JobDetailData {
  id: string;
  title: string;
  status: string;
  email?: string | null;
  server?: string | null;
  project?: string | null;
  environment?: string | null;
  startedEpoch?: number | null;
  finishedEpoch?: number | null;
  durationSeconds?: number | null;
  outputTail?: string | null;
  serviceUrl?: string | null;
}

interface LogChunk {
  text: string;
  next: number;
  status: string;
}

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

function formatElapsed(seconds: number | null | undefined): string {
  if (seconds == null || !Number.isFinite(seconds) || seconds < 0) return "—";
  const total = Math.round(seconds);
  if (total < 60) return `${total}s`;
  if (total < 3600) return `${Math.floor(total / 60)}m ${total % 60}s`;
  return `${Math.floor(total / 3600)}h ${Math.floor((total % 3600) / 60)}m ${total % 60}s`;
}

function formatUtc(epochSeconds: number): string {
  const date = new Date(epochSeconds * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())} ${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())}`;
}

export function JobDetailPage() {
  const { id } = useParams({ strict: false }) as { id?: string };
  const jobId = id ?? "";
  const queryClient = useQueryClient();

  const { data, isPending, isError } = useQuery({
    queryKey: ["job", jobId],
    queryFn: () => apiGet(`/api/jobs/${encodeURIComponent(jobId)}`),
    enabled: Boolean(jobId),
  });
  const detail: JobDetailData | undefined = (data as any)?.job ?? data;

  const [stopOpen, setStopOpen] = useState(false);
  const [logText, setLogText] = useState("");
  const [nowSec, setNowSec] = useState(() => Math.floor(Date.now() / 1000));
  const [endedStatus, setEndedStatus] = useState<{ id: string; status: string } | null>(null);
  const preRef = useRef<HTMLPreElement>(null);
  const followRef = useRef(true);
  const offsetRef = useRef(0);
  const seededForRef = useRef<string | null>(null);
  const replacedSeedRef = useRef(false);

  const status = (endedStatus?.id === jobId ? endedStatus.status : detail?.status) ?? "";
  const isRunning = status.toLowerCase() === "running";
  const startedEpoch = detail?.startedEpoch ?? null;
  let elapsedSeconds: number | null = null;
  if (startedEpoch != null) {
    if (isRunning || endedStatus?.id === jobId) {
      elapsedSeconds = Math.max(0, nowSec - startedEpoch);
    } else if (detail?.durationSeconds != null) {
      elapsedSeconds = detail.durationSeconds;
    } else if (detail?.finishedEpoch != null) {
      elapsedSeconds = Math.max(0, detail.finishedEpoch - startedEpoch);
    }
  }

  useEffect(() => {
    if (!detail || seededForRef.current === jobId) return;
    seededForRef.current = jobId;
    replacedSeedRef.current = false;
    offsetRef.current = 0;
    followRef.current = true;
    setLogText(detail.outputTail ?? "");
  }, [detail, jobId]);

  useEffect(() => {
    if (endedStatus && detail && detail.status.toLowerCase() !== "running") {
      setEndedStatus(null);
    }
  }, [endedStatus, detail]);

  useEffect(() => {
    if (!isRunning) return;
    const timer = setInterval(() => setNowSec(Math.floor(Date.now() / 1000)), 1000);
    return () => clearInterval(timer);
  }, [isRunning]);

  // outputTail may be only the tail, so the first poll starts at 0 and replaces it; `next` is a byte offset.
  useEffect(() => {
    if (!jobId || !isRunning) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      if (!document.hidden && !window.getSelection()?.toString()) {
        try {
          const update = (await apiGet(
            `/jobs/${encodeURIComponent(jobId)}/log?from=${offsetRef.current}`,
          )) as LogChunk;
          if (!cancelled) {
            offsetRef.current = update.next;
            if (!replacedSeedRef.current) {
              replacedSeedRef.current = true;
              setLogText(update.text ?? "");
            } else if (update.text) {
              setLogText((prev) => prev + update.text);
            }
            if ((update.status ?? "").toLowerCase() !== "running") {
              setEndedStatus({ id: jobId, status: update.status });
              void queryClient.invalidateQueries({ queryKey: ["job", jobId] });
            }
          }
        } catch {
          // Retry on the next tick.
        }
      }
      if (!cancelled) timer = setTimeout(() => void poll(), 1200);
    };
    timer = setTimeout(() => void poll(), 1200);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [jobId, isRunning, queryClient]);

  useEffect(() => {
    if (followRef.current && preRef.current) {
      preRef.current.scrollTop = preRef.current.scrollHeight;
    }
  }, [logText]);

  const stopMutation = useMutation({
    mutationFn: async (targetId: string) => {
      const res = await apiPost(`/jobs/${targetId}/stop`, new URLSearchParams());
      if (!res.ok) throw new Error(`Request failed (${res.status})`);
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["job", jobId] });
    },
    onError: () => toast("Could not stop this job."),
    onSettled: () => setStopOpen(false),
  });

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

  if (isError || !detail) {
    return (
      <PageFrame>
        <div className="flex min-h-[50vh] items-center justify-center text-sm text-muted-foreground">
          Could not load this job.
        </div>
      </PageFrame>
    );
  }

  const badge = statusBadge(status);
  const projectLine = [detail.project, detail.environment].filter(Boolean).join(" · ");
  const failed = status.toLowerCase() === "error" || status.toLowerCase() === "interrupted";
  const serviceBase = detail.serviceUrl?.replace(/\/+$/, "") || null;
  const retryHref =
    serviceBase && failed
      ? serviceBase.endsWith("/deploy")
        ? serviceBase
        : `${serviceBase}/deploy`
      : null;

  const copyJobId = async () => {
    try {
      await navigator.clipboard.writeText(jobId);
      toast("Job ID copied to clipboard");
    } catch {
      toast("Could not copy job ID");
    }
  };

  const copyLog = async () => {
    try {
      await navigator.clipboard.writeText(logText);
      toast("Logs copied to clipboard");
    } catch {
      toast("Could not copy logs");
    }
  };

  const downloadLog = () => {
    const blob = new Blob([logText], { type: "text/plain;charset=utf-8" });
    const objectUrl = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = objectUrl;
    anchor.download = `${jobId}.log`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(objectUrl);
  };

  return (
    <PageFrame>
      <div>
        <Link
          to={"/jobs" as any}
          className="inline-flex items-center gap-1 text-sm text-muted-foreground transition-colors hover:text-foreground"
        >
          <ArrowLeft className="size-4" /> Back to deployments
        </Link>
        <h1 className="mt-4 flex min-w-0 items-center gap-3 text-xl font-semibold">
          <span className="truncate">{detail.title || "Job"}</span>
          <Badge variant={badge.variant}>{badge.label}</Badge>
        </h1>
      </div>

      <div className="flex flex-col gap-6 border-t pt-6">
        <dl className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-5">
          <div className="min-w-0">
            <dt className="text-xs text-muted-foreground">Job</dt>
            <dd className="flex items-center gap-1 text-sm font-medium">
              <code className="truncate font-mono">{jobId}</code>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label="Copy job ID"
                title="Copy job ID"
                onClick={() => void copyJobId()}
              >
                <Copy />
              </Button>
            </dd>
          </div>
          <div className="min-w-0">
            <dt className="text-xs text-muted-foreground">Started (UTC)</dt>
            <dd className="truncate text-sm font-medium">
              {startedEpoch != null ? formatUtc(startedEpoch) : "—"}
            </dd>
          </div>
          <div className="min-w-0">
            <dt className="text-xs text-muted-foreground">Elapsed</dt>
            <dd className="truncate text-sm font-medium tabular-nums">
              {formatElapsed(elapsedSeconds)}
            </dd>
          </div>
          <div className="min-w-0">
            <dt className="text-xs text-muted-foreground">Server</dt>
            <dd className="truncate text-sm font-medium" title={detail.server || undefined}>
              {detail.server || "—"}
            </dd>
          </div>
          {projectLine && (
            <div className="min-w-0">
              <dt className="text-xs text-muted-foreground">Project · Environment</dt>
              <dd className="truncate text-sm font-medium" title={projectLine}>
                {projectLine}
              </dd>
            </div>
          )}
        </dl>

        {(isRunning || retryHref) && (
          <div className="flex flex-wrap items-center gap-2">
            {isRunning && (
              <Button variant="destructive" onClick={() => setStopOpen(true)}>
                Stop
              </Button>
            )}
            {retryHref && (
              <Button asChild>
                <a href={retryHref}>Retry deployment</a>
              </Button>
            )}
          </div>
        )}

        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-base font-semibold">Log</h2>
            <div className="flex items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={() => void copyLog()}
                disabled={!logText}
              >
                <Copy />
                Copy
              </Button>
              <Button variant="outline" size="sm" onClick={downloadLog} disabled={!logText}>
                <Download />
                Download
              </Button>
            </div>
          </div>
          <pre
            ref={preRef}
            id="job-log"
            data-job={jobId}
            data-status={status || undefined}
            aria-label="Job log"
            onScroll={() => {
              const el = preRef.current;
              if (el) {
                followRef.current =
                  el.scrollHeight - el.scrollTop - el.clientHeight <= 50;
              }
            }}
            className="max-h-[70vh] min-h-[200px] overflow-auto rounded-lg border bg-muted/40 p-4 font-mono text-xs leading-relaxed"
          >
            {logText || "No log output yet."}
          </pre>
        </div>
      </div>

      <Dialog
        open={stopOpen}
        onOpenChange={(open) => {
          if (!open && !stopMutation.isPending) setStopOpen(false);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Stop deployment?</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">
            Stop this now? What it was changing may stay half done.
          </p>
          <DialogFooter>
            <Button
              variant="outline"
              disabled={stopMutation.isPending}
              onClick={() => setStopOpen(false)}
            >
              Cancel
            </Button>
            <Button
              variant="destructive"
              disabled={stopMutation.isPending}
              onClick={() => stopMutation.mutate(jobId)}
            >
              Stop
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </PageFrame>
  );
}
