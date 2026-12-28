import { useQuery } from "@tanstack/react-query";
import { Link, useParams } from "@tanstack/react-router";
import { Bell, Loader2, Send, Trash2 } from "lucide-react";
import { useState } from "react";
import { PageFrame } from "@/components/layout/AppShell";
import { ProviderIcon } from "@/components/icons/ProviderIcon";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { apiGet, apiPost } from "@/lib/api";

type Item = Record<string, any>;

interface ChannelDef {
  id: string;
  label: string;
}

const CHANNELS: ChannelDef[] = [
  { id: "email", label: "Email (SMTP)" },
  { id: "telegram", label: "Telegram" },
  { id: "discord", label: "Discord" },
  { id: "slack", label: "Slack" },
  { id: "teams", label: "Microsoft Teams" },
  { id: "mattermost", label: "Mattermost" },
  { id: "lark", label: "Lark" },
  { id: "gotify", label: "Gotify" },
  { id: "ntfy", label: "ntfy" },
  { id: "pushover", label: "Pushover" },
  { id: "resend", label: "Resend" },
  { id: "custom", label: "Custom webhook" },
];

type FieldKind = "text" | "optional" | "secret" | "optionalSecret" | "url" | "mails" | "headers" | "number";

interface FieldDef {
  name: string;
  label: string;
  type: FieldKind;
  required: boolean;
  min?: number;
  max?: number;
  defaultValue?: string;
}

const FIELD_DEFS: Record<string, FieldDef[]> = {
  email: [
    { name: "smtpServer", label: "SMTP server", type: "text", required: true },
    { name: "smtpPort", label: "Port (587 with STARTTLS, 465 with TLS)", type: "number", required: true, min: 1, max: 65535, defaultValue: "587" },
    { name: "username", label: "User", type: "optional", required: false },
    { name: "password", label: "Password", type: "optionalSecret", required: false },
    { name: "fromAddress", label: "From", type: "text", required: true },
    { name: "toAddress", label: "To, one address per line", type: "mails", required: true },
  ],
  telegram: [
    { name: "botToken", label: "Bot token", type: "secret", required: true },
    { name: "chatId", label: "Chat ID", type: "text", required: true },
    { name: "messageThreadId", label: "Topic ID, for groups with topics", type: "optional", required: false },
  ],
  discord: [
    { name: "webhookUrl", label: "Webhook address", type: "url", required: true },
  ],
  slack: [
    { name: "webhookUrl", label: "Webhook address", type: "url", required: true },
    { name: "channel", label: "Channel", type: "optional", required: false },
  ],
  teams: [
    { name: "webhookUrl", label: "Webhook address", type: "url", required: true },
  ],
  mattermost: [
    { name: "webhookUrl", label: "Webhook address", type: "url", required: true },
    { name: "channel", label: "Channel", type: "optional", required: false },
    { name: "username", label: "Shown sender", type: "optional", required: false },
  ],
  lark: [
    { name: "webhookUrl", label: "Webhook address", type: "url", required: true },
  ],
  gotify: [
    { name: "serverUrl", label: "Server address", type: "url", required: true },
    { name: "appToken", label: "App token", type: "secret", required: true },
    { name: "priority", label: "Priority", type: "number", required: true, min: 0, max: 10, defaultValue: "5" },
  ],
  ntfy: [
    { name: "serverUrl", label: "Server address", type: "url", required: true },
    { name: "topic", label: "Topic", type: "text", required: true },
    { name: "accessToken", label: "Access token", type: "optionalSecret", required: false },
    { name: "priority", label: "Priority", type: "number", required: true, min: 1, max: 5, defaultValue: "3" },
  ],
  pushover: [
    { name: "userKey", label: "User key", type: "secret", required: true },
    { name: "apiToken", label: "API token", type: "secret", required: true },
    { name: "priority", label: "Priority (2 repeats until confirmed)", type: "number", required: true, min: -2, max: 2, defaultValue: "0" },
    { name: "retry", label: "Repeat every (seconds), for priority 2", type: "number", required: true, min: 30, max: 10800, defaultValue: "60" },
    { name: "expire", label: "Stop after (seconds), for priority 2", type: "number", required: true, min: 30, max: 10800, defaultValue: "3600" },
  ],
  resend: [
    { name: "apiKey", label: "API key", type: "secret", required: true },
    { name: "fromAddress", label: "From", type: "text", required: true },
    { name: "toAddress", label: "To, one address per line", type: "mails", required: true },
  ],
  custom: [
    { name: "endpoint", label: "Address", type: "url", required: true },
    { name: "headers", label: "Headers, one per line, such as X-Token: abc", type: "headers", required: false },
  ],
};

