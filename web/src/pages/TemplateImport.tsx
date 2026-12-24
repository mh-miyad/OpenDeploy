import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ArrowLeft, LayoutTemplate, Loader2 } from "lucide-react";
import { useMemo, useState } from "react";
import { PageFrame } from "@/components/layout/AppShell";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { apiGet, apiPost } from "@/lib/api";

function normalizeServers(data: any): { id: string; name: string; local: boolean }[] {
  const raw: any[] = Array.isArray(data) ? data : (data?.servers ?? data?.items ?? []);
  const rows = raw
    .map((s: any) => {
      if (Array.isArray(s)) {
        const id = String(s[0] ?? "");
        const local = id === "local";
        return { id, name: local ? "This server" : String(s[1] ?? id), local };
      }
      if (typeof s === "string") {
        const local = s === "local";
        return { id: s, name: local ? "This server" : s, local };
      }
      const id = String(s?.id ?? s?.serverId ?? s?.value ?? "");
      const local = id === "local" || Boolean(s?.isLocal ?? s?.local ?? s?.isThisServer) || s?.name === "This server";
      const name = s?.name ?? s?.serverName ?? s?.label ?? id;
      return { id, name: local ? "This server" : String(name), local };
    })
    .filter((s) => s.id);
  return rows.sort((a, b) => Number(b.local) - Number(a.local));
}

function normalizeEnvironments(data: any): { id: string; label: string; isDefault: boolean }[] {
  const projects: any[] = Array.isArray(data) ? data : (data?.projects ?? data?.items ?? []);
  const rows: { id: string; label: string; isDefault: boolean }[] = [];
  for (const p of projects) {
    const projectName = String(p?.name ?? p?.projectName ?? "Project");
    const envs: any[] = Array.isArray(p?.environments)
      ? p.environments
      : (p?.environmentList ?? p?.envs ?? []);
    for (const e of envs) {
      if (Array.isArray(e)) {
        const id = String(e[0] ?? "");
        if (id) rows.push({ id, label: `${projectName} / ${String(e[1] ?? id)}`, isDefault: false });
      } else if (typeof e === "string") {
        rows.push({ id: e, label: `${projectName} / ${e}`, isDefault: false });
      } else {
        const id = String(e?.id ?? e?.environmentId ?? e?.value ?? "");
        if (!id) continue;
        const name = String(e?.name ?? e?.label ?? id);
        rows.push({ id, label: `${projectName} / ${name}`, isDefault: Boolean(e?.isDefault) });
      }
    }
  }
  return rows;
}

