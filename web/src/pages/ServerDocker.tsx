import { useQuery } from "@tanstack/react-query";
import { Link, useParams } from "@tanstack/react-router";
import { Blocks, ExternalLink, Gauge, Loader2 } from "lucide-react";
import { PageFrame } from "@/components/layout/AppShell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { apiGet } from "@/lib/api";

function textValue(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (Array.isArray(value)) return value.map(textValue).filter(Boolean).join(", ");
  if (typeof value === "object") return "";
  return String(value).trim();
}

function itemsFrom(data: any, keys: string[]): any[] | null {
  const sources = [data, data?.data, data?.result].filter(
    (s) => s && typeof s === "object",
  );
  for (const source of sources) {
    if (Array.isArray(source)) return source;
    for (const key of ["items", ...keys]) {
      if (Array.isArray(source[key])) return source[key];
    }
  }
  return null;
}

function rawFrom(data: any): string {
  if (typeof data === "string") return data;
  for (const source of [data, data?.data]) {
    if (typeof source?.raw === "string" && source.raw) return source.raw;
  }
  return "";
}

function formatPortObject(port: any): string {
  const published =
    port?.PublishedPort ?? port?.publishedPort ?? port?.hostPort ?? port?.HostPort ?? port?.published;
  const target =
    port?.TargetPort ?? port?.targetPort ?? port?.containerPort ?? port?.ContainerPort ?? port?.target;
  const protocol = textValue(port?.Protocol ?? port?.protocol);
  const base =
    published !== undefined && target !== undefined && target !== null
      ? `${published}->${target}`
      : textValue(published) || textValue(target);
  if (!base) return "";
  return protocol ? `${base}/${protocol}` : base;
}

function formatPorts(value: unknown): string {
  if (value === null || value === undefined || value === "") return "";
  if (Array.isArray(value)) {
    return value
      .map((port) =>
        port && typeof port === "object" ? formatPortObject(port) : textValue(port),
      )
      .filter(Boolean)
      .join(", ");
  }
  if (typeof value === "object") return formatPortObject(value);
  return String(value);
}

function stateVariant(state: string): "default" | "outline" | "secondary" | "destructive" {
  const normalized = state.toLowerCase();
  if (normalized === "running" || normalized.startsWith("up")) return "default";
  if (normalized === "exited") return "outline";
  if (normalized === "dead") return "destructive";
  return "secondary";
}

interface DiskRow {
  label: string;
  size: string;
  details: string;
}

function diskDetails(item: any): string {
  const parts: string[] = [];
  const add = (value: unknown, suffix: string) => {
    const text = textValue(value);
    if (text) parts.push(`${text} ${suffix}`);
  };
  add(item?.totalCount ?? item?.total, "total");
  add(item?.active, "active");
  add(item?.reclaimable, "reclaimable");
  add(item?.count, "total");
  return parts.join(" · ");
}

function diskUsageRows(data: any): DiskRow[] {
  const sources = [data, data?.data].filter((s) => s && typeof s === "object");
  let source: any;
  for (const candidate of sources) {
    source = ["diskUsage", "disk_usage", "disk", "usage"]
      .map((key) => candidate?.[key])
      .find((value) => value !== undefined && value !== null);
    if (source !== undefined) break;
  }

  if (Array.isArray(source)) {
    return source.map((item: any) => ({
      label: textValue(item?.type ?? item?.name ?? item?.label) || "—",
      size: textValue(item?.size ?? item?.totalSize ?? item?.value) || "—",
      details: diskDetails(item),
    }));
  }
  if (source && typeof source === "object") {
    return Object.entries(source).map(([label, value]) => {
      if (value && typeof value === "object" && !Array.isArray(value)) {
        const record = value as Record<string, unknown>;
        return {
          label,
          size: textValue(record.size ?? record.totalSize ?? record.value) || "—",
          details: diskDetails(record),
        };
      }
      return { label, size: textValue(value) || "—", details: "" };
    });
  }
  return [];
}

function LoadingState() {
  return (
    <div className="flex min-h-48 items-center justify-center gap-2 text-sm text-muted-foreground">
      <span>Loading...</span>
      <Loader2 className="size-4 animate-spin" />
    </div>
  );
}

function MessageState({ message }: { message: string }) {
  return (
    <div className="flex min-h-48 items-center justify-center px-4 text-center text-sm text-muted-foreground">
      {message}
    </div>
  );
}

