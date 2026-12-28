import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Bell, GitBranch, Globe, HardDrive, Loader2, Package, ScrollText, Vault, type LucideIcon } from "lucide-react";
import { useState, type FormEvent, type ReactNode } from "react";
import { toast } from "sonner";
import { PageFrame } from "@/components/layout/AppShell";
import { ProviderIcon } from "@/components/icons/ProviderIcon";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { apiGet, apiPost } from "@/lib/api";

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
  addHref?: string;
  addDialog?: ReactNode;
  itemTitle: (item: AnyItem) => string;
  itemSubtitles: (item: AnyItem) => Array<string | undefined>;
  itemIcon?: (item: AnyItem) => ReactNode;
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
  addDialog,
  itemTitle,
  itemSubtitles,
  itemIcon,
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
                  {itemIcon && (
                    <span className="flex size-9 flex-none items-center justify-center">{itemIcon(item)}</span>
                  )}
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
          {addDialog ?? (
            <Button asChild>
              <a href={addHref}>+ {addLabel}</a>
            </Button>
          )}
        </div>
      </div>
    </PageFrame>
  );
}

// Maud handlers use Axum Form, which expects urlencoded bodies, not multipart.
function formBody(data: FormData) {
  return new URLSearchParams([...data.entries()].map(([k, v]) => [k, String(v)]));
}

async function postMaud(action: string, body: URLSearchParams) {
  const res = await apiPost(action, body);
  if (!res.ok || res.url.includes("/login")) throw new Error("request failed");
  return res;
}

function CreateField({
  id,
  name,
  label,
  type = "text",
  required = false,
  placeholder,
  defaultValue,
  maxLength,
  pattern,
  autoComplete = "off",
}: {
  id: string;
  name: string;
  label: string;
  type?: string;
  required?: boolean;
  placeholder?: string;
  defaultValue?: string;
  maxLength?: number;
  pattern?: string;
  autoComplete?: string;
}) {
  return (
    <label htmlFor={id} className="flex flex-col gap-1.5 text-sm font-medium">
      {label}
      <Input
        id={id}
        name={name}
        type={type}
        required={required}
        placeholder={placeholder}
        defaultValue={defaultValue}
        maxLength={maxLength}
        pattern={pattern}
        autoCapitalize="off"
        autoComplete={autoComplete}
      />
    </label>
  );
}

const FORM_ERROR_CLASS = "rounded-lg border border-destructive/25 bg-destructive/10 px-3 py-2 text-[13px]";

const GIT_CREATE_KINDS = [
  { id: "github", name: "GitHub" },
  { id: "gitlab", name: "GitLab" },
  { id: "gitea", name: "Gitea" },
  { id: "bitbucket", name: "Bitbucket" },
] as const;

type GitCreateKind = (typeof GIT_CREATE_KINDS)[number]["id"];

