import { useQuery } from "@tanstack/react-query";
import { Bell, GitBranch, Globe, HardDrive, Loader2, Package, ScrollText, Vault, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { PageFrame } from "@/components/layout/AppShell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { apiGet } from "@/lib/api";

type AnyItem = Record<string, any>;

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

function kindId(item: AnyItem, keys: string[]): string | undefined {
  const value = first(item, keys);
  if (typeof value === "string") return value;
  if (value && typeof value === "object") return value.id ?? value.name;
  return undefined;
}

function kindLabel(item: AnyItem, keys: string[], labels?: Record<string, string>): string | undefined {
  const id = kindId(item, keys);
  if (!id) return undefined;
  return labels?.[id] ?? labels?.[id.toLowerCase()] ?? id;
}

function itemsOf(data: any): AnyItem[] {
  if (Array.isArray(data)) return data as AnyItem[];
  if (Array.isArray(data?.items)) return data.items as AnyItem[];
  return [];
}

const GIT_KIND_LABELS: Record<string, string> = {
  github: "GitHub",
  gitlab: "GitLab",
  bitbucket: "Bitbucket",
  gitea: "Gitea",
};

const DNS_KIND_LABELS: Record<string, string> = {
  cloudflare: "Cloudflare",
  route53: "AWS Route53",
  porkbun: "Porkbun",
  infomaniak: "Infomaniak",
  ovh: "OVHcloud",
};

const NOTIFICATION_KIND_LABELS: Record<string, string> = {
  slack: "Slack",
  telegram: "Telegram",
  discord: "Discord",
  email: "Email",
  teams: "Teams",
  resend: "Resend",
  lark: "Lark",
  gotify: "Gotify",
  ntfy: "Ntfy",
  mattermost: "Mattermost",
  custom: "Custom",
};

function gitKindStrip(items: AnyItem[]): ReactNode {
  const present = [...new Set(items.map((item) => kindId(item, ["providerType", "kind", "service", "provider"])?.toLowerCase()).filter(Boolean))] as string[];
  const shown = present.length > 0 ? present : Object.keys(GIT_KIND_LABELS);
  return (
    <div className="flex flex-wrap items-center gap-2" aria-label="Git provider kinds">
      {shown.map((kind) => (
        <Badge key={kind} variant="outline">
          {GIT_KIND_LABELS[kind] ?? kind}
        </Badge>
      ))}
    </div>
  );
}

interface ListCardProps {
  icon: LucideIcon;
  title: string;
  description: string;
  endpoint: string;
  emptyTitle: string;
  emptyDescription?: string;
  addLabel: string;
  addHref: string;
  itemTitle: (item: AnyItem) => string;
  itemSubtitles: (item: AnyItem) => Array<string | undefined>;
  itemId?: (item: AnyItem) => string | undefined;
  itemHref?: (item: AnyItem) => string | undefined;
  beforeList?: (items: AnyItem[]) => ReactNode;
}

function ListCard({
  icon: Icon,
  title,
  description,
  endpoint,
  emptyTitle,
  emptyDescription,
  addLabel,
  addHref,
  itemTitle,
  itemSubtitles,
  itemId,
  itemHref,
  beforeList,
}: ListCardProps) {
  const { data, isPending } = useQuery({
    queryKey: ["settings", endpoint],
    queryFn: () => apiGet(endpoint),
  });
  const items = itemsOf(data);
  const rowClass =
    "flex w-full items-center justify-between gap-3 rounded-lg border bg-background px-4 py-3.5 transition-colors hover:border-foreground/20 hover:bg-muted/40";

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
        {beforeList?.(items)}
        {isPending ? (
          <div className="flex min-h-[25vh] items-center justify-center gap-2 text-sm text-muted-foreground">
            <span>Loading...</span>
            <Loader2 className="size-4 animate-spin" />
          </div>
        ) : items.length === 0 ? (
          <div className="flex min-h-[25vh] flex-col items-center justify-center gap-3">
            <Icon className="size-8 self-center text-muted-foreground" />
            <span className="text-center font-medium text-muted-foreground">{emptyTitle}</span>
            {emptyDescription && (
              <span className="max-w-sm text-center text-sm text-muted-foreground">{emptyDescription}</span>
            )}
          </div>
        ) : (
          <ul className="flex flex-col gap-2">
            {items.map((item, index) => {
              const href = itemHref?.(item);
              const content = (
                <>
                  <span className="flex min-w-0 flex-col gap-1">
                    <span className="truncate text-sm font-semibold">{itemTitle(item)}</span>
                    {itemSubtitles(item)
                      .filter(Boolean)
                      .map((sub, i) => (
                        <span key={i} className="truncate text-xs text-muted-foreground">
                          {sub}
                        </span>
                      ))}
                  </span>
                </>
              );
              return (
                <li key={itemId?.(item) ?? index}>
                  {href ? (
                    <a href={href} className={rowClass}>
                      {content}
                    </a>
                  ) : (
                    <div className={rowClass}>{content}</div>
                  )}
                </li>
              );
            })}
          </ul>
        )}

        <div className="flex justify-end">
          <Button asChild>
            <a href={addHref}>+ {addLabel}</a>
          </Button>
        </div>
      </div>
    </PageFrame>
  );
}