function RawBlock({ raw }: { raw: string }) {
  return (
    <pre
      aria-label="Docker output"
      className="max-h-[60vh] overflow-auto rounded-lg border bg-muted/40 p-4 font-mono text-xs leading-relaxed"
    >
      {raw}
    </pre>
  );
}

export function ServerDockerPage() {
  const { id } = useParams({ strict: false }) as { id: string };
  const serverId = id ?? "";

  const serverQuery = useQuery({
    queryKey: ["server", serverId],
    queryFn: () => apiGet(`/api/servers/${encodeURIComponent(serverId)}`),
    enabled: !!serverId,
  });
  const containersQuery = useQuery({
    queryKey: ["server-docker-containers", serverId],
    queryFn: () => apiGet(`/api/servers/${encodeURIComponent(serverId)}/docker/containers`),
    enabled: !!serverId,
  });
  const imagesQuery = useQuery({
    queryKey: ["server-docker-images", serverId],
    queryFn: () => apiGet(`/api/servers/${encodeURIComponent(serverId)}/docker/images`),
    enabled: !!serverId,
  });
  const volumesQuery = useQuery({
    queryKey: ["server-docker-volumes", serverId],
    queryFn: () => apiGet(`/api/servers/${encodeURIComponent(serverId)}/docker/volumes`),
    enabled: !!serverId,
  });

  // The raw server record may be nested under `server` or returned directly.
  const rawServer: any = (serverQuery.data as any)?.server ?? serverQuery.data ?? {};
  const serverName = textValue(rawServer?.name) || serverId || "Server";
  const address = textValue(rawServer?.address ?? rawServer?.ipAddress);

  const maudDockerUrl = `/servers/${encodeURIComponent(serverId)}/docker`;

  const containersData: any = containersQuery.data;
  const containers = itemsFrom(containersData, ["containers"]);
  const containersRaw = containers ? "" : rawFrom(containersData);

  const imagesData: any = imagesQuery.data;
  const images = itemsFrom(imagesData, ["images"]);
  const imagesRaw = images ? "" : rawFrom(imagesData);

  const volumesData: any = volumesQuery.data;
  const volumes = itemsFrom(volumesData, ["volumes"]);
  const volumesRaw = volumes ? "" : rawFrom(volumesData);

  const diskRows = diskUsageRows(containersData);

  return (
    <PageFrame>
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="min-w-0">
          <h1 className="flex items-center gap-2 text-xl font-semibold">
            <Blocks className="size-6 shrink-0 self-center text-muted-foreground" />
            <span className="truncate">{serverName}</span>
          </h1>
          <p className="mt-1 truncate text-sm text-muted-foreground">
            {address ? `${address} · Docker` : "Docker"}
          </p>
        </div>
        <Button asChild variant="outline" size="sm">
          <Link to="/servers/$id" params={{ id: serverId }}>
            Back to server
          </Link>
        </Button>
      </div>

      <Tabs defaultValue="containers" className="border-t pt-6">
        <TabsList className="max-w-full flex-wrap">
          <TabsTrigger value="containers">Containers</TabsTrigger>
          <TabsTrigger value="images">Images</TabsTrigger>
          <TabsTrigger value="volumes">Volumes</TabsTrigger>
          <TabsTrigger value="disk-usage">Disk Usage</TabsTrigger>
        </TabsList>

        <TabsContent value="containers">
          {containersQuery.isPending ? (
            <LoadingState />
          ) : containersQuery.isError ? (
            <MessageState message="Could not load containers." />
          ) : containersRaw ? (
            <RawBlock raw={containersRaw} />
          ) : !containers?.length ? (
            <MessageState message="No containers found." />
          ) : (
            <div className="rounded-xl border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Name</TableHead>
                    <TableHead>Image</TableHead>
                    <TableHead>State</TableHead>
                    <TableHead>Ports</TableHead>
                    <TableHead className="text-right">Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {containers.map((container: any, index: number) => {
                    const containerId = textValue(container?.id ?? container?.containerId);
                    const name = textValue(container?.name) || containerId || "—";
                    const image = textValue(container?.image) || "—";
                    const status = textValue(container?.status);
                    const state =
                      textValue(container?.state) ||
                      (status.toLowerCase().startsWith("up")
                        ? "running"
                        : status || "unknown");
                    const isRunning =
                      state.toLowerCase() === "running" || state.toLowerCase().startsWith("up");
                    const ports = formatPorts(container?.ports) || "—";
                    const logsUrl = containerId
                      ? `${maudDockerUrl}/logs?id=${encodeURIComponent(containerId)}`
                      : maudDockerUrl;
                    // Maud exposes these as API ops only, so link out instead of inventing POSTs.
                    const lifecycleActions = isRunning
                      ? ["Stop", "Restart"]
                      : ["Start"];
                    return (
                      <TableRow key={containerId || name || index}>
                        <TableCell className="font-mono text-sm">{name}</TableCell>
                        <TableCell>{image}</TableCell>
                        <TableCell>
                          <Badge variant={stateVariant(state)} className="capitalize">
                            {state}
                          </Badge>
                        </TableCell>
                        <TableCell className="text-muted-foreground" title={ports}>
                          {ports}
                        </TableCell>
                        <TableCell>
                          <div className="flex flex-wrap items-center justify-end gap-1.5">
                            {lifecycleActions.map((action) => (
                              <Button
                                key={action}
                                asChild
                                variant="outline"
                                size="sm"
                                title={`Manage containers in Maud`}
                              >
                                <a
                                  href={maudDockerUrl}
                                  aria-label={`${action} ${name} in Maud`}
                                >
                                  {action}
                                </a>
                              </Button>
                            ))}
                            <Button asChild variant="outline" size="sm">
                              <a href={logsUrl} aria-label={`Logs for ${name} in Maud`}>
                                Logs
                              </a>
                            </Button>
                          </div>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          )}
        </TabsContent>

        <TabsContent value="images">
          {imagesQuery.isPending ? (
            <LoadingState />
          ) : imagesQuery.isError ? (
            <MessageState message="Could not load images." />
          ) : imagesRaw ? (
            <RawBlock raw={imagesRaw} />
          ) : !images?.length ? (
            <MessageState message="No images found." />
          ) : (
            <div className="rounded-xl border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Tag</TableHead>
                    <TableHead>Size</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {images.map((image: any, index: number) => {
                    const imageId = textValue(image?.id ?? image?.imageId);
                    const tag =
                      textValue(image?.tag ?? image?.tags ?? image?.name ?? image?.image) ||
                      imageId ||
                      "—";
                    const size = textValue(image?.size ?? image?.sizeBytes) || "—";
                    return (
                      <TableRow key={imageId || tag || index}>
                        <TableCell className="font-mono text-sm">{tag}</TableCell>
                        <TableCell className="text-muted-foreground">{size}</TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          )}
        </TabsContent>

        <TabsContent value="volumes">
          {volumesQuery.isPending ? (
            <LoadingState />
          ) : volumesQuery.isError ? (
            <MessageState message="Could not load volumes." />
          ) : volumesRaw ? (
            <RawBlock raw={volumesRaw} />
          ) : !volumes?.length ? (
            <MessageState message="No volumes found." />
          ) : (
            <div className="rounded-xl border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Name</TableHead>
                    <TableHead>Driver</TableHead>
                    <TableHead>Size</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {volumes.map((volume: any, index: number) => {
                    const name = textValue(volume?.name) || "—";
                    const driver = textValue(volume?.driver) || "—";
                    const size = textValue(volume?.size ?? volume?.sizeBytes) || "—";
                    return (
                      <TableRow key={name !== "—" ? name : index}>
                        <TableCell className="font-mono text-sm">{name}</TableCell>
                        <TableCell>{driver}</TableCell>
                        <TableCell className="text-muted-foreground">{size}</TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          )}
        </TabsContent>

        <TabsContent value="disk-usage">
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Gauge className="size-5 text-muted-foreground" />
                Disk Usage
              </CardTitle>
              <CardDescription>
                Docker disk usage reported for this server, when available.
              </CardDescription>
            </CardHeader>
            <CardContent>
              {containersQuery.isPending ? (
                <LoadingState />
              ) : diskRows.length ? (
                <div className="rounded-xl border">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Type</TableHead>
                        <TableHead>Size</TableHead>
                        <TableHead>Details</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {diskRows.map((row) => (
                        <TableRow key={row.label}>
                          <TableCell>{row.label}</TableCell>
                          <TableCell>{row.size}</TableCell>
                          <TableCell className="text-muted-foreground">
                            {row.details || "—"}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              ) : (
                <div className="flex flex-wrap items-center gap-3">
                  <p className="text-sm text-muted-foreground">
                    Disk usage is not available in the Docker response for this server.
                  </p>
                  <Button asChild variant="outline" size="sm">
                    <a href={maudDockerUrl}>
                      Open Docker in Maud
                      <ExternalLink className="size-3.5" />
                    </a>
                  </Button>
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>
    </PageFrame>
  );
}
