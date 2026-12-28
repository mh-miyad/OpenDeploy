# Icon and asset inventory — Dokploy v0.32.0 vs OpenDeploy

Reference: Dokploy `v0.32.0` (`4a224a1488a4a232308286ceb97b4122e189e2c1`),
`apps/dokploy/src/components/icons/` (Apache-2.0; outside `/proprietary`).

## Upstream inventory and port status

| Upstream file | Contents | OpenDeploy location | Status |
|---|---|---|---|
| `data-tools-icons.tsx` | PostgreSQL, MySQL, MariaDB, MongoDB, Redis, libSQL (`DB_ENGINE_ICONS`); GitHub, GitLab, Bitbucket, Azure DevOps, Gitea; Docker, Git | `web/src/components/icons/data-tools-icons.tsx` | Ported (only `~/lib/utils` → `@/lib/utils`) |
| `dns-provider-icons.tsx` | Cloudflare, Route53, Porkbun, Infomaniak, OVH (`dnsProviderIcons`) | `web/src/components/icons/dns-provider-icons.tsx` | Ported |
| `notification-icons.tsx` | Slack, Telegram, Discord, Mattermost, Teams, Lark, Gotify, ntfy, Pushover, Resend | `web/src/components/icons/notification-icons.tsx` | Ported |
| `telemetry-provider-icons.tsx` | Grafana Loki, Prometheus, New Relic, InfluxDB, Datadog, AWS CloudWatch, Splunk, Elasticsearch, Better Stack (`telemetryProviderIcons`) | `web/src/components/icons/telemetry-provider-icons.tsx` | Ported |
| `vault-provider-icons.tsx` | HashiCorp Vault, Infisical, AWS, Doppler, Azure, Scaleway, Phase (`vaultProviderIcons`) | `web/src/components/icons/vault-provider-icons.tsx` | Ported |

No upstream registry/provider icons exist beyond these five files in
v0.32.0 (no separate registry-provider icon file; Docker Hub/GHCR/ECR have no
upstream brand icons to port, so they keep the existing generic treatment).

## OpenDeploy's pre-existing assets (kept, not replaced)

| Asset | Used for | Status |
|---|---|---|
| `assets/icons/opendeploy.svg` | Product logo, served by Rust at `/opendeploy.svg` | Kept as the only product logo; Vite dev proxy added so it no longer 404s under `bun dev` |
| `assets/icons/simple-icons.tsv` + `sprite.svg` | Application/compose service brand icons rendered server-side (`src/icons.rs`, `/icons/...` routes) | Unchanged; these are app logos from a repository, a different job from provider icons |
| Lucide (`lucide-react`) | Generic UI icons (search, settings, servers, …) | Unchanged; used as fallback when no provider icon exists |

## Registry

`web/src/components/icons/ProviderIcon.tsx` is the single entry point:
`ProviderIcon({ id, className, fallback })` normalizes the backend
provider/engine id (`postgresql`→`postgres`, `mongodb`→`mongo`,
`grafana_loki`→`loki`, `better_stack`→`betterstack`, `hashicorp_vault`→
`hashicorp`, `ovhcloud`→`ovh`, …), looks it up across the engine/DNS/
telemetry/vault/notification/Git maps, and renders the inline SVG at the
caller's size. Unknown ids render the caller's `fallback`, or a generic
Lucide `Database` icon — never a broken image and never a network request,
so no icon URL can 404.

## Wiring

| Surface | Icon |
|---|---|
| Project detail service rows, Overview service rows | `DatabaseKindIcon` by service `kind` |
| Database service header (`/services/database/$kind/$id`) | `DatabaseKindIcon` by route `$kind` |
| Git provider create dialog buttons + account list rows | `ProviderIcon` by provider kind, fallback `GitBranch` |
| DNS provider create dialog buttons + list rows | `ProviderIcon` by provider kind, fallback `Globe` |
| Vault (Secrets) list rows | `ProviderIcon` by provider kind, fallback `Vault` |
| Telemetry list rows | `ProviderIcon` by provider kind, fallback `ScrollText` |
| Notification list rows, new/edit headers | `ProviderIcon` by channel kind, fallback `Bell` / initial letter |

## Verification

- `bun run typecheck` and `bun run build` pass with the ported files.
- Fallback path is exercised by construction for unknown ids (e.g. a vault
  kind the registry does not know renders the caller's fallback icon).
- Visual size/alignment comparison against the reference and a 404 check in
  the browser network panel are still pending the Docker/WSL smoke run —
  no route is marked visual PASS on icon evidence alone.
