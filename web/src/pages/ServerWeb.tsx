import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useParams } from "@tanstack/react-router";
import { Folder, Forward, Globe, Loader2, Network, Plus, RefreshCw, Search, Terminal, X } from "lucide-react";
import { useMemo, useState } from "react";
import { PageFrame } from "@/components/layout/AppShell";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { apiGet, apiPost } from "@/lib/api";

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

interface IpamConfig {
  subnet: string;
  gateway: string;
  ipRange: string;
}

interface DockerNetwork {
  id: string;
  name: string;
  driver: string;
  internal: boolean | null;
  attachable: boolean | null;
  enableIPv4: boolean | null;
  enableIPv6: boolean | null;
  mtu: string;
  ipam: IpamConfig[];
  subnet: string;
  createdAt: string;
  dockerId: string;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : typeof value === "number" ? String(value) : "";
}

function asBool(value: unknown): boolean | null {
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;
  if (typeof value === "string") {
    const text = value.trim().toLowerCase();
    if (text === "true" || text === "yes" || text === "1") return true;
    if (text === "false" || text === "no" || text === "0") return false;
  }
  return null;
}

function normalizeIpam(
  value: unknown,
  row: Record<string, unknown>,
): { ipam: IpamConfig[]; subnet: string } {
  const record = asRecord(value);
  const configs = Array.isArray(value) ? value : (record?.config ?? record?.configs);
  const ipam: IpamConfig[] = Array.isArray(configs)
    ? configs.flatMap((entry) => {
        const config = asRecord(entry);
        if (!config) return [];
        return [
          {
            subnet: asString(config.subnet) || asString(config.Subnet),
            gateway: asString(config.gateway) || asString(config.Gateway),
            ipRange:
              asString(config.ipRange) ||
              asString(config.ip_range) ||
              asString(config.IPRange) ||
              asString(config.range),
          },
        ];
      })
    : [];
  const subnet =
    ipam
      .map((config) => config.subnet)
      .filter(Boolean)
      .join(", ") ||
    asString(row.subnet) ||
    asString(row.Subnet) ||
    asString(row.subnets);
  return { ipam, subnet };
}

function normalizeNetworks(data: unknown): DockerNetwork[] {
  const record = asRecord(data);
  const rows = Array.isArray(data) ? data : (record?.items ?? record?.networks ?? record?.data ?? []);
  if (!Array.isArray(rows)) return [];
  return rows.flatMap((row) => {
    const item = asRecord(row);
    if (!item) return [];
    const name = asString(item.name) || asString(item.Name) || asString(item.id) || asString(item.networkId) || "—";
    const { ipam, subnet } = normalizeIpam(item.ipam ?? item.IPAM, item);
    const mtu = item.mtu ?? item.MTU;
    return [
      {
        id: asString(item.id) || asString(item.networkId) || asString(item.Id) || name,
        name,
        driver:
          asString(item.driver) ||
          asString(item.Driver) ||
          (asBool(item.overlay) === true ? "overlay" : asBool(item.overlay) === false ? "bridge" : "") ||
          "—",
        internal: asBool(item.internal ?? item.Internal),
        attachable: asBool(item.attachable ?? item.Attachable),
        enableIPv4: asBool(item.enableIPv4 ?? item.EnableIPv4 ?? item.ipv4),
        enableIPv6: asBool(item.enableIPv6 ?? item.EnableIPv6 ?? item.ipv6),
        mtu: typeof mtu === "number" && Number.isFinite(mtu) ? String(mtu) : asString(mtu),
        ipam,
        subnet,
        createdAt:
          asString(item.createdAt) ||
          asString(item.created_at) ||
          asString(item.CreatedAt) ||
          asString(item.created) ||
          asString(item.Created),
        dockerId: asString(item.dockerId) || asString(item.DockerId) || asString(item.docker_id),
      },
    ];
  });
}

