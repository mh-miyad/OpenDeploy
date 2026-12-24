import { useSearch } from "@tanstack/react-router";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Logo } from "@/components/Logo";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { apiPost } from "@/lib/api";

function AuthSplit({ children }: { children: ReactNode }) {
  return (
    <div className="container relative flex min-h-svh w-full flex-col items-center justify-center lg:grid lg:max-w-none lg:grid-cols-2 lg:px-0">
      <div className="relative hidden h-full flex-col p-10 text-foreground lg:flex" style={{ background: "hsl(var(--muted))" }}>
        <a href="/" className="flex items-center gap-4">
          <Logo className="size-10" />
          <span className="text-lg font-medium">OpenDeploy</span>
        </a>
        <p className="mt-auto text-lg">“The Open Source alternative to Netlify, Vercel, Heroku.”</p>
      </div>
      <div className="flex min-h-svh w-full flex-col lg:min-h-0">
        <div className="mx-auto flex w-full max-w-lg flex-1 flex-col justify-center space-y-6 px-4 py-8">{children}</div>
      </div>
    </div>
  );
}

// Maud form errors come back as a full HTML error page whose message sits in a role="alert" element.
async function maudError(res: Response, fallback: string): Promise<string> {
  const text = await res.text().catch(() => "");
  if (!text) return fallback;
  try {
    const doc = new DOMParser().parseFromString(text, "text/html");
    const el = doc.querySelector('[role="alert"]') ?? doc.querySelector(".error");
    const msg = el?.textContent?.trim();
    if (msg) return msg;
  } catch {
    return fallback;
  }
  return fallback;
}

function succeeded(res: Response, ownPath: string): boolean {
  if (res.ok) return true;
  try {
    return !new URL(res.url).pathname.startsWith(ownPath);
  } catch {
    return false;
  }
}

function errorBanner(error: string | null) {
  if (!error) return null;
  return (
    <div role="alert" className="my-2 rounded-lg border border-destructive/25 bg-destructive/10 px-3 py-2 text-[13px]">
      {error}
    </div>
  );
}