const EVENTS: { id: string; label: string }[] = [
  { id: "appDeploy", label: "A deployment succeeded" },
  { id: "appBuildError", label: "A deployment failed" },
  { id: "databaseBackup", label: "A database backup finished or failed" },
  { id: "dokployBackup", label: "A backup of OpenDeploy itself finished or failed" },
  { id: "volumeBackup", label: "A volume backup finished or failed" },
  { id: "serverThreshold", label: "A server is overloaded or cannot be reached" },
  { id: "dockerCleanup", label: "The nightly Docker clean-up ran" },
  { id: "dokployRestart", label: "OpenDeploy started" },
];

const DEFAULT_NEW_EVENTS = ["appBuildError", "databaseBackup", "volumeBackup", "serverThreshold"];

function channelLabel(kind: string): string {
  return CHANNELS.find((c) => c.id === kind)?.label ?? kind;
}

function itemsOf(data: any): Item[] {
  if (Array.isArray(data)) return data.filter((row) => row && typeof row === "object");
  if (Array.isArray(data?.items)) return data.items;
  if (Array.isArray(data?.notifications)) return data.notifications;
  return [];
}

function useNotificationsQuery() {
  return useQuery({
    queryKey: ["settings-notifications"],
    queryFn: () => apiGet("/api/settings/notifications"),
  });
}

function itemId(item: Item): string {
  const value = item.id ?? item.notificationId;
  return value === undefined || value === null ? "" : String(value);
}

function itemName(item: Item): string {
  return typeof item.name === "string" && item.name ? item.name : "Unnamed";
}

function itemKind(item: Item): string {
  const value = item.kind ?? item.notificationType ?? item.type ?? item.channel;
  return value === undefined || value === null ? "" : String(value);
}

function itemLabel(item: Item): string {
  const label = item.label ?? item.kindLabel;
  if (typeof label === "string" && label) return label;
  const kind = itemKind(item);
  return kind ? channelLabel(kind) : "Notification";
}

function eventIdsOf(item: Item): string[] {
  const fromArray = Array.isArray(item.events)
    ? item.events
        .map((e: any) => (typeof e === "string" ? e : e?.id ?? e?.name))
        .filter((e: any) => typeof e === "string")
    : [];
  return EVENTS.filter((ev) => item[ev.id] === true || fromArray.includes(ev.id)).map((ev) => ev.id);
}

function eventLabelsOf(item: Item): string[] {
  const ids = eventIdsOf(item);
  if (ids.length > 0) return ids.map((id) => EVENTS.find((e) => e.id === id)?.label ?? id);
  if (Array.isArray(item.events)) {
    return item.events
      .map((e: any) => (typeof e === "string" ? e : e?.label ?? e?.id ?? e?.name))
      .filter((e: any) => typeof e === "string" && e);
  }
  return [];
}

