import "@fontsource-variable/inter";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createBrowserHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
  useLocation,
} from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { AppShell } from "@/components/layout/AppShell";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { UnauthenticatedError } from "@/lib/api";
import { DeployWizardPage } from "@/pages/DeployWizard";
import { HomePage } from "@/pages/Home";
import { JobsPage } from "@/pages/Jobs";
import { LoginPage } from "@/pages/Login";
import { OverviewPage } from "@/pages/Overview";
import { ProjectDetailPage } from "@/pages/ProjectDetail";
import { ProjectsPage } from "@/pages/Projects";
import { BackupsPage, SchedulesPage } from "@/pages/SchedulesBackups";
import { ServiceAppPage } from "@/pages/ServiceApp";
import { ServiceComposePage } from "@/pages/ServiceCompose";
import { ServiceDbPage } from "@/pages/ServiceDb";
import { ServiceLogsPage } from "@/pages/ServiceLogs";
import { ServiceMonitoringPage } from "@/pages/ServiceMonitoring";
import { ServerDetailPage, ServersPage } from "@/pages/Servers";
import { SettingsProfilePage, SettingsSessionsPage } from "@/pages/SettingsAccount";
import {
  DestinationsPage,
  DnsPage,
  GitPage,
  RegistryPage,
  SecretsPage,
  TelemetryPage,
} from "@/pages/SettingsIntegrations";
import { DeploymentsSettingsPage, WebServerPage } from "@/pages/SettingsPlatform";
import { AiPage, CertificatesPage, SshKeysPage, TagsPage } from "@/pages/SettingsSecurity";
import { SettingsUsersPage } from "@/pages/SettingsUsers";
import { TemplateDetailPage, TemplatesPage } from "@/pages/Templates";
import { TemplateImportPage } from "@/pages/TemplateImport";
import { TerminalPage } from "@/pages/Terminal";
import { JobDetailPage } from "@/pages/JobDetail";
import { SearchPage } from "@/pages/Search";
import { InvitationPage, SetupPage } from "@/pages/Setup";
import { ServerDockerPage } from "@/pages/ServerDocker";
import { ServerFilesPage } from "@/pages/ServerFiles";
import { ServerNetworksPage, ServerWebPage } from "@/pages/ServerWeb";
import {
  ServerCommandPage,
  ServerFirewallPage,
  ServerHealthPage,
  ServerNodesPage,
  ServerPackagesPage,
  ServerSecurityPage,
} from "@/pages/ServerMisc";
import { ServicePatchesPage, ServicePreviewsPage } from "@/pages/ServiceSubpages";
import { SettingsUserDetailPage } from "@/pages/SettingsUserDetail";
import { SettingsGitDetailPage } from "@/pages/SettingsGitDetail";
import { DnsRecordsPage, DnsZonesPage } from "@/pages/SettingsDnsDetail";
import {
  NotificationEditPage,
  NotificationNewPage,
  NotificationsPage,
} from "@/pages/SettingsNotifications";
import { AiModelsPage, VaultNamesPage } from "@/pages/SettingsVaultAi";
import { OrganizationsPage } from "@/pages/SettingsOrganizations";
import "./index.css";

const stored = localStorage.getItem("theme");
const dark = stored ? stored === "dark" : true;
document.documentElement.classList.toggle("dark", dark);
document.documentElement.dataset.theme = dark ? "dark" : "light";

function ShellOrBare() {
  const { pathname } = useLocation();
  if (
    pathname.startsWith("/login") ||
    pathname.startsWith("/v2/login") ||
    pathname.startsWith("/setup") ||
    pathname.startsWith("/invitation")
  )
    return (
      <>
        <Outlet />
        <Toaster />
      </>
    );
  return <AppShell />;
}

const rootRoute = createRootRoute({
  component: () => (
    <TooltipProvider>
      <ShellOrBare />
    </TooltipProvider>
  ),
});

const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  component: HomePage,
});

const homeRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/home",
  component: HomePage,
});

const loginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/login",
  component: LoginPage,
});

const overviewRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/overview",
  component: OverviewPage,
});

const projectsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/projects",
  validateSearch: (search: Record<string, unknown>): { q?: string } => ({
    q: typeof search.q === "string" && search.q ? search.q : undefined,
  }),
  component: ProjectsPage,
  errorComponent: ({ error }) => {
    if (error instanceof UnauthenticatedError) window.location.href = "/login";
    return <div className="p-6 text-sm text-muted-foreground">Could not load projects.</div>;
  },
});

const projectRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/projects/$id",
  component: ProjectDetailPage,
});

const serviceAppRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/services/application/$id",
  component: ServiceAppPage,
});

const serviceComposeRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/services/compose/$id",
  component: ServiceComposePage,
});

const serviceDbRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/services/database/$kind/$id",
  component: ServiceDbPage,
});

const serversRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/servers",
  component: ServersPage,
});

const serverRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/servers/$id",
  component: ServerDetailPage,
});

const terminalRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/servers/$id/terminal",
  component: TerminalPage,
});

const serviceLogsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/logs/service/$kind/$id",
  component: ServiceLogsPage,
});

const serviceMonitoringRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/monitoring/service/$kind/$id",
  component: ServiceMonitoringPage,
});

const deployRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/deploy",
  component: DeployWizardPage,
});

const jobsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/jobs",
  component: JobsPage,
});

const templatesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/templates",
  component: TemplatesPage,
});

const templateRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/templates/$id",
  component: TemplateDetailPage,
});

const schedulesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/schedules",
  component: SchedulesPage,
});

const backupsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/backups",
  component: BackupsPage,
});

const settingsProfileRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/settings/profile",
  component: SettingsProfilePage,
});

const settingsSessionsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/settings/sessions",
  component: SettingsSessionsPage,
});

const settingsUsersRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/settings/users",
  component: SettingsUsersPage,
});

const settingsGitRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/settings/git",
  component: GitPage,
});

const settingsRegistryRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/settings/registry",
  component: RegistryPage,
});

const settingsDnsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/settings/dns",
  component: DnsPage,
});

const settingsDestinationsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/settings/destinations",
  component: DestinationsPage,
});

const settingsNotificationsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/settings/notifications",
  component: NotificationsPage,
});

const settingsSecretsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/settings/secrets",
  component: SecretsPage,
});

const settingsLogsMetricsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/settings/logs-metrics",
  component: TelemetryPage,
});

const settingsSshKeysRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/settings/ssh-keys",
  component: SshKeysPage,
});

const settingsAiRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/settings/ai",
  component: AiPage,
});

const settingsTagsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/settings/tags",
  component: TagsPage,
});

const settingsCertificatesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/settings/certificates",
  component: CertificatesPage,
});

const settingsServerRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/settings/server",
  component: WebServerPage,
});

const settingsDeploymentsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/settings/deployments",
  component: DeploymentsSettingsPage,
});

const setupRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/setup",
  component: SetupPage,
});

const invitationRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/invitation",
  component: InvitationPage,
});

const searchRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/search",
  validateSearch: (search: Record<string, unknown>): { q?: string } => ({
    q: typeof search.q === "string" && search.q ? search.q : undefined,
  }),
  component: SearchPage,
});

const jobDetailRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/jobs/$id",
  component: JobDetailPage,
});

const templateImportRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/templates/import",
  component: TemplateImportPage,
});

const serverDockerRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/servers/$id/docker",
  component: ServerDockerPage,
});

const serverFilesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/servers/$id/files",
  component: ServerFilesPage,
});

const serverWebRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/servers/$id/web",
  component: ServerWebPage,
});

const serverNetworksRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/servers/$id/networks",
  component: ServerNetworksPage,
});

const serverPackagesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/servers/$id/packages",
  component: ServerPackagesPage,
});

const serverFirewallRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/servers/$id/firewall",
  component: ServerFirewallPage,
});

const serverSecurityRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/servers/$id/security",
  component: ServerSecurityPage,
});

const serverHealthRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/servers/$id/health",
  component: ServerHealthPage,
});

const serverNodesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/servers/$id/nodes",
  component: ServerNodesPage,
});

const serverCommandRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/servers/$id/command",
  component: ServerCommandPage,
});

const servicePreviewsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/services/application/$id/previews",
  component: ServicePreviewsPage,
});

const serviceAppPatchesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/services/application/$id/patches",
  component: ServicePatchesPage,
});

const serviceComposePatchesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/services/compose/$id/patches",
  component: ServicePatchesPage,
});

const settingsUserDetailRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/settings/users/$id",
  component: SettingsUserDetailPage,
});

const settingsGitDetailRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/settings/git/$id",
  component: SettingsGitDetailPage,
});

const settingsDnsZonesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/settings/dns/$id",
  component: DnsZonesPage,
});

const settingsDnsRecordsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/settings/dns/$id/zone",
  component: DnsRecordsPage,
});

const settingsNotificationNewRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/settings/notifications/new",
  component: NotificationNewPage,
});

const settingsNotificationEditRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/settings/notifications/$id",
  component: NotificationEditPage,
});

const settingsVaultNamesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/settings/secrets/$id/names",
  component: VaultNamesPage,
});

const settingsAiModelsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/settings/ai/$id/models",
  component: AiModelsPage,
});

const settingsOrganizationsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/settings/organizations",
  component: OrganizationsPage,
});

const routeTree = rootRoute.addChildren([
  indexRoute,
  homeRoute,
  loginRoute,
  overviewRoute,
  projectsRoute,
  projectRoute,
  serviceAppRoute,
  serviceComposeRoute,
  serviceDbRoute,
  serversRoute,
  serverRoute,
  terminalRoute,
  serviceLogsRoute,
  serviceMonitoringRoute,
  deployRoute,
  jobsRoute,
  templatesRoute,
  templateRoute,
  schedulesRoute,
  backupsRoute,
  settingsProfileRoute,
  settingsSessionsRoute,
  settingsUsersRoute,
  settingsGitRoute,
  settingsRegistryRoute,
  settingsDnsRoute,
  settingsDestinationsRoute,
  settingsNotificationsRoute,
  settingsSecretsRoute,
  settingsLogsMetricsRoute,
  settingsSshKeysRoute,
  settingsAiRoute,
  settingsTagsRoute,
  settingsCertificatesRoute,
  settingsServerRoute,
  settingsDeploymentsRoute,
  setupRoute,
  invitationRoute,
  searchRoute,
  jobDetailRoute,
  templateImportRoute,
  serverDockerRoute,
  serverFilesRoute,
  serverWebRoute,
  serverNetworksRoute,
  serverPackagesRoute,
  serverFirewallRoute,
  serverSecurityRoute,
  serverHealthRoute,
  serverNodesRoute,
  serverCommandRoute,
  servicePreviewsRoute,
  serviceAppPatchesRoute,
  serviceComposePatchesRoute,
  settingsUserDetailRoute,
  settingsGitDetailRoute,
  settingsDnsZonesRoute,
  settingsDnsRecordsRoute,
  settingsNotificationNewRoute,
  settingsNotificationEditRoute,
  settingsVaultNamesRoute,
  settingsAiModelsRoute,
  settingsOrganizationsRoute,
]);
const router = createRouter({ routeTree, history: createBrowserHistory() });

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false } },
});

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  </StrictMode>
);

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
