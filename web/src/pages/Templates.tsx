import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useParams } from "@tanstack/react-router";
import {
  ArrowLeft,
  Bookmark,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  LayoutTemplate,
  Loader2,
  Package,
  Search,
  Star,
} from "lucide-react";
import { useMemo, useState } from "react";
import { PageFrame } from "@/components/layout/AppShell";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { apiGet, apiPost } from "@/lib/api";
import { cn } from "@/lib/utils";

const PAGE_SIZE = 48;

interface TemplateEntry {
  id: string;
  name: string;
  description?: string;
  tags?: any[];
  logo?: any;
  bookmarked?: boolean;
  version?: string;
  [key: string]: any;
}

function tagLabel(tag: any): string {
  if (typeof tag === "string") return tag;
  return tag?.name ?? tag?.label ?? "";
}

function Tags({ tags }: { tags?: any[] }) {
  const labels = (Array.isArray(tags) ? tags : []).map(tagLabel).filter(Boolean);
  if (!labels.length) return null;
  return (
    <span className="mt-3 flex flex-wrap gap-1.5">
      {labels.map((label, i) => (
        <span
          key={`${label}-${i}`}
          className="inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium"
        >
          {label}
        </span>
      ))}
    </span>
  );
}

function firstNonEmptyString(...values: unknown[]): string {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) return value.trim();
    if (typeof value === "number" && Number.isFinite(value)) return String(value);
  }
  return "";
}

function humanizeSlug(id: string): string {
  const text = id
    .replace(/[-_]+/g, " ")
    .trim()
    .replace(/\b\w/g, (c) => c.toUpperCase());
  return text || id;
}

function logoCandidate(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (value && typeof value === "object") {
    const obj = value as Record<string, unknown>;
    return firstNonEmptyString(obj.url, obj.src, obj.href, obj.path, obj.name);
  }
  return "";
}

function resolveLogoSrc(sources: any[], templateId: string): string {
  const keys = ["logo", "logoUrl", "logo_url", "icon", "iconUrl", "image", "imageUrl"];
  for (const source of sources) {
    if (!source || typeof source !== "object") continue;
    for (const key of keys) {
      const raw = logoCandidate(source[key]);
      if (!raw || /^javascript:/i.test(raw)) continue;
      if (/^(data:image\/|blob:|https?:\/\/|\/|\.\/|\.\.\/)/i.test(raw)) return raw;
      if (raw.includes("/")) return raw;
      if (templateId) {
        return `https://templates.dokploy.com/blueprints/${encodeURIComponent(templateId)}/${encodeURIComponent(raw)}`;
      }
      return raw;
    }
  }
  return "";
}

function TemplateLogo({ src, name }: { src: string; name: string }) {
  const [failed, setFailed] = useState(false);
  if (src && !failed) {
    return (
      <span className="flex size-12 shrink-0 items-center justify-center overflow-hidden rounded-lg border bg-muted/40">
        <img
          src={src}
          alt={name ? `${name} logo` : ""}
          className="size-full object-contain"
          onError={() => setFailed(true)}
        />
      </span>
    );
  }
  return (
    <span className="flex size-12 shrink-0 items-center justify-center rounded-lg border bg-muted/40">
      <Package className="size-6 text-muted-foreground" />
    </span>
  );
}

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

function normalizeLinks(meta: any): { label: string; url: string }[] {
  const out: { label: string; url: string }[] = [];
  const push = (label: any, url: any) => {
    if (typeof url !== "string" || !url || out.some((l) => l.url === url)) return;
    let text = typeof label === "string" && label ? label : url;
    if (text === url) {
      try {
        text = new URL(url).hostname.replace(/^www\./, "");
      } catch {
        text = url;
      }
    }
    out.push({ label: text, url });
  };
  const raw = meta?.links ?? meta?.urls;
  if (Array.isArray(raw)) {
    for (const l of raw) {
      if (typeof l === "string") push(l, l);
      else push(l?.label ?? l?.name ?? l?.title, l?.url ?? l?.href ?? l?.link);
    }
  } else if (raw && typeof raw === "object") {
    for (const [label, url] of Object.entries(raw)) push(label, url);
  }
  push("Website", meta?.website ?? meta?.url);
  push("Documentation", meta?.documentation ?? meta?.docs);
  push("GitHub", meta?.github);
  return out;
}

