import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useParams, useSearch } from "@tanstack/react-router";
import {
  ChevronRight,
  Download,
  File,
  FilePlus2,
  Folder,
  FolderOpen,
  FolderPlus,
  Loader2,
  Lock,
  LockOpen,
  Pencil,
  Upload,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { PageFrame } from "@/components/layout/AppShell";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { apiGet } from "@/lib/api";

interface FileEntry {
  name: string;
  isDir: boolean;
  size: number | null;
  modified: number | string | null;
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function normalizePath(path: string): string {
  const parts: string[] = [];
  for (const part of path.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") parts.pop();
    else parts.push(part);
  }
  return `/${parts.join("/")}`;
}

function joinPath(base: string, name: string): string {
  return base === "/" ? `/${name}` : `${base}/${name}`;
}

// Matches Maud's `encode` in src/files.rs, which keeps slashes readable.
function encodePath(path: string): string {
  return path.split("/").map(encodeURIComponent).join("/");
}

function numValue(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function modifiedDate(value: number | string | null): Date | null {
  if (value === null) return null;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return null;
    const date = new Date(Math.abs(value) < 1e11 ? value * 1000 : value);
    return Number.isNaN(date.getTime()) ? null : date;
  }
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (/^-?\d+(\.\d+)?$/.test(trimmed)) return modifiedDate(Number(trimmed));
  const date = new Date(trimmed);
  return Number.isNaN(date.getTime()) ? null : date;
}

function formatBytes(size: number | null): string {
  if (size === null || size < 0 || !Number.isFinite(size)) return "—";
  if (size < 1024) return `${Math.round(size)} B`;
  const units = ["KB", "MB", "GB", "TB", "PB"];
  let value = size;
  let unit = "B";
  for (const next of units) {
    if (value < 1024) break;
    value /= 1024;
    unit = next;
  }
  return `${value >= 100 ? Math.round(value) : value.toFixed(1)} ${unit}`;
}

function formatModified(value: number | string | null): string {
  const date = modifiedDate(value);
  if (!date) return "—";
  const diffSec = (date.getTime() - Date.now()) / 1000;
  const abs = Math.abs(diffSec);
  const label = (n: number, unit: string) =>
    diffSec < 0
      ? `${n} ${unit}${n === 1 ? "" : "s"} ago`
      : `in ${n} ${unit}${n === 1 ? "" : "s"}`;
  if (abs < 60) return diffSec < 0 ? "just now" : "in a few seconds";
  if (abs < 3600) return label(Math.floor(abs / 60), "minute");
  if (abs < 86400) return label(Math.floor(abs / 3600), "hour");
  const days = Math.floor(abs / 86400);
  if (days < 7) return label(days, "day");
  if (days < 30) return label(Math.floor(days / 7), "week");
  if (days < 365) return label(Math.floor(days / 30), "month");
  return label(Math.floor(days / 365), "year");
}

function normalizeEntry(raw: unknown): FileEntry | null {
  const entry = record(raw);
  if (!entry) return null;
  const rawName =
    typeof entry.name === "string"
      ? entry.name
      : typeof entry.fileName === "string"
        ? entry.fileName
        : "";
  const name = rawName.replace(/^\.\//, "").replace(/\/$/, "");
  if (!name || name === "." || name === "..") return null;

  const dirValue =
    entry.isDir ?? entry.isDirectory ?? entry.is_directory ?? entry.directory ?? entry.dir;
  const isDir =
    typeof dirValue === "boolean"
      ? dirValue
      : typeof dirValue === "string"
        ? ["true", "dir", "directory", "folder"].includes(dirValue.toLowerCase())
        : typeof entry.type === "string"
          ? ["dir", "directory", "folder"].includes(entry.type.toLowerCase())
          : false;

  const modified =
    typeof entry.modified === "number" || typeof entry.modified === "string"
      ? entry.modified
      : typeof entry.modifiedAt === "number" || typeof entry.modifiedAt === "string"
        ? entry.modifiedAt
        : typeof entry.mtime === "number" || typeof entry.mtime === "string"
          ? entry.mtime
          : null;

  return { name, isDir, size: numValue(entry.size), modified };
}

function parseListing(
  data: unknown,
  fallbackPath: string,
): { path: string; entries: FileEntry[] | null; raw: string | null } {
  const root = record(data);
  let listRaw: unknown;
  if (Array.isArray(data)) {
    listRaw = data;
  } else if (root) {
    const inner = record(root.data);
    if (Array.isArray(root.entries)) listRaw = root.entries;
    else if (Array.isArray(root.files)) listRaw = root.files;
    else if (Array.isArray(root.items)) listRaw = root.items;
    else if (Array.isArray(root.data)) listRaw = root.data;
    else if (inner && Array.isArray(inner.entries)) listRaw = inner.entries;
    else if (inner && Array.isArray(inner.files)) listRaw = inner.files;
    else if (inner && Array.isArray(inner.items)) listRaw = inner.items;
  }

  const entries = Array.isArray(listRaw)
    ? listRaw
        .map(normalizeEntry)
        .filter((entry): entry is FileEntry => entry !== null)
    : null;
  entries?.sort((a, b) =>
    a.isDir === b.isDir ? a.name.localeCompare(b.name) : a.isDir ? -1 : 1,
  );

  const raw =
    root && typeof root.raw === "string"
      ? root.raw
      : root && typeof root.rawText === "string"
        ? root.rawText
        : null;
  const path =
    root && typeof root.path === "string" && root.path
      ? normalizePath(root.path)
      : fallbackPath;

  return { path, entries, raw };
}

function serverNameOf(data: unknown): string | undefined {
  const root = record(data);
  const inner = root ? record(root.server) : null;
  if (inner && typeof inner.name === "string" && inner.name.trim()) return inner.name;
  if (root && typeof root.name === "string" && root.name.trim()) return root.name;
  return undefined;
}

// settings.readDirectories answers with a flat list of file names such as
// "traefik.yml" and "dynamic/middlewares.yml".
function parseTraefikNames(data: unknown): string[] | null {
  const root = record(data);
  const list = Array.isArray(data)
    ? data
    : Array.isArray(root?.items)
      ? root.items
      : Array.isArray(root?.data)
        ? root.data
        : Array.isArray(root?.directories)
          ? root.directories
          : Array.isArray(root?.files)
            ? root.files
            : null;
  if (!list) return null;
  return list
    .filter((name): name is string => typeof name === "string" && !!name.trim())
    .map((name) => name.replace(/^\.\//, "").replace(/^\/+/, ""));
}

function parseTraefikContent(data: unknown): string | null {
  if (typeof data === "string") return data;
  if (data === null) return "";
  const root = record(data);
  if (root && typeof root.content === "string") return root.content;
  if (root && "content" in root) return "";
  if (root && typeof root.data === "string") return root.data;
  return null;
}

interface TraefikNode {
  name: string;
  path: string;
  isDir: boolean;
  children: TraefikNode[];
}

function buildTraefikTree(names: string[]): TraefikNode[] {
  const roots: TraefikNode[] = [];
  for (const filePath of names) {
    const segments = filePath.split("/").filter(Boolean);
    let level = roots;
    segments.forEach((segment, index) => {
      const isLast = index === segments.length - 1;
      const path = segments.slice(0, index + 1).join("/");
      let node = level.find((entry) => entry.path === path);
      if (!node) {
        node = { name: segment, path, isDir: !isLast, children: [] };
        level.push(node);
      }
      if (!isLast) {
        node.isDir = true;
        level = node.children;
      }
    });
  }
  const sortLevel = (nodes: TraefikNode[]) => {
    nodes.sort((a, b) =>
      a.isDir === b.isDir ? a.name.localeCompare(b.name) : a.isDir ? -1 : 1,
    );
    nodes.forEach((node) => sortLevel(node.children));
  };
  sortLevel(roots);
  return roots;
}

// Cheap client-side sanity check only; the server validates the file on save.
function clientValidationError(filePath: string, content: string): string | null {
  if (!content.trim()) return "This file is empty. Write something, or pick another file.";
  const isYaml = filePath.endsWith(".yml") || filePath.endsWith(".yaml");
  if (isYaml && content.split("\n").some((line) => line.startsWith("\t"))) {
    return "This YAML file is indented with a tab. Use spaces instead.";
  }
  return null;
}

function TraefikTreeList({
  nodes,
  depth,
  selected,
  onSelect,
}: {
  nodes: TraefikNode[];
  depth: number;
  selected: string | null;
  onSelect: (path: string) => void;
}) {
  return (
    <ul className="space-y-0.5">
      {nodes.map((node) =>
        node.isDir ? (
          <li key={node.path}>
            <div
              className="flex items-center gap-2 px-2 py-1.5 text-sm font-medium"
              style={{ paddingLeft: `${depth * 1.25 + 0.5}rem` }}
            >
              <Folder className="size-4 shrink-0 text-muted-foreground" aria-hidden />
              <span className="min-w-0 truncate">{node.name}</span>
            </div>
            <TraefikTreeList
              nodes={node.children}
              depth={depth + 1}
              selected={selected}
              onSelect={onSelect}
            />
          </li>
        ) : (
          <li key={node.path}>
            <button
              type="button"
              onClick={() => onSelect(node.path)}
              aria-current={selected === node.path ? "true" : undefined}
              className={`flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left font-mono text-sm hover:bg-muted/60 ${
                selected === node.path ? "bg-muted font-medium" : ""
              }`}
              style={{ paddingLeft: `${depth * 1.25 + 0.5}rem` }}
            >
              <File className="size-4 shrink-0 text-muted-foreground" aria-hidden />
              <span className="min-w-0 truncate">{node.name}</span>
            </button>
          </li>
        ),
      )}
    </ul>
  );
}

function TraefikFileEditor({ serverId, filePath }: { serverId: string; filePath: string }) {
  const queryClient = useQueryClient();
  const [locked, setLocked] = useState(true);
  const [draft, setDraft] = useState("");
  const [skipValidation, setSkipValidation] = useState(false);
  const [clientError, setClientError] = useState<string | null>(null);
  const [savedMessage, setSavedMessage] = useState<string | null>(null);

  const fileQuery = useQuery({
    queryKey: ["traefik-file", serverId, filePath],
    queryFn: () =>
      apiGet(
        `/api/settings/traefik/file?path=${encodeURIComponent(filePath)}&serverId=${encodeURIComponent(serverId)}`,
      ),
    retry: false,
  });
  const savedContent = parseTraefikContent(fileQuery.data);
  const savedText = savedContent ?? "";

  useEffect(() => {
    if (savedContent !== null) setDraft(savedContent);
  }, [savedContent]);

  const saveMutation = useMutation({
    // The operation rejects unknown fields, so skip-validation stays client-side.
    mutationFn: async () => {
      const res = await fetch("/api/settings/traefik/file", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: filePath, traefikConfig: draft, serverId }),
      });
      if (res.url.includes("/login")) throw new Error("Your session has expired. Please sign in again.");
      const data = (await res.json().catch(() => null)) as Record<string, unknown> | null;
      if (!res.ok) {
        throw new Error(
          typeof data?.message === "string" ? data.message : `Save failed (${res.status}).`,
        );
      }
      return data;
    },
    onSuccess: async (data) => {
      const root = record(data);
      setSavedMessage(
        root && typeof root.message === "string" && root.message ? root.message : "Saved.",
      );
      setClientError(null);
      await queryClient.invalidateQueries({ queryKey: ["traefik-file", serverId, filePath] });
    },
  });

  const save = () => {
    setSavedMessage(null);
    if (!skipValidation) {
      const error = clientValidationError(filePath, draft);
      if (error) {
        setClientError(error);
        return;
      }
    }
    setClientError(null);
    saveMutation.mutate();
  };

  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="min-w-0 truncate font-mono text-sm font-medium">{filePath}</h2>
        <div className="flex shrink-0 items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setLocked((value) => !value)}
            aria-pressed={!locked}
          >
            {locked ? <Lock className="size-4" /> : <LockOpen className="size-4" />}
            {locked ? "Unlock" : "Lock"}
          </Button>
          <Button
            type="button"
            size="sm"
            onClick={save}
            disabled={
              locked ||
              fileQuery.isPending ||
              fileQuery.isError ||
              saveMutation.isPending ||
              draft === savedText
            }
          >
            {saveMutation.isPending && <Loader2 className="size-4 animate-spin" />}
            Save
          </Button>
        </div>
      </div>

      {fileQuery.isPending ? (
        <div className="flex min-h-[20rem] items-center justify-center gap-2 text-sm text-muted-foreground">
          <span>Loading...</span>
          <Loader2 className="size-4 animate-spin" />
        </div>
      ) : fileQuery.isError ? (
        <div className="flex flex-col items-start gap-3 rounded-xl border px-4 py-6">
          <p className="text-sm">
            Could not load this file
            {fileQuery.error instanceof Error ? ` (${fileQuery.error.message})` : ""}.
          </p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              void fileQuery.refetch();
            }}
          >
            Retry
          </Button>
        </div>
      ) : (
        <textarea
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          readOnly={locked}
          spellCheck={false}
          aria-label={`Contents of ${filePath}`}
          className="h-[60vh] min-h-[24rem] w-full resize-y rounded-lg border border-input bg-transparent px-3 py-2 font-mono text-sm outline-none read-only:bg-muted/30 focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
        />
      )}

      <div className="flex items-center gap-2">
        <Checkbox
          id="traefik-skip-validation"
          checked={skipValidation}
          onCheckedChange={(value) => setSkipValidation(value === true)}
          disabled={locked}
        />
        <label htmlFor="traefik-skip-validation" className="text-sm">
          Skip validation
        </label>
        <span className="text-xs text-muted-foreground">
          Skips the check here; the server still validates the file when saving.
        </span>
      </div>

      {clientError && (
        <p role="alert" className="text-sm text-destructive">
          {clientError}
        </p>
      )}
      {saveMutation.isError && (
        <p role="alert" className="text-sm text-destructive">
          {saveMutation.error instanceof Error
            ? saveMutation.error.message
            : "Could not save this file."}
        </p>
      )}
      {savedMessage && (
        <p role="status" className="text-sm text-muted-foreground">
          {savedMessage}
        </p>
      )}
    </div>
  );
}

