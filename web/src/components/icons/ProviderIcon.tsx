import type { ComponentType, ReactNode } from "react";
import { Database } from "lucide-react";
import {
  AzureDevopsIcon,
  BitbucketIcon,
  DB_ENGINE_ICONS,
  DockerIcon,
  GiteaIcon,
  GithubIcon,
  GitIcon,
  GitlabIcon,
} from "@/components/icons/data-tools-icons";
import { dnsProviderIcons } from "@/components/icons/dns-provider-icons";
import {
  DiscordIcon,
  GotifyIcon,
  LarkIcon,
  MattermostIcon,
  NtfyIcon,
  PushoverIcon,
  ResendIcon,
  SlackIcon,
  TeamsIcon,
  TelegramIcon,
} from "@/components/icons/notification-icons";
import { telemetryProviderIcons } from "@/components/icons/telemetry-provider-icons";
import { vaultProviderIcons } from "@/components/icons/vault-provider-icons";
import { cn } from "@/lib/utils";

// Provider brand icons ported from Dokploy v0.32.0
// (apps/dokploy/src/components/icons, Apache-2.0; see docs/ui-parity/icon-inventory.md).
// OpenDeploy's own product logo is not part of this registry and stays in
// assets/icons/opendeploy.svg, served by the Rust binary at /opendeploy.svg.
type IconComponent = ComponentType<{ className?: string }>;

const NOTIFICATION_ICONS: Record<string, IconComponent> = {
  slack: SlackIcon,
  telegram: TelegramIcon,
  discord: DiscordIcon,
  mattermost: MattermostIcon,
  teams: TeamsIcon,
  microsoft_teams: TeamsIcon,
  lark: LarkIcon,
  gotify: GotifyIcon,
  ntfy: NtfyIcon,
  pushover: PushoverIcon,
  resend: ResendIcon,
};

function normalize(id: string): string {
  return id
    .trim()
    .toLowerCase()
    .replace(/[-\s]+/g, "_");
}

const ALIASES: Record<string, string> = {
  postgresql: "postgres",
  mongodb: "mongo",
  grafana_loki: "loki",
  grafana: "loki",
  prometheus: "prometheus_remote_write",
  newrelic: "new_relic",
  influx: "influxdb",
  elastic: "elasticsearch",
  better_stack: "betterstack",
  cloudwatch: "aws_cloudwatch",
  aws_cloudwatch_logs: "aws_cloudwatch",
  splunk: "splunk_hec",
  hashicorp_vault: "hashicorp",
  vault: "hashicorp",
  aws_secrets_manager: "aws",
  aws_parameter_store: "aws",
  amazon_route53: "route53",
  aws_route53: "route53",
  ovhcloud: "ovh",
};

export function providerIconFor(id: string | null | undefined): IconComponent | null {
  if (!id) return null;
  let key = normalize(id);
  key = ALIASES[key] ?? key;
  const engine = (DB_ENGINE_ICONS as Record<string, IconComponent>)[key];
  if (engine) return engine;
  const dns = (dnsProviderIcons as Record<string, IconComponent>)[key];
  if (dns) return dns;
  const telemetry = (telemetryProviderIcons as Record<string, IconComponent>)[key];
  if (telemetry) return telemetry;
  const vault = (vaultProviderIcons as Record<string, IconComponent>)[key];
  if (vault) return vault;
  const notification = NOTIFICATION_ICONS[key];
  if (notification) return notification;
  if (key === "docker") return DockerIcon;
  if (key === "git") return GitIcon;
  // Git provider brand icons live in data-tools-icons alongside the engines.
  return GIT_PROVIDER_ICONS[key] ?? null;
}

const GIT_PROVIDER_ICONS: Record<string, IconComponent> = {
  github: GithubIcon,
  gitlab: GitlabIcon,
  bitbucket: BitbucketIcon,
  gitea: GiteaIcon,
  azure_devops: AzureDevopsIcon,
  azuredevops: AzureDevopsIcon,
};

interface ProviderIconProps {
  /** Backend provider/engine id, e.g. "postgres", "cloudflare", "slack". */
  id?: string | null;
  className?: string;
  /** Rendered when there is no known provider icon (instead of a generic fallback). */
  fallback?: ReactNode;
}

/**
 * Single shared entry point for provider brand icons across pages and
 * dialogs. Unknown ids render `fallback`, or a generic Database icon when no
 * fallback is given, so a missing asset can never produce a broken image.
 */
export function ProviderIcon({ id, className, fallback }: ProviderIconProps) {
  const Icon = providerIconFor(id);
  if (!Icon) {
    return <>{fallback ?? <Database className={cn("text-muted-foreground", className)} />}</>;
  }
  return <Icon className={className} />;
}

export function DatabaseKindIcon({ kind, className }: { kind: string; className?: string }) {
  return (
    <ProviderIcon
      id={kind}
      className={className}
      fallback={<Database className={cn("text-muted-foreground", className)} />}
    />
  );
}
