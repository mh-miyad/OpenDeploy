import { useQuery } from "@tanstack/react-query";
import { useParams } from "@tanstack/react-router";
import { Copy, Download, Pause, Play, Search } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { PageFrame } from "@/components/layout/AppShell";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { toast } from "@/components/ui/sonner";
import { Switch } from "@/components/ui/switch";
import { apiGet } from "@/lib/api";

const LOG_TYPES = [
  { value: "error", label: "Error" },
  { value: "warning", label: "Warning" },
  { value: "info", label: "Info" },
  { value: "success", label: "Success" },
  { value: "debug", label: "Debug" },
];

const SINCE_OPTIONS = [
  { value: "", label: "Any time" },
  { value: "1h", label: "Last hour" },
  { value: "6h", label: "Last 6 hours" },
  { value: "24h", label: "Last day" },
  { value: "168h", label: "Last week" },
];

const selectClass =
  "h-10 rounded-md border border-input bg-transparent px-3 text-sm dark:bg-input/30";

function logsBase(kind: string, id: string) {
  if (kind === "application") return `/applications/${id}/logs`;
  if (kind === "compose") return `/compose/${id}/logs`;
  return `/databases/${kind}/${id}/logs`;
}

export function ServiceLogsPage() {
  const params = useParams({ strict: false }) as unknown as { kind?: string; id?: string };
  const kind = params.kind ?? "";
  const id = params.id ?? "";

  const { data: service } = useQuery({
    queryKey: ["service", kind, id],
    queryFn: () => apiGet(`/api/services/${kind}/${id}`) as Promise<{ name: string }>,
    enabled: !!kind && !!id,
  });
  const serviceName = service?.name;

  const [search, setSearch] = useState("");
  const [debouncedQ, setDebouncedQ] = useState("");
  const [lines, setLines] = useState(500);
  const [since, setSince] = useState("");
  const [types, setTypes] = useState<string[]>(LOG_TYPES.map((t) => t.value));
  const [paused, setPaused] = useState(false);
  const [follow, setFollow] = useState(true);
  const [text, setText] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const preRef = useRef<HTMLPreElement>(null);

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedQ(search.trim()), 400);
    return () => clearTimeout(timer);
  }, [search]);

  const url = useMemo(() => {
    const query = new URLSearchParams();
    query.set("raw", "text");
    query.set("lines", String(lines));
    if (since) query.set("since", since);
    if (debouncedQ) query.set("q", debouncedQ);
    for (const type of types) query.append("types", type);
    query.set("times", "on");
    return `${logsBase(kind, id)}?${query.toString()}`;
  }, [kind, id, lines, since, debouncedQ, types]);

  useEffect(() => {
    if (paused || !kind || !id) return;
    let cancelled = false;

    const tick = async () => {
      if (document.hidden) return;
      try {
        const res = await fetch(url, {
          credentials: "same-origin",
          signal: AbortSignal.timeout(25000),
        });
        if (!res.ok) throw new Error(`Request failed (${res.status})`);
        const body = await res.text();
        if (!cancelled) {
          setText(body);
          setError(null);
          setLoaded(true);
        }
      } catch (e) {
        if (!cancelled) {
          setError(e instanceof Error ? e.message : "Could not load logs.");
          setLoaded(true);
        }
      }
    };

    void tick();
    if (!follow) return () => {
      cancelled = true;
    };
    const timer = setInterval(() => void tick(), 3000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [url, paused, follow, kind, id]);

  useEffect(() => {
    if (follow && preRef.current) preRef.current.scrollTop = preRef.current.scrollHeight;
  }, [text, follow]);

  const toggleType = (value: string) =>
    setTypes((prev) => (prev.includes(value) ? prev.filter((t) => t !== value) : [...prev, value]));

  const copyLogs = async () => {
    try {
      await navigator.clipboard.writeText(text);
      toast("Logs copied to clipboard");
    } catch {
      toast("Could not copy logs");
    }
  };

  const downloadLogs = () => {
    const name = (serviceName ?? "service").replace(/[^\w.-]+/g, "-");
    const blob = new Blob([text], { type: "text/plain;charset=utf-8" });
    const objectUrl = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = objectUrl;
    anchor.download = `${name}-logs.log`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(objectUrl);
  };

  const empty = !text.trim();

  return (
    <PageFrame>
      <div>
        <h1 className="text-xl font-semibold">{serviceName ?? "Logs"}</h1>
        <p className="mt-1 text-sm text-muted-foreground">Logs{kind ? ` · ${kind}` : ""}</p>
      </div>

      <div className="flex flex-col gap-3 rounded-xl border p-4">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-52 flex-1">
            <Input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search logs..."
              aria-label="Search logs"
              className="pr-10"
            />
            <Search className="absolute top-1/2 right-3 size-4 -translate-y-1/2 text-muted-foreground" />
          </div>
          <select
            aria-label="Lines"
            value={String(lines)}
            onChange={(e) => setLines(Number(e.target.value))}
            className={selectClass}
          >
            {[100, 500, 1000, 5000].map((n) => (
              <option key={n} value={n}>
                {n} lines
              </option>
            ))}
          </select>
          <select
            aria-label="Since"
            value={since}
            onChange={(e) => setSince(e.target.value)}
            className={selectClass}
          >
            {SINCE_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm text-muted-foreground">Types</span>
          {LOG_TYPES.map((t) => (
            <label key={t.value} className="flex items-center gap-1.5 text-sm">
              <input
                type="checkbox"
                checked={types.includes(t.value)}
                onChange={() => toggleType(t.value)}
                aria-label={t.label}
              />
              {t.label}
            </label>
          ))}
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <span className="flex items-center gap-2 text-sm">
              Follow
              <Switch checked={follow} onCheckedChange={setFollow} aria-label="Follow logs" />
            </span>
            <Button variant="outline" size="sm" onClick={() => setPaused((v) => !v)}>
              {paused ? <Play /> : <Pause />}
              {paused ? "Resume" : "Pause"}
            </Button>
            <Button variant="outline" size="sm" onClick={() => void copyLogs()} disabled={empty}>
              <Copy />
              Copy
            </Button>
            <Button variant="outline" size="sm" onClick={downloadLogs} disabled={empty}>
              <Download />
              Download
            </Button>
          </div>
        </div>
      </div>

      {error && <p className="text-sm text-destructive">{error}</p>}

      <div className="relative">
        <pre
          ref={preRef}
          aria-label="Logs"
          className="max-h-[70vh] min-h-[200px] overflow-auto rounded-lg border bg-muted/40 p-4 font-mono text-xs leading-relaxed"
        >
          {text}
        </pre>
        {empty && !error && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center text-sm text-muted-foreground">
            {loaded ? "No logs found" : "Loading logs..."}
          </div>
        )}
      </div>
    </PageFrame>
  );
}
