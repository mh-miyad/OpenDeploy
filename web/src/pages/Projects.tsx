import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { ArrowUpDown, Book, FolderInput, Loader2, MoreHorizontal, Search } from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { PageFrame } from "@/components/layout/AppShell";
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
import { Textarea } from "@/components/ui/textarea";
import { apiGet, apiPost } from "@/lib/api";
import { cn, relative } from "@/lib/utils";

interface Tag {
  id: string;
  name: string;
  color: string;
}

interface Project {
  id: string;
  name: string;
  description: string;
  environments: number;
  tags: Tag[];
  services: number;
  applications: number;
  databases: number;
  compose: number;
  createdEpoch: number;
  lastDeployAt: string;
}

export function ProjectsPage() {
  const navigate = useNavigate();
  const { data, isPending, refetch } = useQuery({
    queryKey: ["projects"],
    queryFn: () => apiGet("/api/projects") as Promise<{ projects: Project[] }>,
  });
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState("createdAt-desc");
  const [tagId, setTagId] = useState("");
  const [createOpen, setCreateOpen] = useState(false);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [creating, setCreating] = useState(false);

  const onCreate = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    // POST /projects (projects::create) takes urlencoded name + description;
    // `initial` is optional server-side (defaults to "production") and tags
    // are not accepted here — they are set afterwards on the project page.
    const body = new URLSearchParams({ name: name.trim(), description: description.trim() });
    setCreating(true);
    try {
      const res = await apiPost("/projects", body);
      if (!res.ok || res.url.includes("/login")) throw new Error(`Request failed (${res.status})`);
      // The handler redirects to /projects/{id}; fetch follows it, so the
      // new id is in the final response URL.
      const match = res.url ? new URL(res.url).pathname.match(/^\/projects\/([^/]+)$/) : null;
      setCreateOpen(false);
      setName("");
      setDescription("");
      if (match) {
        void navigate({ to: "/projects/$id", params: { id: decodeURIComponent(match[1]) } });
      } else {
        toast.success("Project created.");
        await refetch();
      }
    } catch {
      toast.error("Could not create project.");
    } finally {
      setCreating(false);
    }
  };

  const allTags = useMemo(() => {
    const map = new Map<string, Tag>();
    for (const p of data?.projects ?? []) for (const t of p.tags) map.set(t.id, t);
    return [...map.values()];
  }, [data]);

  const filtered = useMemo(() => {
    let rows = [...(data?.projects ?? [])];
    const term = search.trim().toLowerCase();
    if (term) rows = rows.filter((p) => `${p.name} ${p.description}`.toLowerCase().includes(term));
    if (tagId) rows = rows.filter((p) => p.tags.some((t) => t.id === tagId));
    const [field, dir] = sort.split("-");
    rows.sort((a, b) => {
      let c = 0;
      if (field === "name") c = a.name.localeCompare(b.name);
      else if (field === "services") c = a.services - b.services;
      else c = a.createdEpoch - b.createdEpoch;
      return dir === "asc" ? c : -c;
    });
    return rows;
  }, [data, search, sort, tagId]);

  return (
    <PageFrame>
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="flex items-center gap-2 text-xl font-semibold">
            <FolderInput className="size-6 self-center text-muted-foreground" />
            Projects
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">Create and manage your projects</p>
        </div>
        <Button type="button" onClick={() => setCreateOpen(true)}>
          + New Project
        </Button>
      </div>

      <Dialog
        open={createOpen}
        onOpenChange={(next) => {
          if (creating) return;
          setCreateOpen(next);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>New Project</DialogTitle>
            <DialogDescription>Create a project to group services and environments.</DialogDescription>
          </DialogHeader>
          <form onSubmit={(e) => void onCreate(e)} className="flex flex-col gap-4">
            <label htmlFor="project-name" className="flex flex-col gap-1.5 text-sm font-medium">
              Name
              <Input
                id="project-name"
                name="name"
                required
                maxLength={100}
                autoComplete="off"
                placeholder="Storefront"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            <label htmlFor="project-description" className="flex flex-col gap-1.5 text-sm font-medium">
              Description
              <Textarea
                id="project-description"
                name="description"
                maxLength={500}
                rows={3}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
              />
            </label>
            <DialogFooter>
              <Button type="button" variant="outline" disabled={creating} onClick={() => setCreateOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={creating || !name.trim()}>
                {creating ? "Creating..." : "Create Project"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <div className="flex min-h-[60vh] flex-col gap-4 border-t pt-8">
        {isPending ? (
          <div className="flex min-h-[50vh] items-center justify-center gap-2 text-sm text-muted-foreground">
            <span>Loading...</span>
            <Loader2 className="size-4 animate-spin" />
          </div>
        ) : (
          <>
            <div className="flex w-full flex-col gap-4 sm:flex-row sm:items-center">
              <div className="relative flex-1">
                <Input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Filter projects..."
                  aria-label="Search projects"
                  className="pr-10"
                />
                <Search className="absolute top-1/2 right-3 size-4 -translate-y-1/2 text-muted-foreground" />
              </div>
              <div className="flex items-center gap-2">
                <select
                  aria-label="Filter by tag"
                  value={tagId}
                  onChange={(e) => setTagId(e.target.value)}
                  className="h-10 rounded-md border border-input bg-transparent px-3 text-sm dark:bg-input/30"
                >
                  <option value="">Tags</option>
                  {allTags.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </select>
                <ArrowUpDown className="size-4 text-muted-foreground" />
                <select
                  aria-label="Sort projects"
                  value={sort}
                  onChange={(e) => setSort(e.target.value)}
                  className="h-10 w-full min-w-48 rounded-md border border-input bg-transparent px-3 text-sm dark:bg-input/30 sm:w-auto"
                >
                  <option value="name-asc">Name (A-Z)</option>
                  <option value="name-desc">Name (Z-A)</option>
                  <option value="createdAt-desc">Newest first</option>
                  <option value="createdAt-asc">Oldest first</option>
                  <option value="services-desc">Most services</option>
                  <option value="services-asc">Least services</option>
                </select>
              </div>
            </div>

            {filtered.length === 0 ? (
              <div className="mt-6 flex h-[50vh] w-full flex-col items-center justify-center gap-4">
                <FolderInput className="size-8 self-center text-muted-foreground" />
                <span className="text-center font-medium text-muted-foreground">No projects found</span>
              </div>
            ) : (
              <div className="grid w-full grid-cols-[repeat(auto-fill,minmax(300px,1fr))] gap-5">
                {filtered.map((project) => (
                  <Link
                    key={project.id}
                    to="/projects/$id"
                    params={{ id: project.id }}
                    className="group relative flex h-full w-full flex-col rounded-xl border bg-transparent p-5 transition-colors hover:bg-border/60"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex min-w-0 flex-col gap-1.5">
                        <span className="flex items-center gap-2">
                          <Book className="size-4 shrink-0 text-muted-foreground" />
                          <span className="truncate text-base leading-none font-medium">{project.name}</span>
                        </span>
                        {project.description && (
                          <span className="text-sm font-medium break-normal text-muted-foreground">{project.description}</span>
                        )}
                        {project.tags.length > 0 && (
                          <span className="mt-2 flex flex-wrap gap-1.5">
                            {project.tags.map((t) => (
                              <span
                                key={t.id}
                                className="inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium"
                                style={
                                  t.color.startsWith("#")
                                    ? { borderColor: `${t.color}59`, backgroundColor: `${t.color}1a` }
                                    : undefined
                                }
                              >
                                {t.name}
                              </span>
                            ))}
                          </span>
                        )}
                      </div>
                      <span
                        role="button"
                        aria-label={`Actions for ${project.name}`}
                        className="shrink-0 rounded-md p-1 text-muted-foreground hover:bg-accent"
                        onClick={(e) => e.preventDefault()}
                      >
                        <MoreHorizontal className="size-5" />
                      </span>
                    </div>
                    <div className="mt-6 flex items-center justify-between text-sm">
                      <span className="text-muted-foreground">Created {relative(project.createdEpoch)}</span>
                      <span className={cn("font-medium")}>
                        {project.services} {project.services === 1 ? "service" : "services"}
                      </span>
                    </div>
                  </Link>
                ))}
              </div>
            )}
          </>
        )}
      </div>
    </PageFrame>
  );
}
