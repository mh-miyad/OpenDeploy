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
} from "lucide-react";
import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { Toaster } from "@/components/ui/sonner";
import { Button } from "@/components/ui/button";
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbList,
  BreadcrumbPage,
} from "@/components/ui/breadcrumb";
import {
  Command,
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
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Separator } from "@/components/ui/separator";
import {
  SIDEBAR_COOKIE_NAME,
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  SidebarRail,
  SidebarTrigger,
  useSidebar,
} from "@/components/ui/sidebar";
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

function useServerClock() {
  const [time, setTime] = useState<Date | null>(null);
  useEffect(() => {
    let base: Date | null = null;
    let stamp = 0;
    apiGet("/api/server-time")
      .then((d: any) => {
        base = new Date(d.time);
        stamp = Date.now();
        setTime(base);
      })
      .catch(() => {
        base = new Date();
        stamp = Date.now();
        setTime(base);
      });
    const timer = setInterval(() => {
      if (base) setTime(new Date(base.getTime() + (Date.now() - stamp)));
    }, 1000);
    return () => clearInterval(timer);
  }, []);
  return time;
}

function TimeBadge() {
  const time = useServerClock();
  if (!time) return null;
  const formatted = new Intl.DateTimeFormat("en-US", {
    timeZone: "UTC",
    timeStyle: "medium",
    hour12: false,
  }).format(time);
  return (
    <div className="inline-flex items-center gap-1 overflow-hidden rounded-full border p-1 text-xs whitespace-nowrap">
      <div className="inline-flex items-center gap-1 px-1">
        <span className="hidden sm:inline">Server Time:</span>
        <span className="font-medium tabular-nums">{formatted}</span>
      </div>
      <span className="hidden rounded-full border bg-foreground/5 px-1.5 py-0.5 text-primary/70 sm:inline">
        UTC | UTC+00:00
      </span>
    </div>
  );
}

function MobileCloser() {
  const { pathname } = useLocation();
  const { setOpenMobile, isMobile } = useSidebar();

  useEffect(() => {
    if (isMobile) {
      setOpenMobile(false);
    }
  }, [pathname, isMobile, setOpenMobile]);

  return null;
}

