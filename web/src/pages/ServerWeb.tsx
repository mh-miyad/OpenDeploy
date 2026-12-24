import { useQuery } from "@tanstack/react-query";
import { Link, useParams } from "@tanstack/react-router";
import { Folder, Forward, Globe, Loader2, Network, Terminal } from "lucide-react";
import { PageFrame } from "@/components/layout/AppShell";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { apiGet } from "@/lib/api";

export function ServerWebPage() {
  const { id } = useParams({ strict: false }) as { id: string };

  return (
    <PageFrame>
      <div>
        <h1 className="flex items-center gap-2 text-xl font-semibold">
          <Globe className="size-6 self-center text-muted-foreground" />
          Web Server
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Traefik, the panel domain, files and requests for this server.
        </p>
      </div>

      <div className="grid gap-4 border-t pt-6 md:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Panel domain</CardTitle>
            <CardDescription>
              Set the public domain used to reach this panel on the classic web server page.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Button asChild variant="outline">
              <a href={`/servers/${id}/web`}>Manage panel domain</a>
            </Button>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Traefik dashboard</CardTitle>
            <CardDescription>
              Turn the Traefik dashboard on or off from the classic web server page. Changes apply to Traefik on this
              server.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Button asChild variant="outline">
              <a href={`/servers/${id}/web`}>Manage Traefik dashboard</a>
            </Button>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Folder className="size-4 text-muted-foreground" /> Files
            </CardTitle>
            <CardDescription>Browse and edit Traefik configuration files for this server.</CardDescription>
          </CardHeader>
          <CardContent>
            <Button asChild variant="outline">
              <a href={`/servers/${id}/web/files`}>Open files</a>
            </Button>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Forward className="size-4 text-muted-foreground" /> Requests
            </CardTitle>
            <CardDescription>View recent requests handled by Traefik on this server.</CardDescription>
          </CardHeader>
          <CardContent>
            <Button asChild variant="outline">
              <a href={`/servers/${id}/web/requests`}>View requests</a>
            </Button>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Terminal className="size-4 text-muted-foreground" /> Terminal
            </CardTitle>
            <CardDescription>Open a terminal on this server.</CardDescription>
          </CardHeader>
          <CardContent>
            <Button asChild variant="outline">
              <Link to="/servers/$id/terminal" params={{ id }}>
                Open terminal
              </Link>
            </Button>
          </CardContent>
        </Card>
      </div>
    </PageFrame>
  );
}

interface DockerNetwork {
  id: string;
  name: string;
  driver: string;
  scope: string;
  containers: number | null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : typeof value === "number" ? String(value) : "";
}

function containerCount(row: Record<string, unknown>): number | null {
  const value =
    row.containers ?? row.containerCount ?? row.containersCount ?? row.container_count ?? row.attachedContainers;
  if (typeof value === "number" && Number.isFinite(value)) return Math.max(0, Math.round(value));
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return Math.max(0, Math.round(parsed));
  }
  if (Array.isArray(value)) return value.length;
  const record = asRecord(value);
  return record ? Object.keys(record).length : null;
}

function normalizeNetworks(data: unknown): DockerNetwork[] {
  const record = asRecord(data);
  const rows = Array.isArray(data) ? data : (record?.items ?? record?.networks ?? record?.data ?? []);
  if (!Array.isArray(rows)) return [];
  return rows.flatMap((row) => {
    const item = asRecord(row);
    if (!item) return [];
    const name = asString(item.name) || asString(item.id) || asString(item.networkId) || "—";
    return [
      {
        id: asString(item.id) || asString(item.networkId) || name,
        name,
        driver: asString(item.driver) || "—",
        scope: asString(item.scope) || "—",
        containers: containerCount(item),
      },
    ];
  });
}

export function ServerNetworksPage() {
  const { id } = useParams({ strict: false }) as { id: string };
  const { data, isPending, isError } = useQuery({
    queryKey: ["server-networks", id],
    queryFn: () => apiGet(`/api/servers/${id}/networks`),
  });
  const networks = normalizeNetworks(data);

  return (
    <PageFrame>
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="flex items-center gap-2 text-xl font-semibold">
            <Network className="size-6 self-center text-muted-foreground" />
            Networks
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">Docker networks on this server.</p>
        </div>
        <Button asChild>
          <a href={`/servers/${id}/networks#new`}>+ Add network</a>
        </Button>
      </div>

      <div className="flex min-h-[40vh] flex-col border-t pt-6">
        {isPending ? (
          <div className="flex min-h-[30vh] items-center justify-center gap-2 text-sm text-muted-foreground">
            <span>Loading...</span>
            <Loader2 className="size-4 animate-spin" />
          </div>
        ) : isError ? (
          <div className="flex min-h-[30vh] flex-col items-center justify-center gap-4">
            <p role="alert" className="text-center text-sm text-muted-foreground">
              Could not load networks.
            </p>
            <Button asChild variant="outline">
              <a href={`/servers/${id}/networks`}>Open networks</a>
            </Button>
          </div>
        ) : networks.length === 0 ? (
          <div className="flex min-h-[30vh] flex-col items-center justify-center gap-4">
            <Network className="size-8 self-center text-muted-foreground" />
            <span className="text-center font-medium text-muted-foreground">No networks yet.</span>
          </div>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead>
                <TableHead>Driver</TableHead>
                <TableHead>Scope</TableHead>
                <TableHead>Containers</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {networks.map((network) => (
                <TableRow key={network.id}>
                  <TableCell className="font-medium">{network.name}</TableCell>
                  <TableCell>{network.driver}</TableCell>
                  <TableCell>{network.scope}</TableCell>
                  <TableCell>{network.containers ?? "—"}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </div>
    </PageFrame>
  );
}