export function SetupPage() {
  const search = useSearch({ strict: false }) as { token?: unknown };
  const urlToken = typeof search.token === "string" ? search.token : "";
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const data = new FormData(e.currentTarget);
    const body = new URLSearchParams({
      name: String(data.get("name") ?? ""),
      email: String(data.get("email") ?? ""),
      password: String(data.get("password") ?? ""),
      confirm_password: String(data.get("confirm_password") ?? ""),
      setup_token: String(data.get("setup_token") ?? urlToken),
    });
    try {
      const res = await apiPost("/setup", body);
      if (succeeded(res, "/setup")) {
        window.location.href = "/";
        return;
      }
      setError(await maudError(res, "Could not set up the server. Check your details and try again."));
    } catch {
      setError("Could not set up the server. Check your details and try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthSplit>
      <div className="flex flex-col space-y-2 text-center">
        <h1 className="flex flex-row items-center justify-center gap-2 text-2xl font-semibold tracking-tight">
          <Logo className="size-12" />
          Setup
        </h1>
        <p className="text-sm text-muted-foreground">Create the admin account for this instance.</p>
      </div>
      {errorBanner(error)}
      <form className="space-y-4" onSubmit={(e) => void submit(e)}>
        {!urlToken ? (
          <label className="flex flex-col gap-1.5 text-sm font-medium">
            Setup token
            <Input name="setup_token" type="password" placeholder="Setup token" autoComplete="off" required />
          </label>
        ) : (
          <input type="hidden" name="setup_token" value={urlToken} />
        )}
        <label className="flex flex-col gap-1.5 text-sm font-medium">
          First Name
          <Input name="name" placeholder="John" autoComplete="given-name" required />
        </label>
        <label className="flex flex-col gap-1.5 text-sm font-medium">
          Email
          <Input name="email" type="email" placeholder="email@dokploy.com" autoComplete="username" required />
        </label>
        <label className="flex flex-col gap-1.5 text-sm font-medium">
          Password
          <Input name="password" type="password" placeholder="Password" autoComplete="new-password" minLength={8} required />
        </label>
        <label className="flex flex-col gap-1.5 text-sm font-medium">
          Confirm Password
          <Input name="confirm_password" type="password" placeholder="Password" autoComplete="new-password" minLength={8} required />
        </label>
        <Button type="submit" className="w-full" disabled={busy}>
          {busy ? "Registering..." : "Register"}
        </Button>
      </form>
    </AuthSplit>
  );
}

interface InvitationInfo {
  email: string;
  organization: string;
  hasAccount: boolean;
  expired: boolean;
}

type InviteState = { status: "loading" } | { status: "gone" } | { status: "ready"; info: InvitationInfo };

function parseInvitation(data: unknown): InvitationInfo | null {
  if (!data || typeof data !== "object") return null;
  const d = data as Record<string, unknown>;
  const email = typeof d.email === "string" ? d.email : "";
  const org = d.organization;
  const organization =
    typeof org === "string" ? org : org && typeof org === "object" && typeof (org as { name?: unknown }).name === "string" ? ((org as { name: string }).name) : "";
  const hasAccount = Boolean(d.hasAccount ?? d.has_account ?? d.userAlreadyExists ?? false);
  const expired = Boolean(d.expired ?? false);
  if (!email && !hasAccount) return null;
  return { email, organization, hasAccount, expired };
}

export function InvitationPage() {
  const search = useSearch({ strict: false }) as { token?: unknown };
  const token = typeof search.token === "string" ? search.token : "";
  const [state, setState] = useState<InviteState>(() => (token ? { status: "loading" } : { status: "gone" }));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!token) return;
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch(`/api/invitations/${encodeURIComponent(token)}`, { credentials: "same-origin" });
        if (!res.ok) throw new Error("gone");
        const data: unknown = await res.json().catch(() => null);
        const info = parseInvitation(data);
        if (!cancelled) setState(info && !info.expired ? { status: "ready", info } : { status: "gone" });
      } catch {
        if (!cancelled) setState({ status: "gone" });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [token]);

  const info = state.status === "ready" ? state.info : null;
  const subtext =
    state.status === "loading"
      ? "Checking your invitation..."
      : info?.organization
        ? `Create your account to join ${info.organization}.`
        : "Create your account to join the organization.";

  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!info) return;
    setBusy(true);
    setError(null);
    const data = new FormData(e.currentTarget);
    const body = new URLSearchParams({
      token,
      name: String(data.get("name") ?? ""),
      email: info.email,
      password: String(data.get("password") ?? ""),
      confirm_password: String(data.get("confirm_password") ?? ""),
    });
    try {
      const res = await apiPost("/invitation", body);
      if (succeeded(res, "/invitation")) {
        window.location.href = "/";
        return;
      }
      setError(await maudError(res, "Could not create your account. Check your details and try again."));
    } catch {
      setError("Could not create your account. Check your details and try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthSplit>
      <div className="flex flex-col space-y-2 text-center">
        <h1 className="flex flex-row items-center justify-center gap-2 text-2xl font-semibold tracking-tight">
          <Logo className="size-12" />
          Accept invitation
        </h1>
        <p className="text-sm text-muted-foreground">{subtext}</p>
      </div>
      {errorBanner(error)}
      {state.status === "loading" && <p className="text-center text-sm text-muted-foreground">Checking your invitation...</p>}
      {state.status === "gone" && (
        <div className="rounded-lg border bg-muted/50 px-4 py-6 text-center text-sm text-muted-foreground">
          This invitation has expired or was already used.
        </div>
      )}
      {info?.hasAccount && (
        <>
          <Alert>
            <AlertTitle className="font-bold">Valid Invitation!</AlertTitle>
            <AlertDescription>
              We detected that you already have an account with this email. Please sign in to accept the invitation.
            </AlertDescription>
          </Alert>
          <Button asChild className="w-full">
            <a href={`/login?invitation=${encodeURIComponent(token)}`}>Sign In</a>
          </Button>
        </>
      )}
      {info && !info.hasAccount && (
        <form className="space-y-4" onSubmit={(e) => void submit(e)}>
          <input type="hidden" name="token" value={token} />
          <label className="flex flex-col gap-1.5 text-sm font-medium">
            Email
            <Input name="email" type="email" placeholder="Email" value={info.email} disabled />
            <input type="hidden" name="email" value={info.email} />
          </label>
          <label className="flex flex-col gap-1.5 text-sm font-medium">
            First Name
            <Input name="name" placeholder="John" autoComplete="given-name" required />
          </label>
          <label className="flex flex-col gap-1.5 text-sm font-medium">
            Password
            <Input name="password" type="password" placeholder="Password" autoComplete="new-password" minLength={8} required />
          </label>
          <label className="flex flex-col gap-1.5 text-sm font-medium">
            Confirm Password
            <Input name="confirm_password" type="password" placeholder="Confirm Password" autoComplete="new-password" minLength={8} required />
          </label>
          <Button type="submit" className="w-full" disabled={busy}>
            {busy ? "Registering..." : "Register"}
          </Button>
        </form>
      )}
    </AuthSplit>
  );
}