function GitCreateDialog({ endpoint, addLabel }: { endpoint: string; addLabel: string }) {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<GitCreateKind>("github");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await postMaud(`/git-accounts/new/${kind}`, formBody(new FormData(e.currentTarget)));
      setOpen(false);
      toast.success("Git provider added");
      await queryClient.invalidateQueries({ queryKey: ["settings", endpoint] });
    } catch {
      setError("Could not add this provider. Check the fields and try again.");
    } finally {
      setBusy(false);
    }
  };

  const origin = typeof window !== "undefined" ? window.location.origin : "";
  const callback = `${origin}/api/providers/${kind}/callback`;

  return (
    <>
      <Button type="button" onClick={() => setOpen(true)}>
        + {addLabel}
      </Button>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (next || !busy) {
            setOpen(next);
            if (!next) setError(null);
          }
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Add Git provider</DialogTitle>
            <DialogDescription>Connect a Git provider for authentication.</DialogDescription>
          </DialogHeader>
          <div className="flex flex-wrap gap-2" aria-label="Git provider kinds">
            {GIT_CREATE_KINDS.map((provider) => (
              <Button
                key={provider.id}
                type="button"
                variant={kind === provider.id ? "default" : "outline"}
                onClick={() => {
                  setKind(provider.id);
                  setError(null);
                }}
              >
                <ProviderIcon id={provider.id} className="size-4" fallback={<GitBranch className="size-4" />} />
                {provider.name}
              </Button>
            ))}
          </div>
          {kind === "github" ? (
            <div className="flex flex-col gap-4">
              <p className="text-sm text-muted-foreground">
                OpenDeploy uses a GitHub app of your own. GitHub creates it for you, and then you choose which repositories it may read.
              </p>
              <div className="flex justify-end">
                <Button asChild>
                  <a href="/git-accounts/new/github">Connect GitHub</a>
                </Button>
              </div>
            </div>
          ) : (
            <form key={kind} onSubmit={(e) => void submit(e)} className="flex flex-col gap-4">
              {error && (
                <p role="alert" className={FORM_ERROR_CLASS}>
                  {error}
                </p>
              )}
              {kind === "gitlab" && (
                <p className="text-sm text-muted-foreground">
                  Open your GitLab profile settings and add an application. Use this redirect URI:{" "}
                  <code className="break-all">{callback}</code>. Choose the scopes api, read_user and read_repository, then copy the
                  application ID and the secret into the form below.
                </p>
              )}
              {kind === "gitea" && (
                <p className="text-sm text-muted-foreground">
                  Open your Gitea settings, then Applications, and create an OAuth2 application. Use this redirect URI:{" "}
                  <code className="break-all">{callback}</code>. Copy the client ID and the client secret into the form below.
                </p>
              )}
              {kind === "bitbucket" && (
                <p className="text-sm text-muted-foreground">
                  Create an API token with scopes read:repository:bitbucket and read:workspace:bitbucket at id.atlassian.com, then copy
                  the token into the form below. It expires after a year at most.
                </p>
              )}
              <CreateField id={`git-${kind}-name`} name="name" label="Name" required maxLength={100} />
              {kind === "gitlab" || kind === "gitea" ? (
                <>
                  <CreateField
                    id={`git-${kind}-url`}
                    name="url"
                    label={`${GIT_CREATE_KINDS.find((provider) => provider.id === kind)?.name} address`}
                    type="url"
                    required
                    defaultValue={`https://${kind}.com`}
                  />
                  <CreateField
                    id={`git-${kind}-internal`}
                    name="internal"
                    label="Address inside the server's network (usually empty)"
                    type="url"
                    placeholder={kind === "gitlab" ? "http://gitlab:80" : "http://gitea:3000"}
                  />
                  <CreateField
                    id={`git-${kind}-client`}
                    name="client"
                    label={kind === "gitlab" ? "Application ID" : "Client ID"}
                    required
                  />
                  <CreateField id={`git-${kind}-secret`} name="secret" label="Secret" type="password" required autoComplete="new-password" />
                  {kind === "gitlab" && (
                    <CreateField
                      id="git-gitlab-groups"
                      name="groups"
                      label="Groups, separated by commas (empty for your own projects)"
                    />
                  )}
                </>
              ) : (
                <>
                  <CreateField id="git-bitbucket-client" name="client" label="Bitbucket user name" required />
                  <CreateField id="git-bitbucket-email" name="email" label="Email of the Atlassian account" type="email" required />
                  <CreateField
                    id="git-bitbucket-secret"
                    name="secret"
                    label="API token"
                    type="password"
                    required
                    autoComplete="new-password"
                  />
                  <CreateField id="git-bitbucket-groups" name="groups" label="Workspace (empty for your own)" />
                </>
              )}
              <div className="flex justify-end">
                <Button type="submit" disabled={busy}>
                  {busy ? "Saving..." : "Save"}
                </Button>
              </div>
            </form>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}

interface DnsFieldDef {
  key: string;
  label: string;
  secret?: boolean;
  required?: boolean;
}

interface DnsKindDef {
  id: string;
  name: string;
  hint: string;
  fields: DnsFieldDef[];
}

const DNS_CREATE_KINDS: DnsKindDef[] = [
  {
    id: "cloudflare",
    name: "Cloudflare",
    hint: "Create an API token that may read zones and edit DNS.",
    fields: [{ key: "apiToken", label: "API token", secret: true }],
  },
  {
    id: "route53",
    name: "AWS Route53",
    hint: "The key needs route53:ListHostedZones, route53:ListResourceRecordSets and route53:ChangeResourceRecordSets.",
    fields: [
      { key: "accessKeyId", label: "Access key ID" },
      { key: "secretAccessKey", label: "Secret access key", secret: true },
    ],
  },
  {
    id: "porkbun",
    name: "Porkbun",
    hint: "API access must be switched on for each domain at Porkbun.",
    fields: [
      { key: "apiKey", label: "API key" },
      { key: "secretApiKey", label: "Secret API key", secret: true },
    ],
  },
  {
    id: "infomaniak",
    name: "Infomaniak",
    hint: "Create an API token for domains and DNS.",
    fields: [{ key: "apiToken", label: "API token", secret: true }],
  },
  {
    id: "ovh",
    name: "OVH",
    hint: "The keys need GET, POST, PUT and DELETE on /domain/zone/*. Without a fixed zone they also need GET on /domain/zone.",
    fields: [
      { key: "endpoint", label: "Region" },
      { key: "applicationKey", label: "Application key" },
      { key: "applicationSecret", label: "Application secret", secret: true },
      { key: "consumerKey", label: "Consumer key", secret: true },
      { key: "zone", label: "Only this zone", required: false },
    ],
  },
];

const OVH_ENDPOINTS = ["ovh-eu", "ovh-ca", "ovh-us", "kimsufi-eu", "kimsufi-ca", "soyoustart-eu", "soyoustart-ca"];

function DnsCreateDialog({ endpoint, addLabel }: { endpoint: string; addLabel: string }) {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [kindId, setKindId] = useState("cloudflare");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const kindDef = DNS_CREATE_KINDS.find((kind) => kind.id === kindId) ?? DNS_CREATE_KINDS[0];

  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await postMaud("/dns", formBody(new FormData(e.currentTarget)));
      setOpen(false);
      toast.success("DNS provider added");
      await queryClient.invalidateQueries({ queryKey: ["settings", endpoint] });
    } catch {
      setError("Could not add this provider. Check the fields and try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Button type="button" onClick={() => setOpen(true)}>
        + {addLabel}
      </Button>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (next || !busy) {
            setOpen(next);
            if (!next) setError(null);
          }
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Add DNS provider</DialogTitle>
            <DialogDescription>Connect a DNS provider so OpenDeploy can create records for your domains.</DialogDescription>
          </DialogHeader>
          <div className="flex flex-wrap gap-2" aria-label="DNS provider kinds">
            {DNS_CREATE_KINDS.map((provider) => (
              <Button
                key={provider.id}
                type="button"
                variant={kindDef.id === provider.id ? "default" : "outline"}
                onClick={() => {
                  setKindId(provider.id);
                  setError(null);
                }}
              >
                <ProviderIcon id={provider.id} className="size-4" fallback={<Globe className="size-4" />} />
                {provider.name}
              </Button>
            ))}
          </div>
          <form key={kindDef.id} onSubmit={(e) => void submit(e)} className="flex flex-col gap-4">
            {error && (
              <p role="alert" className={FORM_ERROR_CLASS}>
                {error}
              </p>
            )}
            <input type="hidden" name="kind" value={kindDef.id} />
            <p className="text-sm text-muted-foreground">{kindDef.hint}</p>
            <CreateField id="dns-name" name="name" label="Name" required maxLength={64} pattern="[a-zA-Z0-9_-]+" />
            {kindDef.fields.map((field) =>
              field.key === "endpoint" ? (
                <label key={field.key} htmlFor="dns-ovh-endpoint" className="flex flex-col gap-1.5 text-sm font-medium">
                  {field.label}
                  <select
                    id="dns-ovh-endpoint"
                    name="endpoint"
                    defaultValue="ovh-eu"
                    className="h-10 w-full rounded-lg border border-input bg-transparent px-3 py-2 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30"
                  >
                    {OVH_ENDPOINTS.map((value) => (
                      <option key={value} value={value}>
                        {value}
                      </option>
                    ))}
                  </select>
                </label>
              ) : (
                <CreateField
                  key={field.key}
                  id={`dns-${kindDef.id}-${field.key}`}
                  name={field.key}
                  label={field.label}
                  type={field.secret ? "password" : "text"}
                  required={field.required !== false}
                  autoComplete={field.secret ? "new-password" : "off"}
                />
              ),
            )}
            <div className="flex justify-end">
              <Button type="submit" disabled={busy}>
                {busy ? "Adding..." : "Add provider"}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}

function RegistryCreateDialog({ endpoint, addLabel }: { endpoint: string; addLabel: string }) {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await postMaud("/registries", formBody(new FormData(e.currentTarget)));
      setOpen(false);
      toast.success("Registry added");
      await queryClient.invalidateQueries({ queryKey: ["settings", endpoint] });
    } catch {
      setError("Could not add this registry. Check the fields and try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Button type="button" onClick={() => setOpen(true)}>
        + {addLabel}
      </Button>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (next || !busy) {
            setOpen(next);
            if (!next) setError(null);
          }
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Add registry</DialogTitle>
            <DialogDescription>Add a registry to store the images OpenDeploy builds.</DialogDescription>
          </DialogHeader>
          <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-4">
            {error && (
              <p role="alert" className={FORM_ERROR_CLASS}>
                {error}
              </p>
            )}
            <CreateField id="registry-name" name="name" label="Name" required maxLength={100} />
            <CreateField id="registry-url" name="url" label="Address (empty for Docker Hub)" placeholder="ghcr.io" />
            <CreateField id="registry-username" name="username" label="User name" required />
            <CreateField
              id="registry-password"
              name="password"
              label="Password or access token"
              type="password"
              required
              autoComplete="new-password"
            />
            <CreateField
              id="registry-prefix"
              name="prefix"
              label="Folder for the images (empty for the user name)"
              placeholder="my-company"
            />
            <div className="flex justify-end">
              <Button type="submit" disabled={busy}>
                {busy ? "Adding..." : "Add registry"}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </>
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
      addDialog={<GitCreateDialog endpoint="/api/settings/git-accounts" addLabel="Add Provider" />}
      beforeList={gitKindStrip}
      itemIcon={(item) => (
        <ProviderIcon
          id={kindId(item, ["providerType", "kind", "service", "provider"])}
          className="size-5"
          fallback={<GitBranch className="size-5 text-muted-foreground" />}
        />
      )}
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
      addDialog={<RegistryCreateDialog endpoint="/api/settings/registries" addLabel="Add Registry" />}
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
      addDialog={<DnsCreateDialog endpoint="/api/settings/dns-providers" addLabel="Add Provider" />}
      itemIcon={(item) => (
        <ProviderIcon
          id={kindId(item, ["providerType", "kind", "type"])}
          className="size-5"
          fallback={<Globe className="size-5 text-muted-foreground" />}
        />
      )}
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
      itemIcon={(item) => (
        <ProviderIcon
          id={kindId(item, ["notificationType", "type", "kind", "channel", "providerType"])}
          className="size-5"
          fallback={<Bell className="size-5 text-muted-foreground" />}
        />
      )}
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
      itemIcon={(item) => (
        <ProviderIcon
          id={kindId(item, ["providerType", "kind", "type"])}
          className="size-5"
          fallback={<Vault className="size-5 text-muted-foreground" />}
        />
      )}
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
      itemIcon={(item) => (
        <ProviderIcon
          id={kindId(item, ["providerType", "kind", "type"])}
          className="size-5"
          fallback={<ScrollText className="size-5 text-muted-foreground" />}
        />
      )}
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
