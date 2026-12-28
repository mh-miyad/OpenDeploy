import { useMutation, useQuery } from "@tanstack/react-query";
import { Link, useParams } from "@tanstack/react-router";
import { Box, ChevronDown, Database, Globe, Layers, Loader2, Search } from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { PageFrame } from "@/components/layout/AppShell";
import { HeaderSlot } from "@/components/layout/HeaderSlot";
import { DatabaseKindIcon } from "@/components/icons/ProviderIcon";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { apiGet, apiPost } from "@/lib/api";
import { cn, relative } from "@/lib/utils";

interface Service {
  id: string;
  kind: string;
  name: string;
  status: string;
  server: string;
  domain: string;
  createdEpoch: number;
}

interface Environment {
  id: string;
  name: string;
  isDefault: boolean;
  services: Service[];
}

interface ProjectDetail {
  id: string;
  name: string;
  description: string;
  environments: Environment[];
}

const dotClass: Record<string, string> = {
  done: "bg-emerald-500",
  running: "bg-amber-500 animate-pulse",
  error: "bg-red-500",
  failed: "bg-red-500",
  cancelled: "bg-yellow-500",
};

function serviceUrl(s: Service) {
  if (s.kind === "application") return `/services/application/${s.id}`;
  if (s.kind === "compose") return `/services/compose/${s.id}`;
  return `/services/database/${s.kind}/${s.id}`;
}

function KindIcon({ kind, domain }: { kind: string; domain: string }) {
  if (domain) return <Globe className="size-5 text-muted-foreground" />;
  if (kind === "compose") return <Layers className="size-5 text-muted-foreground" />;
  if (kind === "application") return <Globe className="size-5 text-muted-foreground" />;
  return <DatabaseKindIcon kind={kind} className="size-5" />;
}