function initialValuesFor(item: Item, kind: string): Record<string, string> {
  const source =
    item.settings && typeof item.settings === "object" && !Array.isArray(item.settings)
      ? item.settings
      : item.config && typeof item.config === "object" && !Array.isArray(item.config)
        ? item.config
        : item;
  const values: Record<string, string> = {};
  for (const field of FIELD_DEFS[kind] ?? []) {
    if (field.type === "secret" || field.type === "optionalSecret") continue;
    const raw = source[field.name];
    if (Array.isArray(raw)) values[field.name] = raw.map((v) => String(v)).join("\n");
    else if (raw && typeof raw === "object") {
      values[field.name] = Object.entries(raw as Record<string, unknown>)
        .map(([k, v]) => `${k}: ${v === undefined || v === null ? "" : String(v)}`)
        .join("\n");
    } else if (raw !== undefined && raw !== null) values[field.name] = String(raw);
    else if (field.defaultValue !== undefined) values[field.name] = field.defaultValue;
  }
  return values;
}

function seedValues(kind: string, initial?: Record<string, string>): Record<string, string> {
  const values: Record<string, string> = { ...(initial ?? {}) };
  for (const field of FIELD_DEFS[kind] ?? []) {
    if (values[field.name] === undefined && field.defaultValue !== undefined) {
      values[field.name] = field.defaultValue;
    }
  }
  return values;
}

async function postMaud(action: string, body: URLSearchParams) {
  const res = await apiPost(action, body);
  if (!res.ok || res.url.includes("/login")) throw new Error("request failed");
  return res;
}