function TraefikFilesPanel({ serverId, names }: { serverId: string; names: string[] }) {
  const [selectedFile, setSelectedFile] = useState<string | null>(null);
  const activeFile =
    selectedFile && names.includes(selectedFile)
      ? selectedFile
      : (names.find((name) => name === "traefik.yml") ?? names[0] ?? null);
  const tree = useMemo(() => buildTraefikTree(names), [names]);

  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm text-muted-foreground">
        Warning: Traefik reads these files directly. An invalid file can take the sites on this
        server offline, and saving <span className="font-mono">traefik.yml</span> restarts
        Traefik. Files OpenDeploy generates are rewritten when a domain or another setting of
        a service changes.
      </p>
      <div className="flex flex-col gap-4 lg:flex-row">
        <aside
          aria-label="Traefik files"
          className="shrink-0 rounded-xl border p-2 lg:w-64 lg:overflow-y-auto"
        >
          {names.length === 0 ? (
            <p className="px-2 py-1.5 text-sm text-muted-foreground">
              No Traefik files found. Traefik may not be set up on this server yet.
            </p>
          ) : (
            <TraefikTreeList
              nodes={tree}
              depth={0}
              selected={activeFile}
              onSelect={setSelectedFile}
            />
          )}
        </aside>
        <section aria-label="Traefik file editor" className="min-w-0 flex-1">
          {activeFile ? (
            <TraefikFileEditor key={activeFile} serverId={serverId} filePath={activeFile} />
          ) : (
            <p className="text-sm text-muted-foreground">Select a file to edit it.</p>
          )}
        </section>
      </div>
    </div>
  );
}

