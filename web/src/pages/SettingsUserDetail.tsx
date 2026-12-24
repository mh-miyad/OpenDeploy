import { useQuery } from "@tanstack/react-query";
import { useParams } from "@tanstack/react-router";
import { Loader2, Trash2, UserRound } from "lucide-react";
import { useMemo, useState } from "react";
import { PageFrame } from "@/components/layout/AppShell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { apiGet, apiPost } from "@/lib/api";

// Copied from RIGHTS in src/access.rs: [form name, database column, label].
const RIGHTS: ReadonlyArray<readonly [string, string, string]> = [
  ["create_projects", "canCreateProjects", "Create projects"],
  ["delete_projects", "canDeleteProjects", "Delete projects"],
  ["create_environments", "canCreateEnvironments", "Create environments"],
  ["delete_environments", "canDeleteEnvironments", "Delete environments"],
  ["create_services", "canCreateServices", "Create applications, Compose services and databases"],
  ["delete_services", "canDeleteServices", "Delete applications, Compose services and databases"],
  ["docker", "canAccessToDocker", "Use Docker on every server of this organization"],
  ["ssh_keys", "canAccessToSSHKeys", "Manage SSH keys"],
  ["git", "canAccessToGitProviders", "Connect Git accounts"],
  ["traefik_files", "canAccessToTraefikFiles", "Read the files of the web server"],
  ["api", "canAccessToAPI", "Use the API with keys of their own"],
];

interface PlaceService {
  id: string;
  name: string;
  type: string;
}

interface PlaceEnvironment {
  id: string;
  name: string;
  services: PlaceService[];
}

interface PlaceProject {
  id: string;
  name: string;
  environments: PlaceEnvironment[];
}

interface Detail {
  memberId: string;
  name: string;
  email: string;
  role: string;
  rights: Set<string>;
  rightsPresent: boolean;
  projects: Set<string>;
  environments: Set<string>;
  services: Set<string>;
  tree: PlaceProject[];
}

function text(value: unknown): string {
  return typeof value === "string" ? value : value == null ? "" : String(value);
}

function obj(value: unknown): Record<string, any> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, any>)
    : undefined;
}

function boolOf(value: unknown): boolean | undefined {
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;
  if (typeof value === "string") {
    const lowered = value.trim().toLowerCase();
    if (lowered === "true" || lowered === "1") return true;
    if (lowered === "false" || lowered === "0") return false;
  }
  return undefined;
}

function strList(value: unknown): string[] {
  if (Array.isArray(value)) return value.map(text).filter(Boolean);
  const single = text(value);
  return single ? [single] : [];
}

function camel(snake: string): string {
  return snake
    .split("_")
    .map((part, index) => (index === 0 ? part : part.charAt(0).toUpperCase() + part.slice(1)))
    .join("");
}

// Same invitation test as SettingsUsers, so invitations are never matched as members.
function isInvitation(item: Record<string, any>): boolean {
  if (item.isInvitation || item.invitation) return true;
  const kind = text(item.kind ?? item.type).toLowerCase();
  if (kind === "invitation" || kind === "invite") return true;
  if (item.invitationId || item.inviteId) return true;
  const status = text(item.status).toLowerCase();
  return (
    status === "pending" &&
    (item.expiresAt != null || item.expires_at != null || item.expired != null)
  );
}

function rawItems(data: unknown): Record<string, any>[] {
  if (Array.isArray(data)) return data.filter((item) => obj(item));
  const raw = obj(data);
  if (!raw) return [];
  const found = raw.items ?? raw.users ?? raw.members ?? [];
  return Array.isArray(found) ? found.filter((item) => obj(item)) : [];
}

// Rights may arrive under their form names, their database columns, or camelCase.
function parseRights(item: Record<string, any>): { checked: Set<string>; present: boolean } {
  const checked = new Set<string>();
  let present = false;
  const containers: unknown[] = [item.rights, item.permissions, item.limits, item.access, item];
  for (const [name, column] of RIGHTS) {
    const keys = [name, column, camel(name)];
    for (const container of containers) {
      if (Array.isArray(container)) {
        if (container.some((value) => keys.includes(text(value)))) {
          present = true;
          checked.add(name);
        }
        continue;
      }
      const record = obj(container);
      if (!record) continue;
      for (const key of keys) {
        if (key in record) {
          present = true;
          if (boolOf(record[key])) checked.add(name);
        }
      }
    }
  }
  return { checked, present };
}