function DeleteNotificationButton({
  name,
  withLabel = false,
  onDelete,
}: {
  name: string;
  withLabel?: boolean;
  onDelete: () => Promise<boolean>;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  const confirm = async () => {
    setBusy(true);
    const ok = await onDelete();
    setBusy(false);
    if (ok) setOpen(false);
  };

  return (
    <>
      {withLabel ? (
        <Button type="button" variant="destructive" disabled={busy} onClick={() => setOpen(true)}>
          <Trash2 className="size-4" /> Delete
        </Button>
      ) : (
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
      )}
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (!next && !busy) setOpen(false);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete notification</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">Delete {name}? Alerts stop being sent to it.</p>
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

interface NotificationFormProps {
  kind: string;
  onKindChange: (kind: string) => void;
  kindLocked?: boolean;
  initialName?: string;
  initialValues?: Record<string, string>;
  initialEvents?: string[];
  isEdit?: boolean;
  submitLabel: string;
  action: string;
}

function NotificationForm({
  kind,
  onKindChange,
  kindLocked = false,
  initialName,
  initialValues,
  initialEvents,
  isEdit = false,
  submitLabel,
  action,
}: NotificationFormProps) {
  const [name, setName] = useState(initialName ?? channelLabel(kind));
  const [values, setValues] = useState<Record<string, string>>(() => seedValues(kind, initialValues));
  const [events, setEvents] = useState<Set<string>>(() => new Set(initialEvents ?? DEFAULT_NEW_EVENTS));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fields = FIELD_DEFS[kind] ?? [];

  const changeKind = (next: string) => {
    if (name === "" || name === channelLabel(kind)) setName(channelLabel(next));
    setValues((prev) => seedValues(next, prev));
    onKindChange(next);
  };

  const setValue = (field: string, value: string) => {
    setValues((prev) => ({ ...prev, [field]: value }));
  };

  const toggleEvent = (id: string, on: boolean) => {
    setEvents((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  };

  const submit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const body = new URLSearchParams();
    body.set("name", name);
    for (const field of fields) {
      body.set(field.name, values[field.name] ?? field.defaultValue ?? "");
    }
    for (const event of events) body.set(event, "yes");
    setBusy(true);
    setError(null);
    try {
      await postMaud(action, body);
      window.location.href = "/settings/notifications";
    } catch {
      setBusy(false);
      setError("Could not save this notification. Check the fields and try again.");
    }
  };

  return (
    <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-4">
      {error && (
        <p role="alert" className="rounded-lg border border-destructive/25 bg-destructive/10 px-3 py-2 text-[13px]">
          {error}
        </p>
      )}

      <label htmlFor="notification-kind" className="flex flex-col gap-1.5 text-sm font-medium">
        Service
        <select
          id="notification-kind"
          value={kind}
          disabled={kindLocked}
          onChange={(e) => changeKind(e.target.value)}
          className="h-10 w-full rounded-lg border border-input bg-transparent px-3 py-2 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-input/30"
        >
          {CHANNELS.map((channel) => (
            <option key={channel.id} value={channel.id}>
              {channel.label}
            </option>
          ))}
        </select>
      </label>

      <label htmlFor="notification-name" className="flex flex-col gap-1.5 text-sm font-medium">
        Name
        <Input
          id="notification-name"
          name="name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          required
          maxLength={100}
          placeholder={channelLabel(kind)}
        />
      </label>

      {fields.map((field) => {
        const isSecret = field.type === "secret" || field.type === "optionalSecret";
        const required = field.required && !(isEdit && isSecret);
        const label = (
          <>
            {field.label}
            {isEdit && isSecret ? <span className="text-muted-foreground"> (empty keeps the saved one)</span> : null}
          </>
        );
        if (field.type === "mails" || field.type === "headers") {
          return (
            <label key={field.name} htmlFor={`notification-${field.name}`} className="flex flex-col gap-1.5 text-sm font-medium">
              {label}
              <Textarea
                id={`notification-${field.name}`}
                name={field.name}
                value={values[field.name] ?? ""}
                onChange={(e) => setValue(field.name, e.target.value)}
                required={required}
                spellCheck={false}
                className="min-h-20 font-mono text-[13px]"
              />
            </label>
          );
        }
        return (
          <label key={field.name} htmlFor={`notification-${field.name}`} className="flex flex-col gap-1.5 text-sm font-medium">
            {label}
            <Input
              id={`notification-${field.name}`}
              name={field.name}
              type={field.type === "url" ? "url" : isSecret ? "password" : field.type === "number" ? "number" : "text"}
              value={values[field.name] ?? ""}
              onChange={(e) => setValue(field.name, e.target.value)}
              required={required}
              min={field.type === "number" ? field.min : undefined}
              max={field.type === "number" ? field.max : undefined}
              autoCapitalize="off"
              autoComplete={isSecret ? "new-password" : "off"}
            />
          </label>
        );
      })}

      <fieldset className="flex flex-col gap-2">
        <legend className="text-sm font-medium">Tell me when</legend>
        <div className="flex flex-col gap-2 pt-1">
          {EVENTS.map((event) => (
            <label key={event.id} className="flex items-center gap-2 text-sm font-normal">
              <input
                type="checkbox"
                name={event.id}
                checked={events.has(event.id)}
                onChange={(e) => toggleEvent(event.id, e.target.checked)}
                className="size-4 accent-primary"
              />
              {event.label}
            </label>
          ))}
        </div>
      </fieldset>

      <div className="flex justify-end">
        <Button type="submit" disabled={busy}>
          {busy ? "Saving..." : submitLabel}
        </Button>
      </div>
    </form>
  );
}

export function NotificationsPage() {
  const { data, isPending, refetch } = useNotificationsQuery();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const items = itemsOf(data);

  const sendTest = async (item: Item) => {
    const id = itemId(item);
    if (!id) return;
    setBusyId(id);
    setStatus(null);
    setError(null);
    try {
      await postMaud(`/notifications/${id}/test`, new URLSearchParams());
      setStatus(`Test sent to ${itemName(item)}.`);
    } catch {
      setError(`Could not send a test to ${itemName(item)}.`);
    } finally {
      setBusyId(null);
    }
  };

  const deleteNotification = async (item: Item): Promise<boolean> => {
    const id = itemId(item);
    if (!id) return false;
    setStatus(null);
    setError(null);
    try {
      await postMaud(`/notifications/${id}/delete`, new URLSearchParams());
      setStatus(`Deleted ${itemName(item)}.`);
      await refetch();
      return true;
    } catch {
      setError(`Could not delete ${itemName(item)}.`);
      return false;
    }
  };

  return (
    <PageFrame>
      <div>
        <h1 className="flex items-center gap-2 text-xl font-semibold">
          <Bell className="size-6 self-center text-muted-foreground" />
          Notifications
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Add your providers to receive notifications, like Discord, Slack, Telegram, Teams, Email, Resend, Lark.
        </p>
      </div>

      <div className="flex flex-col gap-4 border-t pt-8">
        {status && <p className="text-sm text-emerald-500">{status}</p>}
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        {isPending ? (
          <div className="flex min-h-[25vh] items-center justify-center gap-2 text-sm text-muted-foreground">
            <span>Loading...</span>
            <Loader2 className="size-4 animate-spin" />
          </div>
        ) : items.length === 0 ? (
          <div className="flex min-h-[25vh] flex-col items-center justify-center gap-3">
            <Bell className="size-8 self-center text-muted-foreground" />
            <span className="text-center font-medium text-muted-foreground">No notifications yet</span>
            <span className="max-w-sm text-center text-sm text-muted-foreground">
              Nobody is told about anything yet. To send notifications it is required to set at least 1 provider.
            </span>
          </div>
        ) : (
          <ul className="flex flex-col gap-2">
            {items.map((item, index) => {
              const id = itemId(item);
              const label = itemLabel(item);
              const eventLabels = eventLabelsOf(item);
              return (
                <li
                  key={id || index}
                  className="flex w-full flex-wrap items-center justify-between gap-3 rounded-lg border bg-background px-4 py-3.5"
                >
                  <span className="flex min-w-0 items-center gap-3">
                    <span
                      aria-hidden
                      className="flex size-9 shrink-0 items-center justify-center rounded-lg border bg-muted text-sm font-semibold"
                    >
                      <ProviderIcon
                        id={itemKind(item)}
                        className="size-5"
                        fallback={(label.charAt(0) || "?").toUpperCase()}
                      />
                    </span>
                    <span className="flex min-w-0 flex-col gap-0.5">
                      <span className="truncate text-sm font-semibold">{itemName(item)}</span>
                      <span className="truncate text-xs text-muted-foreground">{label}</span>
                      {eventLabels.length > 0 && (
                        <span className="truncate text-xs text-muted-foreground">{eventLabels.join(", ")}</span>
                      )}
                    </span>
                  </span>
                  <span className="flex shrink-0 items-center gap-1">
                    {id ? (
                      <Button asChild variant="outline" size="sm">
                        <Link to={`/settings/notifications/${id}` as any}>Edit</Link>
                      </Button>
                    ) : null}
                    {id ? (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={busyId === id}
                        onClick={() => void sendTest(item)}
                      >
                        <Send className="size-3.5" />
                        {busyId === id ? "Sending..." : "Test"}
                      </Button>
                    ) : null}
                    {id ? <DeleteNotificationButton name={itemName(item)} onDelete={() => deleteNotification(item)} /> : null}
                  </span>
                </li>
              );
            })}
          </ul>
        )}

        <div className="flex justify-end">
          <Button asChild>
            <Link to={"/settings/notifications/new" as any}>+ Add Notification</Link>
          </Button>
        </div>
      </div>
    </PageFrame>
  );
}

export function NotificationNewPage() {
  const [kind, setKind] = useState("email");

  return (
    <PageFrame>
      <div>
        <h1 className="flex items-center gap-2 text-xl font-semibold">
          <ProviderIcon id={kind} className="size-6" fallback={<Bell className="size-6 text-muted-foreground" />} />
          Add {channelLabel(kind)}
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Choose a provider and tell OpenDeploy when to send it a message.
        </p>
      </div>

      <div className="border-t pt-6">
        <p className="mb-4 text-sm">
          <Link to={"/settings/notifications" as any} className="text-primary underline-offset-4 hover:underline">
            All notifications
          </Link>
        </p>
        <NotificationForm kind={kind} onKindChange={setKind} submitLabel="Add" action={`/notifications/new/${kind}`} />
      </div>
    </PageFrame>
  );
}

export function NotificationEditPage() {
  const { id } = useParams({ strict: false }) as { id?: string };
  const { data, isPending } = useNotificationsQuery();
  const [busyTest, setBusyTest] = useState(false);
  const [testStatus, setTestStatus] = useState<string | null>(null);
  const [testError, setTestError] = useState<string | null>(null);

  const item = id ? itemsOf(data).find((row) => itemId(row) === id) : undefined;
  const kind = item ? itemKind(item) : "";

  const sendTest = async () => {
    if (!id) return;
    setBusyTest(true);
    setTestStatus(null);
    setTestError(null);
    try {
      await postMaud(`/notifications/${id}/test`, new URLSearchParams());
      setTestStatus("Test sent. Check that it arrived.");
    } catch {
      setTestError("Could not send a test message.");
    } finally {
      setBusyTest(false);
    }
  };

  const deleteNotification = async (): Promise<boolean> => {
    if (!id) return false;
    try {
      await postMaud(`/notifications/${id}/delete`, new URLSearchParams());
      window.location.href = "/settings/notifications";
      return true;
    } catch {
      return false;
    }
  };

  return (
    <PageFrame>
      <div>
        <h1 className="flex items-center gap-2 text-xl font-semibold">
          <ProviderIcon
            id={kind || undefined}
            className="size-6"
            fallback={<Bell className="size-6 text-muted-foreground" />}
          />
          {item ? itemName(item) : "Notification"}
        </h1>
        {item && <p className="mt-1 text-sm text-muted-foreground">{itemLabel(item)}</p>}
      </div>

      <div className="border-t pt-6">
        <p className="mb-4 text-sm">
          <Link to={"/settings/notifications" as any} className="text-primary underline-offset-4 hover:underline">
            All notifications
          </Link>
        </p>

        {isPending ? (
          <div className="flex min-h-[25vh] items-center justify-center gap-2 text-sm text-muted-foreground">
            <span>Loading...</span>
            <Loader2 className="size-4 animate-spin" />
          </div>
        ) : !item || !id ? (
          <p className="py-10 text-center text-sm text-muted-foreground">Notification not found.</p>
        ) : (
          <div className="flex flex-col gap-8">
            <NotificationForm
              kind={kind}
              onKindChange={() => undefined}
              kindLocked
              initialName={itemName(item)}
              initialValues={initialValuesFor(item, kind)}
              initialEvents={eventIdsOf(item)}
              isEdit
              submitLabel="Save"
              action={`/notifications/${id}`}
            />

            <section className="flex flex-col gap-3 border-t pt-6">
              <h2 className="text-base font-semibold">Test</h2>
              {testStatus && <p className="text-sm text-emerald-500">{testStatus}</p>}
              {testError && (
                <p role="alert" className="text-sm text-destructive">
                  {testError}
                </p>
              )}
              <div className="flex flex-wrap items-center gap-2">
                <Button type="button" variant="outline" disabled={busyTest} onClick={() => void sendTest()}>
                  <Send className="size-4" />
                  {busyTest ? "Sending..." : "Send a test"}
                </Button>
                <span className="text-sm text-muted-foreground">Send a test message to this channel.</span>
              </div>
            </section>

            <section className="flex flex-wrap items-center justify-between gap-3 border-t border-destructive/25 pt-6">
              <div>
                <h2 className="text-base font-semibold text-destructive">Delete this notification</h2>
                <p className="mt-1 text-sm text-muted-foreground">Alerts stop being sent to it.</p>
              </div>
              <DeleteNotificationButton name={itemName(item)} withLabel onDelete={deleteNotification} />
            </section>
          </div>
        )}
      </div>
    </PageFrame>
  );
}