export function GitPage() {
  return (
    <ListCard
      icon={GitBranch}
      title="Git Providers"
      description="Connect your Git provider for authentication."
      endpoint="/api/settings/git-accounts"
      emptyTitle="No accounts yet."
      addLabel="Add Provider"
      addHref="/git-accounts"
      beforeList={gitKindStrip}
      itemTitle={(item) => text(item, ["name"]) ?? "Unnamed"}
      itemId={(item) => text(item, ["gitProviderId", "id", "providerId", "provider"])}
      itemHref={(item) => {
        const id = text(item, ["providerId", "id"]);
        return id ? `/settings/git/${id}` : undefined;
      }}
      itemSubtitles={(item) => {
        const shared = first(item, ["sharedWithOrganization", "shared"]);
        return [
          kindLabel(item, ["providerType", "kind", "service", "provider"], GIT_KIND_LABELS),
          text(item, ["url", "githubUrl", "gitlabUrl", "giteaUrl", "bitbucketUrl", "host", "endpoint"]),
          typeof item.createdAt === "string" ? item.createdAt : undefined,
          shared === true ? "Shared with the organization" : undefined,
          text(item, ["status"]),
        ];
      }}
    />
  );
}

export function RegistryPage() {
  return (
    <ListCard
      icon={Package}
      title="Docker Registry"
      description="Manage your Docker Registry configurations"
      endpoint="/api/settings/registries"
      emptyTitle="No registries yet"
      emptyDescription="Add a registry to store the images OpenDeploy builds."
      addLabel="Add Registry"
      addHref="/registries"
      itemTitle={(item) => text(item, ["registryName", "name"]) ?? "Unnamed"}
      itemId={(item) => text(item, ["registryId", "id"])}
      itemSubtitles={(item) => [
        text(item, ["registryUrl", "registryURL", "url", "server", "address"]),
        text(item, ["imagePrefix", "prefix"]) ? `Folder: ${text(item, ["imagePrefix", "prefix"])}` : undefined,
      ]}
    />
  );
}

export function DnsPage() {
  return (
    <ListCard
      icon={Globe}
      title="DNS Providers"
      description="Connect a DNS provider so OpenDeploy can create the A/CNAME record for a domain instead of you setting it up by hand."
      endpoint="/api/settings/dns-providers"
      emptyTitle="No DNS providers connected"
      emptyDescription="Add Cloudflare or Route53 credentials to manage domain records without leaving OpenDeploy."
      addLabel="Add Provider"
      addHref="/dns"
      itemTitle={(item) => text(item, ["name"]) ?? "Unnamed"}
      itemId={(item) => text(item, ["dnsProviderId", "id", "providerId"])}
      itemHref={(item) => {
        const id = text(item, ["dnsProviderId", "id", "providerId"]);
        return id ? `/settings/dns/${id}` : undefined;
      }}
      itemSubtitles={(item) => [kindLabel(item, ["providerType", "kind", "type"], DNS_KIND_LABELS)]}
    />
  );
}