function formatDate(value: string): string {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

function boolText(value: boolean | null): string {
  return value === null ? "—" : value ? "Yes" : "No";
}

interface IpamRow {
  subnet: string;
  gateway: string;
  ipRange: string;
}

const emptyIpamRow: IpamRow = { subnet: "", gateway: "", ipRange: "" };

export function ServerNetworksPage() {
  const { id } = useParams({ strict: false }) as { id: string };
  const queryClient = useQueryClient();
  const { data, isPending, isError } = useQuery({
    queryKey: ["server-networks", id],
    queryFn: () => apiGet(`/api/servers/${id}/networks`),
  });
  const networks = normalizeNetworks(data);

  const [search, setSearch] = useState("");
  const [driverFilter, setDriverFilter] = useState("all");
  const [actionError, setActionError] = useState<string | null>(null);
  const [inspectTarget, setInspectTarget] = useState<DockerNetwork | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<DockerNetwork | null>(null);

  const [createOpen, setCreateOpen] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [driver, setDriver] = useState("bridge");
  const [mtu, setMtu] = useState("");
  const [internal, setInternal] = useState(false);
  const [attachable, setAttachable] = useState(true);
  const [enableIPv4, setEnableIPv4] = useState(true);
  const [enableIPv6, setEnableIPv6] = useState(false);
  const [ipamRows, setIpamRows] = useState<IpamRow[]>([{ ...emptyIpamRow }]);

  const resetCreateForm = () => {
    setFormError(null);
    setName("");
    setDriver("bridge");
    setMtu("");
    setInternal(false);
    setAttachable(true);
    setEnableIPv4(true);
    setEnableIPv6(false);
    setIpamRows([{ ...emptyIpamRow }]);
  };

  const invalidate = () =>
    queryClient.invalidateQueries({ queryKey: ["server-networks", id] });

  const createMutation = useMutation({
    mutationFn: async () => {
      if (!enableIPv4 && !enableIPv6) {
        throw new Error("Turn on IPv4, IPv6 or both.");
      }
      const subnets = ipamRows
        .map((row) => [row.subnet, row.gateway, row.ipRange].map((part) => part.trim()).filter(Boolean).join(" "))
        .filter(Boolean)
        .join("\n");
      const body = new URLSearchParams();
      body.set("name", name.trim());
      body.set("driver", driver);
      body.set("subnets", subnets);
      body.set("mtu", mtu.trim());
      if (attachable) body.set("attachable", "on");
      if (internal) body.set("internal", "on");
      if (enableIPv4) body.set("ipv4", "on");
      if (enableIPv6) body.set("ipv6", "on");
      const res = await apiPost(`/servers/${id}/networks`, body);
      if (!res.ok) throw new Error(`Request failed (${res.status})`);
      return res;
    },
    onSuccess: async () => {
      setCreateOpen(false);
      resetCreateForm();
      await invalidate();
    },
    onError: (error) =>
      setFormError(
        error instanceof Error && error.message === "Turn on IPv4, IPv6 or both."
          ? error.message
          : "Could not create the network. Check the fields and try again.",
      ),
  });

  const refreshMutation = useMutation({
    mutationFn: async (networkId: string) => {
      const res = await apiPost(
        `/servers/${id}/networks/refresh`,
        new URLSearchParams({ id: networkId }),
      );
      if (!res.ok) throw new Error(`Request failed (${res.status})`);
      return res;
    },
    onSuccess: async () => {
      setActionError(null);
      await invalidate();
    },
    onError: () => setActionError("Could not refresh that network from Docker."),
  });

  const syncMutation = useMutation({
    mutationFn: async () => {
      let failed = 0;
      for (const network of networks) {
        const res = await apiPost(
          `/servers/${id}/networks/refresh`,
          new URLSearchParams({ id: network.id }),
        );
        if (!res.ok) failed += 1;
      }
      return failed;
    },
    onSuccess: async (failed) => {
      await invalidate();
      setActionError(
        failed > 0
          ? `${failed} of ${networks.length} networks could not be read again from Docker.`
          : null,
      );
    },
    onError: () => setActionError("Could not sync networks from Docker."),
  });

  const deleteMutation = useMutation({
    mutationFn: async (networkId: string) => {
      const res = await apiPost(
        `/servers/${id}/networks/delete`,
        new URLSearchParams({ id: networkId }),
      );
      if (!res.ok) throw new Error(`Request failed (${res.status})`);
      return res;
    },
    onSuccess: async () => {
      setDeleteTarget(null);
      setActionError(null);
      await invalidate();
    },
    onError: () => setActionError("Could not delete that network."),
  });

  const drivers = useMemo(() => {
    const seen = new Set<string>();
    for (const network of networks) {
      if (network.driver && network.driver !== "—") seen.add(network.driver);
    }
    return [...seen].sort();
  }, [networks]);

  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase();
    return networks.filter((network) => {
      if (driverFilter !== "all" && network.driver !== driverFilter) return false;
      if (!term) return true;
      return `${network.name} ${network.driver} ${network.subnet} ${network.id}`
        .toLowerCase()
        .includes(term);
    });
  }, [networks, search, driverFilter]);

  const updateIpamRow = (index: number, key: keyof IpamRow, value: string) =>
    setIpamRows((rows) => rows.map((row, i) => (i === index ? { ...row, [key]: value } : row)));

  const submitCreate = () => {
    setFormError(null);
    createMutation.mutate();
  };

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
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="outline"
            disabled={isPending || networks.length === 0}
            isLoading={syncMutation.isPending}
            onClick={() => syncMutation.mutate()}
          >
            <RefreshCw className="size-4" />
            Sync
          </Button>
          <Button
            onClick={() => {
              resetCreateForm();
              setCreateOpen(true);
            }}
          >
            <Plus className="size-4" />
            Add network
          </Button>
        </div>
      </div>

      {actionError && (
        <p
          role="alert"
          className="rounded-lg border border-destructive/50 bg-destructive/10 px-4 py-3 text-sm break-words text-destructive"
        >
          {actionError}
        </p>
      )}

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
          <>
            <div className="mb-4 flex flex-wrap items-center gap-2">
              <div className="relative min-w-56 flex-1 sm:max-w-xs">
                <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
                <Input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search networks..."
                  aria-label="Search networks"
                  className="pl-8"
                />
              </div>
              <Select value={driverFilter} onValueChange={setDriverFilter}>
                <SelectTrigger className="w-44" aria-label="Filter by driver">
                  <SelectValue placeholder="All drivers" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All drivers</SelectItem>
                  {drivers.map((value) => (
                    <SelectItem key={value} value={value}>
                      {value}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {filtered.length === 0 ? (
              <div className="flex min-h-[30vh] flex-col items-center justify-center gap-4">
                <Network className="size-8 self-center text-muted-foreground" />
                <span className="text-center font-medium text-muted-foreground">
                  No networks match the search.
                </span>
              </div>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Name</TableHead>
                    <TableHead>Driver</TableHead>
                    <TableHead>Subnet</TableHead>
                    <TableHead>Internal</TableHead>
                    <TableHead>Attachable</TableHead>
                    <TableHead>Created</TableHead>
                    <TableHead className="text-right">Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filtered.map((network) => (
                    <TableRow key={network.id}>
                      <TableCell className="font-medium">{network.name}</TableCell>
                      <TableCell>{network.driver}</TableCell>
                      <TableCell>{network.subnet || "—"}</TableCell>
                      <TableCell>{boolText(network.internal)}</TableCell>
                      <TableCell>{boolText(network.attachable)}</TableCell>
                      <TableCell>{formatDate(network.createdAt)}</TableCell>
                      <TableCell>
                        <div className="flex flex-wrap items-center justify-end gap-1.5">
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => setInspectTarget(network)}
                          >
                            Inspect
                          </Button>
                          <Button
                            variant="outline"
                            size="sm"
                            disabled={refreshMutation.isPending}
                            onClick={() => refreshMutation.mutate(network.id)}
                          >
                            Refresh
                          </Button>
                          <Button
                            variant="outline"
                            size="sm"
                            disabled={deleteMutation.isPending}
                            onClick={() => setDeleteTarget(network)}
                          >
                            Delete
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </>
        )}
      </div>

      <Dialog
        open={createOpen}
        onOpenChange={(open) => {
          if (!createMutation.isPending) setCreateOpen(open);
        }}
      >
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Create network</DialogTitle>
            <DialogDescription>Add a Docker network to this server.</DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-4">
            <div className="flex flex-col gap-2">
              <Label htmlFor="network-name">Name</Label>
              <Input
                id="network-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                required
                maxLength={60}
                autoCapitalize="off"
                placeholder="my-network"
              />
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor="network-driver">Driver</Label>
              <Select value={driver} onValueChange={setDriver}>
                <SelectTrigger id="network-driver">
                  <SelectValue placeholder="Select a driver" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="bridge">bridge</SelectItem>
                  <SelectItem value="overlay">overlay</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor="network-mtu">MTU</Label>
              <Input
                id="network-mtu"
                type="number"
                min={68}
                max={65535}
                value={mtu}
                onChange={(e) => setMtu(e.target.value)}
                placeholder="1500"
              />
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="flex items-center justify-between gap-4">
                <Label htmlFor="network-internal">Internal</Label>
                <Switch
                  id="network-internal"
                  checked={internal}
                  onCheckedChange={setInternal}
                  aria-label="Internal"
                />
              </div>
              <div className="flex items-center justify-between gap-4">
                <Label htmlFor="network-attachable">Attachable</Label>
                <Switch
                  id="network-attachable"
                  checked={attachable}
                  onCheckedChange={setAttachable}
                  aria-label="Attachable"
                />
              </div>
              <div className="flex items-center justify-between gap-4">
                <Label htmlFor="network-ipv4">Enable IPv4</Label>
                <Switch
                  id="network-ipv4"
                  checked={enableIPv4}
                  onCheckedChange={setEnableIPv4}
                  aria-label="Enable IPv4"
                />
              </div>
              <div className="flex items-center justify-between gap-4">
                <Label htmlFor="network-ipv6">Enable IPv6</Label>
                <Switch
                  id="network-ipv6"
                  checked={enableIPv6}
                  onCheckedChange={setEnableIPv6}
                  aria-label="Enable IPv6"
                />
              </div>
            </div>
            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between gap-4">
                <Label>IPAM config</Label>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setIpamRows((rows) => [...rows, { ...emptyIpamRow }])}
                >
                  <Plus className="size-4" />
                  Add IPAM config
                </Button>
              </div>
              {ipamRows.map((row, index) => (
                <div key={index} className="grid grid-cols-[1fr_1fr_1fr_auto] items-end gap-2">
                  <div className="flex flex-col gap-1.5">
                    <Label htmlFor={`network-subnet-${index}`}>Subnet</Label>
                    <Input
                      id={`network-subnet-${index}`}
                      value={row.subnet}
                      onChange={(e) => updateIpamRow(index, "subnet", e.target.value)}
                      placeholder="10.50.0.0/16"
                      spellCheck={false}
                    />
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <Label htmlFor={`network-gateway-${index}`}>Gateway</Label>
                    <Input
                      id={`network-gateway-${index}`}
                      value={row.gateway}
                      onChange={(e) => updateIpamRow(index, "gateway", e.target.value)}
                      placeholder="10.50.0.1"
                      spellCheck={false}
                    />
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <Label htmlFor={`network-ip-range-${index}`}>IP range</Label>
                    <Input
                      id={`network-ip-range-${index}`}
                      value={row.ipRange}
                      onChange={(e) => updateIpamRow(index, "ipRange", e.target.value)}
                      placeholder="10.50.1.0/24"
                      spellCheck={false}
                    />
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label="Remove IPAM config"
                    disabled={ipamRows.length === 1}
                    onClick={() =>
                      setIpamRows((rows) => rows.filter((_, i) => i !== index))
                    }
                  >
                    <X className="size-4" />
                  </Button>
                </div>
              ))}
              <p className="text-xs text-muted-foreground">
                Leave a row empty for automatic addressing.
              </p>
            </div>
            {formError && (
              <p
                role="alert"
                className="rounded-lg border border-destructive/50 bg-destructive/10 px-4 py-3 text-sm break-words text-destructive"
              >
                {formError}
              </p>
            )}
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              disabled={createMutation.isPending}
              onClick={() => setCreateOpen(false)}
            >
              Cancel
            </Button>
            <Button
              disabled={!name.trim()}
              isLoading={createMutation.isPending}
              onClick={submitCreate}
            >
              Create network
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={inspectTarget !== null} onOpenChange={(open) => !open && setInspectTarget(null)}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{inspectTarget?.name ?? "Network"}</DialogTitle>
            <DialogDescription>Network details from the server list.</DialogDescription>
          </DialogHeader>
          {inspectTarget && (
            <dl className="grid grid-cols-[10rem_1fr] gap-x-4 gap-y-2 text-sm">
              <dt className="text-muted-foreground">Name</dt>
              <dd className="font-medium">{inspectTarget.name}</dd>
              <dt className="text-muted-foreground">ID</dt>
              <dd className="break-all">{inspectTarget.id}</dd>
              <dt className="text-muted-foreground">Driver</dt>
              <dd>{inspectTarget.driver}</dd>
              <dt className="text-muted-foreground">Subnet</dt>
              <dd>{inspectTarget.subnet || "—"}</dd>
              <dt className="text-muted-foreground">Internal</dt>
              <dd>{boolText(inspectTarget.internal)}</dd>
              <dt className="text-muted-foreground">Attachable</dt>
              <dd>{boolText(inspectTarget.attachable)}</dd>
              <dt className="text-muted-foreground">Enable IPv4</dt>
              <dd>{boolText(inspectTarget.enableIPv4)}</dd>
              <dt className="text-muted-foreground">Enable IPv6</dt>
              <dd>{boolText(inspectTarget.enableIPv6)}</dd>
              <dt className="text-muted-foreground">MTU</dt>
              <dd>{inspectTarget.mtu || "—"}</dd>
              <dt className="text-muted-foreground">Created</dt>
              <dd>{formatDate(inspectTarget.createdAt)}</dd>
              <dt className="text-muted-foreground">Docker ID</dt>
              <dd className="break-all">{inspectTarget.dockerId || "—"}</dd>
              <dt className="text-muted-foreground">IPAM config</dt>
              <dd>
                {inspectTarget.ipam.length === 0
                  ? "—"
                  : inspectTarget.ipam.map((config, index) => (
                      <span key={index} className="block">
                        {[config.subnet, config.gateway, config.ipRange].filter(Boolean).join(" ") || "—"}
                      </span>
                    ))}
              </dd>
            </dl>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setInspectTarget(null)}>
              Close
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={deleteTarget !== null} onOpenChange={(open) => !open && setDeleteTarget(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete network?</DialogTitle>
            <DialogDescription>
              Delete the network {deleteTarget?.name}? This removes it from Docker on this server.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="outline"
              disabled={deleteMutation.isPending}
              onClick={() => setDeleteTarget(null)}
            >
              Cancel
            </Button>
            <Button
              variant="destructive"
              isLoading={deleteMutation.isPending}
              onClick={() => deleteTarget && deleteMutation.mutate(deleteTarget.id)}
            >
              Delete network
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </PageFrame>
  );
}
