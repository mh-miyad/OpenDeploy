import { useQuery } from "@tanstack/react-query";
import { Blocks, Database, Folder, Globe, Loader2, RefreshCw, Server, Terminal, Trash2 } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { PageFrame } from "@/components/layout/AppShell";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { apiGet, apiPost } from "@/lib/api";

interface ServerItem {
  id: string;
  name: string;
  local: boolean;
  buildsConcurrency?: number | null;
}

// Maud handlers use Axum Form, which expects urlencoded bodies, not multipart.
function formBody(data: FormData) {
  return new URLSearchParams([...data.entries()].map(([k, v]) => [k, String(v)]));
}

export function WebServerPage() {
  const [host, setHost] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // The panel-domain handler derives both from the host alone: a saved domain
  // is always HTTPS with a Let's Encrypt certificate, an empty one is neither.
  const https = host.trim().length > 0;

  const saveDomain = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setBusy(true);
    setStatus(null);
    setError(null);
    const res = await apiPost("/panel-domain", formBody(new FormData(e.currentTarget))).catch(() => null);
    setBusy(false);
    if (res?.ok) setStatus("Domain saved.");
    else setError("Could not save the domain.");
  };

  return (
    <PageFrame>
      <section className="flex flex-col gap-4 rounded-xl border p-5">
        <div>
          <h1 className="flex items-center gap-2 text-xl font-semibold">
            <Globe className="size-6 self-center text-muted-foreground" />
            Server Domain
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">Add a domain to your server application.</p>
        </div>
        <form action="/panel-domain" method="post" onSubmit={(e) => void saveDomain(e)} className="flex flex-col gap-4 border-t pt-6">
          <label htmlFor="host" className="flex flex-col gap-1.5 text-sm font-medium">
            Domain (empty to turn it off)
            <Input
              id="host"
              name="host"
              placeholder="opendeploy.example.com"
              autoCapitalize="off"
              value={host}
              onChange={(e) => setHost(e.target.value)}
            />
          </label>
          <div className="flex items-center justify-between gap-4">
            <span className="text-sm font-medium">HTTPS</span>
            <Switch checked={https} disabled aria-label="HTTPS" />
          </div>
          {https && (
            <label htmlFor="certificateType" className="flex flex-col gap-1.5 text-sm font-medium">
              Certificate Type
              <Select value="letsencrypt" disabled>
                <SelectTrigger id="certificateType">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">None</SelectItem>
                  <SelectItem value="letsencrypt">Let&apos;s Encrypt</SelectItem>
                </SelectContent>
              </Select>
            </label>
          )}
          <label htmlFor="letsEncryptEmail" className="flex flex-col gap-1.5 text-sm font-medium">
            Let&apos;s Encrypt E-mail
            <Input id="letsEncryptEmail" type="email" placeholder="you@example.com" autoCapitalize="off" disabled />
          </label>
          <p className="text-sm text-muted-foreground">
            HTTPS, the certificate type and the Let&apos;s Encrypt e-mail are saved in classic settings. A panel domain set here always uses HTTPS
            with a Let&apos;s Encrypt certificate.
          </p>
          <p className="text-sm text-muted-foreground">
            Point the domain&apos;s DNS record to this server first. The certificate is requested when the domain is first opened.
          </p>
          {status && <p className="text-sm text-emerald-500">{status}</p>}
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <div className="flex justify-end">
            <Button type="submit" disabled={busy}>
              {busy ? "Saving..." : "Save"}
            </Button>
          </div>
        </form>
      </section>

      <section className="flex flex-col gap-4 rounded-xl border p-5">
        <div>
          <h2 className="flex items-center gap-2 text-xl font-semibold">
            <Server className="size-6 self-center text-muted-foreground" />
            Web Server
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">Reload or clean the web server.</p>
        </div>
        <div className="grid gap-4 border-t pt-6 md:grid-cols-2">
          <div className="flex flex-col items-start gap-2 rounded-lg border p-4">
            <Button asChild variant="outline">
              <a href="/servers/local/web">
                <RefreshCw className="size-4" /> Reload web server
              </a>
            </Button>
            <p className="text-sm text-muted-foreground">Restart Traefik from the classic web server page. Websites are briefly offline.</p>
          </div>
          <div className="flex flex-col items-start gap-2 rounded-lg border p-4">
            <Button asChild variant="outline">
              <a href="/servers/local/web">
                <Trash2 className="size-4" /> Clean web server
              </a>
            </Button>
            <p className="text-sm text-muted-foreground">Manage certificates, files and cleanup on the classic web server page.</p>
          </div>
          <div className="flex flex-col items-start gap-2 rounded-lg border p-4">
            <Button asChild variant="outline">
              <a href="/servers/local/terminal">
                <Terminal className="size-4" /> Terminal
              </a>
            </Button>
            <p className="text-sm text-muted-foreground">Open a terminal in this server.</p>
          </div>
          <div className="flex flex-col items-start gap-2 rounded-lg border p-4">
            <Button asChild variant="outline">
              <a href="/servers/local/files">
                <Folder className="size-4" /> Files
              </a>
            </Button>
            <p className="text-sm text-muted-foreground">Browse and edit files on this server.</p>
          </div>
          <div className="flex flex-col items-start gap-2 rounded-lg border p-4">
            <Button asChild variant="outline">
              <a href="/servers/local/docker">
                <Blocks className="size-4" /> Docker
              </a>
            </Button>
            <p className="text-sm text-muted-foreground">Containers, images and volumes on this server.</p>
          </div>
        </div>
      </section>

      <section className="flex flex-col gap-4 rounded-xl border p-5">
        <div>
          <h2 className="flex items-center gap-2 text-xl font-semibold">
            <Database className="size-6 self-center text-muted-foreground" />
            Backups
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">Backups of databases and the web server.</p>
        </div>
        <div className="flex flex-wrap items-center gap-4 border-t pt-6">
          <Button asChild variant="outline">
            <a href="/backups">Open backups</a>
          </Button>
          <p className="text-sm text-muted-foreground">Manage backups in the classic UI.</p>
        </div>
      </section>
    </PageFrame>
  );
}

