import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Bot, KeyRound, Loader2, ShieldCheck, Tags, Trash2, type LucideIcon } from "lucide-react";
import { useId, useState, type FormEvent, type ReactNode } from "react";
import { toast } from "sonner";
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
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { apiGet, apiPost } from "@/lib/api";

type Item = Record<string, unknown>;

function asItems(data: unknown, ...keys: string[]): Item[] {
  const pick = (value: unknown): Item[] | undefined =>
    Array.isArray(value)
      ? value.filter((row): row is Item => !!row && typeof row === "object" && !Array.isArray(row))
      : undefined;
  const direct = pick(data);
  if (direct) return direct;
  if (!data || typeof data !== "object") return [];
  const record = data as Record<string, unknown>;
  for (const key of ["items", ...keys]) {
    const found = pick(record[key]);
    if (found) return found;
  }
  for (const value of Object.values(record)) {
    const found = pick(value);
    if (found) return found;
  }
  return [];
}

function field(item: Item, ...keys: string[]): unknown {
  for (const key of keys) {
    const value = item[key];
    if (value !== undefined && value !== null && value !== "") return value;
  }
  return undefined;
}

function text(item: Item, ...keys: string[]): string {
  const value = field(item, ...keys);
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) {
    return value
      .map((entry) =>
        typeof entry === "string" || typeof entry === "number" ? String(entry).trim() : ""
      )
      .filter(Boolean)
      .join(", ");
  }
  if (value && typeof value === "object") {
    const nested = value as Record<string, unknown>;
    const name = typeof nested.name === "string" ? nested.name.trim() : "";
    const ip = typeof nested.ipAddress === "string" ? nested.ipAddress.trim() : "";
    if (name && ip) return `${name} (${ip})`;
    return name || ip;
  }
  return "";
}

function boolField(item: Item, ...keys: string[]): boolean | undefined {
  const value = field(item, ...keys);
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;
  if (typeof value === "string") {
    if (value === "true") return true;
    if (value === "false") return false;
  }
  return undefined;
}

function epochMs(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value > 1e11 ? value : value * 1000;
  }
  if (typeof value === "string" && value.trim()) {
    const parsed = Date.parse(value);
    return Number.isNaN(parsed) ? undefined : parsed;
  }
  return undefined;
}

function dateField(item: Item, ...keys: string[]): string {
  const value = field(item, ...keys);
  if (typeof value === "string") return value.trim();
  const ms = epochMs(value);
  return ms === undefined ? "" : new Date(ms).toISOString().slice(0, 10);
}

function Name({ children }: { children: ReactNode }) {
  return <span className="truncate text-sm font-semibold">{children}</span>;
}

function Subfields({ values }: { values: string[] }) {
  const present = values.filter(Boolean);
  if (present.length === 0) return null;
  return (
    <>
      {present.map((value, index) => (
        <span key={`${index}-${value}`} className="text-xs break-words text-muted-foreground">
          {value}
        </span>
      ))}
    </>
  );
}

function Row({ aside, children }: { aside?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-3 rounded-xl border p-4 transition-colors hover:bg-muted/40">
      <div className="flex min-w-0 flex-col gap-1">{children}</div>
      {aside}
    </div>
  );
}

type CreateFieldKind = "text" | "password" | "url" | "color" | "textarea" | "select" | "checkbox";

interface CreateField {
  name: string;
  label: string;
  kind: CreateFieldKind;
  required?: boolean;
  maxLength?: number;
  placeholder?: string;
  hint?: string;
  defaultValue?: string;
  checkedByDefault?: boolean;
  options?: { value: string; label: string }[];
  mono?: boolean;
}

interface CreateSpec {
  endpoint: string;
  label: string;
  title: string;
  description?: string;
  submitLabel: string;
  successMessage: string;
  errorMessage: string;
  fields: CreateField[];
  footerNote?: ReactNode;
  disableSubmit?: boolean;
}

interface DeleteSpec {
  noun: string;
  endpointForId: (id: string) => string;
  confirmText: (name: string) => string;
  successMessage: string;
  errorMessage: string;
}

const SELECT_CLASS =
  "h-10 w-full rounded-lg border border-input bg-transparent px-3 py-2 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30";