function OrgSwitcher({
  orgs,
  orgId,
  onSwitch,
}: {
  orgs: Me["orgs"];
  orgId: string;
  onSwitch: (id: string) => void;
}) {
  const { isMobile } = useSidebar();
  const [open, setOpen] = useState(false);
  const activeOrg = orgs.find((o) => o.id === orgId);

  return (
    <SidebarMenu className="flex gap-2 group-data-[collapsible=icon]:flex-col">
      <SidebarMenuItem className="w-full min-w-0">
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger asChild>
            <SidebarMenuButton
              size="lg"
              className="data-[state=open]:bg-sidebar-accent data-[state=open]:text-sidebar-accent-foreground group-data-[collapsible=icon]:mx-auto"
            >
              <div className="flex min-w-0 flex-1 items-center gap-2">
                <div className="flex size-6 shrink-0 items-center justify-center rounded-sm border">
                  <img src="/opendeploy.svg" alt="" className="size-5 transition-all" />
                </div>
                <div className="flex min-w-0 flex-1 flex-col items-start group-data-[collapsible=icon]:hidden">
                  <span className="w-full truncate text-sm font-medium">
                    {activeOrg?.name ?? "Select Organization"}
                  </span>
                </div>
              </div>
              <ChevronsUpDown className="ml-auto shrink-0 group-data-[collapsible=icon]:hidden" />
            </SidebarMenuButton>
          </PopoverTrigger>
          <PopoverContent className="w-96 p-0" align="start" side={isMobile ? "bottom" : "right"} sideOffset={4}>
            <Command>
              <CommandInput placeholder="Search organizations..." className="h-9" />
              <CommandList className="max-h-[min(60vh,24rem)]">
                <CommandEmpty>No organizations found.</CommandEmpty>
                <CommandGroup heading="Organizations">
                  {orgs.map((org) => (
                    <CommandItem
                      key={org.id}
                      value={org.name}
                      onSelect={async () => {
                        setOpen(false);
                        await onSwitch(org.id);
                      }}
                      className="flex items-center justify-between gap-1"
                    >
                      <div className="flex min-w-0 flex-1 items-center gap-2">
                        <div className="flex size-6 shrink-0 items-center justify-center rounded-sm border">
                          <img src="/opendeploy.svg" alt="" className="size-5 transition-all" />
                        </div>
                        <span className="truncate">{org.name}</span>
                      </div>
                      {org.id === orgId && <Check className="ml-auto size-4 shrink-0" />}
                    </CommandItem>
                  ))}
                </CommandGroup>
              </CommandList>
            </Command>
          </PopoverContent>
        </Popover>
      </SidebarMenuItem>
      <SidebarMenuItem className="group-data-[collapsible=icon]:mt-2">
        <Button
          asChild
          variant="ghost"
          size="icon"
          className="relative shrink-0 group-data-[collapsible=icon]:mx-auto"
          aria-label="Notifications"
        >
          <Link to="/settings/notifications">
            <Bell className="size-4" />
          </Link>
        </Button>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}

export function AppShell() {
  const { data: me, error: meError } = useMe();

  useEffect(() => {
    if (meError instanceof UnauthenticatedError) window.location.href = "/login";
  }, [meError]);
  const { pathname } = useLocation();
  const navigate = useNavigate();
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
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(() => {
    const value = document.cookie
      .split("; ")
      .find((row) => row.startsWith(`${SIDEBAR_COOKIE_NAME}=`))
      ?.split("=")[1];
    return value === undefined ? true : value === "true";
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
    { title: "Settings", href: "/settings/profile", icon: <Settings />, internal: true },
    { title: "Updates", href: "/opendeploy-update", icon: <Download />, show: me.local && me.isAdmin },
  ];
  const visibleHome = homeItems.filter((i) => i.show !== false);
  const visibleSettings = settingsItems.filter((i) => i.show !== false);
  const allItems = [...visibleHome, ...visibleSettings];
  const crumb =
    pathname.startsWith("/projects/")
      ? "Project"
      : pathname.startsWith("/projects")
        ? "Projects"
        : pathname.startsWith("/overview")
          ? "Overview"
          : pathname.startsWith("/jobs")
            ? "Deployments"
            : pathname.startsWith("/servers")
              ? "Remote Servers"
              : pathname.startsWith("/templates")
                ? "Templates"
                : pathname.startsWith("/deploy")
                  ? "Deploy"
                  : pathname.startsWith("/settings")
                    ? "Settings"
                    : pathname.startsWith("/services") || pathname.startsWith("/logs") || pathname.startsWith("/monitoring")
                      ? "Service"
                      : "Home";
  const initial = me.email.charAt(0).toUpperCase();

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

  const renderItem = (item: NavItem) => {
    const active =
      item.internal &&
      (item.href === "/"
        ? pathname === "/" || pathname === "/home"
        : pathname === item.href || pathname.startsWith(`${item.href}/`));
    return (
      <SidebarMenuItem key={item.title}>
        <SidebarMenuButton asChild isActive={active} tooltip={item.title}>
          {item.internal ? (
            <Link to={item.href as any} className="flex w-full items-center gap-2">
              {item.icon}
              <span>{item.title}</span>
            </Link>
          ) : (
            <a href={item.href} className="flex w-full items-center gap-2">
              {item.icon}
              <span>{item.title}</span>
            </a>
          )}
        </SidebarMenuButton>
      </SidebarMenuItem>
    );
  };

  return (
    <SidebarProvider
      open={sidebarOpen}
      onOpenChange={setSidebarOpen}
      style={
        {
          "--sidebar-width": "19.5rem",
          "--sidebar-width-mobile": "19.5rem",
        } as CSSProperties
      }
    >
      <MobileCloser />
      <Sidebar collapsible="icon" variant="floating">
        <SidebarHeader>
          <OrgSwitcher orgs={me.orgs} orgId={me.orgId} onSwitch={switchOrg} />
        </SidebarHeader>
        <SidebarContent>
          <SidebarGroup>
            <SidebarGroupLabel>Home</SidebarGroupLabel>
            <SidebarMenu>
              <SidebarMenuItem>
                <SidebarMenuButton tooltip="Search" onClick={() => setPaletteOpen(true)}>
                  <Search />
                  <span>Search</span>
                </SidebarMenuButton>
              </SidebarMenuItem>
              {visibleHome.map(renderItem)}
            </SidebarMenu>
          </SidebarGroup>
          <SidebarGroup>
            <SidebarGroupLabel>Settings</SidebarGroupLabel>
            <SidebarMenu className="gap-1">{visibleSettings.map(renderItem)}</SidebarMenu>
          </SidebarGroup>
        </SidebarContent>
        <SidebarFooter>
          <SidebarMenu className="flex flex-col gap-2">
            {me.local && me.isAdmin && (
              <SidebarMenuItem className="group-data-[collapsible=icon]:hidden">
                <Button asChild variant="outline" className="w-full justify-center">
                  <a href="/opendeploy-update">
                    <Download className="size-4" /> Update Available
                    <span className="ml-auto size-2 rounded-full bg-emerald-500" aria-hidden />
                  </a>
                </Button>
              </SidebarMenuItem>
            )}
            <SidebarMenuItem>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <SidebarMenuButton
                    size="lg"
                    className="data-[state=open]:bg-sidebar-accent data-[state=open]:text-sidebar-accent-foreground group-data-[collapsible=icon]:mx-auto"
                  >
                    <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted text-sm font-semibold">
                      {initial}
                    </span>
                    <span className="grid min-w-0 flex-1 text-left leading-tight group-data-[collapsible=icon]:hidden">
                      <span className="truncate text-sm font-semibold">Account</span>
                      <span className="truncate text-xs text-muted-foreground">{me.email}</span>
                    </span>
                    <ChevronsUpDown className="ml-auto size-4 shrink-0 group-data-[collapsible=icon]:hidden" />
                  </SidebarMenuButton>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start" side="top" className="w-56">
                  <DropdownMenuLabel>
                    <span className="flex flex-col text-sm font-medium">
                      My Account
                      <span className="text-xs font-normal text-muted-foreground">{me.email}</span>
                    </span>
                  </DropdownMenuLabel>
                  <DropdownMenuItem
                    onSelect={(e) => {
                      e.preventDefault();
                      toggleTheme();
                    }}
                  >
                    <Sun className="size-4 dark:hidden" />
                    <Moon className="hidden size-4 dark:block" />
                    Toggle theme
                  </DropdownMenuItem>
                  <DropdownMenuItem asChild>
                    <Link to="/settings/profile">Profile</Link>
                  </DropdownMenuItem>
                  <DropdownMenuItem asChild>
                    <Link to="/projects">Projects</Link>
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onSelect={() => void logout()}>
                    <LogOut className="size-4" /> Log out
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </SidebarMenuItem>
            <div className="px-3 text-center text-xs text-muted-foreground group-data-[collapsible=icon]:hidden">
              Version v{me.version}
            </div>
          </SidebarMenu>
        </SidebarFooter>
        <SidebarRail />
      </Sidebar>
      <SidebarInset>
        <header className="flex h-16 shrink-0 items-center gap-2 transition-[width,height] ease-linear group-has-data-[collapsible=icon]/sidebar-wrapper:h-12">
          <div className="flex w-full items-center justify-between px-4">
            <div className="flex items-center gap-2">
              <SidebarTrigger className="-ml-1" />
              <Separator orientation="vertical" className="mr-2 h-4" />
              <Breadcrumb>
                <BreadcrumbList>
                  <BreadcrumbItem className="block">
                    <BreadcrumbPage>{crumb}</BreadcrumbPage>
                  </BreadcrumbItem>
                </BreadcrumbList>
              </Breadcrumb>
            </div>
            <div className="flex items-center gap-2">
              <Button variant="outline" className="hidden h-9 w-56 justify-start text-muted-foreground md:inline-flex" onClick={() => setPaletteOpen(true)}>
                <Search className="size-3.5" />
                <span className="flex-1 text-left">Search or jump to...</span>
                <kbd className="rounded border px-1 font-sans text-[11px]">Ctrl K</kbd>
              </Button>
              <TimeBadge />
            </div>
          </div>
        </header>
        <div className="flex w-full min-w-0 flex-1 flex-col p-4 pt-0">
          <Outlet />
        </div>
      </SidebarInset>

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
    </SidebarProvider>
  );
}

export function PageFrame({ children }: { children: ReactNode }) {
  return (
    <div className="w-full">
      <div className="h-full rounded-xl bg-sidebar p-2.5">
        <div className="flex h-full flex-col gap-6 rounded-xl bg-background p-6 shadow-md">{children}</div>
      </div>
    </div>
  );
}

export function useMeQuery() {
  return useMe();
}