export function TemplateImportPage() {
  const { data: serversData } = useQuery({
    queryKey: ["servers"],
    queryFn: () => apiGet("/api/servers"),
  });
  const { data: projectsData } = useQuery({
    queryKey: ["projects"],
    queryFn: () => apiGet("/api/projects"),
  });
  const [name, setName] = useState("");
  const [serverId, setServerId] = useState("");
  const [environmentId, setEnvironmentId] = useState("");
  const [template, setTemplate] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const servers = useMemo(() => normalizeServers(serversData), [serversData]);
  const environments = useMemo(() => normalizeEnvironments(projectsData), [projectsData]);
  const effectiveServerId = servers.find((s) => s.id === serverId)?.id ?? servers[0]?.id ?? "";
  const defaultEnvironment = environments.find((e) => e.isDefault) ?? environments[0];
  const effectiveEnvironmentId =
    environments.find((e) => e.id === environmentId)?.id ?? defaultEnvironment?.id ?? "";

  const submit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!effectiveServerId || !effectiveEnvironmentId || !name.trim() || !template.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const res = await apiPost(
        "/templates/import",
        new URLSearchParams({
          name: name.trim(),
          server: effectiveServerId,
          environment: effectiveEnvironmentId,
          template,
        })
      );
      if (res.url.includes("/login")) {
        window.location.href = "/login";
        return;
      }
      if (!res.ok) {
        const text = await res.text().catch(() => "");
        const doc = new DOMParser().parseFromString(text, "text/html");
        const alertText = doc.querySelector('[role="alert"]')?.textContent?.trim();
        throw new Error(alertText || `Request failed (${res.status})`);
      }
      window.location.href = res.url ? new URL(res.url).pathname : "/templates";
    } catch (err) {
      setBusy(false);
      setError(err instanceof Error && err.message ? err.message : "Could not import the template.");
    }
  };

  return (
    <PageFrame>
      <div className="flex flex-col gap-6">
        <div>
          <Link
            to={"/templates" as any}
            className="inline-flex items-center gap-1 text-sm text-muted-foreground transition-colors hover:text-foreground"
          >
            <ArrowLeft className="size-4" /> Back to templates
          </Link>
          <h1 className="mt-4 flex items-center gap-2 text-xl font-semibold">
            <LayoutTemplate className="size-6 self-center text-muted-foreground" />
            Import template
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Paste an exported template to create a service with new passwords. Check its Compose
            file before you deploy it.
          </p>
        </div>

        <Card>
          <CardContent className="pt-6">
            <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-4">
              {error && (
                <div
                  role="alert"
                  className="rounded-lg border border-destructive/25 bg-destructive/10 px-3 py-2 text-[13px] text-muted-foreground"
                >
                  {error}
                </div>
              )}
              <label className="flex flex-col gap-1.5 text-sm font-medium">
                Name
                <Input
                  aria-label="Name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  required
                  maxLength={60}
                  placeholder="My service"
                />
              </label>
              <div className="grid gap-4 sm:grid-cols-2">
                <label className="flex flex-col gap-1.5 text-sm font-medium">
                  Server
                  <select
                    aria-label="Server"
                    value={effectiveServerId}
                    onChange={(e) => setServerId(e.target.value)}
                    disabled={servers.length === 0}
                    className="h-10 rounded-md border border-input bg-transparent px-3 text-sm dark:bg-input/30"
                  >
                    {servers.length === 0 ? (
                      <option value="">No servers</option>
                    ) : (
                      servers.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name}
                        </option>
                      ))
                    )}
                  </select>
                </label>
                <label className="flex flex-col gap-1.5 text-sm font-medium">
                  Project / Environment
                  <select
                    aria-label="Project / Environment"
                    value={effectiveEnvironmentId}
                    onChange={(e) => setEnvironmentId(e.target.value)}
                    disabled={environments.length === 0}
                    className="h-10 rounded-md border border-input bg-transparent px-3 text-sm dark:bg-input/30"
                  >
                    {environments.length === 0 ? (
                      <option value="">No project environments</option>
                    ) : (
                      environments.map((env) => (
                        <option key={env.id} value={env.id}>
                          {env.label}
                        </option>
                      ))
                    )}
                  </select>
                </label>
              </div>
              <label className="flex flex-col gap-1.5 text-sm font-medium">
                Exported template (base64)
                <textarea
                  aria-label="Exported template (base64)"
                  value={template}
                  onChange={(e) => setTemplate(e.target.value)}
                  required
                  rows={12}
                  spellCheck={false}
                  placeholder="Paste the whole exported template here, without anything around it."
                  className="w-full rounded-md border border-input bg-transparent px-3 py-2 font-mono text-sm shadow-xs outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50 dark:bg-input/30"
                />
              </label>
              <div>
                <Button
                  type="submit"
                  disabled={
                    busy ||
                    !effectiveServerId ||
                    !effectiveEnvironmentId ||
                    !name.trim() ||
                    !template.trim()
                  }
                >
                  {busy ? (
                    <>
                      <Loader2 className="size-4 animate-spin" /> Importing...
                    </>
                  ) : (
                    "Import"
                  )}
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>
      </div>
    </PageFrame>
  );
}