export function TemplatesPage() {
  const queryClient = useQueryClient();
  const { data, isPending, isError } = useQuery({
    queryKey: ["templates"],
    queryFn: () => apiGet("/api/templates") as Promise<{ templates: TemplateEntry[] }>,
  });
  const [search, setSearch] = useState("");
  const [tag, setTag] = useState("");
  const [bookmarkedOnly, setBookmarkedOnly] = useState(false);
  const [page, setPage] = useState(0);

  const bookmark = useMutation({
    mutationFn: (id: string) =>
      apiPost(`/templates/${encodeURIComponent(id)}/bookmark`, new URLSearchParams()),
    onSettled: () => void queryClient.invalidateQueries({ queryKey: ["templates"] }),
  });

  const templates = data?.templates ?? [];

  const allTags = useMemo(() => {
    const seen = new Set<string>();
    for (const t of templates) for (const tag of t.tags ?? []) {
      const label = tagLabel(tag);
      if (label) seen.add(label);
    }
    return [...seen];
  }, [templates]);

  const filtered = useMemo(() => {
    let rows = [...templates];
    const term = search.trim().toLowerCase();
    if (term) {
      rows = rows.filter((t) =>
        `${t.name} ${t.description ?? ""} ${(t.tags ?? []).map(tagLabel).join(" ")}`
          .toLowerCase()
          .includes(term)
      );
    }
    if (tag) rows = rows.filter((t) => (t.tags ?? []).some((x) => tagLabel(x) === tag));
    if (bookmarkedOnly) rows = rows.filter((t) => t.bookmarked);
    return rows;
  }, [templates, search, tag, bookmarkedOnly]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const currentPage = Math.min(page, totalPages - 1);
  const paged = filtered.slice(currentPage * PAGE_SIZE, (currentPage + 1) * PAGE_SIZE);

  return (
    <PageFrame>
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h1 className="flex items-center gap-2 text-xl font-semibold">
            <LayoutTemplate className="size-6 self-center text-muted-foreground" />
            Templates
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Browse and deploy community templates. Check what a template runs before you deploy it.
          </p>
        </div>
        <Button asChild variant="secondary" className="w-fit">
          <Link to={"/templates/import" as any}>Import</Link>
        </Button>
      </div>

      <div className="flex min-h-[60vh] flex-col gap-4 border-t pt-8">
        {isPending ? (
          <div className="flex min-h-[50vh] items-center justify-center gap-2 text-sm text-muted-foreground">
            <span>Loading...</span>
            <Loader2 className="size-4 animate-spin" />
          </div>
        ) : isError ? (
          <div className="mt-6 text-center text-sm text-muted-foreground">Could not load templates.</div>
        ) : (
          <>
            <div className="flex w-full flex-col gap-4 sm:flex-row sm:items-center">
              <div className="relative flex-1">
                <Input
                  value={search}
                  onChange={(e) => {
                    setSearch(e.target.value);
                    setPage(0);
                  }}
                  placeholder="Filter templates..."
                  aria-label="Search templates"
                  className="pr-10"
                />
                <Search className="absolute top-1/2 right-3 size-4 -translate-y-1/2 text-muted-foreground" />
              </div>
              <div className="flex items-center gap-2">
                <select
                  aria-label="Filter by tag"
                  value={tag}
                  onChange={(e) => {
                    setTag(e.target.value);
                    setPage(0);
                  }}
                  className="h-10 rounded-md border border-input bg-transparent px-3 text-sm dark:bg-input/30"
                >
                  <option value="">All tags</option>
                  {allTags.map((t) => (
                    <option key={t} value={t}>
                      {t}
                    </option>
                  ))}
                </select>
                <Button
                  type="button"
                  variant={bookmarkedOnly ? "secondary" : "outline"}
                  aria-pressed={bookmarkedOnly}
                  aria-label="Show bookmarked only"
                  onClick={() => {
                    setBookmarkedOnly((v) => !v);
                    setPage(0);
                  }}
                >
                  <Bookmark className={cn("size-4", bookmarkedOnly && "fill-current")} />
                  Bookmarked only
                </Button>
              </div>
            </div>

            {paged.length === 0 ? (
              <div className="mt-6 flex h-[50vh] w-full flex-col items-center justify-center gap-4">
                <LayoutTemplate className="size-8 self-center text-muted-foreground" />
                <span className="text-center font-medium text-muted-foreground">No templates found</span>
              </div>
            ) : (
              <>
                <div className="grid w-full grid-cols-[repeat(auto-fill,minmax(300px,1fr))] gap-5">
                  {paged.map((t) => {
                    const version = t.version != null && String(t.version) ? String(t.version) : "";
                    const pending = bookmark.isPending && bookmark.variables === t.id;
                    return (
                      <div
                        key={t.id}
                        className="group relative rounded-xl border bg-transparent transition-colors hover:bg-border/60"
                      >
                        <Link
                          to={"/templates/$id" as any}
                          params={{ id: t.id } as any}
                          className="flex h-full w-full flex-col p-5"
                          aria-label={t.name}
                        >
                          <div className="flex items-start gap-3 pr-9">
                            <span className="flex size-10 shrink-0 items-center justify-center rounded-lg border bg-muted/40">
                              <Package className="size-5 text-muted-foreground" />
                            </span>
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-baseline gap-x-2">
                                <span className="truncate font-medium">{t.name}</span>
                                {version && (
                                  <span className="font-mono text-xs text-muted-foreground">{version}</span>
                                )}
                              </div>
                              {t.description && (
                                <p className="mt-1 line-clamp-2 text-sm text-muted-foreground">{t.description}</p>
                              )}
                            </div>
                          </div>
                          <Tags tags={t.tags} />
                        </Link>
                        <button
                          type="button"
                          aria-label={
                            t.bookmarked ? `Remove bookmark from ${t.name}` : `Bookmark ${t.name}`
                          }
                          aria-pressed={Boolean(t.bookmarked)}
                          disabled={pending}
                          className="absolute top-6 right-5 z-10 shrink-0 rounded-md p-1 transition-colors hover:bg-accent disabled:opacity-50"
                          onClick={() => bookmark.mutate(t.id)}
                        >
                          <Star
                            className={cn(
                              "size-5",
                              t.bookmarked
                                ? "fill-amber-400 text-amber-400"
                                : "text-muted-foreground"
                            )}
                          />
                        </button>
                      </div>
                    );
                  })}
                </div>
                {totalPages > 1 && (
                  <div className="flex items-center justify-between">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={currentPage === 0}
                      onClick={() => setPage(currentPage - 1)}
                    >
                      <ChevronLeft className="size-4" /> Previous
                    </Button>
                    <span className="text-sm text-muted-foreground">
                      Page {currentPage + 1} of {totalPages}
                    </span>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={currentPage >= totalPages - 1}
                      onClick={() => setPage(currentPage + 1)}
                    >
                      Next <ChevronRight className="size-4" />
                    </Button>
                  </div>
                )}
              </>
            )}
          </>
        )}
      </div>
    </PageFrame>
  );
}

export function TemplateDetailPage() {
  const queryClient = useQueryClient();
  const { id } = useParams({ strict: false }) as { id?: string };
  const templateId = id ?? "";
  const { data, isPending } = useQuery({
    queryKey: ["template", templateId],
    queryFn: () => apiGet(`/api/templates/${encodeURIComponent(templateId)}`),
    enabled: Boolean(templateId),
  });
  const { data: listData } = useQuery({
    queryKey: ["templates"],
    queryFn: () => apiGet("/api/templates") as Promise<{ templates: TemplateEntry[] }>,
  });
  const { data: serversData } = useQuery({
    queryKey: ["servers"],
    queryFn: () => apiGet("/api/servers"),
  });
  const { data: projectsData } = useQuery({
    queryKey: ["projects"],
    queryFn: () => apiGet("/api/projects"),
  });
  const [serverId, setServerId] = useState("");
  const [environmentId, setEnvironmentId] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showCompose, setShowCompose] = useState(false);

  const bookmark = useMutation({
    mutationFn: (id: string) =>
      apiPost(`/templates/${encodeURIComponent(id)}/bookmark`, new URLSearchParams()),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ["templates"] });
      void queryClient.invalidateQueries({ queryKey: ["template", templateId] });
    },
  });

  const servers = useMemo(() => normalizeServers(serversData), [serversData]);
  const environments = useMemo(() => normalizeEnvironments(projectsData), [projectsData]);
  const effectiveServerId = servers.find((s) => s.id === serverId)?.id ?? servers[0]?.id ?? "";
  const defaultEnvironment = environments.find((e) => e.isDefault) ?? environments[0];
  const effectiveEnvironmentId =
    environments.find((e) => e.id === environmentId)?.id ?? defaultEnvironment?.id ?? "";

  if (isPending || !data) {
    return (
      <PageFrame>
        <div className="flex min-h-[50vh] items-center justify-center gap-2 text-sm text-muted-foreground">
          <span>Loading...</span>
          <Loader2 className="size-4 animate-spin" />
        </div>
      </PageFrame>
    );
  }

  const detail: any = data;
  const meta: any =
    detail && typeof detail.template === "object" && detail.template !== null
      ? detail.template
      : detail;
  const fromList = (listData?.templates ?? []).find((t) => t.id === templateId);
  const nameCandidate = firstNonEmptyString(meta?.name, meta?.title, fromList?.name, fromList?.title);
  const name =
    nameCandidate && nameCandidate.toLowerCase() !== templateId.toLowerCase()
      ? nameCandidate
      : humanizeSlug(templateId);
  const description = firstNonEmptyString(meta?.description, fromList?.description);
  const metaTags = Array.isArray(meta?.tags)
    ? meta.tags
    : typeof meta?.tags === "string" && meta.tags
      ? [meta.tags]
      : [];
  const listTags = Array.isArray(fromList?.tags) ? fromList.tags : [];
  const tags = metaTags.length ? metaTags : listTags;
  const versionRaw = meta?.version ?? fromList?.version;
  const version = versionRaw != null && String(versionRaw) ? String(versionRaw) : "";
  const bookmarked =
    typeof meta?.bookmarked === "boolean"
      ? meta.bookmarked
      : typeof fromList?.bookmarked === "boolean"
        ? fromList.bookmarked
        : Boolean(meta?.bookmarked ?? fromList?.bookmarked);
  const logoSrc = resolveLogoSrc([meta, fromList], templateId);
  const links = normalizeLinks({ ...fromList, ...meta });
  const fileCandidates = [
    detail?.file,
    detail?.composeFile,
    detail?.compose,
    meta?.file,
    meta?.composeFile,
    meta?.compose,
  ];
  let file = "";
  for (const candidate of fileCandidates) {
    if (typeof candidate === "string" && candidate) {
      file = candidate;
      break;
    }
    if (candidate && typeof candidate === "object") {
      const text = firstNonEmptyString(
        (candidate as Record<string, unknown>).content,
        (candidate as Record<string, unknown>).text,
        (candidate as Record<string, unknown>).yaml,
        (candidate as Record<string, unknown>).file
      );
      if (text) {
        file = text;
        break;
      }
    }
  }

  const submit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!effectiveServerId || !effectiveEnvironmentId) return;
    setBusy(true);
    setError(null);
    try {
      const res = await apiPost(
        `/templates/${encodeURIComponent(templateId)}`,
        new URLSearchParams({ server: effectiveServerId, environment: effectiveEnvironmentId })
      );
      if (res.url.includes("/login")) {
        window.location.href = "/login";
        return;
      }
      if (!res.ok) throw new Error(`Request failed (${res.status})`);
      window.location.href = res.url ? new URL(res.url).pathname : `/templates/${templateId}`;
    } catch {
      setBusy(false);
      setError("Could not create the service from this template.");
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
          <div className="mt-4 flex items-start gap-3">
            <TemplateLogo key={logoSrc || "no-logo"} src={logoSrc} name={name} />
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-baseline gap-x-2">
                <h1 className="text-xl font-semibold">{name}</h1>
                {version && <span className="font-mono text-xs text-muted-foreground">{version}</span>}
              </div>
              {description && <p className="mt-1 text-sm text-muted-foreground">{description}</p>}
              <Tags tags={tags} />
              {links.length > 0 && (
                <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1">
                  {links.map((l) => (
                    <a
                      key={l.url}
                      href={l.url}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 text-sm text-primary underline-offset-4 hover:underline"
                    >
                      {l.label} <ExternalLink className="size-3" />
                    </a>
                  ))}
                </div>
              )}
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="shrink-0"
              aria-label={bookmarked ? `Remove bookmark from ${name}` : `Bookmark ${name}`}
              aria-pressed={bookmarked}
              disabled={bookmark.isPending}
              onClick={() => bookmark.mutate(templateId)}
            >
              <Star className={cn("size-4", bookmarked && "fill-amber-400 text-amber-400")} />
              Bookmark
            </Button>
          </div>
        </div>

        <section aria-label="Deploy this template" className="rounded-xl border p-5">
          <h2 className="text-base font-medium">Deploy this template</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Creates the service with new passwords and a test domain. You can change everything
            before you deploy it.
          </p>
          <form onSubmit={(e) => void submit(e)} className="mt-4 flex flex-col gap-4">
          {error && (
            <div
              role="alert"
              className="rounded-lg border border-destructive/25 bg-destructive/10 px-3 py-2 text-[13px] text-muted-foreground"
            >
              {error}
            </div>
          )}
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
          <div>
            <Button
              type="submit"
              disabled={busy || !effectiveServerId || !effectiveEnvironmentId}
            >
              {busy ? (
                <>
                  <Loader2 className="size-4 animate-spin" /> Creating...
                </>
              ) : (
                "Create service"
              )}
            </Button>
          </div>
          </form>
        </section>

        <section className="rounded-xl border">
          <button
            type="button"
            aria-expanded={showCompose}
            aria-controls="template-compose"
            onClick={() => setShowCompose((v) => !v)}
            className="flex w-full items-center justify-between gap-2 px-5 py-3.5 text-left"
          >
            <span className="text-base font-medium">Compose file</span>
            <ChevronDown
              className={cn("size-4 shrink-0 text-muted-foreground transition-transform", showCompose && "rotate-180")}
            />
          </button>
          {showCompose && (
            <div id="template-compose" className="border-t px-5 py-4">
              {file ? (
                <pre className="max-h-[32rem] overflow-auto rounded-xl border bg-muted/40 p-4 font-mono text-xs leading-relaxed">
                  {file}
                </pre>
              ) : (
                <p className="text-sm text-muted-foreground">No Compose file preview available.</p>
              )}
            </div>
          )}
        </section>
      </div>
    </PageFrame>
  );
}
