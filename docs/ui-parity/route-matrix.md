# Route matrix — OpenDeploy vs Dokploy v0.32.0

Generated from `web/src/main.tsx` (63 `createRoute` paths) on branch
`fix/dokploy-v2-ui-parity`. Reference: Dokploy `v0.32.0` =
`4a224a1488a4a232308286ceb97b4122e189e2c1`, checked out read-only outside the
product tree. Status values: `not checked` unless a row says otherwise.
Visual evidence does not exist yet for any row (no screenshots captured in
this slice), so no row is a visual PASS.

| # | OpenDeploy route | Component | Dokploy v0.32.0 equivalent | Status | Severity |
|---|---|---|---|---|---|
| 1 | `/` | HomePage | `_app/projects` (workspace home) | shell changed, visual not checked | P1 |
| 2 | `/home` | HomePage | `_app/projects` | shell changed, visual not checked | P1 |
| 3 | `/login` | LoginPage | `routes/index.tsx` sign-in | not checked | P0 |
| 4 | `/overview` | OverviewPage | services overview (`_app/services`) | not checked | P1 |
| 5 | `/projects` | ProjectsPage | `_app/projects` + `projects-home` | stats Deploying/Failed/Servers + service chips from extended `/api/projects`; card actions (update/copy/environment/delete) wired to Rust handlers; build/typecheck pass, visual + HTTP E2E pending | P0 |
| 6 | `/projects/$id` | ProjectDetailPage | `_app/project/$projectId` | HeaderSlot (project + environment switcher) and database-kind icons ported; canvas/tabs/Add Service layout not yet ported, visual not checked | P0 |
| 7 | `/services/application/$id` | ServiceAppPage | application panel | not checked | P0 |
| 8 | `/services/application/$id/previews` | ServicePreviewsPage | application previews | not checked | P1 |
| 9 | `/services/application/$id/patches` | ServicePatchesPage | application patches | not checked | P1 |
| 10 | `/services/compose/$id` | ServiceComposePage | compose panel | not checked | P0 |
| 11 | `/services/compose/$id/patches` | ServicePatchesPage | compose patches | not checked | P1 |
| 12 | `/services/database/$kind/$id` | ServiceDbPage | database panels (postgres/mysql/mariadb/mongo/redis/libsql) | header icon now the real provider icon by `$kind`; page layout not checked | P0 |
| 13 | `/logs/service/$kind/$id` | ServiceLogsPage | deployment/service logs | not checked | P0 |
| 14 | `/monitoring/service/$kind/$id` | ServiceMonitoringPage | service monitoring | not checked | P1 |
| 15 | `/deploy` | DeployWizardPage | application create flow | not checked | P0 |
| 16 | `/jobs` | JobsPage | `_app/services` deployments view | not checked | P0 |
| 17 | `/jobs/$id` | JobDetailPage | deployment detail/logs | not checked | P0 |
| 18 | `/templates` | TemplatesPage | templates | not checked | P1 |
| 19 | `/templates/$id` | TemplateDetailPage | template detail | not checked | P1 |
| 20 | `/templates/import` | TemplateImportPage | template import | not checked | P1 |
| 21 | `/schedules` | SchedulesPage | schedules | not checked | P1 |
| 22 | `/backups` | BackupsPage | backups | not checked | P1 |
| 23 | `/servers` | ServersPage | `_app/infrastructure` | not checked | P1 |
| 24 | `/servers/$id` | ServerDetailPage | `infrastructure/$serverId` | not checked | P1 |
| 25 | `/servers/$id/docker` | ServerDockerPage | `infrastructure/$serverId/docker` | not checked | P1 |
| 26 | `/servers/$id/files` | ServerFilesPage | file-system | not checked | P1 |
| 27 | `/servers/$id/web` | ServerWebPage | traefik | not checked | P1 |
| 28 | `/servers/$id/networks` | ServerNetworksPage | networks | not checked | P1 |
| 29 | `/servers/$id/packages` | ServerPackagesPage | packages | not checked | P1 |
| 30 | `/servers/$id/firewall` | ServerFirewallPage | security/firewall | not checked | P1 |
| 31 | `/servers/$id/security` | ServerSecurityPage | security | not checked | P1 |
| 32 | `/servers/$id/health` | ServerHealthPage | monitoring/health | not checked | P1 |
| 33 | `/servers/$id/nodes` | ServerNodesPage | swarm nodes | not checked | P1 |
| 34 | `/servers/$id/command` | ServerCommandPage | command | not checked | P1 |
| 35 | `/servers/$id/terminal` | TerminalPage | terminal | not checked | P1 |
| 36 | `/settings/profile` | SettingsProfilePage | `settings/$section` profile | not checked | P1 |
| 37 | `/settings/sessions` | SettingsSessionsPage | settings sessions | not checked | P1 |
| 38 | `/settings/organizations` | OrganizationsPage | organization settings | not checked | P1 |
| 39 | `/settings/users` | SettingsUsersPage | `settings/users.$tab` | not checked | P1 |
| 40 | `/settings/users/$id` | SettingsUserDetailPage | user detail | not checked | P1 |
| 41 | `/settings/git` | GitPage | git providers | not checked | P1 |
| 42 | `/settings/git/$id` | SettingsGitDetailPage | git detail | not checked | P1 |
| 43 | `/settings/registry` | RegistryPage | registry settings | not checked | P1 |
| 44 | `/settings/dns` | DnsPage | `settings/dns` | not checked | P1 |
| 45 | `/settings/dns/$id` | DnsZonesPage | dns zones | not checked | P1 |
| 46 | `/settings/dns/$id/zone` | DnsRecordsPage | dns records | not checked | P1 |
| 47 | `/settings/destinations` | DestinationsPage | S3 destinations | not checked | P1 |
| 48 | `/settings/notifications` | NotificationsPage | notifications | not checked | P1 |
| 49 | `/settings/notifications/new` | NotificationNewPage | notification create | not checked | P1 |
| 50 | `/settings/notifications/$id` | NotificationEditPage | notification edit | not checked | P1 |
| 51 | `/settings/secrets` | SecretsPage | secrets/vault | not checked | P1 |
| 52 | `/settings/secrets/$id/names` | VaultNamesPage | vault names | not checked | P1 |
| 53 | `/settings/logs-metrics` | TelemetryPage | telemetry | not checked | P1 |
| 54 | `/settings/ssh-keys` | SshKeysPage | ssh keys | not checked | P1 |
| 55 | `/settings/ai` | AiPage | AI settings | not checked | P1 |
| 56 | `/settings/ai/$id/models` | AiModelsPage | AI models | not checked | P1 |
| 57 | `/settings/tags` | TagsPage | tags | not checked | P1 |
| 58 | `/settings/certificates` | CertificatesPage | certificates | not checked | P1 |
| 59 | `/settings/server` | WebServerPage | server/web settings | not checked | P1 |
| 60 | `/settings/deployments` | DeploymentsSettingsPage | deployment settings | not checked | P1 |
| 61 | `/setup` | SetupPage | onboarding/first-run | not checked | P0 |
| 62 | `/invitation` | InvitationPage | invitation | not checked | P0 |
| 63 | `/search` | SearchPage | search-command | implemented this slice (typed `q`); visual not checked | P0 |

## Legacy (non-SPA) links retained from the old sidebar

These are rendered as plain anchors (full-page loads to the Rust legacy UI),
exactly as before the shell rewrite. They remain reachable from the mobile
menu and the command palette.

| Href | Label | Status |
|---|---|---|
| `/applications` | Applications | not checked |
| `/compose` | Compose | not checked |
| `/databases` | Databases | not checked |
| `/overview?view=domains` | Domains | not checked |
| `/servers/local/web/files` | Traefik File System | not checked |
| `/servers/local/docker` | Docker | not checked |
| `/servers/local/web/requests` | Requests | not checked |
| `/opendeploy-update` | Updates | not checked |
