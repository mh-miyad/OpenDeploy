import * as React from "react";
import { cn } from "@/lib/utils";

export function StatCard({
  label,
  value,
  delta,
  href,
}: {
  label: React.ReactNode;
  value: React.ReactNode;
  delta?: React.ReactNode;
  href?: string;
}) {
  const className =
    "rounded-xl border bg-background p-5 min-h-[140px] flex flex-col justify-between";
  const content = (
    <>
      <div className="text-xs uppercase tracking-wider text-muted-foreground">
        {label}
      </div>
      <div className="text-3xl font-semibold tracking-tight">{value}</div>
      {delta ? (
        <div className="text-xs text-muted-foreground">{delta}</div>
      ) : null}
    </>
  );
  if (href) {
    return (
      <a href={href} className={className}>
        {content}
      </a>
    );
  }
  return <div className={className}>{content}</div>;
}

// Colors ported from Dokploy v0.32.0 dashboard/projects/status-dot.tsx
// (Apache-2.0); "failed" is OpenDeploy's job-status alias for "error".
const STATUS_COLORS: Record<string, string> = {
  done: "bg-muted-foreground/70",
  running: "bg-yellow-600 dark:bg-yellow-500 app-pulse",
  error: "bg-destructive",
  failed: "bg-destructive",
  cancelled: "bg-muted-foreground/70",
  idle: "bg-muted-foreground/70",
};

export function StatusDot({
  status,
  className,
}: {
  status?: string | null;
  className?: string;
}) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "size-[7px] flex-none rounded-full",
        STATUS_COLORS[status ?? "idle"] ?? "bg-muted-foreground/70",
        className
      )}
    />
  );
}
