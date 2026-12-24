import { useQuery } from "@tanstack/react-query";
import { Link, useParams, useSearch } from "@tanstack/react-router";
import { Globe, Loader2, Pencil, Plus, Search, Trash2 } from "lucide-react";
import { useEffect, useMemo, useState, type FormEvent } from "react";
import { PageFrame } from "@/components/layout/AppShell";
import { Badge } from "@/components/ui/badge";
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
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { apiGet, apiPost } from "@/lib/api";

type AnyItem = Record<string, any>;

const RECORD_TYPES = ["A", "CNAME", "AAAA", "TXT"];

function first(item: AnyItem, keys: string[]) {
  for (const key of keys) {
    const value = item?.[key];
    if (value !== undefined && value !== null && value !== "") return value;
  }
  return undefined;
}

function text(item: AnyItem, keys: string[]): string | undefined {
  const value = first(item, keys);
  return value === undefined ? undefined : String(value);
}

function itemsOf(data: any): AnyItem[] {
  if (Array.isArray(data)) return data as AnyItem[];
  if (Array.isArray(data?.items)) return data.items as AnyItem[];
  return [];
}

function recordCount(item: AnyItem): number | undefined {
  const value = first(item, ["recordCount", "recordsCount", "record_count", "count"]);
  if (typeof value === "number") return value;
  if (Array.isArray(item?.records)) return item.records.length;
  const num = Number(value);
  return value !== undefined && !Number.isNaN(num) ? num : undefined;
}

function isProxied(item: AnyItem): boolean {
  const value = first(item, ["proxied", "proxy"]);
  return value === true || value === "true" || value === "on" || value === "1";
}

function ttlText(item: AnyItem): string {
  const value = first(item, ["ttl"]);
  if (value === undefined || value === 0 || value === "0" || value === "default") return "default";
  return String(value);
}

// Mirrors below() in dns.rs: the name in front of the zone as the Maud form pre-fills it.
function shortName(name: string, zone: string): string {
  const clean = name.trim().replace(/\.$/, "");
  const zoneClean = zone.trim().replace(/\.$/, "");
  if (!zoneClean || !zoneClean.includes(".")) return clean === zoneClean ? "" : clean;
  if (clean === zoneClean) return "";
  return clean.endsWith(`.${zoneClean}`) ? clean.slice(0, -(zoneClean.length + 1)) : clean;
}

function Loading() {
  return (
    <div className="flex min-h-[25vh] items-center justify-center gap-2 text-sm text-muted-foreground">
      <span>Loading...</span>
      <Loader2 className="size-4 animate-spin" />
    </div>
  );
}

interface RecordFormProps {
  providerId: string;
  zone: string;
  // null = create; a record = edit (copies the Maud form in dns.rs zone()).
  record: AnyItem | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved: () => void;
}