export function ProjectDetailPage() {
  const { id } = useParams({ from: "/projects/$id" });
  const { data, isPending, error, refetch } = useQuery({
    queryKey: ["project", id],
    queryFn: () => apiGet(`/api/projects/${id}`) as Promise<ProjectDetail>,
  });
  const [envDialogOpen, setEnvDialogOpen] = useState(false);
  const [envName, setEnvName] = useState("");
  const createEnvironment = useMutation({
    mutationFn: async (name: string) => {
      const res = await apiPost(
        `/projects/${encodeURIComponent(id)}/environments`,
        new URLSearchParams({ name }),
      );
      if (!res.ok) throw new Error(`Request failed (${res.status})`);
      return res;
    },
    onSuccess: async () => {
      toast.success("Environment created");
      setEnvDialogOpen(false);
      setEnvName("");
      await refetch();
    },
    onError: () => toast.error("Could not create the environment. Please try again."),
  });
  const [envId, setEnvId] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState("recent");
  const [typeFilter, setTypeFilter] = useState("");
  const [serverFilter, setServerFilter] = useState("");
  const [checked, setChecked] = useState<Set<string>>(new Set());

  const environments = data?.environments ?? [];

  const env = useMemo(() => {
    if (!environments.length) return undefined;
    return environments.find((e) => e.id === envId) ?? environments.find((e) => e.isDefault) ?? environments[0];
  }, [environments, envId]);

  const servers = useMemo(() => {
    const set = new Set<string>();
    for (const e of environments) {
      for (const s of e.services ?? []) {
        const server = String(s.server ?? "");
        if (server) set.add(server);
      }
    }
    return [...set].sort();
  }, [environments]);

  const services = useMemo(() => {
    let rows = [...(env?.services ?? [])];
    const term = search.trim().toLowerCase();
    if (term) rows = rows.filter((s) => String(s.name ?? "").toLowerCase().includes(term));
    if (typeFilter === "database") rows = rows.filter((s) => !["application", "compose"].includes(String(s.kind ?? "")));
    else if (typeFilter) rows = rows.filter((s) => String(s.kind ?? "") === typeFilter);
    if (serverFilter) rows = rows.filter((s) => String(s.server ?? "") === serverFilter);
    rows.sort((a, b) => {
      if (sort === "name") return String(a.name ?? "").localeCompare(String(b.name ?? ""));
      if (sort === "oldest") return Number(a.createdEpoch ?? 0) - Number(b.createdEpoch ?? 0);
      if (sort === "newest") return Number(b.createdEpoch ?? 0) - Number(a.createdEpoch ?? 0);
      return Number(b.createdEpoch ?? 0) - Number(a.createdEpoch ?? 0);
    });
    return rows;
  }, [env, search, sort, typeFilter, serverFilter]);

  if (error) {
    return (
      <PageFrame>
        <div className="flex min-h-[50vh] flex-col items-center justify-center gap-3 text-center">
          <p className="text-sm text-muted-foreground">
            Could not load this project{error instanceof Error && error.message ? `: ${error.message}` : "."}
          </p>
          <Button type="button" variant="outline" size="sm" onClick={() => void refetch()}>
            Retry
          </Button>
        </div>
      </PageFrame>
    );
  }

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

  const toggle = (sid: string) =>
    setChecked((prev) => {
      const next = new Set(prev);
      if (next.has(sid)) next.delete(sid);
      else next.add(sid);
      return next;
    });

  return (
    <PageFrame>
      <HeaderSlot>
        <span aria-hidden className="text-lg text-muted-foreground/30">
          /
        </span>
        <span className="max-w-40 truncate text-sm font-semibold max-[520px]:hidden">{data.name}</span>
        <span aria-hidden className="text-lg text-muted-foreground/30 max-sm:hidden">
          /
        </span>
        <label className="relative inline-flex items-center">
          <select
            aria-label="Environment"
            value={env?.id ?? ""}
            onChange={(e) => setEnvId(e.target.value)}
            className="h-[34px] appearance-none rounded-md border border-transparent bg-transparent pr-7 pl-2 text-sm font-medium outline-none hover:border-muted-foreground/30 hover:bg-accent"
          >
            {environments.map((e) => (
              <option key={e.id} value={e.id}>
                {String(e.name ?? "")}
              </option>
            ))}
          </select>
          <ChevronDown className="pointer-events-none absolute right-2 size-3.5 text-muted-foreground" />
        </label>
      </HeaderSlot>
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="min-w-0">
          <h1 className="sr-only">{data.name}</h1>
          <p className="text-sm text-muted-foreground">
            {data.description || (env ? `${String(env.name ?? "")} environment` : "")}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button asChild variant="outline">
            <a href={`/projects/${data.id}#environments`}>Project Environment</a>
          </Button>
          <Button type="button" variant="outline" onClick={() => setEnvDialogOpen(true)}>
            + New Environment
          </Button>
          <Button asChild>
            <a href={`/applications?environment=${env?.id ?? ""}#new`}>+ Create Service</a>
          </Button>
        </div>
      </div>

      <div className="flex flex-col gap-4 border-t pt-6">
        <div className="flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              aria-label="Select All"
              checked={services.length > 0 && services.every((s) => checked.has(s.id))}
              onChange={(e) =>
                setChecked(e.target.checked ? new Set(services.map((s) => s.id)) : new Set())
              }
            />
            Select All
          </label>
          <Button variant="outline" size="sm" disabled title="Bulk actions are available in the classic UI for now">
            Bulk Actions
          </Button>
          <div className="relative ml-auto w-full max-w-80 flex-1 sm:flex-none">
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter services..."
              aria-label="Filter services"
              className="h-10 pr-10"
            />
            <Search className="absolute top-1/2 right-3 size-4 -translate-y-1/2 text-muted-foreground" />
          </div>
          <select
            aria-label="Sort services"
            value={sort}
            onChange={(e) => setSort(e.target.value)}
            className="h-10 rounded-md border border-input bg-transparent px-3 text-sm dark:bg-input/30"
          >
            <option value="recent">Recently deployed</option>
            <option value="name">Name (A-Z)</option>
            <option value="newest">Newest</option>
            <option value="oldest">Oldest</option>
          </select>
          <select
            aria-label="Select types"
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value)}
            className="h-10 rounded-md border border-input bg-transparent px-3 text-sm dark:bg-input/30"
          >
            <option value="">Select types...</option>
            <option value="application">Application</option>
            <option value="compose">Compose</option>
            <option value="database">Database</option>
          </select>
          <select
            aria-label="All servers"
            value={serverFilter}
            onChange={(e) => setServerFilter(e.target.value)}
            className="h-10 rounded-md border border-input bg-transparent px-3 text-sm dark:bg-input/30"
          >
            <option value="">All servers</option>
            {servers.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        </div>

        {services.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-3 py-24 text-center">
            <Box className="size-8 text-muted-foreground" />
            <p className="text-sm text-muted-foreground">No services added yet. Click on Create Service.</p>
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            {services.map((s) => (
              <Link
                key={s.id}
                to={serviceUrl(s) as any}
                className="group relative flex items-center gap-3 rounded-xl border p-5 transition-colors hover:bg-muted/40"
              >
                <span
                  className={cn("absolute -top-1 -right-1 size-2.5 rounded-full", dotClass[String(s.status ?? "")] ?? "bg-muted-foreground/40")}
                  aria-hidden
                />
                <input
                  type="checkbox"
                  aria-label={`Choose ${String(s.name ?? "")}`}
                  checked={checked.has(s.id)}
                  onClick={(e) => e.preventDefault()}
                  onChange={() => toggle(s.id)}
                  className="relative z-10 shrink-0"
                />
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate font-medium">{String(s.name ?? "")}</span>
                  <span className="text-sm text-muted-foreground">Created {relative(Number(s.createdEpoch ?? 0))}</span>
                </span>
                <KindIcon kind={String(s.kind ?? "")} domain={String(s.domain ?? "")} />
              </Link>
            ))}
          </div>
        )}
      </div>

      <Dialog
        open={envDialogOpen}
        onOpenChange={(open) => {
          setEnvDialogOpen(open);
          if (!open) setEnvName("");
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>New environment</DialogTitle>
            <DialogDescription>Create a new environment in this project.</DialogDescription>
          </DialogHeader>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const name = envName.trim();
              if (name) createEnvironment.mutate(name);
            }}
            className="flex flex-col gap-4"
          >
            <div className="flex flex-col gap-1.5">
              <label htmlFor="new-environment-name">Name</label>
              <Input
                id="new-environment-name"
                name="name"
                value={envName}
                onChange={(e) => setEnvName(e.target.value)}
                required
                maxLength={100}
                placeholder="staging"
              />
            </div>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setEnvDialogOpen(false)}
                disabled={createEnvironment.isPending}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={createEnvironment.isPending || !envName.trim()}>
                {createEnvironment.isPending && <Loader2 className="size-4 animate-spin" />}
                Create environment
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </PageFrame>
  );
}
