import { FitAddon } from "@xterm/addon-fit";
import { useQuery } from "@tanstack/react-query";
import { useParams, useSearch } from "@tanstack/react-router";
import { Terminal as XTerm } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { useEffect, useRef, useState } from "react";
import { PageFrame } from "@/components/layout/AppShell";
import { Button } from "@/components/ui/button";
import { apiGet } from "@/lib/api";

const KEYS = [
  { label: "Esc", codes: "27" },
  { label: "Tab", codes: "9" },
  { label: "Ctrl+C", codes: "3" },
  { label: "Ctrl+D", codes: "4" },
  { label: "↑", codes: "27 91 65" },
  { label: "↓", codes: "27 91 66" },
  { label: "←", codes: "27 91 68" },
  { label: "→", codes: "27 91 67" },
] as const;

export function TerminalPage() {
  const { id } = useParams({ strict: false }) as { id: string };
  const { container = "" } = useSearch({ strict: false }) as { container?: string };
  const termRef = useRef<HTMLDivElement>(null);
  const socketRef = useRef<WebSocket | null>(null);
  const termInstanceRef = useRef<XTerm | null>(null);
  const encoderRef = useRef(new TextEncoder());
  const [msg, setMsg] = useState<string | null>(null);

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data } = useQuery({ queryKey: ["server", id], queryFn: () => apiGet(`/api/servers/${id}`) as Promise<any> });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const serverName: string = (data as any)?.name ?? (data as any)?.server?.name ?? id;
  const title = container || serverName;

  const send = (input: string) => {
    if (socketRef.current?.readyState === WebSocket.OPEN) {
      socketRef.current.send(encoderRef.current.encode(input));
    }
  };

  const sendKey = (codes: string) => {
    send(String.fromCharCode(...codes.split(" ").map(Number)));
    termInstanceRef.current?.focus();
  };

  useEffect(() => {
    const el = termRef.current;
    if (!el) return;

    const term = new XTerm({
      cursorBlink: true,
      fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
      fontSize: 13,
      lineHeight: 1.25,
      scrollback: 5000,
      theme: {
        background: "#0c0c0d",
        foreground: "#fafafa",
        cursor: "#fafafa",
        selectionBackground: "#3f3f46",
      },
    });
    termInstanceRef.current = term;
    const fit = new FitAddon();
    term.loadAddon(fit);
    el.innerHTML = "";
    term.open(el);
    fit.fit();

    const proto = location.protocol === "https:" ? "wss:" : "ws:";
    const params = new URLSearchParams();
    if (container) params.set("container", container);
    params.set("cols", String(term.cols));
    params.set("rows", String(term.rows));
    const socket = new WebSocket(`${proto}://${location.host}/servers/${id}/terminal/connect?${params.toString()}`);
    socketRef.current = socket;
    socket.binaryType = "arraybuffer";

    socket.onmessage = (event) => {
      if (typeof event.data === "string") {
        if (event.data === "Connected") {
          setMsg(null);
          fit.fit();
          term.focus();
        } else {
          setMsg(event.data);
        }
      } else if (event.data instanceof ArrayBuffer) {
        term.write(new Uint8Array(event.data));
      } else if (event.data instanceof Blob) {
        void event.data.arrayBuffer().then((buf) => term.write(new Uint8Array(buf)));
      }
    };
    socket.onerror = () => setMsg((prev) => prev ?? "The connection could not be opened.");
    socket.onclose = () => setMsg((prev) => prev ?? "The connection was closed.");

    const dataDisposable = term.onData((input) => {
      if (socket.readyState === WebSocket.OPEN) socket.send(encoderRef.current.encode(input));
    });
    const resizeDisposable = term.onResize(({ cols, rows }) => {
      if (socket.readyState === WebSocket.OPEN) socket.send(`${cols}x${rows}`);
    });
    const resizeObserver = new ResizeObserver(() => fit.fit());
    resizeObserver.observe(el);

    term.focus();

    return () => {
      resizeObserver.disconnect();
      dataDisposable.dispose();
      resizeDisposable.dispose();
      socket.close();
      socketRef.current = null;
      term.dispose();
      termInstanceRef.current = null;
    };
  }, [id, container]);

  return (
    <PageFrame>
      <div>
        <h1 className="text-xl font-semibold">{serverName}</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          {container ? `Inside the container ${container}` : "Terminal"}
        </p>
      </div>

      {msg && (
        <div
          role="alert"
          className="rounded-lg border border-destructive/50 bg-destructive/10 px-4 py-3 text-sm text-destructive"
        >
          {msg}
        </div>
      )}

      <div className="overflow-hidden rounded-xl border bg-[#0c0c0d]">
        <div className="flex items-center gap-2 border-b border-white/10 px-4 py-2.5">
          <span className="flex gap-1.5" aria-hidden="true">
            <span className="size-3 rounded-full bg-[#ff5f57]" />
            <span className="size-3 rounded-full bg-[#febc2e]" />
            <span className="size-3 rounded-full bg-[#28c840]" />
          </span>
          <span className="min-w-0 flex-1 truncate text-center text-sm text-zinc-300">{title}</span>
          <span className="w-12 shrink-0" aria-hidden="true" />
        </div>
        <div ref={termRef} className="h-[460px] overflow-hidden rounded-b bg-[#0c0c0d] p-2" />
      </div>

      <div className="flex flex-wrap gap-1.5">
        {KEYS.map((key) => (
          <Button
            key={key.label}
            type="button"
            variant="outline"
            size="sm"
            data-key={key.codes}
            aria-label={key.label}
            onClick={() => sendKey(key.codes)}
          >
            {key.label}
          </Button>
        ))}
      </div>
    </PageFrame>
  );
}
