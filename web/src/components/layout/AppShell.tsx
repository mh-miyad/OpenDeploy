import { useQuery } from "@tanstack/react-query";
import { Link, Outlet, useLocation, useNavigate } from "@tanstack/react-router";
import {
  Activity,
  Archive,
  BarChart3,
  Bell,
  Blocks,
  Bot,
  Boxes,
  Building2,
  Check,
  ChevronsUpDown,
  Clock,
  Database,
  Download,
  Folder,
  Forward,
  GalleryVerticalEnd,
  GitBranch,
  Globe,
  HardDrive,
  House,
  KeyRound,
  Layers,
  LayoutGrid,
  LayoutTemplate,
  LogOut,
  Menu,
  Moon,
  Package,
  ScrollText,
  Search,
  Server,
  Settings,
  ShieldCheck,
  Smartphone,
  Sun,
  Tags,
  User,
  Users,
  Vault,
  X,
} from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { Toaster } from "@/components/ui/sonner";
import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { apiGet, apiPost, UnauthenticatedError, type Me } from "@/lib/api";
import { cn } from "@/lib/utils";

interface NavItem {
  title: string;
  href: string;
  icon: ReactNode;
  show?: boolean;
  internal?: boolean;
}

function useMe() {
  return useQuery({ queryKey: ["me"], queryFn: () => apiGet("/api/me") as Promise<Me> });
}

