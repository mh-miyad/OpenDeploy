import { useQuery } from "@tanstack/react-query";
import { useParams } from "@tanstack/react-router";
import { Copy, Download, Pause, Play, Search } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { PageFrame } from "@/components/layout/AppShell";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { toast } from "sonner";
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
  { value: "720h", label: "Last 30 days" },
];

const LINE_PRESETS = [100, 300, 500, 1000, 5000];
const DISPLAY_LINE_CAP = 5000;

const selectClass =
  "h-10 rounded-md border border-input bg-transparent px-3 text-sm dark:bg-input/30";

function logsBase(kind: string, id: string) {
  if (kind === "application") return `/applications/${id}/logs`;
  if (kind === "compose") return `/compose/${id}/logs`;
  return `/databases/${kind}/${id}/logs`;
}

function toLines(value: string) {
  if (!value) return [];
  const parts = value.split("\n");
  if (parts[parts.length - 1] === "") parts.pop();
  return parts;
}

function lastLines(value: string, max: number) {
  const kept = toLines(value).slice(-max);
  return kept.length ? `${kept.join("\n")}\n` : "";
}

function newLineCount(previous: string, next: string) {
  const prev = toLines(previous);
  const cur = toLines(next);
  if (!prev.length) return cur.length;
  const idx = cur.lastIndexOf(prev[prev.length - 1]);
  return idx >= 0 ? cur.length - idx - 1 : cur.length;
}

// Each poll returns a full tail snapshot, so only the lines after the last displayed one are new.
function appendBuffered(current: string, buffered: string, max: number) {
  if (!buffered) return current;
  if (!current.trim()) return lastLines(buffered, max);
  const cur = toLines(current);
  const buf = toLines(buffered);
  const idx = buf.lastIndexOf(cur[cur.length - 1]);
  if (idx < 0) return lastLines(buffered, max);
  return lastLines([...cur, ...buf.slice(idx + 1)].join("\n"), max);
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
  const [bufferedCount, setBufferedCount] = useState(0);
  const preRef = useRef<HTMLPreElement>(null);
  const bufferTextRef = useRef("");
  const bufferedCountRef = useRef(0);
  const bufferUrlRef = useRef("");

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
    if (!kind || !id) return;
    if (bufferUrlRef.current !== url) {
      bufferUrlRef.current = url;
      bufferTextRef.current = "";
      bufferedCountRef.current = 0;
      setBufferedCount(0);
    }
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
        if (cancelled) return;
        if (paused) {
          bufferedCountRef.current += newLineCount(bufferTextRef.current || text, body);
          bufferTextRef.current = body;
          setBufferedCount(bufferedCountRef.current);
        } else {
          setText(body);
        }
        setError(null);
        setLoaded(true);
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
    if (!follow || !preRef.current || window.getSelection()?.toString()) return;
    preRef.current.scrollTop = preRef.current.scrollHeight;
  }, [text, follow]);

  const toggleType = (value: string) =>
    setTypes((prev) => (prev.includes(value) ? prev.filter((t) => t !== value) : [...prev, value]));

  const resumeLogs = () => {
    setText((prev) => appendBuffered(prev, bufferTextRef.current, lines));
    bufferTextRef.current = "";
    bufferedCountRef.current = 0;
    setBufferedCount(0);
    setPaused(false);
  };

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

  const displayedLines = useMemo(() => toLines(text), [text]);
  const hiddenCount = Math.max(0, displayedLines.length - DISPLAY_LINE_CAP);
  const displayedText = displayedLines.slice(-DISPLAY_LINE_CAP).join("\n");

  const empty = !text.trim();

  return (
    <PageFrame>
      <div>
        <h1 className="text-xl font-semibold">{serviceName ?? "Logs"}</h1>
        <p className="mt-1 text-sm text-muted-foreground">Logs{kind ? ` · ${kind}` : ""}</p>
      </div>

      <div className="flex flex-wrap items-center gap-2 rounded-xl border p-4">
        <select
          aria-label="Lines"
          value={String(lines)}
          onChange={(e) => setLines(Number(e.target.value))}
          className={selectClass}
        >
          {LINE_PRESETS.map((n) => (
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
        <details className="relative">
          <summary
            aria-label="Log types"
            className={`${selectClass} flex cursor-pointer list-none items-center [&::-webkit-details-marker]:hidden`}
          >
            Types{types.length !== LOG_TYPES.length ? ` (${types.length})` : ""}
          </summary>
          <div className="absolute left-0 z-20 mt-1 flex min-w-40 flex-col gap-1.5 rounded-md border bg-popover p-3 text-popover-foreground shadow-md">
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
          </div>
        </details>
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
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <span className="flex items-center gap-2 text-sm">
            Follow
            <Switch checked={follow} onCheckedChange={setFollow} aria-label="Follow logs" />
          </span>
          <Button variant="outline" size="sm" onClick={paused ? resumeLogs : () => setPaused(true)}>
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

      {error && <p className="text-sm text-destructive">{error}</p>}

      {paused && (
        <p className="rounded-md border bg-muted/40 px-3 py-2 text-sm text-muted-foreground">
          Logs paused ({bufferedCount} new lines buffered)
        </p>
      )}

      <div className="relative">
        <pre
          ref={preRef}
          aria-label="Logs"
          className="max-h-[70vh] min-h-[200px] overflow-auto rounded-lg border bg-muted/40 p-4 font-mono text-xs leading-relaxed"
        >
          {hiddenCount > 0 && (
            <span className="block text-muted-foreground">+{hiddenCount} older lines hidden{"\n"}</span>
          )}
          {displayedText}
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