function flagged(node: Record<string, any>): boolean {
  return (
    boolOf(node.accessed) === true ||
    boolOf(node.isAccessed) === true ||
    boolOf(node.checked) === true ||
    boolOf(node.selected) === true
  );
}

function serviceId(raw: Record<string, any>): string {
  return text(
    raw.id ??
      raw.serviceId ??
      raw.applicationId ??
      raw.composeId ??
      raw.postgresId ??
      raw.mysqlId ??
      raw.mariadbId ??
      raw.mongoId ??
      raw.redisId ??
      raw.libsqlId ??
      raw.databaseId
  );
}

interface FlaggedIds {
  projects: Set<string>;
  environments: Set<string>;
  services: Set<string>;
}

function parseServices(
  env: Record<string, any>,
  flaggedIds: FlaggedIds
): PlaceService[] {
  const out: PlaceService[] = [];
  const seen = new Set<string>();
  const add = (rawValue: unknown) => {
    const raw = obj(rawValue);
    if (!raw) return;
    const id = serviceId(raw);
    if (!id || seen.has(id)) return;
    seen.add(id);
    if (flagged(raw)) flaggedIds.services.add(id);
    out.push({
      id,
      name: text(raw.name ?? raw.appName) || id,
      type: text(raw.type ?? raw.kind),
    });
  };
  if (Array.isArray(env.services)) env.services.forEach(add);
  for (const group of [
    "applications",
    "postgres",
    "mysql",
    "mariadb",
    "mongo",
    "redis",
    "compose",
    "libsql",
  ]) {
    if (Array.isArray(env[group])) env[group].forEach(add);
  }
  return out;
}

function parseTree(
  arr: Record<string, any>[],
  flaggedIds: FlaggedIds
): PlaceProject[] {
  const isFlat = arr.some(
    (node) =>
      ("kind" in node || "parent" in node || "parentId" in node) && !("environments" in node)
  );
  if (!isFlat) {
    return arr
      .map((project) => {
        const id = text(project.projectId ?? project.id);
        if (!id) return null;
        if (flagged(project)) flaggedIds.projects.add(id);
        const environments: PlaceEnvironment[] = (
          Array.isArray(project.environments) ? project.environments : []
        )
          .map((rawValue: unknown) => {
            const env = obj(rawValue);
            if (!env) return null;
            const envId = text(env.environmentId ?? env.id);
            if (!envId) return null;
            if (flagged(env)) flaggedIds.environments.add(envId);
            return {
              id: envId,
              name: text(env.name) || envId,
              services: parseServices(env, flaggedIds),
            };
          })
          .filter((env): env is PlaceEnvironment => env != null);
        return { id, name: text(project.name) || id, environments };
      })
      .filter((project): project is PlaceProject => project != null);
  }

  const nodes = arr
    .map((raw) => ({
      id: text(raw.id ?? raw.projectId ?? raw.environmentId ?? raw.serviceId),
      name: text(raw.name) || text(raw.id),
      kind: text(raw.kind ?? raw.type).toLowerCase(),
      parent: text(raw.parent ?? raw.parentId ?? raw.environmentId ?? raw.projectId),
      raw,
    }))
    .filter((node) => node.id);
  const isProject = (node: (typeof nodes)[number]) =>
    node.kind === "project" || (!node.parent && node.kind !== "environment");
  const projects = nodes
    .filter(isProject)
    .map((project) => {
      if (flagged(project.raw)) flaggedIds.projects.add(project.id);
      const environments = nodes
        .filter((node) => node.parent === project.id && node.kind !== "project")
        .map((env) => {
          if (flagged(env.raw)) flaggedIds.environments.add(env.id);
          const services = nodes
            .filter((node) => node.parent === env.id)
            .map((service) => {
              if (flagged(service.raw)) flaggedIds.services.add(service.id);
              return { id: service.id, name: service.name || service.id, type: service.kind };
            });
          return { id: env.id, name: env.name || env.id, services };
        });
      return { id: project.id, name: project.name || project.id, environments };
    });
  return projects;
}

