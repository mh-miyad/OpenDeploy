import { useQuery, useQueryClient } from "@tanstack/react-query";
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
  Pencil,
  Plus,
  ScrollText,
  Search,
  Server,
  Settings,
  ShieldCheck,
  Smartphone,
  Star,
  Sun,
  Tags,
  Trash2,
  User,
  Users,
  Vault,
  X,
} from "lucide-react";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { toast } from "sonner";
import { HEADER_SLOT_ID } from "@/components/layout/HeaderSlot";
import { Toaster } from "@/components/ui/sonner";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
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
import { apiGet, apiPost, postForm, postMultipart, UnauthenticatedError, type Me } from "@/lib/api";
import { cn } from "@/lib/utils";

interface NavItem {
  title: string;
  href: string;
  icon: ReactNode;
  show?: boolean;
  internal?: boolean;
}

interface OrgListItem {
  id: string;
  name: string;
  role: string;
  isDefault: boolean;
  isActive?: boolean;
  hasLogo: boolean;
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
  const queryClient = useQueryClient();
  const { data: orgsData, refetch: refetchOrgs } = useQuery({
    queryKey: ["settings-organizations"],
    queryFn: () => apiGet("/api/settings/organizations") as Promise<{ items: OrgListItem[] }>,
    enabled: !!me,
  });
  const [orgMenuOpen, setOrgMenuOpen] = useState(false);
  const [orgSearch, setOrgSearch] = useState("");
  const [orgDialog, setOrgDialog] = useState<
    { mode: "create" } | { mode: "edit"; org: OrgListItem } | { mode: "delete"; org: OrgListItem } | null
  >(null);
  const [orgName, setOrgName] = useState("");
  const [orgBusy, setOrgBusy] = useState(false);
  const [orgError, setOrgError] = useState<string | null>(null);
  const [orgLogoFile, setOrgLogoFile] = useState<File | null>(null);
  const [orgLogoRemove, setOrgLogoRemove] = useState(false);
  const [orgLogoBust, setOrgLogoBust] = useState(0);
  const [deleteConfirm, setDeleteConfirm] = useState("");
  const openOrgDialog = (dialog: NonNullable<typeof orgDialog>) => {
    setOrgMenuOpen(false);
    setOrgSearch("");
    setOrgError(null);
    setOrgLogoFile(null);
    setOrgLogoRemove(false);
    setDeleteConfirm("");
    setOrgName(dialog.mode === "create" ? "" : dialog.org.name);
    setOrgDialog(dialog);
  };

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

  // No workspace sub-nav: the reference workspace pages use the header row
  // itself (HeaderSlot) or their own in-page toolbars. Settings and server
  // sections keep a contextual row until their in-page layouts are ported.
  const subItems = section === "settings" ? visibleSettings : section === "servers" ? serverItems : [];

  const orgList: OrgListItem[] =
    orgsData?.items && orgsData.items.length > 0
      ? orgsData.items
      : me.orgs.map((o) => ({ id: o.id, name: o.name, role: "", isDefault: false, isActive: o.id === me.orgId, hasLogo: false }));
  const activeRichOrg = orgList.find((o) => o.id === me.orgId);
  const filteredOrgs = orgList.filter((o) => o.name.toLowerCase().includes(orgSearch.trim().toLowerCase()));