export function DestinationsPage() {
  return (
    <ListCard
      icon={HardDrive}
      title="S3 Destinations"
      description="Add your providers like AWS S3, Cloudflare R2, Wasabi, DigitalOcean Spaces etc."
      endpoint="/api/settings/storage"
      emptyTitle="No S3 destinations yet"
      emptyDescription="To create a backup it is required to set at least 1 provider."
      addLabel="Add Destination"
      addHref="/storage"
      itemTitle={(item) => text(item, ["name"]) ?? "Unnamed"}
      itemId={(item) => text(item, ["destinationId", "id", "storageId"])}
      itemSubtitles={(item) => {
        const bucket = text(item, ["bucket"]);
        const endpoint = text(item, ["endpoint", "url"]);
        return [
          bucket && endpoint ? `${bucket} at ${endpoint}` : bucket ?? endpoint,
          text(item, ["provider"]),
          text(item, ["region"]) ? `Region: ${text(item, ["region"])}` : undefined,
        ];
      }}
    />
  );
}

export function NotificationsPage() {
  return (
    <ListCard
      icon={Bell}
      title="Notifications"
      description="Add your providers to receive notifications, like Discord, Slack, Telegram, Teams, Email, Resend, Lark."
      endpoint="/api/settings/notifications"
      emptyTitle="No notifications yet"
      emptyDescription="Nobody is told about anything yet. To send notifications it is required to set at least 1 provider."
      addLabel="Add Notification"
      addHref="/notifications"
      itemTitle={(item) => text(item, ["name"]) ?? "Unnamed"}
      itemId={(item) => text(item, ["notificationId", "id"])}
      itemSubtitles={(item) => [
        kindLabel(item, ["notificationType", "type", "kind", "channel", "providerType"], NOTIFICATION_KIND_LABELS),
      ]}
    />
  );
}

export function SecretsPage() {
  return (
    <ListCard
      icon={Vault}
      title="Secrets Providers"
      description={"Connect external secret managers and reference their secrets in environment variables with ${{vault.<name>.<secret>}}."}
      endpoint="/api/settings/vaults"
      emptyTitle="No vaults yet"
      emptyDescription="You don't have any secrets providers configured. Add a vault to reference its secrets."
      addLabel="Add Provider"
      addHref="/vaults"
      itemTitle={(item) => text(item, ["name"]) ?? "Unnamed"}
      itemId={(item) => text(item, ["vaultProviderId", "id", "vaultId"])}
      itemHref={(item) => {
        const id = text(item, ["vaultProviderId", "id", "vaultId"]);
        return id ? `/settings/secrets/${id}/names` : undefined;
      }}
      itemSubtitles={(item) => {
        const assignments = first(item, ["assignments", "projects"]);
        const count = Array.isArray(assignments) ? assignments.length : typeof assignments === "number" ? assignments : undefined;
        return [
          kindLabel(item, ["providerType", "kind", "type"]),
          count === undefined ? undefined : count === 0 ? "Not assigned" : `${count} ${count === 1 ? "project" : "projects"}`,
        ];
      }}
    />
  );
}

export function TelemetryPage() {
  return (
    <ListCard
      icon={ScrollText}
      title="Logs & Metrics"
      description="Ship container logs and host/container metrics to an external provider. Add one here, choose what it sends, then deploy the Vector agent on the servers below."
      endpoint="/api/settings/telemetry"
      emptyTitle="No services yet"
      emptyDescription="Add a service, then choose what each server sends to it."
      addLabel="Add provider"
      addHref="/telemetry"
      itemTitle={(item) => text(item, ["name"]) ?? "Unnamed"}
      itemId={(item) => text(item, ["telemetryProviderId", "id", "providerId"])}
      itemSubtitles={(item) => {
        const signals = first(item, ["signals"]);
        const enabled = first(item, ["enabled"]);
        return [
          kindLabel(item, ["providerType", "kind", "type"]),
          Array.isArray(signals) && signals.length > 0 ? signals.map(String).join(", ") : text(item, ["signals", "receives"]),
          typeof enabled === "boolean" ? (enabled ? "Enabled" : "Disabled") : undefined,
          text(item, ["endpoint", "url"]),
        ];
      }}
    />
  );
}