function RecordFormDialog({ providerId, zone, record, open, onOpenChange, onSaved }: RecordFormProps) {
  const [kind, setKind] = useState("A");
  const [name, setName] = useState("");
  const [content, setContent] = useState("");
  const [ttl, setTtl] = useState("");
  const [proxied, setProxied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setKind(record ? text(record, ["type", "kind"]) ?? "A" : "A");
    setName(record ? shortName(text(record, ["name"]) ?? "", zone) : "");
    setContent(record ? text(record, ["content", "value"]) ?? "" : "");
    const rawTtl = record ? first(record, ["ttl"]) : undefined;
    setTtl(rawTtl === undefined || rawTtl === 0 || rawTtl === "0" || rawTtl === "default" ? "" : String(rawTtl));
    setProxied(record ? isProxied(record) : false);
  }, [open, record, zone]);

  const types = useMemo(() => {
    const current = record ? text(record, ["type", "kind"]) : undefined;
    return current && !RECORD_TYPES.includes(current) ? [...RECORD_TYPES, current] : RECORD_TYPES;
  }, [record]);

  const onSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    // Exact fields of the Maud form in dns.rs zone(): hidden zone/record, then kind, name,
    // content, ttl and a proxied checkbox with value "on".
    const body = new URLSearchParams({
      zone,
      record: record ? text(record, ["id"]) ?? "" : "",
      kind,
      name,
      content,
      ttl,
    });
    if (proxied) body.set("proxied", "on");
    try {
      const res = await apiPost(`/dns/${providerId}/records`, body);
      if (!res.ok) throw new Error("save failed");
      onOpenChange(false);
      await onSaved();
    } catch {
      setError("Could not save the record.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{record ? "Edit record" : "Add record"}</DialogTitle>
          <DialogDescription>
            Changes are sent to the DNS provider.
          </DialogDescription>
        </DialogHeader>
        <form
          action={`/dns/${providerId}/records`}
          method="post"
          onSubmit={(e) => void onSubmit(e)}
          className="flex flex-col gap-4"
        >
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="dns-record-kind">Type</Label>
            <Select value={kind} onValueChange={setKind}>
              <SelectTrigger id="dns-record-kind">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {types.map((type) => (
                  <SelectItem key={type} value={type}>
                    {type}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="dns-record-name">Name</Label>
            <Input
              id="dns-record-name"
              name="name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={255}
              placeholder="www"
              autoCapitalize="off"
            />
            <p className="text-xs text-muted-foreground">Empty or @ stands for the zone itself.</p>
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="dns-record-content">Content</Label>
            <Input
              id="dns-record-content"
              name="content"
              value={content}
              onChange={(e) => setContent(e.target.value)}
              required
              maxLength={4096}
              autoCapitalize="off"
              className="font-mono"
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="dns-record-ttl">TTL</Label>
            <Input
              id="dns-record-ttl"
              name="ttl"
              type="number"
              min={1}
              max={604800}
              value={ttl}
              onChange={(e) => setTtl(e.target.value)}
              placeholder="Default"
            />
            <p className="text-xs text-muted-foreground">Seconds that others may remember it. Empty for the default.</p>
          </div>
          <div className="flex items-center justify-between gap-3">
            <Label htmlFor="dns-record-proxied">Proxied</Label>
            <Switch id="dns-record-proxied" checked={proxied} onCheckedChange={setProxied} />
          </div>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy}>
              {busy && <Loader2 className="size-4 animate-spin" />}
              Save record
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function DnsZonesPage() {
  const { id: providerId } = useParams({ strict: false }) as { id: string };
  const [search, setSearch] = useState("");

  const { data: providersData } = useQuery({
    queryKey: ["settings", "/api/settings/dns-providers"],
    queryFn: () => apiGet("/api/settings/dns-providers"),
  });
  const provider = itemsOf(providersData).find(
    (item) => text(item, ["dnsProviderId", "id", "providerId"]) === providerId,
  );
  const providerName = provider ? text(provider, ["name"]) ?? providerId : providerId;

  const { data, isPending, isError } = useQuery({
    queryKey: ["dns-zones", providerId],
    queryFn: () => apiGet(`/api/settings/dns/${providerId}/zones`),
  });

  const zones = useMemo(() => {
    const all = itemsOf(data);
    const query = search.trim().toLowerCase();
    return query
      ? all.filter((zone) => (text(zone, ["name", "id", "zone"]) ?? "").toLowerCase().includes(query))
      : all;
  }, [data, search]);

  const rowClass =
    "flex w-full items-center gap-3 rounded-lg border bg-background px-4 py-3.5 transition-colors hover:border-foreground/20 hover:bg-muted/40";

  return (
    <PageFrame>
      <div>
        <p className="text-sm">
          <Link to="/settings/dns" className="text-muted-foreground hover:text-foreground">
            All DNS providers
          </Link>
        </p>
        <h1 className="mt-2 flex items-center gap-2 text-xl font-semibold">
          <Globe className="size-6 self-center text-muted-foreground" />
          {providerName}
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">Zones at this provider.</p>
      </div>

      <div className="flex flex-col gap-4 border-t pt-8">
        <div className="relative max-w-sm">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search zones..."
            aria-label="Search zones"
            className="pl-9"
          />
        </div>

        {isPending ? (
          <Loading />
        ) : isError ? (
          <p className="text-sm text-muted-foreground">Could not load zones.</p>
        ) : zones.length === 0 ? (
          <div className="flex min-h-[25vh] flex-col items-center justify-center gap-3">
            <Globe className="size-8 self-center text-muted-foreground" />
            <span className="text-center font-medium text-muted-foreground">
              {search.trim() ? "No zones match your search." : "No domains found"}
            </span>
            {!search.trim() && (
              <span className="max-w-sm text-center text-sm text-muted-foreground">
                The keys give access to no domains. Check that the token has access to at least one domain.
              </span>
            )}
          </div>
        ) : (
          <ul className="flex flex-col gap-2">
            {zones.map((zone, index) => {
              const zoneId = text(zone, ["id", "zoneId", "name"]) ?? "";
              const zoneName = text(zone, ["name", "zone"]) ?? zoneId;
              const count = recordCount(zone);
              return (
                <li key={zoneId || index}>
                  <Link
                    to="/settings/dns/$id/zone"
                    params={{ id: providerId }}
                    search={{ zone: zoneId }}
                    className={rowClass}
                  >
                    <Globe className="size-5 shrink-0 text-muted-foreground" />
                    <span className="flex min-w-0 flex-col gap-1">
                      <span className="truncate text-sm font-semibold">{zoneName}</span>
                      {count !== undefined && (
                        <span className="text-xs text-muted-foreground">
                          {count} {count === 1 ? "record" : "records"}
                        </span>
                      )}
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </PageFrame>
  );
}

export function DnsRecordsPage() {
  const { id: providerId } = useParams({ strict: false }) as { id: string };
  const { zone: zoneParam } = useSearch({ strict: false }) as { zone?: string };
  const zone = zoneParam ? String(zoneParam) : "";

  const [addOpen, setAddOpen] = useState(false);
  const [editing, setEditing] = useState<AnyItem | null>(null);
  const [deleting, setDeleting] = useState<AnyItem | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  // Resolves an opaque zone id (e.g. Cloudflare) to its name for the header.
  const { data: zonesData } = useQuery({
    queryKey: ["dns-zones", providerId],
    queryFn: () => apiGet(`/api/settings/dns/${providerId}/zones`),
    enabled: !!zone,
  });
  const zoneNameFromList = itemsOf(zonesData).find(
    (item) => text(item, ["id", "zoneId"]) === zone || text(item, ["name", "zone"]) === zone,
  );
  const resolvedZoneName = zoneNameFromList ? text(zoneNameFromList, ["name", "zone"]) : undefined;

  const { data, isPending, isError, refetch } = useQuery({
    queryKey: ["dns-records", providerId, zone],
    queryFn: () => apiGet(`/api/settings/dns/${providerId}/records?zone=${encodeURIComponent(zone)}`),
    enabled: !!zone,
  });

  const records = itemsOf(data);
  const zoneName =
    resolvedZoneName ??
    (zone.includes(".") ? zone : undefined) ??
    (records.length > 0 ? text(records[0], ["zone", "zoneName"]) : undefined) ??
    zone ??
    "DNS Zone";

  const onDelete = async () => {
    if (!deleting) return;
    setDeleteBusy(true);
    setDeleteError(null);
    // Exact fields of the Maud delete action in dns.rs zone().
    const body = new URLSearchParams({
      zone,
      record: text(deleting, ["id"]) ?? "",
    });
    try {
      const res = await apiPost(`/dns/${providerId}/records/delete`, body);
      if (!res.ok) throw new Error("delete failed");
      setDeleting(null);
      await refetch();
    } catch {
      setDeleteError("Could not delete the record.");
    } finally {
      setDeleteBusy(false);
    }
  };

  return (
    <PageFrame>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-sm">
            <Link to="/settings/dns/$id" params={{ id: providerId }} className="text-muted-foreground hover:text-foreground">
              All zones
            </Link>
          </p>
          <h1 className="mt-2 flex items-center gap-2 text-xl font-semibold">
            <Globe className="size-6 self-center text-muted-foreground" />
            {zoneName}
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">DNS records in this zone.</p>
        </div>
        <Button onClick={() => setAddOpen(true)} disabled={!zone}>
          <Plus className="size-4" />
          Add record
        </Button>
      </div>

      <div className="border-t pt-8">
        {!zone ? (
          <p className="text-sm text-muted-foreground">No zone selected.</p>
        ) : isPending ? (
          <Loading />
        ) : isError ? (
          <p className="text-sm text-muted-foreground">Could not load records.</p>
        ) : records.length === 0 ? (
          <div className="flex min-h-[25vh] flex-col items-center justify-center gap-3">
            <Globe className="size-8 self-center text-muted-foreground" />
            <span className="text-center font-medium text-muted-foreground">No records in this zone</span>
            <span className="max-w-sm text-center text-sm text-muted-foreground">
              Add an A or CNAME record to point this domain at one of your servers.
            </span>
          </div>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead>
                <TableHead>Type</TableHead>
                <TableHead>Content</TableHead>
                <TableHead>TTL</TableHead>
                <TableHead>Proxied</TableHead>
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {records.map((record, index) => (
                <TableRow key={text(record, ["id"]) ?? index}>
                  <TableCell>{text(record, ["name"]) ?? ""}</TableCell>
                  <TableCell>{text(record, ["type", "kind"]) ?? ""}</TableCell>
                  <TableCell className="font-mono text-xs break-all whitespace-normal">
                    {text(record, ["content", "value"]) ?? ""}
                  </TableCell>
                  <TableCell>{ttlText(record)}</TableCell>
                  <TableCell>
                    {isProxied(record) ? <Badge>proxied</Badge> : <span className="text-muted-foreground">—</span>}
                  </TableCell>
                  <TableCell>
                    <div className="flex items-center justify-end gap-2">
                      <Button variant="ghost" size="sm" onClick={() => setEditing(record)}>
                        <Pencil className="size-4" />
                        Edit
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        className="text-destructive hover:text-destructive"
                        onClick={() => {
                          setDeleteError(null);
                          setDeleting(record);
                        }}
                      >
                        <Trash2 className="size-4" />
                        Delete
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </div>

      <RecordFormDialog
        providerId={providerId}
        zone={zone}
        record={null}
        open={addOpen}
        onOpenChange={setAddOpen}
        onSaved={refetch}
      />
      <RecordFormDialog
        providerId={providerId}
        zone={zone}
        record={editing}
        open={editing !== null}
        onOpenChange={(open) => {
          if (!open) setEditing(null);
        }}
        onSaved={refetch}
      />

      <Dialog
        open={deleting !== null}
        onOpenChange={(open) => {
          if (!open) setDeleting(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete record</DialogTitle>
            <DialogDescription>
              Delete the {deleting ? text(deleting, ["type", "kind"]) ?? "DNS" : ""} record of{" "}
              {deleting ? text(deleting, ["name"]) ?? "" : ""}? This cannot be undone.
            </DialogDescription>
          </DialogHeader>
          {deleteError && (
            <p role="alert" className="text-sm text-destructive">
              {deleteError}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setDeleting(null)} disabled={deleteBusy}>
              Cancel
            </Button>
            <Button
              type="button"
              variant="destructive"
              onClick={() => void onDelete()}
              disabled={deleteBusy}
            >
              {deleteBusy && <Loader2 className="size-4 animate-spin" />}
              Delete
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </PageFrame>
  );
}