function initialFieldValues(fields: CreateField[]): Record<string, string> {
  const values: Record<string, string> = {};
  for (const field of fields) values[field.name] = field.defaultValue ?? "";
  return values;
}

function initialChecks(fields: CreateField[]): Record<string, boolean> {
  const checks: Record<string, boolean> = {};
  for (const field of fields) {
    if (field.kind === "checkbox") checks[field.name] = field.checkedByDefault ?? false;
  }
  return checks;
}

function effectiveValue(field: CreateField, current: string): string {
  if (field.kind !== "select") return current;
  const options = field.options ?? [];
  return options.some((option) => option.value === current) ? current : (options[0]?.value ?? "");
}

function CreateDialog({ spec, queryKey }: { spec: CreateSpec; queryKey: string }) {
  const queryClient = useQueryClient();
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [values, setValues] = useState<Record<string, string>>(() => initialFieldValues(spec.fields));
  const [checks, setChecks] = useState<Record<string, boolean>>(() => initialChecks(spec.fields));

  const close = () => {
    if (!busy) {
      setOpen(false);
      setError(null);
    }
  };

  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const body = new URLSearchParams();
    for (const field of spec.fields) {
      if (field.kind === "checkbox") {
        if (checks[field.name]) body.set(field.name, "on");
      } else {
        body.set(field.name, effectiveValue(field, values[field.name] ?? field.defaultValue ?? ""));
      }
    }
    setBusy(true);
    setError(null);
    try {
      const res = await apiPost(spec.endpoint, body);
      if (!res.ok || res.url.includes("/login")) throw new Error("request failed");
      toast.success(spec.successMessage);
      setValues(initialFieldValues(spec.fields));
      setChecks(initialChecks(spec.fields));
      setOpen(false);
      await queryClient.invalidateQueries({ queryKey: [queryKey] });
    } catch {
      setError(spec.errorMessage);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next) setOpen(true);
        else close();
      }}
    >
      <Button type="button" onClick={() => setOpen(true)}>
        + {spec.label}
      </Button>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{spec.title}</DialogTitle>
          {spec.description && <DialogDescription>{spec.description}</DialogDescription>}
        </DialogHeader>
        <form
          method="post"
          action={spec.endpoint}
          onSubmit={(e) => void submit(e)}
          className="flex flex-col gap-4"
        >
          {error && (
            <p
              role="alert"
              className="rounded-lg border border-destructive/25 bg-destructive/10 px-3 py-2 text-[13px]"
            >
              {error}
            </p>
          )}
          {spec.fields.map((field) => {
            const id = `${uid}-${field.name}`;
            if (field.kind === "checkbox") {
              return (
                <label key={field.name} htmlFor={id} className="flex items-center gap-2 text-sm font-normal">
                  <input
                    id={id}
                    name={field.name}
                    type="checkbox"
                    value="on"
                    checked={checks[field.name] ?? false}
                    disabled={busy}
                    onChange={(e) => setChecks((prev) => ({ ...prev, [field.name]: e.target.checked }))}
                    className="size-4 accent-primary"
                  />
                  {field.label}
                </label>
              );
            }
            const control =
              field.kind === "textarea" ? (
                <Textarea
                  id={id}
                  name={field.name}
                  value={values[field.name] ?? ""}
                  onChange={(e) => setValues((prev) => ({ ...prev, [field.name]: e.target.value }))}
                  required={field.required}
                  maxLength={field.maxLength}
                  placeholder={field.placeholder}
                  spellCheck={field.mono ? false : undefined}
                  autoComplete={field.mono ? "off" : undefined}
                  disabled={busy}
                  className={field.mono ? "min-h-24 font-mono text-[13px]" : undefined}
                />
              ) : field.kind === "select" ? (
                <select
                  id={id}
                  name={field.name}
                  value={effectiveValue(field, values[field.name] ?? "")}
                  onChange={(e) => setValues((prev) => ({ ...prev, [field.name]: e.target.value }))}
                  required={field.required}
                  disabled={busy}
                  className={SELECT_CLASS}
                >
                  {(field.options ?? []).map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              ) : (
                <>
                  <Input
                    id={id}
                    name={field.name}
                    type={field.kind}
                    value={values[field.name] ?? ""}
                    onChange={(e) => setValues((prev) => ({ ...prev, [field.name]: e.target.value }))}
                    required={field.required}
                    maxLength={field.maxLength}
                    placeholder={field.placeholder}
                    disabled={busy}
                    autoCapitalize={field.kind === "color" ? undefined : "off"}
                    autoComplete={field.kind === "password" ? "new-password" : "off"}
                    list={
                      field.options && field.options.length > 0 ? `${id}-list` : undefined
                    }
                  />
                  {field.options && field.options.length > 0 ? (
                    <datalist id={`${id}-list`}>
                      {field.options.map((option) => (
                        <option key={option.value} value={option.value}>
                          {option.label}
                        </option>
                      ))}
                    </datalist>
                  ) : null}
                </>
              );
            return (
              <label key={field.name} htmlFor={id} className="flex flex-col gap-1.5 text-sm font-medium">
                {field.label}
                {control}
                {field.hint && (
                  <span className="text-xs font-normal text-muted-foreground">{field.hint}</span>
                )}
              </label>
            );
          })}
          {spec.footerNote}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={busy} onClick={close}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy || spec.disableSubmit}>
              {busy ? "Saving..." : spec.submitLabel}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function DeleteRowButton({
  spec,
  id,
  name,
  queryKey,
}: {
  spec: DeleteSpec;
  id: string;
  name: string;
  queryKey: string;
}) {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const confirm = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await apiPost(spec.endpointForId(id), new URLSearchParams());
      if (!res.ok || res.url.includes("/login")) throw new Error("request failed");
      toast.success(spec.successMessage);
      setOpen(false);
      await queryClient.invalidateQueries({ queryKey: [queryKey] });
    } catch {
      setError(spec.errorMessage);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        className="text-muted-foreground hover:text-destructive"
        aria-label={`Delete ${name}`}
        onClick={() => setOpen(true)}
      >
        <Trash2 className="size-4" />
      </Button>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (!next && !busy) {
            setOpen(false);
            setError(null);
          }
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete {spec.noun}?</DialogTitle>
            <DialogDescription>{spec.confirmText(name)}</DialogDescription>
          </DialogHeader>
          {error && (
            <p
              role="alert"
              className="rounded-lg border border-destructive/25 bg-destructive/10 px-3 py-2 text-[13px]"
            >
              {error}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={busy} onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button type="button" variant="destructive" disabled={busy} onClick={() => void confirm()}>
              {busy ? "Deleting..." : "Delete"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

interface ShellProps {
  endpoint: string;
  queryKey: string;
  itemKeys: string[];
  icon: LucideIcon;
  title: string;
  description: string;
  emptyTitle: string;
  emptyHint?: string;
  create?: CreateSpec;
  classicLink?: { href: string; label: string };
  deleteSpec?: DeleteSpec;
  renderItem: (item: Item, index: number, deleteButton: ReactNode) => ReactNode;
}

function SettingsShell({
  endpoint,
  queryKey,
  itemKeys,
  icon: Icon,
  title,
  description,
  emptyTitle,
  emptyHint,
  create,
  classicLink,
  deleteSpec,
  renderItem,
}: ShellProps) {
  const { data, isPending } = useQuery({
    queryKey: [queryKey],
    queryFn: () => apiGet(endpoint),
  });
  const items = asItems(data, ...itemKeys);

  return (
    <PageFrame>
      <div>
        <h1 className="flex items-center gap-2 text-xl font-semibold">
          <Icon className="size-6 self-center text-muted-foreground" />
          {title}
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">{description}</p>
      </div>

      <div className="flex flex-col gap-4 border-t pt-8">
        {isPending ? (
          <div className="flex min-h-[50vh] items-center justify-center gap-2 text-sm text-muted-foreground">
            <span>Loading...</span>
            <Loader2 className="size-4 animate-spin" />
          </div>
        ) : (
          <>
            {items.length === 0 ? (
              <div className="flex min-h-[50vh] flex-col items-center justify-center gap-4">
                <Icon className="size-8 self-center text-muted-foreground" />
                <span className="text-center font-medium text-muted-foreground">{emptyTitle}</span>
                {emptyHint && (
                  <span className="max-w-md text-center text-sm text-muted-foreground">
                    {emptyHint}
                  </span>
                )}
              </div>
            ) : (
              <div className="flex flex-col gap-3">
                {items.map((item, index) => {
                  const id = text(item, "id", "sshKeyId", "aiId", "tagId", "certificateId");
                  const deleteButton =
                    deleteSpec && id ? (
                      <DeleteRowButton
                        spec={deleteSpec}
                        id={id}
                        name={text(item, "name", "title") || "Untitled"}
                        queryKey={queryKey}
                      />
                    ) : undefined;
                  return <div key={id || index}>{renderItem(item, index, deleteButton)}</div>;
                })}
              </div>
            )}
            {(create || classicLink) && (
              <div className="flex justify-end">
                {create ? (
                  <CreateDialog spec={create} queryKey={queryKey} />
                ) : classicLink ? (
                  <Button asChild>
                    <a href={classicLink.href}>+ {classicLink.label}</a>
                  </Button>
                ) : null}
              </div>
            )}
          </>
        )}
      </div>
    </PageFrame>
  );
}

export function SshKeysPage() {
  return (
    <SettingsShell
      endpoint="/api/settings/ssh-keys"
      queryKey="settings-ssh-keys"
      itemKeys={["sshKeys", "keys"]}
      icon={KeyRound}
      title="SSH Keys"
      description="Create and manage SSH Keys, you can use them to access your servers, git private repositories, and more."
      emptyTitle="No SSH keys yet"
      emptyHint="Create a key for the servers and private repositories you manage."
      create={{
        endpoint: "/ssh-keys",
        label: "Add SSH Key",
        title: "Add SSH Key",
        description:
          "Leave the private key empty to generate a new Ed25519 key, or paste an existing private key.",
        submitLabel: "Save key",
        successMessage: "SSH key created",
        errorMessage: "Could not save this SSH key. Check the fields and try again.",
        fields: [
          { name: "name", label: "Name", kind: "text", required: true, maxLength: 100 },
          {
            name: "private_key",
            label: "Private key (leave empty to generate a new key)",
            kind: "textarea",
            mono: true,
            placeholder: "-----BEGIN OPENSSH PRIVATE KEY-----",
          },
        ],
      }}
      deleteSpec={{
        noun: "SSH key",
        endpointForId: (id) => `/ssh-keys/${encodeURIComponent(id)}/delete`,
        confirmText: (name) => `Delete the SSH key ${name}?`,
        successMessage: "SSH key deleted",
        errorMessage: "Could not delete this SSH key.",
      }}
      renderItem={(item, _index, deleteButton) => {
        const created = dateField(item, "createdAt", "created_at", "createdEpoch", "created");
        return (
          <Row aside={deleteButton}>
            <Name>{text(item, "name", "title") || "Untitled"}</Name>
            <Subfields
              values={[
                text(item, "description"),
                text(item, "publicKey", "public_key"),
                created ? `Created ${created}` : "",
              ]}
            />
          </Row>
        );
      }}
    />
  );
}

const AI_ADDRESSES = [
  { value: "https://api.openai.com/v1", label: "OpenAI" },
  { value: "https://api.anthropic.com/v1", label: "Anthropic" },
  { value: "https://generativelanguage.googleapis.com/v1beta/openai", label: "Google Gemini" },
  { value: "https://api.mistral.ai/v1", label: "Mistral" },
  { value: "https://api.cohere.ai/v2", label: "Cohere" },
  { value: "https://openrouter.ai/api/v1", label: "OpenRouter" },
  { value: "https://api.deepinfra.com/v1/openai", label: "DeepInfra" },
  { value: "https://api.perplexity.ai", label: "Perplexity" },
  { value: "https://api.z.ai/api/paas/v4", label: "Z.AI" },
  { value: "https://api.minimax.io/v1", label: "MiniMax" },
  { value: "http://localhost:11434", label: "Ollama on this server" },
];

export function AiPage() {
  return (
    <SettingsShell
      endpoint="/api/settings/ai-assistants"
      queryKey="settings-ai-assistants"
      itemKeys={["ai", "configs", "assistants", "aiConfigs"]}
      icon={Bot}
      title="AI Settings"
      description="Manage your AI configurations"
      emptyTitle="No assistants yet"
      emptyHint="Add an assistant to explain logs and suggest services."
      create={{
        endpoint: "/ai",
        label: "Add AI",
        title: "Add an assistant",
        description: "An assistant explains logs and suggests services.",
        submitLabel: "Add assistant",
        successMessage: "AI assistant created",
        errorMessage: "Could not add this assistant. Check the fields and try again.",
        fields: [
          { name: "name", label: "Name", kind: "text", required: true, maxLength: 100 },
          {
            name: "url",
            label: "Address",
            kind: "url",
            required: true,
            placeholder: "https://api.openai.com/v1",
            options: AI_ADDRESSES,
          },
          {
            name: "key",
            label: "API key",
            kind: "password",
            hint: "Ollama needs none.",
          },
          {
            name: "model",
            label: "Model",
            kind: "text",
            maxLength: 200,
            hint: "Leave it empty to choose from a list.",
          },
          { name: "enabled", label: "Switched on", kind: "checkbox", checkedByDefault: true },
        ],
      }}
      deleteSpec={{
        noun: "assistant",
        endpointForId: (id) => `/ai/${encodeURIComponent(id)}/delete`,
        confirmText: (name) => `Delete the assistant ${name}?`,
        successMessage: "AI assistant deleted",
        errorMessage: "Could not delete this assistant.",
      }}
      renderItem={(item, _index, deleteButton) => {
        const id = text(item, "id", "aiId", "assistantId");
        return (
          <Row
            aside={
              id || deleteButton ? (
                <div className="flex items-center gap-2">
                  {id ? (
                    <Button asChild variant="outline" size="sm">
                      <Link to={`/settings/ai/${encodeURIComponent(id)}/models` as any}>Models</Link>
                    </Button>
                  ) : null}
                  {deleteButton}
                </div>
              ) : undefined
            }
          >
            <Name>{text(item, "name", "title") || "Untitled"}</Name>
            <Subfields
              values={[
                text(item, "model") || "No model yet",
                text(item, "url", "apiUrl", "api_url", "address", "endpoint"),
                boolField(item, "enabled", "isEnabled", "is_enabled") === false ? "off" : "",
              ]}
            />
          </Row>
        );
      }}
    />
  );
}

export function TagsPage() {
  return (
    <SettingsShell
      endpoint="/api/settings/tags"
      queryKey="settings-tags"
      itemKeys={["tags"]}
      icon={Tags}
      title="Tags"
      description="Create and manage tags to organize your projects"
      emptyTitle="No tags yet. Create your first tag to start organizing projects."
      create={{
        endpoint: "/tags",
        label: "Add Tag",
        title: "New tag",
        submitLabel: "Create tag",
        successMessage: "Tag created",
        errorMessage: "Could not create this tag. Check the fields and try again.",
        fields: [
          { name: "name", label: "Name", kind: "text", required: true, maxLength: 100 },
          { name: "color", label: "Color", kind: "color", required: true, defaultValue: "#3b82f6" },
        ],
      }}
      deleteSpec={{
        noun: "tag",
        endpointForId: (id) => `/tags/${encodeURIComponent(id)}/delete`,
        confirmText: (name) => `Delete the tag ${name}? The projects stay.`,
        successMessage: "Tag deleted",
        errorMessage: "Could not delete this tag.",
      }}
      renderItem={(item, _index, deleteButton) => {
        const color = text(item, "color");
        return (
          <Row aside={deleteButton}>
            <span
              className="inline-flex w-fit items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs font-medium"
              style={
                color.startsWith("#")
                  ? { borderColor: `${color}59`, backgroundColor: `${color}1a` }
                  : undefined
              }
            >
              {color.startsWith("#") && (
                <span
                  aria-hidden
                  className="size-2 shrink-0 rounded-full"
                  style={{ backgroundColor: color }}
                />
              )}
              <span className="font-semibold">{text(item, "name", "title") || "Untitled"}</span>
            </span>
            <Subfields values={[color]} />
          </Row>
        );
      }}
    />
  );
}

export function CertificatesPage() {
  const serversQuery = useQuery({
    queryKey: ["settings-certificates-servers"],
    queryFn: () => apiGet("/api/servers"),
  });
  const serverOptions = asItems(serversQuery.data, "servers")
    .filter((server) => {
      const type = text(server, "serverType", "type");
      if (type && type !== "deploy") return false;
      if (boolField(server, "watched") === true) return false;
      return !!text(server, "id", "serverId");
    })
    .map((server) => ({
      value: text(server, "id", "serverId"),
      label: text(server, "name") || text(server, "id", "serverId"),
    }));

  return (
    <SettingsShell
      endpoint="/api/settings/certificates"
      queryKey="settings-certificates"
      itemKeys={["certificates", "certs"]}
      icon={ShieldCheck}
      title="Certificates"
      description="Create certificates in the Traefik directory"
      emptyTitle="No certificates yet"
      emptyHint="You don't have any certificates created."
      create={{
        endpoint: "/certificates",
        label: "Add Certificate",
        title: "Add a certificate",
        description: "Create certificates in the Traefik directory",
        submitLabel: "Add certificate",
        successMessage: "Certificate created",
        errorMessage: "Could not add this certificate. Check the fields and try again.",
        disableSubmit: serverOptions.length === 0,
        footerNote:
          serverOptions.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              {serversQuery.isPending ? (
                "Loading servers…"
              ) : (
                <>
                  No server available for this certificate.{" "}
                  <a href="/servers" className="underline underline-offset-4">
                    Add a server
                  </a>{" "}
                  first.
                </>
              )}
            </p>
          ) : undefined,
        fields: [
          { name: "name", label: "Name", kind: "text", required: true, maxLength: 100 },
          { name: "server", label: "Server", kind: "select", required: true, options: serverOptions },
          {
            name: "chain",
            label: "Certificate chain (PEM)",
            kind: "textarea",
            required: true,
            mono: true,
            placeholder: "-----BEGIN CERTIFICATE-----",
          },
          { name: "key", label: "Private key (PEM)", kind: "textarea", required: true, mono: true },
        ],
      }}
      deleteSpec={{
        noun: "certificate",
        endpointForId: (id) => `/certificates/${encodeURIComponent(id)}/delete`,
        confirmText: () => "Delete this certificate? Domains that use it stop working over HTTPS.",
        successMessage: "Certificate deleted",
        errorMessage: "Could not delete this certificate.",
      }}
      renderItem={(item, _index, deleteButton) => {
        const expires = dateField(
          item,
          "expires",
          "expiry",
          "expiresAt",
          "expiryDate",
          "notAfter",
          "validUntil",
          "expiration"
        );
        const expiryMs = epochMs(
          field(
            item,
            "expires",
            "expiry",
            "expiresAt",
            "expiryDate",
            "notAfter",
            "validUntil",
            "expiration"
          )
        );
        const status = text(item, "status", "expiryStatus", "expirationStatus", "state");
        const expired =
          status.toLowerCase().includes("expired") ||
          (status === "" && expiryMs !== undefined && expiryMs < Date.now());
        const commonName = text(item, "commonName", "cn", "CN");
        return (
          <Row
            aside={
              status || expired || deleteButton ? (
                <div className="flex items-center gap-2">
                  {status || expired ? (
                    <Badge variant={expired ? "destructive" : "outline"}>{status || "expired"}</Badge>
                  ) : null}
                  {deleteButton}
                </div>
              ) : undefined
            }
          >
            <Name>{text(item, "name", "title") || "Untitled"}</Name>
            <Subfields
              values={[
                text(item, "domains", "domain", "names", "subjectAlternativeNames", "sans"),
                commonName ? `CN: ${commonName}` : "",
                text(item, "serverName", "server", "server_name"),
                expires ? `Expires: ${expires}` : "",
                boolField(item, "autoRenew", "auto_renew") ? "Auto-renewal enabled" : "",
              ]}
            />
          </Row>
        );
      }}
    />
  );
}
