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

const STATUS_COLORS: Record<string, string> = {
  done: "bg-emerald-500",
  running: "bg-amber-500",
  error: "bg-red-500",
  failed: "bg-red-500",
  cancelled: "bg-yellow-500",
};

export function StatusDot({
  status,
  className,
}: {
  status: string;
  className?: string;
}) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "size-2 rounded-full shrink-0",
        STATUS_COLORS[status] ?? "bg-muted-foreground/40",
        className
      )}
    />
  );
}
