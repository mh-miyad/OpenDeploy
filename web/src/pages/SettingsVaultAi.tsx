import { useQuery } from "@tanstack/react-query";
import { useParams } from "@tanstack/react-router";
import { Bot, Copy, ExternalLink, KeyRound, Loader2, Search } from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { PageFrame } from "@/components/layout/AppShell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { apiGet } from "@/lib/api";

type Row = Record<string, unknown>;

function isRow(value: unknown): value is Row {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function textOf(row: Row | undefined, ...keys: string[]): string {
  if (!row) return "";
  for (const key of keys) {
    const value = row[key];
    if (typeof value === "string" && value.trim()) return value.trim();
    if (typeof value === "number" || typeof value === "boolean") return String(value);
  }
  return "";
}

function boolOf(row: Row | undefined, ...keys: string[]): boolean | undefined {
  if (!row) return undefined;
  for (const key of keys) {
    const value = row[key];
    if (value === true || value === false) return value;
    if (value === "true") return true;
    if (value === "false") return false;
  }
  return undefined;
}

function listOf(data: unknown, ...keys: string[]): unknown[] {
  if (Array.isArray(data)) return data;
  if (!isRow(data)) return [];
  for (const key of ["items", ...keys]) {
    const value = data[key];
    if (Array.isArray(value)) return value;
  }
  return [];
}

function rowsOf(data: unknown, ...keys: string[]): Row[] {
  return listOf(data, ...keys).filter(isRow);
}

function entryName(entry: unknown): string {
  if (typeof entry === "string") return entry.trim();
  if (typeof entry === "number") return String(entry);
  if (isRow(entry)) return textOf(entry, "name", "secret", "key", "title", "id");
  return "";
}

function secretNamesOf(data: unknown): string[] {
  const names = listOf(data, "names", "data", "secrets")
    .map(entryName)
    .filter(Boolean);
  return [...new Set(names)];
}

export function VaultNamesPage() {
  const { id } = useParams({ strict: false }) as { id?: string };
  const [search, setSearch] = useState("");

  const { data, isPending, isError } = useQuery({
    queryKey: ["settings-vault-names", id],
    queryFn: () => apiGet(`/api/settings/vaults/${encodeURIComponent(id ?? "")}/names`),
    enabled: !!id,
  });

  const { data: vaultName } = useQuery({
    queryKey: ["settings-vault-name", id],
    queryFn: async () => {
      try {
        const vaults = await apiGet("/api/settings/vaults");
        const vault = rowsOf(vaults, "vaults").find(
          (row) => textOf(row, "vaultProviderId", "vaultId", "id") === id,
        );
        return textOf(vault, "name", "title") || undefined;
      } catch {
        return undefined;
      }
    },
    enabled: !!id,
  });

  const names = useMemo(() => secretNamesOf(data), [data]);
  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase();
    if (!term) return names;
    return names.filter((name) => name.toLowerCase().includes(term));
  }, [names, search]);

  const copyName = async (name: string) => {
    try {
      await navigator.clipboard.writeText(name);
      toast.success(`${name} copied to clipboard`);
    } catch {
      toast.error("Could not copy secret name");
    }
  };

  return (
    <PageFrame>
      <div>
        <h1 className="flex items-center gap-2 text-xl font-semibold">
          <KeyRound className="size-6 self-center text-muted-foreground" />
          {vaultName ? `Secrets in ${vaultName}` : "Secret names"}
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Names of the secrets in this vault, as they are written in variables.
        </p>
        <a
          href="/settings/secrets"
          className="mt-2 inline-block text-sm text-muted-foreground hover:text-foreground"
        >
          All vaults
        </a>
      </div>

      <div className="flex flex-col gap-4 border-t pt-8">
        {isPending ? (
          <div className="flex min-h-[25vh] items-center justify-center gap-2 text-sm text-muted-foreground">
            <span>Loading...</span>
            <Loader2 className="size-4 animate-spin" />
          </div>
        ) : isError ? (
          <div
            role="alert"
            className="rounded-lg border border-destructive/25 bg-destructive/10 px-3 py-2 text-[13px]"
          >
            Could not load secret names.
          </div>
        ) : names.length === 0 ? (
          <div className="flex min-h-[25vh] flex-col items-center justify-center gap-3">
            <KeyRound className="size-8 self-center text-muted-foreground" />
            <span className="text-center font-medium text-muted-foreground">No secrets found</span>
            <span className="max-w-sm text-center text-sm text-muted-foreground">
              The vault returned no secret names.
            </span>
          </div>
        ) : (
          <>
            <div className="relative w-full max-w-xs">
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search secret names..."
                aria-label="Search secret names"
                className="pr-10"
              />
              <Search className="absolute top-1/2 right-3 size-4 -translate-y-1/2 text-muted-foreground" />
            </div>
            <p className="text-xs text-muted-foreground">
              {filtered.length} of {names.length} {names.length === 1 ? "secret" : "secrets"}
            </p>
            {filtered.length === 0 ? (
              <div className="flex min-h-[25vh] flex-col items-center justify-center gap-3">
                <KeyRound className="size-8 self-center text-muted-foreground" />
                <span className="text-center font-medium text-muted-foreground">
                  No secrets match your search.
                </span>
              </div>
            ) : (
              <ul className="flex flex-col gap-2">
                {filtered.map((name) => (
                  <li
                    key={name}
                    className="flex w-full items-center justify-between gap-3 rounded-lg border bg-background px-4 py-3.5 transition-colors hover:border-foreground/20 hover:bg-muted/40"
                  >
                    <span className="flex min-w-0 items-center gap-3">
                      <KeyRound className="size-4 shrink-0 text-muted-foreground" />
                      <span className="font-mono text-sm break-all">{name}</span>
                    </span>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label={`Copy ${name}`}
                      title="Copy secret name"
                      onClick={() => void copyName(name)}
                    >
                      <Copy className="size-4" />
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </div>
    </PageFrame>
  );
}

export function AiModelsPage() {
  const { id } = useParams({ strict: false }) as { id?: string };

  const { data: assistant, isPending } = useQuery({
    queryKey: ["settings-ai-assistant", id],
    enabled: !!id,
    queryFn: async (): Promise<Row | null> => {
      const findAssistant = (payload: unknown): Row | undefined =>
        rowsOf(payload, "assistants", "ai", "aiConfigs", "configs").find(
          (row) => textOf(row, "aiId", "id", "assistantId", "_id") === id,
        );
      try {
        const found = findAssistant(await apiGet("/api/settings/ai-assistants"));
        if (found) return found;
      } catch {
        // fall through to the existing AI settings list
      }
      return null;
    },
  });

  const name = textOf(assistant ?? undefined, "name", "title");
  const model = textOf(assistant ?? undefined, "model");
  const apiUrl = textOf(assistant ?? undefined, "apiUrl", "api_url", "url", "address", "endpoint");
  const enabled = boolOf(assistant ?? undefined, "isEnabled", "enabled", "is_enabled");
  const maudHref = id ? `/ai/${id}/models` : "/ai";

  return (
    <PageFrame>
      <div>
        <h1 className="flex items-center gap-2 text-xl font-semibold">
          <Bot className="size-6 self-center text-muted-foreground" />
          {name ? `Models of ${name}` : "AI Models"}
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Choose a model for this assistant from its provider.
        </p>
        <a
          href="/settings/ai"
          className="mt-2 inline-block text-sm text-muted-foreground hover:text-foreground"
        >
          All assistants
        </a>
      </div>

      <div className="flex flex-col gap-4 border-t pt-8">
        {isPending ? (
          <div className="flex min-h-[25vh] items-center justify-center gap-2 text-sm text-muted-foreground">
            <span>Loading...</span>
            <Loader2 className="size-4 animate-spin" />
          </div>
        ) : (
          <section className="rounded-xl border bg-background p-5 sm:p-6">
            <div className="flex flex-col gap-1">
              <span className="flex items-center gap-2">
                <h2 className="text-base font-semibold">{name || "Assistant"}</h2>
                {enabled === false && <Badge variant="outline">off</Badge>}
              </span>
              <span className="text-sm text-muted-foreground">Current model</span>
              <span className="font-mono text-sm break-all">{model || "No model yet"}</span>
              {apiUrl && (
                <span className="text-sm break-all text-muted-foreground">{apiUrl}</span>
              )}
            </div>
            <p className="mt-4 max-w-xl text-sm text-muted-foreground">
              OpenDeploy fetches the available models from the provider on the server, using the
              saved address and API key. That list can&apos;t be fetched from here, so this opens
              the full models page where you can pick and save one.
            </p>
            <div className="mt-4 flex justify-end">
              {/* Deviation: server-side provider fetch (ai.rs Assistant::models) needs the saved
                  API key, so the SPA links out to the Maud page with a full navigation. */}
              <Button asChild>
                <a href={maudHref}>
                  Fetch models
                  <ExternalLink className="size-4" />
                </a>
              </Button>
            </div>
          </section>
        )}
      </div>
    </PageFrame>
  );
}
