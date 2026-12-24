import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Bot, KeyRound, Loader2, ShieldCheck, Tags, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { PageFrame } from "@/components/layout/AppShell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { apiGet } from "@/lib/api";

type Item = Record<string, unknown>;

function asItems(data: unknown, ...keys: string[]): Item[] {
  const pick = (value: unknown): Item[] | undefined =>
    Array.isArray(value)
      ? value.filter((row): row is Item => !!row && typeof row === "object" && !Array.isArray(row))
      : undefined;
  const direct = pick(data);
  if (direct) return direct;
  if (!data || typeof data !== "object") return [];
  const record = data as Record<string, unknown>;
  for (const key of ["items", ...keys]) {
    const found = pick(record[key]);
    if (found) return found;
  }
  for (const value of Object.values(record)) {
    const found = pick(value);
    if (found) return found;
  }
  return [];
}

function field(item: Item, ...keys: string[]): unknown {
  for (const key of keys) {
    const value = item[key];
    if (value !== undefined && value !== null && value !== "") return value;
  }
  return undefined;
}

function text(item: Item, ...keys: string[]): string {
  const value = field(item, ...keys);
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) {
    return value
      .map((entry) =>
        typeof entry === "string" || typeof entry === "number" ? String(entry).trim() : ""
      )
      .filter(Boolean)
      .join(", ");
  }
  if (value && typeof value === "object") {
    const nested = value as Record<string, unknown>;
    const name = typeof nested.name === "string" ? nested.name.trim() : "";
    const ip = typeof nested.ipAddress === "string" ? nested.ipAddress.trim() : "";
    if (name && ip) return `${name} (${ip})`;
    return name || ip;
  }
  return "";
}

function boolField(item: Item, ...keys: string[]): boolean | undefined {
  const value = field(item, ...keys);
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;
  if (typeof value === "string") {
    if (value === "true") return true;
    if (value === "false") return false;
  }
  return undefined;
}

function epochMs(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value > 1e11 ? value : value * 1000;
  }
  if (typeof value === "string" && value.trim()) {
    const parsed = Date.parse(value);
    return Number.isNaN(parsed) ? undefined : parsed;
  }
  return undefined;
}

function dateField(item: Item, ...keys: string[]): string {
  const value = field(item, ...keys);
  if (typeof value === "string") return value.trim();
  const ms = epochMs(value);
  return ms === undefined ? "" : new Date(ms).toISOString().slice(0, 10);
}

function Name({ children }: { children: ReactNode }) {
  return <span className="truncate text-sm font-semibold">{children}</span>;
}

function Subfields({ values }: { values: string[] }) {
  const present = values.filter(Boolean);
  if (present.length === 0) return null;
  return (
    <>
      {present.map((value, index) => (
        <span key={`${index}-${value}`} className="text-xs break-words text-muted-foreground">
          {value}
        </span>
      ))}
    </>
  );
}

function Row({ aside, children }: { aside?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-3 rounded-xl border p-4 transition-colors hover:bg-muted/40">
      <div className="flex min-w-0 flex-col gap-1">{children}</div>
      {aside}
    </div>
  );
}

interface ShellProps {
  endpoint: string;
  queryKey: string;
  itemKeys: string[];
  icon: LucideIcon;
  title: string;
  description: string;
  emptyTitle: string;
  emptyHint?: string;
  addHref: string;
  addLabel: string;
  renderItem: (item: Item, index: number) => ReactNode;
}

function SettingsShell({
  endpoint,
  queryKey,
  itemKeys,
  icon: Icon,
  title,
  description,
  emptyTitle,
  emptyHint,
  addHref,
  addLabel,
  renderItem,
}: ShellProps) {
  const { data, isPending } = useQuery({
    queryKey: [queryKey],
    queryFn: () => apiGet(endpoint),
  });
  const items = asItems(data, ...itemKeys);

  return (
    <PageFrame>
      <div>
        <h1 className="flex items-center gap-2 text-xl font-semibold">
          <Icon className="size-6 self-center text-muted-foreground" />
          {title}
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">{description}</p>
      </div>

      <div className="flex flex-col gap-4 border-t pt-8">
        {isPending ? (
          <div className="flex min-h-[50vh] items-center justify-center gap-2 text-sm text-muted-foreground">
            <span>Loading...</span>
            <Loader2 className="size-4 animate-spin" />
          </div>
        ) : (
          <>
            {items.length === 0 ? (
              <div className="flex min-h-[50vh] flex-col items-center justify-center gap-4">
                <Icon className="size-8 self-center text-muted-foreground" />
                <span className="text-center font-medium text-muted-foreground">{emptyTitle}</span>
                {emptyHint && (
                  <span className="max-w-md text-center text-sm text-muted-foreground">
                    {emptyHint}
                  </span>
                )}
              </div>
            ) : (
              <div className="flex flex-col gap-3">
                {items.map((item, index) => (
                  <div key={text(item, "id", "sshKeyId", "aiId", "tagId", "certificateId") || index}>
                    {renderItem(item, index)}
                  </div>
                ))}
              </div>
            )}
            <div className="flex justify-end">
              <Button asChild>
                <a href={addHref}>+ {addLabel}</a>
              </Button>
            </div>
          </>
        )}
      </div>
    </PageFrame>
  );
}

