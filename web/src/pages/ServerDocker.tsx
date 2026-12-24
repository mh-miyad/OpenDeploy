import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useParams } from "@tanstack/react-router";
import {
  Activity,
  Blocks,
  ExternalLink,
  HardDrive,
  Layers,
  Loader2,
  type LucideIcon,
} from "lucide-react";
import { useState } from "react";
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
import { apiGet, apiPost } from "@/lib/api";

const selectClass =
  "h-9 min-w-52 rounded-md border border-input bg-transparent px-3 text-sm dark:bg-input/30";

// Mirrors is_docker_name (src/util.rs), which the Maud docker handlers enforce server-side.
function validDockerTarget(value: string): string {
  return /^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(value) && value.length <= 255 ? value : "";
}

function textValue(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (Array.isArray(value)) return value.map(textValue).filter(Boolean).join(", ");
  if (typeof value === "object") return "";
  return String(value).trim();
}

function cellText(value: unknown): string {
  const text = textValue(value);
  if (text) return text;
  if (value && typeof value === "object") {
    try {
      const json = JSON.stringify(value);
      return json === "{}" || json === "[]" ? "" : json;
    } catch {
      return "";
    }
  }
  return "";
}

function boolText(value: unknown): string {
  if (typeof value === "boolean") return value ? "Yes" : "No";
  const text = textValue(value).toLowerCase();
  if (text === "true" || text === "yes") return "Yes";
  if (text === "false" || text === "no") return "No";
  return textValue(value);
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

interface ServerOption {
  id: string;
  name: string;
  address: string;
}

function normalizeServers(data: any): ServerOption[] {
  const rows = itemsFrom(data, ["servers"]) ?? [];
  const out: ServerOption[] = [];
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const id = textValue(row.id ?? row.serverId);
    if (!id) continue;
    out.push({
      id,
      name: textValue(row.name) || id,
      address: textValue(row.address ?? row.ipAddress),
    });
  }
  return out;
}

interface HealthRow {
  name: string;
  status: string;
  detail: string;
}