  const switchOrg = async (id: string) => {
    const body = new URLSearchParams({ id });
    await apiPost("/organizations/switch", body);
    window.location.reload();
  };
  const setDefaultOrg = async (org: OrgListItem) => {
    try {
      await postForm("/organizations/default", new URLSearchParams({ id: org.id }));
      await refetchOrgs();
      toast.success(`${org.name} is now your default organization`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not set the default organization");
    }
  };
  const submitCreateOrg = async (e: FormEvent) => {
    e.preventDefault();
    const name = orgName.trim();
    if (!name || orgBusy) return;
    setOrgBusy(true);
    setOrgError(null);
    try {
      await postForm("/organizations", new URLSearchParams({ name }));
      const list = await refetchOrgs();
      if (!list.data?.items?.some((o) => o.name === name)) throw new Error("Organization was not created");
      toast.success("Organization created");
      // The create handler also switches the session to the new organization.
      window.location.reload();
    } catch (err) {
      setOrgError(err instanceof Error ? err.message : "Could not create this organization.");
      setOrgBusy(false);
    }
  };
  const submitEditOrg = async (e: FormEvent) => {
    e.preventDefault();
    if (orgDialog?.mode !== "edit" || orgBusy) return;
    const org = orgDialog.org;
    const name = orgName.trim();
    if (!name) return;
    setOrgBusy(true);
    setOrgError(null);
    try {
      await postForm(`/organizations/${encodeURIComponent(org.id)}/rename`, new URLSearchParams({ name }));
      if (orgLogoFile) {
        const form = new FormData();
        form.append("file", orgLogoFile);
        await postMultipart(`/organizations/${encodeURIComponent(org.id)}/icon/upload`, form);
      } else if (orgLogoRemove && org.hasLogo) {
        await postForm(`/organizations/${encodeURIComponent(org.id)}/icon/remove`, new URLSearchParams());
      }
      const list = await refetchOrgs();
      if (!list.data?.items?.some((o) => o.id === org.id && o.name === name)) {
        throw new Error("Organization changes were not saved");
      }
      await queryClient.invalidateQueries({ queryKey: ["me"] });
      setOrgLogoBust(Date.now());
      setOrgDialog(null);
      toast.success("Organization updated");
    } catch (err) {
      setOrgError(err instanceof Error ? err.message : "Could not update this organization.");
    } finally {
      setOrgBusy(false);
    }
  };
  const submitDeleteOrg = async () => {
    if (orgDialog?.mode !== "delete" || orgBusy) return;
    const org = orgDialog.org;
    if (deleteConfirm !== org.name) return;
    setOrgBusy(true);
    setOrgError(null);
    try {
      await postForm(`/organizations/${encodeURIComponent(org.id)}/delete`, new URLSearchParams());
      const list = await refetchOrgs();
      const remaining = (list.data?.items ?? []).filter((o) => o.id !== org.id);
      if ((list.data?.items ?? []).some((o) => o.id === org.id)) throw new Error("Organization was not deleted");
      const wasActive = org.id === me.orgId;
      if (wasActive && remaining.length > 0) {
        const next = remaining.find((o) => o.isDefault) ?? remaining[0];
        await postForm("/organizations/switch", new URLSearchParams({ id: next.id }));
        window.location.reload();
        return;
      }
      setOrgDialog(null);
      toast.success("Organization deleted");
    } catch (err) {
      setOrgError(err instanceof Error ? err.message : "Could not delete this organization.");
      setOrgBusy(false);
    }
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

          <DropdownMenu
            open={orgMenuOpen}
            onOpenChange={(open) => {
              setOrgMenuOpen(open);
              if (!open) setOrgSearch("");
            }}
          >
            <DropdownMenuTrigger className="flex h-[34px] items-center gap-2 rounded-md border border-transparent px-2 text-sm font-semibold hover:border-muted-foreground/30 hover:bg-accent">
              <span className="flex size-4 flex-none items-center justify-center overflow-hidden rounded-[4px] bg-foreground text-[10px] text-background">
                {activeRichOrg?.hasLogo && activeRichOrg.id ? (
                  <img
                    src={`/organizations/${encodeURIComponent(activeRichOrg.id)}/icon/image${orgLogoBust ? `?v=${orgLogoBust}` : ""}`}
                    alt=""
                    className="size-full object-cover"
                  />
                ) : (
                  (activeRichOrg?.name ?? activeOrg?.name)?.charAt(0).toUpperCase() ?? "O"
                )}
              </span>
              <span className="max-w-48 truncate max-md:hidden">
                {activeRichOrg?.name ?? activeOrg?.name ?? "Select Organization"}
              </span>
              <ChevronsUpDown className="size-3.5 text-muted-foreground" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-80 p-0">
              <div className="flex flex-col gap-2 border-b border-border p-2">
                <div className="flex items-center justify-between pl-1.5">
                  <span className="app-label">Organizations</span>
                  <Button variant="ghost" size="xs" onClick={() => openOrgDialog({ mode: "create" })}>
                    <Plus />
                    Create new
                  </Button>
                </div>
                <div className="relative">
                  <Search className="pointer-events-none absolute top-1/2 left-2.5 z-10 size-3.5 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    value={orgSearch}
                    onChange={(e) => setOrgSearch(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key !== "Escape") e.stopPropagation();
                    }}
                    placeholder="Search organizations..."
                    className="h-8 pl-8"
                    aria-label="Search organizations"
                  />
                </div>
              </div>
              <div className="max-h-80 overflow-y-auto p-1">
                {filteredOrgs.length === 0 && (
                  <p className="px-2 py-6 text-center text-sm text-muted-foreground">No organizations found</p>
                )}
                {filteredOrgs.map((org) => {
                  const canManage = org.role === "owner";
                  return (
                    <DropdownMenuItem
                      key={org.id}
                      className="group/org h-9 gap-2.5"
                      onSelect={async () => {
                        if (org.id !== me.orgId) await switchOrg(org.id);
                      }}
                    >
                      <span className="flex size-5 flex-none items-center justify-center overflow-hidden rounded-[5px] bg-input text-[11px] font-medium text-foreground">
                        {org.hasLogo ? (
                          <img
                            src={`/organizations/${encodeURIComponent(org.id)}/icon/image${orgLogoBust ? `?v=${orgLogoBust}` : ""}`}
                            alt=""
                            className="size-full object-cover"
                          />
                        ) : (
                          org.name.charAt(0).toUpperCase()
                        )}
                      </span>
                      <span className="flex-1 truncate font-medium">{org.name}</span>
                      {org.id === me.orgId && <Check className="size-3.5" />}
                      <button
                        type="button"
                        aria-label={org.isDefault ? "Default organization" : "Set as default"}
                        title={org.isDefault ? "Default organization" : "Set as default"}
                        aria-pressed={org.isDefault}
                        onClick={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          if (!org.isDefault) void setDefaultOrg(org);
                        }}
                        onKeyDown={(e) => e.stopPropagation()}
                        className={cn(
                          "flex size-6 flex-none items-center justify-center rounded-md transition-colors hover:bg-foreground/10",
                          org.isDefault ? "text-amber-500" : "text-muted-foreground",
                        )}
                      >
                        <Star className={cn("size-3.5", org.isDefault && "fill-amber-500 stroke-amber-500")} />
                      </button>
                      {canManage && (
                        <>
                          <button
                            type="button"
                            aria-label="Edit organization"
                            title="Edit organization"
                            onClick={(e) => {
                              e.preventDefault();
                              e.stopPropagation();
                              openOrgDialog({ mode: "edit", org });
                            }}
                            onKeyDown={(e) => e.stopPropagation()}
                            className="flex size-6 flex-none items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-foreground/10 hover:text-foreground"
                          >
                            <Pencil className="size-3.5" />
                          </button>
                          <button
                            type="button"
                            aria-label="Delete organization"
                            title="Delete organization"
                            onClick={(e) => {
                              e.preventDefault();
                              e.stopPropagation();
                              openOrgDialog({ mode: "delete", org });
                            }}
                            onKeyDown={(e) => e.stopPropagation()}
                            className="flex size-6 flex-none items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-foreground/10 hover:text-destructive"
                          >
                            <Trash2 className="size-3.5" />
                          </button>
                        </>
                      )}
                    </DropdownMenuItem>
                  );
                })}
              </div>
              <div className="border-t border-border p-1">
                <DropdownMenuItem asChild className="h-8">
                  <Link to="/settings/organizations">Manage organizations</Link>
                </DropdownMenuItem>
              </div>
            </DropdownMenuContent>
          </DropdownMenu>

