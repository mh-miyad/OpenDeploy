import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { Database, Globe, Layers, Search } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { PageFrame } from "@/components/layout/AppShell";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { apiGet } from "@/lib/api";

interface SearchProject {
  id: string;
  name: string;
  description: string;
}

interface SearchService {
  kind: string;
  id: string;
  name: string;
  project: string;
  environment: string;
  status?: string;
}

interface SearchResults {
  projects: SearchProject[];
  services: SearchService[];
}

function serviceUrl(s: SearchService) {
  if (s.kind === "application") return `/services/application/${s.id}`;
  if (s.kind === "compose") return `/services/compose/${s.id}`;
  return `/services/database/${s.kind}/${s.id}`;
}

function KindIcon({ kind }: { kind: string }) {
  if (kind === "application") return <Globe className="size-5 shrink-0 text-muted-foreground" />;
  if (kind === "compose") return <Layers className="size-5 shrink-0 text-muted-foreground" />;
  return <Database className="size-5 shrink-0 text-muted-foreground" />;
}

export function SearchPage() {
  const { q = "" } = useSearch({ strict: false }) as { q?: string };
  const navigate = useNavigate();
  const query = q.trim();
  const [input, setInput] = useState(q);

  useEffect(() => {
    setInput(q);
  }, [q]);

  const { data, isPending, isError } = useQuery({
    queryKey: ["search", query],
    queryFn: () => apiGet(`/api/search?q=${encodeURIComponent(query)}`) as Promise<SearchResults>,
    enabled: query.length > 0,
  });

  const projects = data?.projects ?? [];
  const services = data?.services ?? [];

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    const value = input.trim();
    // Routes here have no validateSearch, so TanStack's types reject arbitrary search keys.
    void (navigate as any)({
      to: "/search",
      search: (prev: Record<string, unknown>) => ({ ...prev, q: value }),
      replace: true,
    });
  };

  return (
    <PageFrame>
      <div>
        <h1 className="flex items-center gap-2 text-xl font-semibold">
          <Search className="size-6 self-center text-muted-foreground" />
          Search
        </h1>
      </div>

      <form onSubmit={onSubmit} className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <div className="relative flex-1">
          <Input
            name="q"
            type="search"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Search projects and services..."
            aria-label="Search"
            className="pr-10"
            autoFocus
          />
          <Search className="absolute top-1/2 right-3 size-4 -translate-y-1/2 text-muted-foreground" />
        </div>
        <Button type="submit">Search</Button>
      </form>

      {!query ? (
        <p className="text-sm text-muted-foreground">Type to search projects and services.</p>
      ) : isPending ? (
        <div className="flex flex-col gap-3" aria-busy="true">
          <Skeleton className="h-6 w-32" />
          <Skeleton className="h-12 w-full" />
          <Skeleton className="h-12 w-full" />
          <Skeleton className="h-12 w-full" />
        </div>
      ) : isError ? (
        <p className="text-sm text-muted-foreground">Could not load search results.</p>
      ) : projects.length === 0 && services.length === 0 ? (
        <p className="text-sm text-muted-foreground">Nothing found.</p>
      ) : (
        <div className="flex flex-col gap-6">
          {projects.length > 0 && (
            <section className="flex flex-col gap-3">
              <h2 className="text-base font-semibold">Projects</h2>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Name</TableHead>
                    <TableHead>Description</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {projects.map((project) => (
                    <TableRow key={project.id}>
                      <TableCell>
                        <Link
                          to="/projects/$id"
                          params={{ id: project.id }}
                          className="font-medium hover:underline"
                        >
                          {project.name}
                        </Link>
                      </TableCell>
                      <TableCell className="text-muted-foreground">{project.description}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </section>
          )}

          {services.length > 0 && (
            <section className="flex flex-col gap-3">
              <h2 className="text-base font-semibold">Services</h2>
              <ul className="flex flex-col gap-3">
                {services.map((service) => (
                  <li
                    key={`${service.kind}-${service.id}`}
                    className="flex items-center gap-3 rounded-xl border p-4 transition-colors hover:bg-muted/40"
                  >
                    <KindIcon kind={service.kind} />
                    <span className="flex min-w-0 flex-col">
                      <Link to={serviceUrl(service) as any} className="truncate font-medium hover:underline">
                        {service.name}
                      </Link>
                      <span className="text-sm text-muted-foreground">
                        {service.project} / {service.environment}
                      </span>
                    </span>
                    <span
                      aria-label={service.status || undefined}
                      className={`ml-auto size-2 shrink-0 rounded-full ${
                        service.status === "done"
                          ? "bg-emerald-500"
                          : service.status === "running"
                            ? "animate-pulse bg-amber-500"
                            : service.status === "error" || service.status === "failed"
                              ? "bg-red-500"
                              : service.status === "cancelled"
                                ? "bg-yellow-500"
                                : "bg-muted-foreground/40"
                      }`}
                    />
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      )}
    </PageFrame>
  );
}