function normalizeHealth(data: any): HealthRow[] {
  const rows = itemsFrom(data, []);
  if (!rows) return [];
  return rows.map((row: any, index: number) => {
    if (!row || typeof row !== "object") {
      return { name: `Item ${index + 1}`, status: "", detail: textValue(row) };
    }
    return {
      name:
        textValue(row.name ?? row.label ?? row.title ?? row.check) || `Item ${index + 1}`,
      status: textValue(row.status ?? row.state ?? row.level),
      detail: cellText(row.detail ?? row.message ?? row.result ?? row.description),
    };
  });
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

function healthVariant(status: string): "default" | "outline" | "secondary" | "destructive" {
  const normalized = status.toLowerCase();
  if (normalized.includes("error") || normalized.includes("fail") || normalized.includes("critical")) {
    return "destructive";
  }
  if (normalized.includes("warn")) return "secondary";
  if (normalized === "ok" || normalized.includes("pass") || normalized.includes("healthy")) {
    return "default";
  }
  return "outline";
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

function PlaceholderTab({
  icon: Icon,
  title,
  description,
  note,
  href,
  linkLabel,
}: {
  icon: LucideIcon;
  title: string;
  description: string;
  note: string;
  href: string;
  linkLabel: string;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Icon className="size-5 text-muted-foreground" aria-hidden />
          {title}
        </CardTitle>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      <CardContent>
        <div className="flex flex-wrap items-center gap-3">
          <p className="max-w-2xl text-sm text-muted-foreground">{note}</p>
          <Button asChild variant="outline" size="sm">
            <a href={href}>
              {linkLabel}
              <ExternalLink className="size-3.5" />
            </a>
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

export function ServerDockerPage() {
  const { id } = useParams({ strict: false }) as { id: string };
  const serverId = id ?? "";
  const hasServer = !!serverId;
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const [pendingAction, setPendingAction] = useState<string | null>(null);

  const serversQuery = useQuery({
    queryKey: ["servers"],
    queryFn: () => apiGet("/api/servers"),
  });
  const serverQuery = useQuery({
    queryKey: ["server", serverId],
    queryFn: () => apiGet(`/api/servers/${encodeURIComponent(serverId)}`),
    enabled: hasServer,
  });
  const containersQuery = useQuery({
    queryKey: ["server-docker-containers", serverId],
    queryFn: () => apiGet(`/api/servers/${encodeURIComponent(serverId)}/docker/containers`),
    enabled: hasServer,
  });
  const imagesQuery = useQuery({
    queryKey: ["server-docker-images", serverId],
    queryFn: () => apiGet(`/api/servers/${encodeURIComponent(serverId)}/docker/images`),
    enabled: hasServer,
  });
  const volumesQuery = useQuery({
    queryKey: ["server-docker-volumes", serverId],
    queryFn: () => apiGet(`/api/servers/${encodeURIComponent(serverId)}/docker/volumes`),
    enabled: hasServer,
  });
  const networksQuery = useQuery({
    queryKey: ["server-docker-networks", serverId],
    queryFn: () => apiGet(`/api/servers/${encodeURIComponent(serverId)}/networks`),
    enabled: hasServer,
  });
  const healthQuery = useQuery({
    queryKey: ["server-docker-health", serverId],
    queryFn: () => apiGet(`/api/servers/${encodeURIComponent(serverId)}/health`),
    enabled: hasServer,
  });

  const servers = normalizeServers(serversQuery.data);
  const currentServer = servers.find((s) => s.id === serverId);
  // The raw server record may be nested under `server` or returned directly.
  const rawServer: any = (serverQuery.data as any)?.server ?? serverQuery.data ?? {};
  const serverName =
    currentServer?.name || textValue(rawServer?.name) || serverId || "Server";
  const address =
    currentServer?.address || textValue(rawServer?.address ?? rawServer?.ipAddress);
  const currentInList = servers.some((s) => s.id === serverId);

  const maudDockerUrl = hasServer ? `/servers/${encodeURIComponent(serverId)}/docker` : "/servers";

  const containersData: any = containersQuery.data;
  const containers = itemsFrom(containersData, ["containers"]);
  const containersRaw = containers ? "" : rawFrom(containersData);

  const imagesData: any = imagesQuery.data;
  const images = itemsFrom(imagesData, ["images"]);
  const imagesRaw = images ? "" : rawFrom(imagesData);

  const volumesData: any = volumesQuery.data;
  const volumes = itemsFrom(volumesData, ["volumes"]);
  const volumesRaw = volumes ? "" : rawFrom(volumesData);

  const networksData: any = networksQuery.data;
  const networks = itemsFrom(networksData, ["networks"]);
  const networksRaw = networks ? "" : rawFrom(networksData);

  const healthRows = normalizeHealth(healthQuery.data);

  // Maud docker::container accepts form fields action + id, where action is
  // start | stop | restart | kill | rm and id passes is_docker_name (src/docker.rs).
  async function runContainerAction(
    action: "start" | "stop" | "restart" | "rm",
    containerId: string,
    name: string,
  ) {
    const target = validDockerTarget(containerId);
    if (!target || pendingAction) return;
    if (action === "stop" && !window.confirm(`Stop ${name}?`)) return;
    if (action === "rm" && !window.confirm(`Delete the container ${name}?`)) return;
    setPendingAction(`${action}:${target}`);
    setActionError(null);
    setActionNotice(null);
    try {
      const res = await apiPost(
        `/servers/${encodeURIComponent(serverId)}/docker/container`,
        new URLSearchParams({ action, id: target }),
      );
      if (res.url.includes("/login")) {
        setActionError("Your session has expired. Sign in again and retry.");
        return;
      }
      if (!res.ok) {
        setActionError(
          `The ${action} request failed (${res.status}). Open the container in the classic Docker page to check.`,
        );
        return;
      }
      setActionNotice(`${name}: ${action} requested.`);
      await queryClient.invalidateQueries({
        queryKey: ["server-docker-containers", serverId],
      });
    } catch {
      setActionError("The request could not be sent. Open the container in the classic Docker page to check.");
    } finally {
      setPendingAction(null);
    }
  }

  return (
    <PageFrame>
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="min-w-0">
          <h1 className="flex items-center gap-2 text-xl font-semibold">
            <Blocks className="size-6 shrink-0 self-center text-muted-foreground" />
            <span className="truncate">Docker</span>
          </h1>
          <p className="mt-1 truncate text-sm text-muted-foreground">
            {address ? `${serverName} · ${address}` : serverName}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-2 text-sm text-muted-foreground">
            Server
            <select
              aria-label="Server"
              className={selectClass}
              value={serverId}
              disabled={serversQuery.isPending && servers.length === 0}
              onChange={(e) => {
                const next = e.target.value;
                if (!next || next === serverId) return;
                setActionError(null);
                setActionNotice(null);
                void navigate({ to: "/servers/$id/docker", params: { id: next } });
              }}
            >
              {!hasServer && (
                <option value="" disabled>
                  Select a server
                </option>
              )}
              {hasServer && !currentInList && (
                <option value={serverId}>{serverName}</option>
              )}
              {servers.map((server) => (
                <option key={server.id} value={server.id}>
                  {server.name}
                  {server.address ? ` — ${server.address}` : ""}
                </option>
              ))}
            </select>
          </label>
          <Button asChild variant="outline" size="sm" disabled={!hasServer}>
            <Link to="/servers/$id" params={{ id: serverId }}>
              Back to server
            </Link>
          </Button>
        </div>
      </div>

      {actionError && (
        <div
          role="alert"
          className="rounded-lg border border-destructive/50 bg-destructive/10 px-4 py-3 text-sm text-destructive"
        >
          {actionError}
        </div>
      )}
      {actionNotice && !actionError && (
        <p className="text-sm text-muted-foreground">{actionNotice}</p>
      )}

      <Tabs defaultValue="containers" className="border-t pt-6">
        <TabsList className="max-w-full flex-wrap">
          <TabsTrigger value="containers">Containers</TabsTrigger>
          <TabsTrigger value="swarm">Swarm</TabsTrigger>
          <TabsTrigger value="images">Images</TabsTrigger>
          <TabsTrigger value="volumes">Volumes</TabsTrigger>
          <TabsTrigger value="networks">Networks</TabsTrigger>
          <TabsTrigger value="events">Events</TabsTrigger>
          <TabsTrigger value="disk">Disk</TabsTrigger>
          <TabsTrigger value="health">Health</TabsTrigger>
        </TabsList>

        <TabsContent value="containers">
          {!hasServer ? (
            <MessageState message="Select a server above." />
          ) : containersQuery.isPending ? (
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
                    <TableHead>Created</TableHead>
                    <TableHead className="text-right">Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {containers.map((container: any, index: number) => {
                    const rawId = textValue(container?.id ?? container?.containerId);
                    const rawName = textValue(container?.name).replace(/^\/+/, "");
                    // Maud acts on the container ID; fall back to the name when the ID is unusable.
                    const targetId = validDockerTarget(rawId) || validDockerTarget(rawName);
                    const name = rawName || rawId || "—";
                    const image = textValue(container?.image) || "—";
                    const status = textValue(container?.status);
                    const state =
                      textValue(container?.state) ||
                      (status.toLowerCase().startsWith("up")
                        ? "running"
                        : status || "unknown");
                    const isRunning =
                      state.toLowerCase() === "running" ||
                      status.toLowerCase().startsWith("up");
                    const ports = formatPorts(container?.ports) || "—";
                    const created = textValue(container?.createdAt) || "—";
                    const encodedTarget = encodeURIComponent(targetId);
                    const busy = pendingAction !== null;
                    const lifecycle: { label: string; action: "start" | "stop" | "restart" }[] =
                      isRunning
                        ? [
                            { label: "Restart", action: "restart" },
                            { label: "Stop", action: "stop" },
                          ]
                        : [{ label: "Start", action: "start" }];
                    return (
                      <TableRow key={rawId || rawName || index}>
                        <TableCell className="font-mono text-sm">{name}</TableCell>
                        <TableCell>{image}</TableCell>
                        <TableCell>
                          <Badge variant={stateVariant(state)} className="capitalize">
                            {state}
                          </Badge>
                          {status && status !== state && (
                            <span className="block text-xs text-muted-foreground">{status}</span>
                          )}
                        </TableCell>
                        <TableCell className="text-muted-foreground" title={ports}>
                          {ports}
                        </TableCell>
                        <TableCell className="text-muted-foreground">{created}</TableCell>
                        <TableCell>
                          <div className="flex flex-wrap items-center justify-end gap-1.5">
                            {targetId ? (
                              <>
                                <Button asChild variant="outline" size="sm">
                                  <a
                                    href={`${maudDockerUrl}/logs?id=${encodedTarget}`}
                                    aria-label={`Logs for ${name} in classic Docker`}
                                  >
                                    Logs
                                  </a>
                                </Button>
                                <Button asChild variant="outline" size="sm">
                                  <a
                                    href={`${maudDockerUrl}/details?id=${encodedTarget}`}
                                    aria-label={`Details for ${name} in classic Docker`}
                                  >
                                    Details
                                  </a>
                                </Button>
                                {isRunning && (
                                  <Button asChild variant="outline" size="sm">
                                    <a
                                      href={`/servers/${encodeURIComponent(serverId)}/terminal?container=${encodedTarget}`}
                                      aria-label={`Terminal in ${name}`}
                                    >
                                      Terminal
                                    </a>
                                  </Button>
                                )}
                              </>
                            ) : (
                              <Button variant="outline" size="sm" disabled title="No valid container ID">
                                Logs
                              </Button>
                            )}
                            {lifecycle.map(({ label, action }) => (
                              <Button
                                key={action}
                                type="button"
                                variant="outline"
                                size="sm"
                                disabled={!targetId || busy}
                                title={
                                  targetId
                                    ? undefined
                                    : "No valid container ID for this action"
                                }
                                onClick={() => void runContainerAction(action, targetId, name)}
                              >
                                {pendingAction === `${action}:${targetId}`
                                  ? `${label}…`
                                  : label}
                              </Button>
                            ))}
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              disabled={!targetId || busy}
                              title={
                                targetId
                                  ? undefined
                                  : "No valid container ID for this action"
                              }
                              onClick={() => void runContainerAction("rm", targetId, name)}
                            >
                              {pendingAction === `rm:${targetId}` ? "Remove…" : "Remove"}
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

        <TabsContent value="swarm">
          <PlaceholderTab
            icon={Layers}
            title="Swarm"
            description="Docker Swarm services on this server."
            note="Swarm services are not available through a JSON endpoint yet, so this tab does not load any Swarm data. Services deployed by OpenDeploy run as Swarm services — manage them from their service pages, or open the classic Docker page."
            href={maudDockerUrl}
            linkLabel="Open classic Docker page"
          />
        </TabsContent>

        <TabsContent value="images">
          {!hasServer ? (
            <MessageState message="Select a server above." />
          ) : imagesQuery.isPending ? (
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
                    <TableHead>Created</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {images.map((image: any, index: number) => {
                    const imageId = textValue(image?.id ?? image?.imageId);
                    const repository = textValue(image?.repository);
                    const tagPart = textValue(image?.tag);
                    const tag =
                      textValue(image?.name ?? image?.image) ||
                      (repository && tagPart ? `${repository}:${tagPart}` : "") ||
                      imageId ||
                      "—";
                    const size = textValue(image?.size ?? image?.sizeBytes) || "—";
                    const created =
                      textValue(image?.createdSince ?? image?.createdAt) || "—";
                    return (
                      <TableRow key={imageId || tag || index}>
                        <TableCell className="font-mono text-sm">{tag}</TableCell>
                        <TableCell className="text-muted-foreground">{size}</TableCell>
                        <TableCell className="text-muted-foreground">{created}</TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          )}
        </TabsContent>

        <TabsContent value="volumes">
          {!hasServer ? (
            <MessageState message="Select a server above." />
          ) : volumesQuery.isPending ? (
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
                    <TableHead>Scope</TableHead>
                    <TableHead>Mountpoint</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {volumes.map((volume: any, index: number) => {
                    const name = textValue(volume?.name) || "—";
                    const driver = textValue(volume?.driver) || "—";
                    const scope = textValue(volume?.scope) || "—";
                    const mountpoint =
                      cellText(volume?.mountpoint ?? volume?.mountPoint) || "—";
                    return (
                      <TableRow key={name !== "—" ? name : index}>
                        <TableCell className="font-mono text-sm">{name}</TableCell>
                        <TableCell>{driver}</TableCell>
                        <TableCell>{scope}</TableCell>
                        <TableCell
                          className="max-w-64 truncate font-mono text-sm text-muted-foreground"
                          title={mountpoint}
                        >
                          {mountpoint}
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          )}
        </TabsContent>

        <TabsContent value="networks">
          {!hasServer ? (
            <MessageState message="Select a server above." />
          ) : networksQuery.isPending ? (
            <LoadingState />
          ) : networksQuery.isError ? (
            <MessageState message="Could not load networks." />
          ) : networksRaw ? (
            <RawBlock raw={networksRaw} />
          ) : !networks?.length ? (
            <MessageState message="No networks found." />
          ) : (
            <div className="rounded-xl border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Name</TableHead>
                    <TableHead>Driver</TableHead>
                    <TableHead>Docker ID</TableHead>
                    <TableHead>Internal</TableHead>
                    <TableHead>Attachable</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {networks.map((network: any, index: number) => {
                    const name =
                      textValue(network?.name) ||
                      textValue(network?.id ?? network?.networkId) ||
                      "—";
                    const driver = textValue(network?.driver) || "—";
                    const dockerId =
                      textValue(network?.dockerId ?? network?.dockerID ?? network?.id) || "—";
                    const internal = boolText(network?.internal) || "—";
                    const attachable = boolText(network?.attachable) || "—";
                    return (
                      <TableRow key={textValue(network?.id) || name || index}>
                        <TableCell className="font-mono text-sm">{name}</TableCell>
                        <TableCell>{driver}</TableCell>
                        <TableCell
                          className="max-w-48 truncate font-mono text-sm text-muted-foreground"
                          title={dockerId}
                        >
                          {dockerId}
                        </TableCell>
                        <TableCell>{internal}</TableCell>
                        <TableCell>{attachable}</TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          )}
        </TabsContent>

        <TabsContent value="events">
          <PlaceholderTab
            icon={Activity}
            title="Events"
            description="Recent Docker events on this server."
            note="Docker events are not available through a JSON endpoint yet, so this tab does not load any events. The classic Docker page has an events view for this server."
            href={hasServer ? `${maudDockerUrl}/events` : maudDockerUrl}
            linkLabel="Open events in classic Docker"
          />
        </TabsContent>

        <TabsContent value="disk">
          <PlaceholderTab
            icon={HardDrive}
            title="Disk"
            description="Docker disk usage on this server."
            note="Docker disk usage is not available through a JSON endpoint yet, so this tab does not load usage data. The classic Docker page shows disk usage for this server. Host disk pressure is covered on the Health tab."
            href={maudDockerUrl}
            linkLabel="Open classic Docker page"
          />
        </TabsContent>

        <TabsContent value="health">
          {!hasServer ? (
            <MessageState message="Select a server above." />
          ) : healthQuery.isPending ? (
            <LoadingState />
          ) : healthQuery.isError ? (
            <MessageState message="Could not load health." />
          ) : !healthRows.length ? (
            <MessageState message="No health items were reported for this server." />
          ) : (
            <div className="rounded-xl border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Name</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Detail</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {healthRows.map((row, index) => (
                    <TableRow key={`${row.name}-${index}`}>
                      <TableCell className="font-medium">{row.name}</TableCell>
                      <TableCell>
                        {row.status ? (
                          <Badge variant={healthVariant(row.status)} className="capitalize">
                            {row.status}
                          </Badge>
                        ) : (
                          "—"
                        )}
                      </TableCell>
                      <TableCell className="whitespace-pre-line text-muted-foreground">
                        {row.detail || "—"}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </TabsContent>
      </Tabs>
    </PageFrame>
  );
}
