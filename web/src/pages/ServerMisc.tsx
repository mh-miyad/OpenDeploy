import { useQuery } from "@tanstack/react-query";
import { Link, useParams } from "@tanstack/react-router";
import {
  ExternalLink,
  Flame,
  HeartPulse,
  Loader2,
  Network,
  Package,
  ShieldCheck,
  Terminal,
  type LucideIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";
import { PageFrame } from "@/components/layout/AppShell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { apiGet, apiPost } from "@/lib/api";

function useServerId(): string {
  const { id } = useParams({ strict: false }) as { id: string };
  return id;
}

function textValue(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (Array.isArray(value)) return value.map(textValue).filter(Boolean).join(", ");
  if (typeof value === "object") return "";
  return String(value).trim();
}

function pickText(source: any, keys: string[]): string {
  for (const key of keys) {
    const value = textValue(source?.[key]);
    if (value) return value;
  }
  return "";
}

function detailText(source: any): string {
  for (const key of ["detail", "result", "message", "text", "description", "note"]) {
    const value = source?.[key];
    const text = textValue(value);
    if (text) return text;
    if (value && typeof value === "object") {
      try {
        return JSON.stringify(value);
      } catch {
        return "";
      }
    }
  }
  return "";
}

function statusOf(row: any): string {
  if (!row || typeof row !== "object") return "";
  for (const key of ["ok", "passed", "pass", "healthy"]) {
    if (typeof row[key] === "boolean") return row[key] ? "Pass" : "Fail";
  }
  const raw = row.status ?? row.state ?? row.level ?? row.severity ?? "";
  if (typeof raw === "boolean") return raw ? "Pass" : "Fail";
  return textValue(raw);
}

function statusVariant(status: string): "default" | "destructive" | "secondary" | "outline" {
  const text = status.toLowerCase();
  if (
    text.includes("fail") ||
    text.includes("error") ||
    text.includes("unhealthy") ||
    text.includes("critical") ||
    text === "bad"
  ) {
    return "destructive";
  }
  if (text.includes("warn")) return "secondary";
  if (
    text.includes("pass") ||
    text.includes("ok") ||
    text.includes("healthy") ||
    text.includes("good")
  ) {
    return "default";
  }
  return "outline";
}

interface StatusRow {
  name: string;
  status: string;
  detail: string;
}

function normalizeRow(row: any, index: number): StatusRow {
  if (typeof row === "string") return { name: row, status: "", detail: "" };
  if (!row || typeof row !== "object") {
    return { name: `Item ${index + 1}`, status: "", detail: textValue(row) };
  }
  const name =
    pickText(row, ["name", "label", "title", "check", "key", "id"]) || `Item ${index + 1}`;
  return { name, status: statusOf(row), detail: detailText(row) };
}

function arrayFrom(data: any): any[] | null {
  const sources = [data, data?.data, data?.result].filter(
    (s) => s && typeof s === "object",
  );
  for (const source of sources) {
    if (Array.isArray(source)) return source;
    for (const key of ["items", "checks", "results", "rows"]) {
      if (Array.isArray(source[key])) return source[key];
    }
  }
  return null;
}

function normalizeRows(data: any): StatusRow[] {
  const rows = arrayFrom(data);
  if (rows) return rows.map(normalizeRow);
  if (data && typeof data === "object") {
    return Object.entries(data).map(([key, value]) => {
      if (value && typeof value === "object" && !Array.isArray(value)) {
        return { name: key, status: statusOf(value), detail: detailText(value) };
      }
      return { name: key, status: "", detail: textValue(value) };
    });
  }
  return [];
}

function PageHeader({
  icon: Icon,
  title,
  description,
  id,
}: {
  icon: LucideIcon;
  title: string;
  description: string;
  id: string;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-4">
      <div>
        <h1 className="flex items-center gap-2 text-xl font-semibold">
          <Icon className="size-6 self-center text-muted-foreground" aria-hidden />
          {title}
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">{description}</p>
      </div>
      <Button asChild variant="outline">
        <Link to="/servers/$id" params={{ id }}>
          Server overview
        </Link>
      </Button>
    </div>
  );
}

function LoadingState() {
  return (
    <div className="flex min-h-[40vh] items-center justify-center gap-2 text-sm text-muted-foreground">
      <span>Loading...</span>
      <Loader2 className="size-4 animate-spin" aria-hidden />
    </div>
  );
}

function StatusRows({ rows, emptyText }: { rows: StatusRow[]; emptyText: string }) {
  if (rows.length === 0) {
    return <p className="text-sm text-muted-foreground">{emptyText}</p>;
  }
  return (
    <div className="overflow-hidden rounded-xl border">
      <ul className="divide-y">
        {rows.map((row, index) => (
          <li key={`${row.name}-${index}`} className="flex items-start justify-between gap-4 p-4">
            <div className="min-w-0">
              <p className="font-medium">{row.name}</p>
              {row.detail && row.detail !== row.status && (
                <p className="mt-0.5 text-sm text-muted-foreground">{row.detail}</p>
              )}
            </div>
            <Badge variant={statusVariant(row.status)} className="shrink-0">
              {row.status || "Unknown"}
            </Badge>
          </li>
        ))}
      </ul>
    </div>
  );
}

function ClassicCard({
  title,
  description,
  href,
  buttonLabel,
}: {
  title: string;
  description: string;
  href: string;
  buttonLabel: string;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col items-start gap-3">
        <Button asChild>
          <a href={href}>
            {buttonLabel}
            <ExternalLink className="size-4" aria-hidden />
          </a>
        </Button>
        <p className="text-sm text-muted-foreground">Managed in the classic UI for now.</p>
      </CardContent>
    </Card>
  );
}

export function ServerPackagesPage() {
  const id = useServerId();
  return (
    <PageFrame>
      <PageHeader
        icon={Package}
        title="Packages"
        description="Install and manage packages on this server."
        id={id}
      />
      <ClassicCard
        title="Packages on this server"
        description="Install, update and remove packages such as Docker, Traefik and the tools deployments need on this server."
        href={`/servers/${encodeURIComponent(id)}/packages`}
        buttonLabel="Open Packages"
      />
    </PageFrame>
  );
}

export function ServerFirewallPage() {
  const id = useServerId();
  return (
    <PageFrame>
      <PageHeader
        icon={Flame}
        title="Firewall"
        description="Firewall rules and open ports on this server."
        id={id}
      />
      <ClassicCard
        title="Firewall rules"
        description="Turn the firewall on or off and open or close ports on this server."
        href={`/servers/${encodeURIComponent(id)}/firewall`}
        buttonLabel="Open Firewall"
      />
    </PageFrame>
  );
}

export function ServerNodesPage() {
  const id = useServerId();
  return (
    <PageFrame>
      <PageHeader
        icon={Network}
        title="Nodes"
        description="Swarm nodes that can run services."
        id={id}
      />
      <ClassicCard
        title="Swarm nodes"
        description="Managers and workers in the Swarm, with their availability and labels, and the commands to join this server."
        href={`/servers/${encodeURIComponent(id)}/nodes`}
        buttonLabel="Open Nodes"
      />
    </PageFrame>
  );
}

export function ServerSecurityPage() {
  const id = useServerId();
  const { data, isPending, isError } = useQuery({
    queryKey: ["server-security", id],
    queryFn: () => apiGet(`/api/servers/${encodeURIComponent(id)}/security`),
  });
  const rows = normalizeRows(data);
  const serverTime = textValue((data as any)?.time ?? (data as any)?.serverTime);
  const timezone = textValue((data as any)?.timezone ?? (data as any)?.timeZone);

  return (
    <PageFrame>
      <PageHeader
        icon={ShieldCheck}
        title="Security"
        description="Security checks for this server."
        id={id}
      />
      {isPending ? (
        <LoadingState />
      ) : isError ? (
        <p className="text-sm text-muted-foreground">Could not load the security checks.</p>
      ) : (
        <>
          <StatusRows rows={rows} emptyText="No security checks were reported for this server." />
          {serverTime && (
            <p className="text-xs text-muted-foreground">
              Clock of the server: {serverTime}
              {timezone ? ` (${timezone})` : ""}
            </p>
          )}
        </>
      )}
    </PageFrame>
  );
}

export function ServerHealthPage() {
  const id = useServerId();
  const { data, isPending, isError } = useQuery({
    queryKey: ["server-health", id],
    queryFn: () => apiGet(`/api/servers/${encodeURIComponent(id)}/health`),
  });
  const rows = normalizeRows(data);

  return (
    <PageFrame>
      <PageHeader
        icon={HeartPulse}
        title="Health"
        description="Limits and problems on this server that can stop deployments."
        id={id}
      />
      {isPending ? (
        <LoadingState />
      ) : isError ? (
        <p className="text-sm text-muted-foreground">Could not load the health of this server.</p>
      ) : (
        <StatusRows rows={rows} emptyText="No health items were reported for this server." />
      )}
    </PageFrame>
  );
}

export function ServerCommandPage() {
  const id = useServerId();
  const [command, setCommand] = useState("");
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [running, setRunning] = useState(false);
  const [output, setOutput] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [jobUrl, setJobUrl] = useState<string | null>(null);

  async function runCommand() {
    if (!command.trim() || running) return;
    setConfirmOpen(false);
    setRunning(true);
    setError(null);
    setOutput(null);
    setJobUrl(null);
    try {
      const res = await apiPost(
        `/servers/${encodeURIComponent(id)}/command`,
        new URLSearchParams({ command }),
      );
      const html = await res.text();
      if (res.url.includes("/login")) {
        throw new Error("Your session has expired. Sign in again and retry.");
      }
      // The classic handler redirects to the job page, so the log has to be read out of that HTML.
      const doc = new DOMParser().parseFromString(html, "text/html");
      const preferred =
        doc.querySelector("#job-log, pre.log")?.textContent ??
        doc.querySelector("pre")?.textContent ??
        "";
      const allPres = Array.from(doc.querySelectorAll("pre"))
        .map((pre) => pre.textContent ?? "")
        .filter((text) => text.trim());
      const text = preferred.trim() ? preferred : allPres.join("\n");
      if (res.url) setJobUrl(res.url);
      if (!res.ok) {
        setError(
          text.trim() ||
            doc.body?.textContent?.trim().slice(0, 500) ||
            `Request failed (${res.status})`,
        );
        return;
      }
      setOutput(text);
    } catch (e) {
      setError(e instanceof Error ? e.message : "The command could not be run.");
    } finally {
      setRunning(false);
    }
  }

  const outputSection: ReactNode =
    output !== null || running ? (
      <section className="flex flex-col gap-2">
        <h2 className="text-sm font-medium">Output</h2>
        {output ? (
          <pre className="max-h-96 overflow-auto rounded-lg border bg-muted/40 p-4 text-xs whitespace-pre-wrap">
            {output}
          </pre>
        ) : (
          <p className="text-sm text-muted-foreground">
            {running ? "Running..." : "No output was returned yet."}
          </p>
        )}
        {jobUrl && (
          <p className="text-sm">
            <a href={jobUrl} className="inline-flex items-center gap-1 underline underline-offset-4">
              Open the job page
              <ExternalLink className="size-3.5" aria-hidden />
            </a>
          </p>
        )}
      </section>
    ) : null;

  return (
    <PageFrame>
      <PageHeader
        icon={Terminal}
        title="Command"
        description="Run a command or script on this server as root."
        id={id}
      />
      <p className="text-sm text-muted-foreground">
        Runs as root and cannot ask for input. The command and its output are kept in Activity, so
        do not type passwords here.
      </p>
      <div className="flex flex-col gap-2">
        <Label htmlFor="server-command">Command or script</Label>
        <Textarea
          id="server-command"
          value={command}
          onChange={(e) => setCommand(e.target.value)}
          placeholder="docker ps"
          spellCheck={false}
          disabled={running}
          className="min-h-32 font-mono"
        />
      </div>
      <div>
        <Button
          disabled={!command.trim() || running}
          isLoading={running}
          onClick={() => setConfirmOpen(true)}
        >
          Run as root
        </Button>
      </div>
      {error && (
        <div
          role="alert"
          className="rounded-lg border border-destructive/50 bg-destructive/10 px-4 py-3 text-sm break-words text-destructive"
        >
          {error}
        </div>
      )}
      {outputSection}
      <Dialog
        open={confirmOpen}
        onOpenChange={(open) => {
          if (!running) setConfirmOpen(open);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Run command as root?</DialogTitle>
          </DialogHeader>
          <DialogDescription>
            This runs on the server as root and cannot ask for input. Its output is kept in
            Activity.
          </DialogDescription>
          <pre className="max-h-48 overflow-auto rounded-lg border bg-muted/40 p-3 font-mono text-xs whitespace-pre-wrap">
            {command}
          </pre>
          <DialogFooter>
            <Button
              variant="outline"
              disabled={running}
              onClick={() => setConfirmOpen(false)}
            >
              Cancel
            </Button>
            <Button
              variant="destructive"
              disabled={running}
              isLoading={running}
              onClick={() => void runCommand()}
            >
              Run as root
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </PageFrame>
  );
}
