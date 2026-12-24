import { useQuery } from "@tanstack/react-query";
import { useParams } from "@tanstack/react-router";
import { Loader2 } from "lucide-react";
import { useState } from "react";
import { PageFrame } from "@/components/layout/AppShell";
import { StatCard } from "@/components/shared";
import { apiGet } from "@/lib/api";

interface Measurement {
  at: string;
  cpu: number;
  memoryBytes: number;
}

const RANGES = [
  { hours: 1, label: "Last hour" },
  { hours: 12, label: "Last 12 hours" },
  { hours: 24, label: "Last day" },
  { hours: 168, label: "Last week" },
];

function formatPercent(value: number) {
  if (!Number.isFinite(value)) return "—";
  return value < 10 ? `${value.toFixed(1)}%` : `${Math.round(value)}%`;
}

function formatBytes(bytes: number) {
  if (!Number.isFinite(bytes)) return "—";
  let value = bytes;
  let unit = "B";
  for (const next of ["KB", "MB", "GB", "TB"]) {
    if (value < 1024) break;
    value /= 1024;
    unit = next;
  }
  const digits = value < 10 && unit !== "B" ? 1 : 0;
  return `${value.toFixed(digits)} ${unit}`;
}

function formatTime(at: string) {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return at;
  return date.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function ChartCard({
  title,
  measurements,
  valueOf,
  format,
}: {
  title: string;
  measurements: Measurement[];
  valueOf: (m: Measurement) => number;
  format: (value: number) => string;
}) {
  const values = measurements.map(valueOf);
  const max = values.reduce((a, b) => Math.max(a, b), 0);
  const top = max * 1.15 || 100;
  const points = values
    .map((value, i) => {
      const x = values.length <= 1 ? 300 : (i / (values.length - 1)) * 600;
      const y = 120 - Math.min(1, Math.max(0, value / top)) * 120;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");
  const latest = values[values.length - 1];
  const first = measurements[0];
  const last = measurements[measurements.length - 1];

  return (
    <div className="rounded-xl border p-5">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-medium">{title}</h2>
        <span className="text-sm font-medium">{latest === undefined ? "–" : format(latest)}</span>
      </div>
      <div className="mt-1 text-right text-xs text-muted-foreground">{format(top)}</div>
      <svg
        viewBox="0 0 600 120"
        preserveAspectRatio="none"
        role="img"
        aria-label={`${title} chart`}
        className="h-32 w-full text-primary"
      >
        {[0, 60, 120].map((y) => (
          <line
            key={y}
            x1={0}
            y1={y}
            x2={600}
            y2={y}
            stroke="currentColor"
            strokeWidth={1}
            opacity={0.15}
            vectorEffect="non-scaling-stroke"
          />
        ))}
        <polyline
          points={points}
          fill="none"
          stroke="currentColor"
          strokeWidth={2}
          vectorEffect="non-scaling-stroke"
        />
      </svg>
      <div className="mt-1 flex items-center justify-between text-xs text-muted-foreground">
        <span>{first ? formatTime(first.at) : ""}</span>
        <span>0</span>
        <span>{last ? formatTime(last.at) : ""}</span>
      </div>
    </div>
  );
}

export function ServiceMonitoringPage() {
  const params = useParams({ strict: false }) as unknown as { kind?: string; id?: string };
  const kind = params.kind ?? "";
  const id = params.id ?? "";
  const [hours, setHours] = useState(1);

  const { data: service } = useQuery({
    queryKey: ["service", kind, id],
    queryFn: () => apiGet(`/api/services/${kind}/${id}`) as Promise<{ name: string }>,
    enabled: !!kind && !!id,
  });

  const { data, isPending, isError } = useQuery({
    queryKey: ["monitoring-service", kind, id, hours],
    queryFn: () =>
      apiGet(`/api/monitoring/service/${kind}/${id}?hours=${hours}`) as Promise<Measurement[]>,
    enabled: !!kind && !!id,
  });

  const measurements = (Array.isArray(data) ? data : []).filter(
    (m) => m && typeof m === "object",
  ) as Measurement[];
  const latest = measurements[measurements.length - 1];

  return (
    <PageFrame>
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold">{service?.name ?? "Monitoring"}</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Monitoring{kind ? ` · ${kind}` : ""}
          </p>
        </div>
        <select
          aria-label="Time range"
          value={String(hours)}
          onChange={(e) => setHours(Number(e.target.value))}
          className="h-10 rounded-md border border-input bg-transparent px-3 text-sm dark:bg-input/30"
        >
          {RANGES.map((r) => (
            <option key={r.hours} value={r.hours}>
              {r.label}
            </option>
          ))}
        </select>
      </div>

      {isPending ? (
        <div className="flex min-h-[40vh] items-center justify-center gap-2 text-sm text-muted-foreground">
          <span>Loading...</span>
          <Loader2 className="size-4 animate-spin" />
        </div>
      ) : isError ? (
        <p className="text-sm text-muted-foreground">Could not load monitoring data.</p>
      ) : (
        <>
          <div className="grid gap-4 sm:grid-cols-2">
            <StatCard
              label="CPU"
              value={latest ? formatPercent(latest.cpu) : "–"}
              delta={latest ? "now" : undefined}
            />
            <StatCard
              label="Memory"
              value={latest ? formatBytes(latest.memoryBytes) : "–"}
              delta={latest ? "now" : undefined}
            />
          </div>

          {measurements.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No measurements in this time. They exist while the service runs.
            </p>
          ) : (
            <>
              <div className="grid gap-4 lg:grid-cols-2">
                <ChartCard
                  title="CPU (100% is one core)"
                  measurements={measurements}
                  valueOf={(m) => m.cpu}
                  format={formatPercent}
                />
                <ChartCard
                  title="Memory"
                  measurements={measurements}
                  valueOf={(m) => m.memoryBytes}
                  format={formatBytes}
                />
              </div>
              <p className="text-xs text-muted-foreground">Times are in UTC.</p>
            </>
          )}
        </>
      )}
    </PageFrame>
  );
}