function BuildsConcurrencyRow({ server, onSaved }: { server: ServerItem; onSaved?: () => void }) {
  const current = Number(server.buildsConcurrency ?? 1) || 1;
  const [value, setValue] = useState(String(current));
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setValue(String(current));
  }, [current]);

  const parsed = Number(value);
  const hasChanges = value !== String(current) && Number.isInteger(parsed) && parsed >= 1 && parsed <= 100;

  const save = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setBusy(true);
    setStatus(null);
    setError(null);
    const res = await apiPost(`/servers/${server.id}/builds`, formBody(new FormData(e.currentTarget))).catch(() => null);
    setBusy(false);
    if (res?.ok) {
      setStatus("Builds concurrency updated.");
      onSaved?.();
    } else {
      setError("Could not update builds concurrency.");
    }
  };

  return (
    <form onSubmit={(e) => void save(e)} className="flex flex-col gap-3 rounded-lg border p-3">
      <div className="flex flex-row items-center justify-between gap-4">
        <div className="space-y-0.5">
          <p className="text-sm font-medium">{server.name || server.id}</p>
          <span className="rounded border px-1.5 py-0.5 text-xs text-muted-foreground">{server.local ? "local host" : "remote server"}</span>
        </div>
        <div className="flex items-center gap-2">
          <Input
            name="count"
            type="number"
            min={1}
            max={100}
            value={value}
            onChange={(e) => {
              setValue(e.target.value);
              setStatus(null);
              setError(null);
            }}
            className="w-20"
            aria-label={`Concurrent builds for ${server.name || server.id}`}
          />
          <Button type="submit" size="sm" disabled={!hasChanges || busy}>
            Save
          </Button>
        </div>
      </div>
      {status && <p className="text-sm text-emerald-500">{status}</p>}
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </form>
  );
}

export function DeploymentsSettingsPage() {
  const { data, isPending, refetch } = useQuery({
    queryKey: ["servers"],
    queryFn: () => apiGet("/api/servers") as Promise<{ servers?: ServerItem[] }>,
  });
  const servers = (data?.servers ?? []).filter((s) => s?.id);
  const local = servers.find((s) => s.local);
  const remote = servers.filter((s) => !s.local);

  return (
    <PageFrame>
      <section className="flex flex-col gap-6 rounded-xl border p-5">
        <div>
          <h1 className="text-xl font-semibold">Concurrent Builds</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Configure how many deployments can build at the same time on each server.
          </p>
        </div>
        <div className="border-yellow-500/30 bg-yellow-500/10 text-sm p-3 rounded-lg">
          Builds of the same service are always serialized.
        </div>
        {isPending ? (
          <div className="flex min-h-[30vh] items-center justify-center gap-2 text-sm text-muted-foreground">
            <span>Loading...</span>
            <Loader2 className="size-4 animate-spin" />
          </div>
        ) : (
          <div className="flex flex-col gap-6">
            {local && (
              <div className="flex flex-col gap-2">
                <p className="text-sm font-medium text-muted-foreground">{local.name || "OpenDeploy Server"}</p>
                <BuildsConcurrencyRow server={local} onSaved={() => void refetch()} />
              </div>
            )}
            <div className="flex flex-col gap-2">
              <p className="text-sm font-medium text-muted-foreground">Remote Servers</p>
              {remote.length > 0 ? (
                <div className="flex flex-col gap-3">
                  {remote.map((server) => (
                    <BuildsConcurrencyRow key={server.id} server={server} onSaved={() => void refetch()} />
                  ))}
                </div>
              ) : (
                <p className="rounded-lg border border-dashed p-4 text-center text-sm text-muted-foreground">
                  No remote servers added yet.
                </p>
              )}
            </div>
          </div>
        )}
      </section>
    </PageFrame>
  );
}
