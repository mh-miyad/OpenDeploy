import { useQuery } from "@tanstack/react-query";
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
  Pencil,
  Upload,
} from "lucide-react";
import { PageFrame } from "@/components/layout/AppShell";
import { Button } from "@/components/ui/button";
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
      </div>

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
    </PageFrame>
  );
}