          <div id={HEADER_SLOT_ID} className="flex min-w-0 items-center gap-2 self-stretch empty:hidden" />

          <nav
            aria-label="Primary"
            className="ml-3 flex self-stretch group-has-[#header-slot:not(:empty)]/header:hidden max-md:hidden"
          >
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

        {subItems.length > 0 && (
          <nav
            aria-label={section === "settings" ? "Settings" : "Infrastructure"}
            className="flex h-11 items-stretch gap-1 overflow-x-auto border-t border-border px-3 max-md:hidden"
          >
            {subItems.map(renderSubItem)}
          </nav>
        )}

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

      <Dialog
        open={orgDialog?.mode === "create" || orgDialog?.mode === "edit"}
        onOpenChange={(open) => {
          if (!open && !orgBusy) setOrgDialog(null);
        }}
      >
        <DialogContent className="sm:max-w-[480px]">
          <DialogHeader>
            <DialogTitle>{orgDialog?.mode === "edit" ? "Edit organization" : "New organization"}</DialogTitle>
            <DialogDescription>
              {orgDialog?.mode === "edit" ? "Name and logo shown across OpenDeploy." : "Create a separate organization for its own servers, projects and databases."}
            </DialogDescription>
          </DialogHeader>
          {orgError && (
            <div role="alert" className="rounded-lg border border-destructive/25 bg-destructive/10 px-3 py-2 text-[13px]">
              {orgError}
            </div>
          )}
          <form
            onSubmit={(e) => void (orgDialog?.mode === "edit" ? submitEditOrg(e) : submitCreateOrg(e))}
            className="flex flex-col gap-4"
          >
            <label htmlFor="org-name" className="flex flex-col gap-1.5 text-sm font-medium">
              Name
              <Input
                id="org-name"
                required
                maxLength={100}
                autoComplete="off"
                placeholder="Acme Inc."
                value={orgName}
                onChange={(e) => setOrgName(e.target.value)}
              />
            </label>
            {orgDialog?.mode === "edit" && (
              <div className="flex flex-col gap-1.5 text-sm font-medium">
                Logo
                <div className="flex items-center gap-3">
                  {orgDialog.org.hasLogo && !orgLogoRemove ? (
                    <img
                      src={`/organizations/${encodeURIComponent(orgDialog.org.id)}/icon/image${orgLogoBust ? `?v=${orgLogoBust}` : ""}`}
                      alt=""
                      className="size-10 rounded-md border object-contain"
                    />
                  ) : orgLogoRemove ? (
                    <span className="flex size-10 items-center justify-center rounded-md border bg-muted text-xs text-muted-foreground">
                      —
                    </span>
                  ) : (
                    <span className="flex size-10 items-center justify-center rounded-md border bg-muted text-sm font-semibold">
                      {orgDialog.org.name.charAt(0).toUpperCase()}
                    </span>
                  )}
                  <label className="inline-flex h-9 cursor-pointer items-center rounded-md border border-input bg-background px-3 text-sm font-medium hover:bg-accent">
                    {orgLogoFile ? orgLogoFile.name : "Upload logo"}
                    <input
                      type="file"
                      accept="image/svg+xml,image/png,image/jpeg,image/webp"
                      className="sr-only"
                      onChange={(e) => {
                        setOrgLogoFile(e.target.files?.[0] ?? null);
                        if (e.target.files?.[0]) setOrgLogoRemove(false);
                      }}
                    />
                  </label>
                  {orgDialog.org.hasLogo && !orgLogoRemove && !orgLogoFile && (
                    <Button type="button" variant="ghost" size="sm" onClick={() => setOrgLogoRemove(true)}>
                      Remove logo
                    </Button>
                  )}
                  {orgLogoRemove && (
                    <Button type="button" variant="ghost" size="sm" onClick={() => setOrgLogoRemove(false)}>
                      Undo remove
                    </Button>
                  )}
                </div>
                <span className="text-xs font-normal text-muted-foreground">
                  SVG, PNG, JPG or WebP. Shown in the organization switcher.
                </span>
              </div>
            )}
            <DialogFooter>
              <Button type="button" variant="outline" disabled={orgBusy} onClick={() => setOrgDialog(null)}>
                Cancel
              </Button>
              <Button type="submit" disabled={orgBusy || !orgName.trim()}>
                {orgBusy ? "Saving..." : orgDialog?.mode === "edit" ? "Save changes" : "Create organization"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <AlertDialog
        open={orgDialog?.mode === "delete"}
        onOpenChange={(open) => {
          if (!open && !orgBusy) setOrgDialog(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete organization</AlertDialogTitle>
            <AlertDialogDescription>
              {orgDialog?.mode === "delete" && (
                <>
                  <span className="font-medium text-foreground">{orgDialog.org.name}</span> and everything in it will
                  be permanently deleted. This action cannot be undone.
                </>
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {orgError && (
            <div role="alert" className="rounded-lg border border-destructive/25 bg-destructive/10 px-3 py-2 text-[13px]">
              {orgError}
            </div>
          )}
          {orgDialog?.mode === "delete" && (
            <label htmlFor="org-delete-confirm" className="flex flex-col gap-1.5 text-sm font-medium">
              Type {orgDialog.org.name} to confirm
              <Input
                id="org-delete-confirm"
                autoComplete="off"
                value={deleteConfirm}
                onChange={(e) => setDeleteConfirm(e.target.value)}
              />
            </label>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={orgBusy}>Cancel</AlertDialogCancel>
            <Button
              variant="destructive"
              disabled={orgBusy || orgDialog?.mode !== "delete" || deleteConfirm !== orgDialog.org.name}
              onClick={() => void submitDeleteOrg()}
            >
              {orgBusy ? "Deleting..." : "Delete"}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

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
