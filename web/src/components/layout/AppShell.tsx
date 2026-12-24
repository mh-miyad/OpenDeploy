import { useQuery } from "@tanstack/react-query";
import { Link, Outlet, useLocation } from "@tanstack/react-router";
import {
  Activity,
  Archive,
  BarChart3,
  Bell,
  Blocks,
  Bot,
  Boxes,
  ChevronDown,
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
  LayoutGrid,
  LayoutTemplate,
  LogOut,
  Moon,
  Package,
  PanelLeft,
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
import { useEffect, useState, type ReactNode } from "react";
import { Logo } from "@/components/Logo";
import { Toaster } from "@/components/ui/sonner";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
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

export function AppShell() {
  const { data: me, error: meError } = useMe();

  useEffect(() => {
    if (meError instanceof UnauthenticatedError) window.location.href = "/login";
  }, [meError]);
  const { pathname } = useLocation();
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [paletteQuery, setPaletteQuery] = useState("");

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
    { title: "Home", href: "/v2/", icon: <House />, internal: true },
    { title: "Projects", href: "/v2/projects", icon: <Folder />, internal: true },
    { title: "Overview", href: "/v2/overview", icon: <LayoutGrid />, internal: true },
    { title: "Monitoring", href: "/v2/servers", icon: <BarChart3 />, show: me.local && me.isAdmin, internal: true },
    { title: "Schedules", href: "/v2/schedules", icon: <Clock />, internal: true },
    { title: "Backups", href: "/v2/backups", icon: <Archive />, internal: true },
    { title: "Traefik File System", href: "/servers/local/web/files", icon: <GalleryVerticalEnd />, show: me.local && p.traefikFiles },
    { title: "Docker", href: "/servers/local/docker", icon: <Blocks />, show: me.local && p.docker },
    { title: "Requests", href: "/servers/local/web/requests", icon: <Forward />, show: me.local && me.isAdmin },
    { title: "Deploy", href: "/v2/deploy", icon: <Download />, show: p.createServices, internal: true },
    { title: "Applications", href: "/applications", icon: <Boxes /> },
    { title: "Compose", href: "/compose", icon: <LayoutGrid /> },
    { title: "Databases", href: "/databases", icon: <Database /> },
    { title: "Templates", href: "/v2/templates", icon: <LayoutTemplate />, internal: true },
    { title: "Domains", href: "/overview?view=domains", icon: <Globe /> },
  ];
  const settingsItems: NavItem[] = [
    { title: "Web Server", href: "/v2/settings/server", icon: <Activity />, show: me.local && me.isAdmin, internal: true },
    { title: "Profile", href: "/v2/settings/profile", icon: <User />, internal: true },
    { title: "Sessions", href: "/v2/settings/sessions", icon: <Smartphone />, internal: true },
    { title: "Remote Servers", href: "/v2/servers", icon: <Server />, show: p.docker || p.traefikFiles, internal: true },
    { title: "Deployments", href: "/v2/jobs", icon: <Boxes />, internal: true },
    { title: "Users", href: "/v2/settings/users", icon: <Users />, show: me.isAdmin, internal: true },
    { title: "SSH Keys", href: "/v2/settings/ssh-keys", icon: <KeyRound />, show: p.sshKeys, internal: true },
    { title: "AI", href: "/v2/settings/ai", icon: <Bot />, show: me.isAdmin, internal: true },
    { title: "Tags", href: "/v2/settings/tags", icon: <Tags />, show: me.isAdmin, internal: true },
    { title: "Git", href: "/v2/settings/git", icon: <GitBranch />, show: p.git, internal: true },
    { title: "Registry", href: "/v2/settings/registry", icon: <Package />, show: me.isAdmin, internal: true },
    { title: "Logs & Metrics", href: "/v2/settings/logs-metrics", icon: <ScrollText />, show: me.isAdmin, internal: true },
    { title: "Secrets", href: "/v2/settings/secrets", icon: <Vault />, show: me.isAdmin, internal: true },
    { title: "DNS Providers", href: "/v2/settings/dns", icon: <Globe />, show: me.isAdmin, internal: true },
    { title: "S3 Destinations", href: "/v2/settings/destinations", icon: <HardDrive />, show: me.isAdmin, internal: true },
    { title: "Certificates", href: "/v2/settings/certificates", icon: <ShieldCheck />, show: me.isAdmin, internal: true },
    { title: "Notifications", href: "/v2/settings/notifications", icon: <Bell />, show: me.isAdmin, internal: true },
    { title: "Settings", href: "/v2/settings/profile", icon: <Settings />, internal: true },
    { title: "Updates", href: "/opendeploy-update", icon: <Download />, show: me.local && me.isAdmin },
  ];
  const visibleHome = homeItems.filter((i) => i.show !== false);
  const visibleSettings = settingsItems.filter((i) => i.show !== false);
  const allItems = [...visibleHome, ...visibleSettings];
  const routePath = pathname.startsWith("/v2/") ? pathname.slice(3) : pathname === "/v2" ? "/" : pathname;
  const crumb =
    pathname.startsWith("/v2/projects/") || routePath.startsWith("/projects/")
      ? "Project"
      : pathname.startsWith("/v2/projects") || routePath.startsWith("/projects")
        ? "Projects"
        : routePath.startsWith("/overview")
          ? "Overview"
          : routePath.startsWith("/jobs")
            ? "Deployments"
            : routePath.startsWith("/servers")
              ? "Remote Servers"
              : routePath.startsWith("/templates")
                ? "Templates"
                : routePath.startsWith("/deploy")
                  ? "Deploy"
                  : routePath.startsWith("/settings")
                    ? "Settings"
                    : routePath.startsWith("/services") || routePath.startsWith("/logs") || routePath.startsWith("/monitoring")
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

  const toPath = (href: string) =>
    href === "/v2" || href === "/v2/" ? "/" : href.startsWith("/v2/") ? href.slice(3) : href;

  const renderItem = (item: NavItem) => {
    const to = toPath(item.href);
    const active =
      item.internal &&
      (to === "/" ? routePath === "/" || routePath === "/home" : routePath === to || routePath.startsWith(`${to}/`));
    const cls = cn(
      "flex h-8 w-full items-center gap-2 overflow-hidden rounded-md p-2 text-left text-sm font-medium text-sidebar-foreground/70 transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground [&_svg]:size-4 [&_svg]:shrink-0",
      active && "bg-sidebar-accent text-sidebar-accent-foreground",
      collapsed && "justify-center p-2"
    );
    const inner = (
      <>
        {item.icon}
        {!collapsed && <span className="truncate">{item.title}</span>}
      </>
    );
    return item.internal ? (
      <Link key={item.title} to={to as any} className={cls} onClick={() => setMobileOpen(false)}>
        {inner}
      </Link>
    ) : (
      <a key={item.title} href={item.href} className={cls} onClick={() => setMobileOpen(false)}>
        {inner}
      </a>
    );
  };

  return (
    <div className="group/sidebar-wrapper flex min-h-svh w-full">
      {/* Sidebar */}
      <aside
        className={cn(
          "fixed inset-y-0 left-0 z-40 p-2 md:static md:flex",
          mobileOpen ? "flex" : "hidden",
          collapsed ? "w-[5rem]" : "w-[21rem]"
        )}
      >
        <div className="flex h-full w-full flex-col rounded-xl bg-sidebar shadow-sm ring-1 ring-sidebar-border">
          <div className="flex items-center gap-2 p-2 pb-0">
            <div className="flex size-6 shrink-0 items-center justify-center rounded-sm border text-xs font-bold">
              <Logo className="size-5" />
            </div>
            {!collapsed && (
              <>
                <select
                  aria-label="Active organization"
                  className="min-w-0 flex-1 truncate bg-transparent text-sm font-medium outline-none"
                  value={me.orgId}
                  onChange={(e) => void switchOrg(e.target.value)}
                >
                  {me.orgs.map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.name}
                    </option>
                  ))}
                </select>
                <Button asChild variant="ghost" size="icon-sm" aria-label="Notifications">
                  <Link to="/settings/notifications">
                    <Bell className="size-4" />
                  </Link>
                </Button>
              </>
            )}
          </div>
          <nav className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-2" aria-label="Main">
            <div>
              {!collapsed && <p className="px-2 py-1.5 text-xs font-medium text-sidebar-foreground/70">Home</p>}
              <div className="flex flex-col gap-1">{visibleHome.map(renderItem)}</div>
            </div>
            <div>
              {!collapsed && <p className="px-2 py-1.5 text-xs font-medium text-sidebar-foreground/70">Settings</p>}
              <div className="flex flex-col gap-1">{visibleSettings.map(renderItem)}</div>
            </div>
          </nav>
          <div className="flex flex-col gap-2 p-2 pt-0">
            {me.local && me.isAdmin && !collapsed && (
              <Button asChild variant="outline" className="w-full justify-center">
                <a href="/opendeploy-update">
                  <Download className="size-4" /> Update Available
                  <span className="ml-auto size-2 rounded-full bg-emerald-500" aria-hidden />
                </a>
              </Button>
            )}
            <div className="relative">
              <button
                type="button"
                className="flex h-12 w-full items-center gap-2 overflow-hidden rounded-md p-2 text-left hover:bg-sidebar-accent"
                onClick={() => setMenuOpen((v) => !v)}
                aria-expanded={menuOpen}
              >
                <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted text-sm font-semibold">
                  {initial}
                </span>
                {!collapsed && (
                  <>
                    <span className="grid min-w-0 flex-1 text-left leading-tight">
                      <span className="truncate text-sm font-semibold">Account</span>
                      <span className="truncate text-xs text-muted-foreground">{me.email}</span>
                    </span>
                    <ChevronsUpDown className="ml-auto size-4 shrink-0" />
                  </>
                )}
              </button>
              {menuOpen && (
                <div className="absolute right-0 bottom-full z-50 mb-2 w-56 rounded-lg border bg-popover p-1 text-popover-foreground shadow-md">
                  <div className="flex items-center justify-between px-2 py-1.5">
                    <span className="flex flex-col text-sm font-medium">
                      My Account
                      <span className="text-xs font-normal text-muted-foreground">{me.email}</span>
                    </span>
                    <Button variant="ghost" size="icon-sm" onClick={toggleTheme} aria-label="Toggle theme">
                      <Sun className="size-4 dark:hidden" />
                      <Moon className="hidden size-4 dark:block" />
                    </Button>
                  </div>
                  <Separator className="my-1" />
                  <Link className="flex rounded-md px-2 py-1.5 text-sm hover:bg-accent" to="/settings/profile" onClick={() => setMenuOpen(false)}>
                    Profile
                  </Link>
                  <Link className="flex rounded-md px-2 py-1.5 text-sm hover:bg-accent" to="/projects" onClick={() => setMenuOpen(false)}>
                    Projects
                  </Link>
                  <Separator className="my-1" />
                  <button type="button" className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-accent" onClick={() => void logout()}>
                    <LogOut className="size-4" /> Log out
                  </button>
                </div>
              )}
            </div>
            {!collapsed && <p className="px-3 text-center text-xs text-muted-foreground">Version v{me.version}</p>}
          </div>
        </div>
      </aside>

      {/* Inset */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-16 shrink-0 items-center gap-2">
          <div className="flex w-full items-center justify-between px-4">
            <div className="flex items-center gap-2">
              <Button
                variant="ghost"
                size="icon-sm"
                className="-ml-1"
                aria-label="Toggle sidebar"
                onClick={() => (window.innerWidth < 768 ? setMobileOpen((v) => !v) : setCollapsed((v) => !v))}
              >
                <PanelLeft className="size-4" />
              </Button>
              <Separator orientation="vertical" className="mr-2 h-4" />
              <span className="text-sm text-muted-foreground">{crumb}</span>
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
      </div>

      {paletteOpen && (
        <div
          className="fixed inset-0 z-50 flex items-start justify-center bg-black/50 pt-[10vh]"
          role="dialog"
          aria-label="Search"
          onClick={() => setPaletteOpen(false)}
        >
          <div className="w-[min(38rem,calc(100vw-2rem))] rounded-xl border bg-popover p-2 shadow-lg" onClick={(e) => e.stopPropagation()}>
            <input
              autoFocus
              value={paletteQuery}
              onChange={(e) => setPaletteQuery(e.target.value)}
              placeholder="Search services, projects or pages"
              aria-label="Search workspace"
              className="h-11 w-full bg-transparent px-3 text-base outline-none"
            />
            <div className="max-h-[50vh] overflow-y-auto">
              {allItems
                .filter((i) => i.title.toLowerCase().includes(paletteQuery.toLowerCase()))
                .map((item) =>
                  item.internal ? (
                    <Link
                      key={item.title}
                      to={toPath(item.href) as any}
                      className="flex items-center gap-2 rounded-md px-3 py-2 text-sm hover:bg-accent"
                      onClick={() => setPaletteOpen(false)}
                    >
                      {item.icon} {item.title}
                    </Link>
                  ) : (
                    <a key={item.title} href={item.href} className="flex items-center gap-2 rounded-md px-3 py-2 text-sm hover:bg-accent">
                      {item.icon} {item.title}
                    </a>
                  )
                )}
            </div>
          </div>
        </div>
      )}
      <Toaster />
    </div>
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

export function ChevronDownIcon() {
  return <ChevronDown className="size-4 opacity-50" />;
}