export function ServerFilesPage() {
  const { id } = useParams({ strict: false }) as { id: string };
  const { path: searchPath } = useSearch({ strict: false }) as { path?: string };
  const navigate = useNavigate();
  const currentPath = normalizePath(
    typeof searchPath === "string" && searchPath ? searchPath : "/",
  );

  const serverQuery = useQuery({
    queryKey: ["server", id],
    queryFn: () => apiGet(`/api/servers/${encodeURIComponent(id)}`),
    enabled: !!id,
  });
  const serverName = serverNameOf(serverQuery.data) ?? id;
  const [activeTab, setActiveTab] = useState("server");

  // settings.readDirectories is a read operation, so it uses GET with the
  // fields in the address (see src/api.rs); writes use POST/JSON.
  const traefikQuery = useQuery({
    queryKey: ["traefik-directories", id],
    queryFn: () =>
      apiGet(`/api/settings/traefik/directories?serverId=${encodeURIComponent(id)}`),
    enabled: !!id,
    retry: false,
  });
  const traefikNames =
    traefikQuery.data !== undefined ? parseTraefikNames(traefikQuery.data) : null;
  const traefikAvailable = traefikQuery.isSuccess && traefikNames !== null;
  const shownTab = traefikAvailable && activeTab === "traefik" ? "traefik" : "server";

  // The SPA route shares its URL with the Maud page, so internal navigation
  // must stay client-side; a plain <a href> would load Maud instead.
  const go = (next: string) => {
    const path = normalizePath(next);
    void navigate({
      href: `/servers/${id}/files?path=${encodeURIComponent(path)}`,
      replace: true,
    });
  };

  const filesQuery = useQuery({
    queryKey: ["server-files", id, currentPath],
    queryFn: () =>
      apiGet(
        `/api/servers/${encodeURIComponent(id)}/files?path=${encodeURIComponent(currentPath)}`,
      ),
    enabled: !!id,
    retry: false,
  });

  const listing =
    filesQuery.data !== undefined ? parseListing(filesQuery.data, currentPath) : null;
  const activePath = listing?.path ?? currentPath;
  const segments = activePath.split("/").filter(Boolean);
  const parentPath =
    segments.length > 1 ? `/${segments.slice(0, -1).join("/")}` : "/";

  const maudPage = (path: string) => `/servers/${id}/files?path=${encodePath(path)}`;
  const maudDownload = (path: string) =>
    `/servers/${id}/files/download?path=${encodePath(path)}`;
  const spaHref = (path: string) =>
    `/servers/${id}/files?path=${encodeURIComponent(normalizePath(path))}`;

  const entries = listing?.entries ?? null;
  const showFallback =
    filesQuery.isError || (filesQuery.data !== undefined && entries === null);
  const raw = listing?.raw ?? null;

  return (
    <PageFrame>
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold">Files</h1>
          <p className="mt-1 text-sm text-muted-foreground">{serverName}</p>
        </div>
        {shownTab === "server" && (
        <div className="flex flex-wrap items-center gap-2">
          <Button asChild variant="outline" size="sm">
            <a href={`${maudPage(activePath)}#new`}>
              <FolderPlus className="size-4" />
              New folder
            </a>
          </Button>
          <Button asChild variant="outline" size="sm">
            <a href={`${maudPage(activePath)}#new`}>
              <FilePlus2 className="size-4" />
              New file
            </a>
          </Button>
          <Button asChild size="sm">
            <a href={maudPage(activePath)}>
              <Upload className="size-4" />
              Upload
            </a>
          </Button>
        </div>
        )}
      </div>

      <Tabs value={shownTab} onValueChange={setActiveTab}>
        <TabsList>
          <TabsTrigger value="server">Server files</TabsTrigger>
          {traefikAvailable && <TabsTrigger value="traefik">Traefik files</TabsTrigger>}
        </TabsList>
        <TabsContent value="server" className="flex flex-col gap-4">
      <nav
        aria-label="Breadcrumb"
        className="flex flex-wrap items-center gap-1 font-mono text-sm"
      >
        <a
          href={spaHref("/")}
          onClick={(e) => {
            e.preventDefault();
            go("/");
          }}
          className="text-muted-foreground hover:underline"
        >
          /
        </a>
        {segments.map((segment, index) => {
          const path = `/${segments.slice(0, index + 1).join("/")}`;
          const isLast = index === segments.length - 1;
          return (
            <span key={path} className="flex items-center gap-1">
              <ChevronRight className="size-3 text-muted-foreground" aria-hidden />
              <a
                href={spaHref(path)}
                aria-current={isLast ? "page" : undefined}
                onClick={(e) => {
                  e.preventDefault();
                  go(path);
                }}
                className={
                  isLast
                    ? "text-foreground"
                    : "text-muted-foreground hover:underline"
                }
              >
                {segment}
              </a>
            </span>
          );
        })}
      </nav>

      {filesQuery.isPending ? (
        <div className="flex min-h-[40vh] items-center justify-center gap-2 text-sm text-muted-foreground">
          <span>Loading...</span>
          <Loader2 className="size-4 animate-spin" />
        </div>
      ) : showFallback ? (
        <div className="flex flex-col items-center justify-center gap-3 rounded-xl border px-4 py-16 text-center">
          <FolderOpen className="size-8 text-muted-foreground" aria-hidden />
          <p className="font-medium">Could not load files</p>
          <p className="max-w-md text-sm text-muted-foreground">
            The file listing is not available for this folder
            {filesQuery.error instanceof Error
              ? ` (${filesQuery.error.message}).`
              : "."}{" "}
            Manage files in the classic file manager instead.
          </p>
          {raw && (
            <pre className="max-h-[50vh] w-full max-w-2xl overflow-auto rounded-lg bg-muted/40 p-4 text-left font-mono text-xs">
              {raw}
            </pre>
          )}
          <Button asChild variant="outline" size="sm">
            <a href={maudPage(activePath)}>Open file manager</a>
          </Button>
        </div>
      ) : entries && entries.length === 0 ? (
        <div className="flex flex-col items-center justify-center gap-3 rounded-xl border py-16">
          <FolderOpen className="size-8 text-muted-foreground" aria-hidden />
          <p className="text-sm text-muted-foreground">This folder is empty</p>
        </div>
      ) : (
        <div className="overflow-hidden rounded-xl border">
          <div className="flex items-center gap-3 border-b bg-muted/40 px-4 py-2 text-xs text-muted-foreground">
            <span className="w-4 shrink-0" aria-hidden />
            <span className="min-w-0 flex-1">Name</span>
            <span className="hidden w-24 shrink-0 text-right sm:block">Size</span>
            <span className="hidden w-40 shrink-0 md:block">Modified</span>
            <span className="w-44 shrink-0 text-right">Actions</span>
          </div>
          <ul className="divide-y">
            {segments.length > 0 && (
              <li>
                <button
                  type="button"
                  onClick={() => go(parentPath)}
                  className="flex w-full items-center gap-3 px-4 py-2.5 text-left text-sm hover:bg-muted/50"
                >
                  <Folder
                    className="size-4 shrink-0 text-muted-foreground"
                    aria-hidden
                  />
                  <span className="min-w-0 flex-1 truncate">..</span>
                  <span className="hidden w-24 shrink-0 sm:block" aria-hidden />
                  <span className="hidden w-40 shrink-0 md:block" aria-hidden />
                  <span className="w-44 shrink-0" aria-hidden />
                </button>
              </li>
            )}
            {entries?.map((entry) => {
              const entryPath = joinPath(activePath, entry.name);
              const modifiedDateValue = modifiedDate(entry.modified);
              return (
                <li
                  key={entry.name}
                  className="flex items-center gap-3 px-4 py-2.5 text-sm hover:bg-muted/50"
                >
                  {entry.isDir ? (
                    <Folder
                      className="size-4 shrink-0 text-muted-foreground"
                      aria-hidden
                    />
                  ) : (
                    <File
                      className="size-4 shrink-0 text-muted-foreground"
                      aria-hidden
                    />
                  )}
                  {entry.isDir ? (
                    <a
                      href={spaHref(entryPath)}
                      onClick={(e) => {
                        e.preventDefault();
                        go(entryPath);
                      }}
                      className="min-w-0 flex-1 truncate hover:underline"
                    >
                      {entry.name}
                    </a>
                  ) : (
                    <a
                      href={maudPage(entryPath)}
                      className="min-w-0 flex-1 truncate hover:underline"
                    >
                      {entry.name}
                    </a>
                  )}
                  <span className="hidden w-24 shrink-0 text-right text-xs text-muted-foreground tabular-nums sm:block">
                    {entry.isDir ? "—" : formatBytes(entry.size)}
                  </span>
                  <span
                    className="hidden w-40 shrink-0 truncate text-xs text-muted-foreground md:block"
                    title={
                      modifiedDateValue
                        ? modifiedDateValue.toLocaleString()
                        : undefined
                    }
                  >
                    {formatModified(entry.modified)}
                  </span>
                  <span className="flex w-44 shrink-0 items-center justify-end gap-1">
                    <Button asChild variant="ghost" size="sm">
                      <a href={maudDownload(entryPath)}>
                        <Download className="size-4" />
                        Download
                      </a>
                    </Button>
                    {!entry.isDir && (
                      <Button asChild variant="ghost" size="sm">
                        <a href={maudPage(entryPath)}>
                          <Pencil className="size-4" />
                          Edit
                        </a>
                      </Button>
                    )}
                  </span>
                </li>
              );
            })}
          </ul>
        </div>
      )}
        </TabsContent>
        {traefikAvailable && traefikNames && (
          <TabsContent value="traefik">
            <TraefikFilesPanel serverId={id} names={traefikNames} />
          </TabsContent>
        )}
      </Tabs>
    </PageFrame>
  );
}