function parsePlaces(item: Record<string, any>): {
  tree: PlaceProject[];
  flaggedIds: FlaggedIds;
} {
  const flaggedIds: FlaggedIds = {
    projects: new Set(),
    environments: new Set(),
    services: new Set(),
  };
  const sources: unknown[] = [
    item.places,
    item.allForPermissions,
    item.projectsForPermissions,
    item.projectsTree,
    item.permissionProjects,
    item.projects,
  ];
  for (const source of sources) {
    if (!Array.isArray(source)) continue;
    const records = source.filter((entry) => obj(entry)) as Record<string, any>[];
    if (records.length === 0) continue;
    const tree = parseTree(records, flaggedIds);
    if (tree.length > 0) return { tree, flaggedIds };
  }
  return { tree: [], flaggedIds };
}

function toDetail(item: Record<string, any>, routeId: string): Detail {
  const user = obj(item.user) ?? {};
  const email = text(item.email ?? user.email);
  const name =
    text(item.name ?? item.firstName ?? user.name ?? user.firstName) ||
    email.split("@")[0] ||
    "Unknown";
  const rights = parseRights(item);
  const { tree, flaggedIds } = parsePlaces(item);
  const projectList =
    Array.isArray(item.projects) && typeof item.projects[0] === "string"
      ? strList(item.projects)
      : [];
  return {
    // The Maud actions take the member id, which list_users sends as `id`.
    memberId: text(item.id ?? item.memberId) || routeId,
    name,
    email,
    role: text(item.role) || "member",
    rights: rights.checked,
    rightsPresent: rights.present,
    projects: new Set([
      ...strList(item.accessedProjects),
      ...strList(item.accesedProjects),
      ...projectList,
      ...flaggedIds.projects,
    ]),
    environments: new Set([
      ...strList(item.accessedEnvironments),
      ...flaggedIds.environments,
    ]),
    services: new Set([
      ...strList(item.accessedServices),
      ...strList(item.accesedServices),
      ...flaggedIds.services,
    ]),
    tree,
  };
}

function candidateIds(item: Record<string, any>): string[] {
  const user = obj(item.user) ?? {};
  return [
    text(item.id),
    text(item.memberId),
    text(item.userId),
    text(user.id),
  ].filter(Boolean);
}

