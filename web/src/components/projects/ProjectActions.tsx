import { useNavigate } from "@tanstack/react-router";
import { AlertTriangle, MoreHorizontal } from "lucide-react";
import { useState, type FormEvent } from "react";
import { toast } from "sonner";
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
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { apiGet, postForm } from "@/lib/api";

interface ProjectSummary {
  id: string;
  name: string;
  description: string;
  services: number;
}

interface ListResponse {
  projects: { id: string; name: string; description: string }[];
}

interface Props {
  project: ProjectSummary;
  canDelete: boolean;
  onChanged: () => void | Promise<void>;
}

type DialogKind = "update" | "copy" | "environment" | "delete" | null;

function ErrorBox({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <div role="alert" className="rounded-lg border border-destructive/25 bg-destructive/10 px-3 py-2 text-[13px]">
      {message}
    </div>
  );
}

// Ported structure from Dokploy v0.32.0 dashboard/projects/project-actions.tsx
// (Apache-2.0), wired to OpenDeploy's Rust form handlers:
// POST /projects/{id}/rename, /copy, /environments, /delete.
export function ProjectActions({ project, canDelete, onChanged }: Props) {
  const navigate = useNavigate();
  const [dialog, setDialog] = useState<DialogKind>(null);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [confirmName, setConfirmName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const open = (kind: Exclude<DialogKind, null>) => {
    setError(null);
    setConfirmName("");
    setName(kind === "copy" ? `${project.name} copy` : kind === "environment" ? "" : project.name);
    setDescription(project.description ?? "");
    setDialog(kind);
  };

  const close = () => {
    if (!busy) setDialog(null);
  };

  const submitUpdate = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const trimmed = name.trim();
    if (!trimmed) return;
    setBusy(true);
    setError(null);
    try {
      await postForm(`/projects/${encodeURIComponent(project.id)}/rename`, new URLSearchParams({
        name: trimmed,
        description: description.trim(),
      }));
      const list = (await apiGet("/api/projects")) as ListResponse;
      const found = list.projects.find((p) => p.id === project.id);
      if (!found || found.name !== trimmed) throw new Error("Project changes were not saved");
      setDialog(null);
      toast.success("Project updated");
      await onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not update this project.");
    } finally {
      setBusy(false);
    }
  };

  const submitCopy = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const trimmed = name.trim();
    if (!trimmed) return;
    setBusy(true);
    setError(null);
    try {
      const res = await postForm(`/projects/${encodeURIComponent(project.id)}/copy`, new URLSearchParams({ name: trimmed }));
      const match = res.url ? new URL(res.url).pathname.match(/^\/projects\/([^/]+)$/) : null;
      const list = (await apiGet("/api/projects")) as ListResponse;
      const found =
        list.projects.find((p) => match && p.id === decodeURIComponent(match[1])) ??
        list.projects.find((p) => p.name === trimmed && p.id !== project.id);
      if (!found) throw new Error("Project copy was not created");
      setDialog(null);
      toast.success("Project copied");
      await onChanged();
      void navigate({ to: "/projects/$id", params: { id: found.id } });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not copy this project.");
    } finally {
      setBusy(false);
    }
  };

  const submitEnvironment = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const trimmed = name.trim();
    if (!trimmed) return;
    setBusy(true);
    setError(null);
    try {
      await postForm(`/projects/${encodeURIComponent(project.id)}/environments`, new URLSearchParams({ name: trimmed }));
      const detail = (await apiGet(`/api/projects/${encodeURIComponent(project.id)}`)) as {
        environments?: { name: string }[];
      };
      if (!(detail.environments ?? []).some((env) => env.name === trimmed)) {
        throw new Error("Environment was not created");
      }
      setDialog(null);
      toast.success("Environment created");
      await onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create the environment.");
    } finally {
      setBusy(false);
    }
  };

  const submitDelete = async () => {
    if (busy || confirmName !== project.name) return;
    setBusy(true);
    setError(null);
    try {
      await postForm(`/projects/${encodeURIComponent(project.id)}/delete`, new URLSearchParams());
      const list = (await apiGet("/api/projects")) as ListResponse;
      if (list.projects.some((p) => p.id === project.id)) throw new Error("Project was not deleted");
      setDialog(null);
      toast.success("Project deleted successfully");
      await onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Error deleting this project");
    } finally {
      setBusy(false);
    }
  };

  const hasServices = project.services > 0;

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="icon"
            aria-label={`Actions for ${project.name}`}
            className="relative z-10 size-7 text-muted-foreground hover:text-foreground"
          >
            <MoreHorizontal className="size-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-52">
          <DropdownMenuLabel className="app-label">Actions</DropdownMenuLabel>
          <DropdownMenuItem
            className="w-full cursor-pointer"
            onSelect={(e) => {
              e.preventDefault();
              open("update");
            }}
          >
            <span>Update</span>
          </DropdownMenuItem>
          <DropdownMenuItem
            className="w-full cursor-pointer"
            onSelect={(e) => {
              e.preventDefault();
              open("copy");
            }}
          >
            <span>Copy project</span>
          </DropdownMenuItem>
          <DropdownMenuItem
            className="w-full cursor-pointer"
            onSelect={(e) => {
              e.preventDefault();
              open("environment");
            }}
          >
            <span>New environment</span>
          </DropdownMenuItem>
          {canDelete && (
            <DropdownMenuItem
              className="cursor-pointer gap-3 text-destructive focus:text-destructive"
              onSelect={(e) => {
                e.preventDefault();
                open("delete");
              }}
            >
              Delete
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>

      <Dialog open={dialog === "update" || dialog === "copy" || dialog === "environment"} onOpenChange={(o) => !o && close()}>
        <DialogContent className="sm:max-w-[480px]">
          <DialogHeader>
            <DialogTitle>
              {dialog === "update" ? "Update project" : dialog === "copy" ? "Copy project" : "New environment"}
            </DialogTitle>
            <DialogDescription>
              {dialog === "update"
                ? "Rename this project and update its description."
                : dialog === "copy"
                  ? "Copies have the same settings and variables, but none of the stored data. Domains, published ports and backup timetables stay with the original."
                  : "Create a new environment in this project."}
            </DialogDescription>
          </DialogHeader>
          <ErrorBox message={error} />
          <form
            onSubmit={(e) => void (dialog === "update" ? submitUpdate(e) : dialog === "copy" ? submitCopy(e) : submitEnvironment(e))}
            className="flex flex-col gap-4"
          >
            <label htmlFor="project-action-name" className="flex flex-col gap-1.5 text-sm font-medium">
              Name
              <Input
                id="project-action-name"
                required
                maxLength={100}
                autoComplete="off"
                placeholder={dialog === "environment" ? "staging" : "Storefront"}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            {dialog === "update" && (
              <label htmlFor="project-action-description" className="flex flex-col gap-1.5 text-sm font-medium">
                Description
                <Textarea
                  id="project-action-description"
                  maxLength={500}
                  rows={3}
                  placeholder="Description about your project..."
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                />
              </label>
            )}
            <DialogFooter>
              <Button type="button" variant="outline" disabled={busy} onClick={close}>
                Cancel
              </Button>
              <Button type="submit" disabled={busy || !name.trim()}>
                {busy
                  ? "Saving..."
                  : dialog === "update"
                    ? "Update project"
                    : dialog === "copy"
                      ? "Copy project"
                      : "Create environment"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <AlertDialog open={dialog === "delete"} onOpenChange={(o) => !o && close()}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this project?</AlertDialogTitle>
            {hasServices ? (
              <div className="flex items-center gap-3 rounded-lg border border-yellow-600/30 bg-yellow-600/10 p-3 text-sm text-yellow-600 dark:border-yellow-500/30 dark:bg-yellow-500/10 dark:text-yellow-500">
                <AlertTriangle className="size-4 flex-none" />
                This project still has services. Delete them first.
              </div>
            ) : (
              <AlertDialogDescription>
                <span className="font-medium text-foreground">{project.name}</span> and everything in it will be
                permanently deleted. This action cannot be undone.
              </AlertDialogDescription>
            )}
          </AlertDialogHeader>
          <ErrorBox message={error} />
          {!hasServices && (
            <label htmlFor="project-delete-confirm" className="flex flex-col gap-1.5 text-sm font-medium">
              Type {project.name} to confirm
              <Input
                id="project-delete-confirm"
                autoComplete="off"
                value={confirmName}
                onChange={(e) => setConfirmName(e.target.value)}
              />
            </label>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
            <Button
              variant="destructive"
              disabled={busy || hasServices || confirmName !== project.name}
              onClick={() => void submitDelete()}
            >
              {busy ? "Deleting..." : "Delete"}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