export function SshKeysPage() {
  return (
    <SettingsShell
      endpoint="/api/settings/ssh-keys"
      queryKey="settings-ssh-keys"
      itemKeys={["sshKeys", "keys"]}
      icon={KeyRound}
      title="SSH Keys"
      description="Create and manage SSH Keys, you can use them to access your servers, git private repositories, and more."
      emptyTitle="No SSH keys yet"
      emptyHint="Create a key for the servers and private repositories you manage."
      addHref="/ssh-keys"
      addLabel="Add SSH Key"
      renderItem={(item) => {
        const created = dateField(item, "createdAt", "created_at", "createdEpoch", "created");
        return (
          <Row>
            <Name>{text(item, "name", "title") || "Untitled"}</Name>
            <Subfields
              values={[
                text(item, "description"),
                text(item, "publicKey", "public_key"),
                created ? `Created ${created}` : "",
              ]}
            />
          </Row>
        );
      }}
    />
  );
}

export function AiPage() {
  return (
    <SettingsShell
      endpoint="/api/settings/ai-assistants"
      queryKey="settings-ai-assistants"
      itemKeys={["ai", "configs", "assistants", "aiConfigs"]}
      icon={Bot}
      title="AI Settings"
      description="Manage your AI configurations"
      emptyTitle="No assistants yet"
      emptyHint="Add an assistant to explain logs and suggest services."
      addHref="/ai"
      addLabel="Add AI"
      renderItem={(item) => {
        const id = text(item, "id", "aiId", "assistantId");
        return (
          <Row
            aside={
              id ? (
                <Button asChild variant="outline" size="sm">
                  <Link to={`/settings/ai/${encodeURIComponent(id)}/models` as any}>Models</Link>
                </Button>
              ) : undefined
            }
          >
            <Name>{text(item, "name", "title") || "Untitled"}</Name>
            <Subfields
              values={[
                text(item, "model") || "No model yet",
                text(item, "url", "apiUrl", "api_url", "address", "endpoint"),
                boolField(item, "enabled", "isEnabled", "is_enabled") === false ? "off" : "",
              ]}
            />
          </Row>
        );
      }}
    />
  );
}

export function TagsPage() {
  return (
    <SettingsShell
      endpoint="/api/settings/tags"
      queryKey="settings-tags"
      itemKeys={["tags"]}
      icon={Tags}
      title="Tags"
      description="Create and manage tags to organize your projects"
      emptyTitle="No tags yet. Create your first tag to start organizing projects."
      addHref="/tags"
      addLabel="Add Tag"
      renderItem={(item) => {
        const color = text(item, "color");
        return (
          <Row>
            <span
              className="inline-flex w-fit items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs font-medium"
              style={
                color.startsWith("#")
                  ? { borderColor: `${color}59`, backgroundColor: `${color}1a` }
                  : undefined
              }
            >
              {color.startsWith("#") && (
                <span
                  aria-hidden
                  className="size-2 shrink-0 rounded-full"
                  style={{ backgroundColor: color }}
                />
              )}
              <span className="font-semibold">{text(item, "name", "title") || "Untitled"}</span>
            </span>
            <Subfields values={[color]} />
          </Row>
        );
      }}
    />
  );
}

export function CertificatesPage() {
  return (
    <SettingsShell
      endpoint="/api/settings/certificates"
      queryKey="settings-certificates"
      itemKeys={["certificates", "certs"]}
      icon={ShieldCheck}
      title="Certificates"
      description="Create certificates in the Traefik directory"
      emptyTitle="No certificates yet"
      emptyHint="You don't have any certificates created."
      addHref="/certificates"
      addLabel="Add Certificate"
      renderItem={(item) => {
        const expires = dateField(
          item,
          "expires",
          "expiry",
          "expiresAt",
          "expiryDate",
          "notAfter",
          "validUntil",
          "expiration"
        );
        const expiryMs = epochMs(
          field(
            item,
            "expires",
            "expiry",
            "expiresAt",
            "expiryDate",
            "notAfter",
            "validUntil",
            "expiration"
          )
        );
        const status = text(item, "status", "expiryStatus", "expirationStatus", "state");
        const expired =
          status.toLowerCase().includes("expired") ||
          (status === "" && expiryMs !== undefined && expiryMs < Date.now());
        const commonName = text(item, "commonName", "cn", "CN");
        return (
          <Row
            aside={
              status || expired ? (
                <Badge variant={expired ? "destructive" : "outline"}>{status || "expired"}</Badge>
              ) : undefined
            }
          >
            <Name>{text(item, "name", "title") || "Untitled"}</Name>
            <Subfields
              values={[
                text(item, "domains", "domain", "names", "subjectAlternativeNames", "sans"),
                commonName ? `CN: ${commonName}` : "",
                text(item, "serverName", "server", "server_name"),
                expires ? `Expires: ${expires}` : "",
                boolField(item, "autoRenew", "auto_renew") ? "Auto-renewal enabled" : "",
              ]}
            />
          </Row>
        );
      }}
    />
  );
}