export function SettingsUserDetailPage() {
  const { id } = useParams({ strict: false }) as { id?: string };
  const routeId = id ?? "";
  const { data, isPending, isError, refetch } = useQuery({
    queryKey: ["settings-users"],
    queryFn: () => apiGet("/api/settings/users"),
  });
  const [roleBusy, setRoleBusy] = useState(false);
  const [roleError, setRoleError] = useState<string | null>(null);
  const [roleSaved, setRoleSaved] = useState(false);
  const [accessBusy, setAccessBusy] = useState(false);
  const [accessError, setAccessError] = useState<string | null>(null);
  const [accessSaved, setAccessSaved] = useState(false);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);

  const detail = useMemo(() => {
    const items = rawItems(data).filter((item) => !isInvitation(item));
    const found = routeId
      ? items.find((item) => candidateIds(item).includes(routeId))
      : undefined;
    return found ? toDetail(found, routeId) : null;
  }, [data, routeId]);

  // The Maud pages split this up: role posts to /role, access posts to the member page.
  // Posting everything to the access action would silently ignore the role field.
  const onRoleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!detail) return;
    const formData = new FormData(e.currentTarget);
    setRoleBusy(true);
    setRoleError(null);
    setRoleSaved(false);
    try {
      const res = await apiPost(
        `/members/${encodeURIComponent(detail.memberId)}/role`,
        new URLSearchParams({ role: text(formData.get("role")) || "member" })
      );
      if (!res.ok) throw new Error("Could not save role.");
      setRoleSaved(true);
      await refetch();
    } catch {
      setRoleError("Could not save role.");
    } finally {
      setRoleBusy(false);
    }
  };

  const onAccessSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!detail) return;
    const body = new URLSearchParams();
    for (const [key, value] of new FormData(e.currentTarget).entries()) {
      body.append(key, text(value));
    }
    setAccessBusy(true);
    setAccessError(null);
    setAccessSaved(false);
    try {
      const res = await apiPost(
        `/members/${encodeURIComponent(detail.memberId)}`,
        body
      );
      if (!res.ok) throw new Error("Could not save access.");
      setAccessSaved(true);
      await refetch();
    } catch {
      setAccessError("Could not save access.");
    } finally {
      setAccessBusy(false);
    }
  };

  const onDeleteSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!detail) return;
    setDeleteBusy(true);
    setDeleteError(null);
    try {
      const res = await apiPost(
        `/members/${encodeURIComponent(detail.memberId)}/delete`,
        new URLSearchParams()
      );
      if (!res.ok) throw new Error("Could not remove this member.");
      window.location.href = "/settings/users";
    } catch {
      setDeleteError("Could not remove this member.");
      setDeleteBusy(false);
    }
  };

  const treeIds = useMemo(() => {
    const projects = new Set<string>();
    const environments = new Set<string>();
    const services = new Set<string>();
    for (const project of detail?.tree ?? []) {
      projects.add(project.id);
      for (const env of project.environments) {
        environments.add(env.id);
        for (const service of env.services) services.add(service.id);
      }
    }
    return { projects, environments, services };
  }, [detail]);

  const orphanProjects = detail
    ? [...detail.projects].filter((idValue) => !treeIds.projects.has(idValue))
    : [];
  const orphanEnvironments = detail
    ? [...detail.environments].filter((idValue) => !treeIds.environments.has(idValue))
    : [];
  const orphanServices = detail
    ? [...detail.services].filter((idValue) => !treeIds.services.has(idValue))
    : [];

  const formKey = detail
    ? [
        detail.memberId,
        [...detail.rights].sort().join(","),
        [...detail.projects].sort().join(","),
        [...detail.environments].sort().join(","),
        [...detail.services].sort().join(","),
      ].join(":")
    : "";

  return (
    <PageFrame>
      <div className="mx-auto flex w-full max-w-5xl flex-col gap-4">
        <p className="text-sm">
          <a href="/settings/users" className="text-muted-foreground hover:text-foreground">
            All members
          </a>
        </p>

        {isPending ? (
          <div className="flex min-h-[25vh] items-center justify-center gap-2 text-sm text-muted-foreground">
            <span>Loading...</span>
            <Loader2 className="size-4 animate-spin" />
          </div>
        ) : isError ? (
          <p role="alert" className="text-sm text-muted-foreground">
            Could not load users.
          </p>
        ) : !detail ? (
          <>
            <p role="alert" className="text-sm text-destructive">
              This user is not in the users list.
            </p>
            <section className="rounded-xl border p-2.5">
              <div className="rounded-xl bg-background">
                <div className="flex flex-col gap-3 p-4">
                  <h1 className="flex items-center gap-2 text-xl font-semibold">
                    <UserRound className="size-6 self-center text-muted-foreground" />
                    Manage this member in the classic UI
                  </h1>
                  <p className="text-sm text-muted-foreground">
                    They are not reported by the settings users list, so their role and
                    access cannot be shown here yet.
                  </p>
                  <div>
                    <Button asChild variant="outline">
                      <a
                        href={`/members/${encodeURIComponent(routeId)}`}
                        target="_blank"
                        rel="noreferrer"
                      >
                        Open classic member page
                      </a>
                    </Button>
                  </div>
                </div>
              </div>
            </section>
          </>
        ) : (
          <>
            <section className="rounded-xl border p-2.5">
              <div className="rounded-xl bg-background">
                <div className="flex flex-wrap items-center gap-3 p-4">
                  <span
                    aria-hidden="true"
                    className="flex size-10 shrink-0 items-center justify-center rounded-full bg-muted text-base font-medium"
                  >
                    {(detail.name || detail.email || "?").charAt(0).toUpperCase()}
                  </span>
                  <span className="flex min-w-0 flex-col">
                    <h1 className="truncate text-xl font-semibold">{detail.name}</h1>
                    <span className="truncate text-sm text-muted-foreground">
                      {detail.email}
                    </span>
                  </span>
                  <Badge variant="outline" className="ml-auto">
                    {detail.role}
                  </Badge>
                </div>
              </div>
            </section>

            <section className="rounded-xl border p-2.5">
              <div className="rounded-xl bg-background">
                <div className="flex flex-col gap-1 p-4">
                  <h2 className="text-xl font-semibold">Role</h2>
                </div>
                <div className="border-t px-4 py-6">
                  {detail.role === "owner" ? (
                    <p className="text-sm text-muted-foreground">
                      The owner cannot be changed here.
                    </p>
                  ) : (
                    <form
                      method="post"
                      action={`/members/${encodeURIComponent(detail.memberId)}/role`}
                      onSubmit={(e) => void onRoleSubmit(e)}
                      className="flex flex-wrap items-end gap-3"
                    >
                      <label className="flex flex-col gap-1.5 text-sm font-medium">
                        Role
                        <select
                          name="role"
                          aria-label="Role"
                          defaultValue={detail.role === "admin" ? "admin" : "member"}
                          className="h-10 rounded-md border border-input bg-transparent px-3 text-sm dark:bg-input/30"
                        >
                          <option value="member">Member</option>
                          <option value="admin">Admin</option>
                        </select>
                      </label>
                      <Button type="submit" disabled={roleBusy}>
                        {roleBusy ? "Saving..." : "Change"}
                      </Button>
                    </form>
                  )}
                  {roleSaved && (
                    <p className="mt-3 text-sm text-muted-foreground">Role saved.</p>
                  )}
                  {roleError && (
                    <p role="alert" className="mt-3 text-sm text-destructive">
                      {roleError}
                    </p>
                  )}
                </div>
              </div>
            </section>

            <section className="rounded-xl border p-2.5">
              <div className="rounded-xl bg-background">
                <div className="flex flex-col gap-1 p-4">
                  <h2 className="text-xl font-semibold">Access</h2>
                  <p className="text-sm text-muted-foreground">
                    What this member can do and access in this organization.
                  </p>
                </div>
                <div className="border-t px-4 py-6">
                  {detail.role !== "member" ? (
                    <p className="text-sm text-muted-foreground">
                      Admins can already do everything.
                    </p>
                  ) : (
                    <form
                      key={formKey}
                      method="post"
                      action={`/members/${encodeURIComponent(detail.memberId)}`}
                      onSubmit={(e) => void onAccessSubmit(e)}
                      className="flex flex-col gap-6"
                    >
                      <div>
                        <h3 className="text-base font-semibold">May do</h3>
                        {!detail.rightsPresent && (
                          <p className="mt-1 text-sm text-muted-foreground">
                            Current rights are not reported yet, so nothing is
                            pre-checked. Saving applies exactly what is ticked here.
                          </p>
                        )}
                        <div className="mt-3 flex flex-col gap-2">
                          {RIGHTS.map(([name, , label]) => (
                            <label
                              key={name}
                              className="flex items-center gap-2 text-sm"
                            >
                              <input
                                type="checkbox"
                                name="right"
                                value={name}
                                defaultChecked={detail.rights.has(name)}
                              />
                              {label}
                            </label>
                          ))}
                        </div>
                      </div>

                      <div>
                        <h3 className="text-base font-semibold">May use</h3>
                        <p className="mt-1 text-sm text-muted-foreground">
                          Choosing a service also opens its project and environment.
                        </p>
                        {detail.tree.length === 0 &&
                        orphanProjects.length === 0 &&
                        orphanEnvironments.length === 0 &&
                        orphanServices.length === 0 ? (
                          <p className="mt-3 text-sm text-muted-foreground">
                            This organization has no projects yet.
                          </p>
                        ) : (
                          <ul className="mt-3 flex flex-col gap-2">
                            {detail.tree.map((project) => (
                              <li key={project.id}>
                                <label className="flex items-center gap-2 text-sm font-medium">
                                  <input
                                    type="checkbox"
                                    name="place"
                                    value={project.id}
                                    defaultChecked={detail.projects.has(project.id)}
                                  />
                                  {project.name}
                                </label>
                                {project.environments.length > 0 && (
                                  <ul className="mt-2 ml-6 flex flex-col gap-2">
                                    {project.environments.map((env) => (
                                      <li key={env.id}>
                                        <label className="flex items-center gap-2 text-sm">
                                          <input
                                            type="checkbox"
                                            name="place"
                                            value={env.id}
                                            defaultChecked={detail.environments.has(env.id)}
                                          />
                                          {env.name}
                                        </label>
                                        {env.services.length > 0 && (
                                          <ul className="mt-2 ml-6 flex flex-col gap-2">
                                            {env.services.map((service) => (
                                              <li key={service.id}>
                                                <label className="flex items-center gap-2 text-sm">
                                                  <input
                                                    type="checkbox"
                                                    name="place"
                                                    value={service.id}
                                                    defaultChecked={detail.services.has(
                                                      service.id
                                                    )}
                                                  />
                                                  {service.name}
                                                  {service.type && (
                                                    <span className="text-muted-foreground">
                                                      {service.type}
                                                    </span>
                                                  )}
                                                </label>
                                              </li>
                                            ))}
                                          </ul>
                                        )}
                                      </li>
                                    ))}
                                  </ul>
                                )}
                              </li>
                            ))}
                            {[...orphanProjects, ...orphanEnvironments, ...orphanServices].map(
                              (orphanId) => (
                                <li key={orphanId}>
                                  <label className="flex items-center gap-2 text-sm">
                                    <input
                                      type="checkbox"
                                      name="place"
                                      value={orphanId}
                                      defaultChecked
                                    />
                                    {orphanId}
                                  </label>
                                </li>
                              )
                            )}
                          </ul>
                        )}
                      </div>

                      <p className="text-sm text-destructive">
                        Give these rights only to people you trust with the server.
                        Someone who can change a service, or use Docker, can also reach
                        other data on the server it runs on.
                      </p>
                      <div>
                        <Button type="submit" disabled={accessBusy}>
                          {accessBusy ? "Saving..." : "Save access"}
                        </Button>
                      </div>
                    </form>
                  )}
                  {accessSaved && (
                    <p className="mt-3 text-sm text-muted-foreground">Access saved.</p>
                  )}
                  {accessError && (
                    <p role="alert" className="mt-3 text-sm text-destructive">
                      {accessError}
                    </p>
                  )}
                </div>
              </div>
            </section>

            {detail.role !== "owner" && (
              <section className="rounded-xl border border-destructive/40 p-2.5">
                <div className="rounded-xl bg-background">
                  <div className="flex flex-col gap-1 p-4">
                    <h2 className="text-xl font-semibold text-destructive">
                      Danger zone
                    </h2>
                    <p className="text-sm text-muted-foreground">
                      Remove {detail.email || detail.name} from this organization.
                    </p>
                  </div>
                  <div className="border-t px-4 py-6">
                    <Dialog open={deleteOpen} onOpenChange={setDeleteOpen}>
                      <DialogTrigger asChild>
                        <Button variant="destructive">
                          <Trash2 />
                          Delete
                        </Button>
                      </DialogTrigger>
                      <DialogContent>
                        <form
                          method="post"
                          action={`/members/${encodeURIComponent(detail.memberId)}/delete`}
                          onSubmit={(e) => void onDeleteSubmit(e)}
                        >
                          <DialogHeader>
                            <DialogTitle>Remove this member?</DialogTitle>
                            <DialogDescription>
                              Remove {detail.email} from this organization? This cannot
                              be undone.
                            </DialogDescription>
                          </DialogHeader>
                          {deleteError && (
                            <p role="alert" className="mt-3 text-sm text-destructive">
                              {deleteError}
                            </p>
                          )}
                          <DialogFooter className="mt-4">
                            <Button
                              type="button"
                              variant="outline"
                              disabled={deleteBusy}
                              onClick={() => setDeleteOpen(false)}
                            >
                              Cancel
                            </Button>
                            <Button type="submit" variant="destructive" disabled={deleteBusy}>
                              {deleteBusy ? "Removing..." : "Remove"}
                            </Button>
                          </DialogFooter>
                        </form>
                      </DialogContent>
                    </Dialog>
                  </div>
                </div>
              </section>
            )}
          </>
        )}
      </div>
    </PageFrame>
  );
}