export function AppShell() {
  const { data: me, error: meError } = useMe();

  useEffect(() => {
    if (meError instanceof UnauthenticatedError) window.location.href = "/login";
  }, [meError]);
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const [menuOpen, setMenuOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [paletteQuery, setPaletteQuery] = useState("");
  const [debouncedPaletteQuery, setDebouncedPaletteQuery] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setDebouncedPaletteQuery(paletteQuery.trim()), 250);
    return () => clearTimeout(t);
  }, [paletteQuery]);
  const { data: paletteData } = useQuery({
    queryKey: ["palette-search", debouncedPaletteQuery],
    queryFn: () =>
      apiGet(`/api/search?q=${encodeURIComponent(debouncedPaletteQuery)}`) as Promise<{
        projects?: { id: string; name: string; description?: string }[];
        services?: {
          kind: string;
          id: string;
          name: string;
          project: string;
          environment: string;
          status?: string;
        }[];
      }>,
    enabled: debouncedPaletteQuery.length > 0,
  });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen((v) => !v);
      }
      if (e.key === "Escape") setPaletteOpen(false);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    setMenuOpen(false);
  }, [pathname]);

  if (!me) {
    return (
      <div className="flex min-h-svh items-center justify-center text-sm text-muted-foreground">
        Loading...
      </div>
    );
  }

  const p = me.permissions;
  const homeItems: NavItem[] = [
    { title: "Home", href: "/", icon: <House />, internal: true },
    { title: "Projects", href: "/projects", icon: <Folder />, internal: true },
    { title: "Overview", href: "/overview", icon: <LayoutGrid />, internal: true },
    { title: "Monitoring", href: "/servers", icon: <BarChart3 />, show: me.local && me.isAdmin, internal: true },
    { title: "Schedules", href: "/schedules", icon: <Clock />, internal: true },
    { title: "Backups", href: "/backups", icon: <Archive />, internal: true },
    { title: "Traefik File System", href: "/servers/local/web/files", icon: <GalleryVerticalEnd />, show: me.local && p.traefikFiles },
    { title: "Docker", href: "/servers/local/docker", icon: <Blocks />, show: me.local && p.docker },
    { title: "Requests", href: "/servers/local/web/requests", icon: <Forward />, show: me.local && me.isAdmin },
    { title: "Deploy", href: "/deploy", icon: <Download />, show: p.createServices, internal: true },
    { title: "Applications", href: "/applications", icon: <Boxes /> },
    { title: "Compose", href: "/compose", icon: <LayoutGrid /> },
    { title: "Databases", href: "/databases", icon: <Database /> },
    { title: "Templates", href: "/templates", icon: <LayoutTemplate />, internal: true },
    { title: "Domains", href: "/overview?view=domains", icon: <Globe /> },
  ];
  const settingsItems: NavItem[] = [
    { title: "Web Server", href: "/settings/server", icon: <Activity />, show: me.local && me.isAdmin, internal: true },
    { title: "Profile", href: "/settings/profile", icon: <User />, internal: true },
    { title: "Sessions", href: "/settings/sessions", icon: <Smartphone />, internal: true },
    { title: "Organizations", href: "/settings/organizations", icon: <Building2 />, internal: true },
    { title: "Remote Servers", href: "/servers", icon: <Server />, show: p.docker || p.traefikFiles, internal: true },
    { title: "Deployments", href: "/jobs", icon: <Boxes />, internal: true },
    { title: "Users", href: "/settings/users", icon: <Users />, show: me.isAdmin, internal: true },
    { title: "SSH Keys", href: "/settings/ssh-keys", icon: <KeyRound />, show: p.sshKeys, internal: true },
    { title: "AI", href: "/settings/ai", icon: <Bot />, show: me.isAdmin, internal: true },
    { title: "Tags", href: "/settings/tags", icon: <Tags />, show: me.isAdmin, internal: true },
    { title: "Git", href: "/settings/git", icon: <GitBranch />, show: p.git, internal: true },
    { title: "Registry", href: "/settings/registry", icon: <Package />, show: me.isAdmin, internal: true },
    { title: "Logs & Metrics", href: "/settings/logs-metrics", icon: <ScrollText />, show: me.isAdmin, internal: true },
    { title: "Secrets", href: "/settings/secrets", icon: <Vault />, show: me.isAdmin, internal: true },
    { title: "DNS Providers", href: "/settings/dns", icon: <Globe />, show: me.isAdmin, internal: true },
    { title: "S3 Destinations", href: "/settings/destinations", icon: <HardDrive />, show: me.isAdmin, internal: true },
    { title: "Certificates", href: "/settings/certificates", icon: <ShieldCheck />, show: me.isAdmin, internal: true },
    { title: "Notifications", href: "/settings/notifications", icon: <Bell />, show: me.isAdmin, internal: true },
    { title: "Updates", href: "/opendeploy-update", icon: <Download />, show: me.local && me.isAdmin },
  ];
  const visibleHome = homeItems.filter((i) => i.show !== false);
  const visibleSettings = settingsItems.filter((i) => i.show !== false);
  const allItems = [...visibleHome, ...visibleSettings];
  const initial = me.email.charAt(0).toUpperCase();
  const activeOrg = me.orgs.find((o) => o.id === me.orgId);
  const canSeeInfrastructure = Boolean(p.docker || p.traefikFiles);

  const section: "settings" | "servers" | "workspace" = pathname.startsWith("/settings")
    ? "settings"
    : pathname.startsWith("/servers")
      ? "servers"
      : "workspace";

  const serverMatch = pathname.match(/^\/servers\/([^/]+)/);
  const serverItems: NavItem[] = serverMatch
    ? [
        { title: "Overview", href: `/servers/${serverMatch[1]}`, icon: <Server />, internal: true },
        { title: "Docker", href: `/servers/${serverMatch[1]}/docker`, icon: <Blocks />, internal: true },
        { title: "Files", href: `/servers/${serverMatch[1]}/files`, icon: <Folder />, internal: true },
        { title: "Web", href: `/servers/${serverMatch[1]}/web`, icon: <Globe />, internal: true },
        { title: "Networks", href: `/servers/${serverMatch[1]}/networks`, icon: <Activity />, internal: true },
        { title: "Packages", href: `/servers/${serverMatch[1]}/packages`, icon: <Download />, internal: true },
        { title: "Firewall", href: `/servers/${serverMatch[1]}/firewall`, icon: <ShieldCheck />, internal: true },
        { title: "Security", href: `/servers/${serverMatch[1]}/security`, icon: <ShieldCheck />, internal: true },
        { title: "Health", href: `/servers/${serverMatch[1]}/health`, icon: <Activity />, internal: true },
        { title: "Nodes", href: `/servers/${serverMatch[1]}/nodes`, icon: <Server />, internal: true },
        { title: "Command", href: `/servers/${serverMatch[1]}/command`, icon: <Blocks />, internal: true },
      ]
    : [{ title: "Remote Servers", href: "/servers", icon: <Server />, internal: true }];

  const workspaceItems = visibleHome.filter((i) =>
    ["/", "/overview", "/schedules", "/backups", "/templates", "/deploy"].includes(i.href),
  );
  const subItems = section === "settings" ? visibleSettings : section === "servers" ? serverItems : workspaceItems;

  const switchOrg = async (id: string) => {
    const body = new URLSearchParams({ id });
    await apiPost("/organizations/switch", body);
    window.location.reload();
  };
  const logout = async () => {
    await apiPost("/logout", new URLSearchParams()).catch(() => undefined);
    window.location.href = "/login";
  };
  const toggleTheme = () => {
    const dark = !document.documentElement.classList.contains("dark");
    document.documentElement.classList.toggle("dark", dark);
    document.documentElement.dataset.theme = dark ? "dark" : "light";
    localStorage.setItem("theme", dark ? "dark" : "light");
  };

  const isActive = (item: NavItem) =>
    item.internal &&
    (item.href === "/"
      ? pathname === "/" || pathname === "/home"
      : pathname === item.href || pathname.startsWith(`${item.href}/`));

  const renderSubItem = (item: NavItem) => {
    const active = isActive(item);
    const cls = cn(
      "flex shrink-0 items-center px-3 text-sm font-medium whitespace-nowrap transition-colors",
      active
        ? "text-foreground shadow-[inset_0_-1px_0_var(--foreground)]"
        : "text-muted-foreground hover:text-foreground",
    );
    return item.internal ? (
      <Link key={item.title} to={item.href as any} className={cls}>
        {item.title}
      </Link>
    ) : (
      <a key={item.title} href={item.href} className={cls}>
        {item.title}
      </a>
    );
  };

  const renderMenuItem = (item: NavItem) => {
    const cls = "flex h-11 items-center justify-between border-b border-border text-[15px] font-medium text-muted-foreground";
    return item.internal ? (
      <Link key={item.title} to={item.href as any} className={cls} onClick={() => setMenuOpen(false)}>
        {item.title}
        <span className="text-muted-foreground/70">→</span>
      </Link>
    ) : (
      <a key={item.title} href={item.href} className={cls}>
        {item.title}
        <span className="text-muted-foreground/70">→</span>
      </a>
    );
  };

  const primaryNav: { to: string; label: string; show: boolean }[] = [
    { to: "/projects", label: "Projects", show: true },
    { to: "/servers", label: "Infrastructure", show: canSeeInfrastructure },
    { to: "/settings/profile", label: "Settings", show: true },
  ];

  return (
    <div className="flex min-h-screen flex-col bg-background text-foreground">
      <header className="group/header sticky top-0 z-30 border-b border-border bg-background/85 backdrop-blur-md">
        <div className="flex h-14 items-center gap-4 px-5">
          <Link to="/projects" aria-label="Home" className="flex-none">
            <img src="/opendeploy.svg" alt="OpenDeploy" className="size-6" />
          </Link>
          <span aria-hidden className="text-lg text-muted-foreground/30 max-md:hidden">
            /
          </span>

          <DropdownMenu>
            <DropdownMenuTrigger className="flex h-[34px] items-center gap-2 rounded-md border border-transparent px-2 text-sm font-semibold hover:border-muted-foreground/30 hover:bg-accent">
              <span className="flex size-4 flex-none items-center justify-center overflow-hidden rounded-[4px] bg-foreground text-[10px] text-background">
                {activeOrg?.name.charAt(0).toUpperCase() ?? "O"}
              </span>
              <span className="max-w-48 truncate max-md:hidden">{activeOrg?.name ?? "Select Organization"}</span>
              <ChevronsUpDown className="size-3.5 text-muted-foreground" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-80 p-0">
              <div className="border-b border-border p-2">
                <span className="app-label pl-1.5">Organizations</span>
              </div>
              <div className="max-h-80 overflow-y-auto p-1">
                {me.orgs.length === 0 && (
                  <p className="px-2 py-6 text-center text-sm text-muted-foreground">No organizations found</p>
                )}
                {me.orgs.map((org) => (
                  <DropdownMenuItem
                    key={org.id}
                    className="h-9 gap-2.5"
                    onSelect={async () => {
                      if (org.id !== me.orgId) await switchOrg(org.id);
                    }}
                  >
                    <span className="flex size-5 flex-none items-center justify-center rounded-[5px] bg-input text-[11px] font-medium text-foreground">
                      {org.name.charAt(0).toUpperCase()}
                    </span>
                    <span className="flex-1 truncate font-medium">{org.name}</span>
                    {org.id === me.orgId && <Check className="size-3.5" />}
                  </DropdownMenuItem>
                ))}
              </div>
              <div className="border-t border-border p-1">
                <DropdownMenuItem asChild className="h-8">
                  <Link to="/settings/organizations">Manage organizations</Link>
                </DropdownMenuItem>
              </div>
            </DropdownMenuContent>
          </DropdownMenu>

          <nav aria-label="Primary" className="ml-3 flex self-stretch max-md:hidden">
            {primaryNav
              .filter((item) => item.show)
              .map((item) => (
                <Link
                  key={item.to}
                  to={item.to as any}
                  className="flex items-center px-3 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground"
                  activeProps={{
                    className: "text-foreground! shadow-[inset_0_-1px_0_var(--foreground)]",
                  }}
                >
                  {item.label}
                </Link>
              ))}
          </nav>

          <span className="flex-1" />

          <button
            type="button"
            aria-label="Search"
            onClick={() => setPaletteOpen(true)}
            className="flex h-[34px] flex-none items-center gap-2.5 rounded-md border border-border bg-card px-2.5 text-left text-sm text-muted-foreground hover:border-muted-foreground/30 hover:text-foreground max-md:hidden lg:w-64"
          >
            <Search className="size-3.5" />
            <span className="flex-1 max-lg:hidden">Search or jump to…</span>
            <kbd className="rounded-md border border-input px-1.5 font-sans text-[11px] max-lg:hidden">Ctrl K</kbd>
          </button>

          <button
            type="button"
            aria-label={menuOpen ? "Close menu" : "Open menu"}
            aria-expanded={menuOpen}
            onClick={() => setMenuOpen(!menuOpen)}
            className="flex size-9 items-center justify-center rounded-md border border-input hover:border-muted-foreground/30 hover:bg-accent md:hidden"
          >
            {menuOpen ? <X className="size-4" /> : <Menu className="size-4" />}
          </button>

          <DropdownMenu>
            <DropdownMenuTrigger
              aria-label="Account menu"
              className="flex size-9 flex-none items-center justify-center rounded-full border border-input bg-muted text-sm font-semibold hover:border-muted-foreground/30"
            >
              {initial}
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-60">
              <DropdownMenuLabel className="flex flex-col gap-0.5 py-2.5">
                <span className="text-sm font-semibold">My Account</span>
                <span className="text-xs font-normal text-muted-foreground">{me.email}</span>
              </DropdownMenuLabel>
              <DropdownMenuSeparator />
              <DropdownMenuItem asChild className="h-8">
                <Link to="/settings/profile">
                  <User className="text-muted-foreground" /> Profile
                </Link>
              </DropdownMenuItem>
              <DropdownMenuItem asChild className="h-8">
                <Link to="/projects">
                  <Folder className="text-muted-foreground" /> Projects
                </Link>
              </DropdownMenuItem>
              {canSeeInfrastructure && (
                <DropdownMenuItem asChild className="h-8">
                  <Link to="/servers">
                    <Server className="text-muted-foreground" /> Infrastructure
                  </Link>
                </DropdownMenuItem>
              )}
              <DropdownMenuItem asChild className="h-8">
                <Link to="/settings/profile">
                  <Settings className="text-muted-foreground" /> Settings
                </Link>
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                className="h-8"
                onSelect={(e) => {
                  e.preventDefault();
                  toggleTheme();
                }}
              >
                <Sun className="size-4 dark:hidden" />
                <Moon className="hidden size-4 dark:block" />
                Toggle theme
              </DropdownMenuItem>
              <div className="px-2 py-1.5 text-xs text-muted-foreground">Version v{me.version}</div>
              <DropdownMenuSeparator />
              <DropdownMenuItem className="h-8" onSelect={() => void logout()}>
                <LogOut className="text-muted-foreground" /> Log out
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>

        <nav
          aria-label={section === "settings" ? "Settings" : section === "servers" ? "Infrastructure" : "Workspace"}
          className="flex h-11 items-stretch gap-1 overflow-x-auto border-t border-border px-3 max-md:hidden"
        >
          {subItems.map(renderSubItem)}
        </nav>

        {menuOpen && (
          <nav aria-label="Mobile" className="flex flex-col border-t border-border bg-background px-4 pt-2 pb-5 md:hidden">
            <span className="app-label pt-2">Workspace</span>
            {visibleHome.filter((i) => i.internal).map(renderMenuItem)}
            <span className="app-label pt-4">Settings</span>
            {visibleSettings.filter((i) => i.internal).map(renderMenuItem)}
            <span className="app-label pt-4">More</span>
            {[...visibleHome, ...visibleSettings].filter((i) => !i.internal).map(renderMenuItem)}
            <button
              type="button"
              onClick={() => {
                setMenuOpen(false);
                setPaletteOpen(true);
              }}
              className="mt-4 flex h-11 items-center gap-2 rounded-md border border-input bg-card px-3 text-left text-sm text-muted-foreground"
            >
              <Search className="size-4" />
              Search
            </button>
          </nav>
        )}
      </header>

      <main className="flex min-w-0 flex-1 flex-col">
        <Outlet />
      </main>

      <CommandDialog
        open={paletteOpen}
        onOpenChange={(open) => {
          setPaletteOpen(open);
          if (!open) setPaletteQuery("");
        }}
        title="Search"
        description="Search projects, services and pages"
      >
        <CommandInput
          value={paletteQuery}
          onValueChange={setPaletteQuery}
          placeholder="Search services, projects or pages"
          aria-label="Search workspace"
        />
        <CommandList>
          <CommandEmpty>{debouncedPaletteQuery ? "No results found." : "Type to search."}</CommandEmpty>
          <CommandGroup heading="Pages">
            {allItems
              .filter((i) => i.title.toLowerCase().includes(paletteQuery.toLowerCase()))
              .map((item) => (
                <CommandItem
                  key={item.title}
                  value={`page ${item.title}`}
                  onSelect={() => {
                    setPaletteOpen(false);
                    setPaletteQuery("");
                    if (item.internal) void navigate({ to: item.href as any });
                    else window.location.href = item.href;
                  }}
                >
                  {item.icon}
                  <span>{item.title}</span>
                </CommandItem>
              ))}
          </CommandGroup>
          {(paletteData?.projects?.length ?? 0) > 0 && (
            <CommandGroup heading="Projects">
              {paletteData!.projects!.map((project) => (
                <CommandItem
                  key={project.id}
                  value={`project ${project.name} ${project.description ?? ""}`}
                  onSelect={() => {
                    setPaletteOpen(false);
                    setPaletteQuery("");
                    void navigate({ to: `/projects/${project.id}` as any });
                  }}
                >
                  <Folder className="size-4 shrink-0 text-muted-foreground" />
                  <span className="truncate">{project.name}</span>
                  {project.description && (
                    <span className="truncate text-muted-foreground">{project.description}</span>
                  )}
                </CommandItem>
              ))}
            </CommandGroup>
          )}
          {(paletteData?.services?.length ?? 0) > 0 && (
            <CommandGroup heading="Services">
              {paletteData!.services!.map((service) => (
                <CommandItem
                  key={`${service.kind}-${service.id}`}
                  value={`service ${service.name} ${service.project} ${service.environment} ${service.kind}`}
                  onSelect={() => {
                    setPaletteOpen(false);
                    setPaletteQuery("");
                    const href =
                      service.kind === "application"
                        ? `/services/application/${service.id}`
                        : service.kind === "compose"
                          ? `/services/compose/${service.id}`
                          : `/services/database/${service.kind}/${service.id}`;
                    void navigate({ to: href as any });
                  }}
                >
                  {service.kind === "application" ? (
                    <Globe className="size-4 shrink-0 text-muted-foreground" />
                  ) : service.kind === "compose" ? (
                    <Layers className="size-4 shrink-0 text-muted-foreground" />
                  ) : (
                    <Database className="size-4 shrink-0 text-muted-foreground" />
                  )}
                  <span className="truncate">{service.name}</span>
                  <span className="truncate text-muted-foreground">
                    {service.project} / {service.environment}
                  </span>
                  <span
                    aria-label={service.status || undefined}
                    className={cn(
                      "ml-auto size-2 shrink-0 rounded-full",
                      service.status === "done"
                        ? "bg-emerald-500"
                        : service.status === "running"
                          ? "animate-pulse bg-amber-500"
                          : service.status === "error" || service.status === "failed"
                            ? "bg-red-500"
                            : service.status === "cancelled"
                              ? "bg-yellow-500"
                              : "bg-muted-foreground/40",
                    )}
                  />
                </CommandItem>
              ))}
            </CommandGroup>
          )}
        </CommandList>
      </CommandDialog>
      <Toaster />
    </div>
  );
}

export function PageFrame({ children }: { children: ReactNode }) {
  return (
    <div className="mx-auto w-full max-w-[1400px] px-4 sm:px-8">
      <div className="flex flex-col gap-6 pt-8 pb-16">{children}</div>
    </div>
  );
}

export function useMeQuery() {
  return useMe();
}
