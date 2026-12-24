import { Fingerprint } from "lucide-react";
import { useEffect, useState } from "react";
import { Logo } from "@/components/Logo";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { login } from "@/lib/api";

function base64UrlToBytes(text: string): Uint8Array<ArrayBuffer> {
  const padded = text
    .replaceAll("-", "+")
    .replaceAll("_", "/")
    .padEnd(Math.ceil(text.length / 4) * 4, "=");
  const binary = atob(padded);
  return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}

function bytesToBase64Url(buffer: ArrayBuffer): string {
  let binary = "";
  for (const byte of new Uint8Array(buffer)) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

export function LoginPage() {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [passkeyOk, setPasskeyOk] = useState(false);
  const [passkeyBusy, setPasskeyBusy] = useState(false);
  const [passkeyMsg, setPasskeyMsg] = useState<string | null>(null);
  const [invitation] = useState(() => new URLSearchParams(window.location.search).get("invitation") ?? "");
  const successUrl = invitation ? `/invitation?token=${encodeURIComponent(invitation)}` : "/";

  useEffect(() => {
    setPasskeyOk(!!window.PublicKeyCredential);
    void (async () => {
      const r = await fetch("/api/me", { credentials: "same-origin" }).catch(() => null);
      if (r && r.ok && !r.url.includes("/login")) {
        window.location.href = "/";
        return;
      }
      const s = await fetch("/setup", { credentials: "same-origin" }).catch(() => null);
      if (s && s.url.includes("/setup")) window.location.href = "/setup";
    })();
  }, []);

  const submit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const data = new FormData(e.currentTarget);
    const ok = await login(String(data.get("email")), String(data.get("password"))).catch(() => false);
    setBusy(false);
    if (ok) {
      window.location.href = successUrl;
    } else {
      setError("Invalid email or password.");
    }
  };

  const passkeyLogin = async () => {
    setPasskeyBusy(true);
    setPasskeyMsg(null);
    try {
      const startRes = await fetch("/login/passkey/start", { method: "POST", credentials: "same-origin" });
      const options = await startRes.json().catch(() => null);
      if (!startRes.ok || !options || typeof options.challenge !== "string") {
        throw new Error(
          typeof options?.error === "string" && options.error ? options.error : "Passkey sign-in is unavailable right now.",
        );
      }
      const allowCredentials = Array.isArray(options.allowCredentials)
        ? options.allowCredentials.flatMap((cred: { id?: unknown } | null | undefined) => {
            const id = cred?.id;
            return typeof id === "string" ? [{ type: "public-key" as const, id: base64UrlToBytes(id) }] : [];
          })
        : [];
      const credential = await navigator.credentials.get({
        publicKey: {
          challenge: base64UrlToBytes(options.challenge),
          allowCredentials,
          userVerification:
            options.userVerification === "required" || options.userVerification === "discouraged"
              ? options.userVerification
              : "preferred",
          ...(typeof options.rpId === "string" ? { rpId: options.rpId } : {}),
          ...(typeof options.timeout === "number" ? { timeout: options.timeout } : {}),
        },
      });
      const response = (credential as PublicKeyCredential | null)?.response as
        | AuthenticatorAssertionResponse
        | undefined;
      if (!credential || !response?.signature) {
        throw new Error("Passkey sign-in was cancelled, or no passkey was found.");
      }
      const res = await fetch("/login/passkey", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: credential.id,
          client: bytesToBase64Url(response.clientDataJSON),
          data: bytesToBase64Url(response.authenticatorData),
          signature: bytesToBase64Url(response.signature),
          invitation,
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        throw new Error(typeof data?.error === "string" && data.error ? data.error : "Passkey sign-in failed. Try again.");
      }
      const next =
        typeof data?.next === "string" && data.next.startsWith("/") && !data.next.startsWith("//") ? data.next : null;
      // A 2FA challenge must finish first; its stored destination already carries the invitation.
      window.location.href = next && next !== "/" ? next : successUrl;
    } catch (e) {
      setPasskeyMsg(
        e instanceof DOMException && e.name === "NotAllowedError"
          ? "Cancelled, or no passkey was found."
          : e instanceof Error && e.message
            ? e.message
            : "Passkey sign-in failed. Try again.",
      );
    } finally {
      setPasskeyBusy(false);
    }
  };

  return (
    <div className="container relative flex min-h-svh w-full flex-col items-center justify-center lg:grid lg:max-w-none lg:grid-cols-2 lg:px-0">
      <div className="relative hidden h-full flex-col p-10 text-foreground lg:flex" style={{ background: "hsl(var(--muted))" }}>
        <div className="flex items-center gap-4">
          <Logo className="size-10" />
          <span className="text-lg font-medium">OpenDeploy</span>
        </div>
        <p className="mt-auto text-lg">“The Open Source alternative to Netlify, Vercel, Heroku.”</p>
      </div>
      <div className="flex min-h-svh w-full flex-col lg:min-h-0">
        <div className="mx-auto flex w-full max-w-lg flex-1 flex-col justify-center space-y-6 px-4 py-8">
          <div className="flex flex-col space-y-2 text-center">
            <h1 className="flex flex-row items-center justify-center gap-2 text-2xl font-semibold tracking-tight">
              <Logo className="size-12" />
              Sign in
            </h1>
            <p className="text-sm text-muted-foreground">Enter your email and password to sign in</p>
          </div>
          {error && (
            <div role="alert" className="my-2 rounded-lg border border-destructive/25 bg-destructive/10 px-3 py-2 text-[13px]">
              {error}
            </div>
          )}
          <form className="space-y-4" onSubmit={(e) => void submit(e)}>
            <label className="flex flex-col gap-1.5 text-sm font-medium">
              Email
              <Input name="email" type="email" placeholder="john@example.com" required />
            </label>
            <label className="flex flex-col gap-1.5 text-sm font-medium">
              Password
              <Input name="password" type="password" placeholder="Enter your password" required />
            </label>
            <Button type="submit" className="w-full" disabled={busy}>
              {busy ? "Logging in..." : "Login"}
            </Button>
          </form>
          {passkeyOk && (
            <>
              <Button
                type="button"
                variant="outline"
                className="mt-4 w-full"
                disabled={passkeyBusy}
                onClick={() => void passkeyLogin()}
              >
                <Fingerprint className="size-4" /> {passkeyBusy ? "Waiting for passkey..." : "Sign in with Passkey"}
              </Button>
              {passkeyMsg && (
                <p role="alert" className="text-center text-[13px] text-destructive">
                  {passkeyMsg}
                </p>
              )}
            </>
          )}
          <p className="text-center text-[13px] text-muted-foreground">
            Forgot your password? Reset it on the server with{" "}
            <code className="rounded bg-muted px-1 py-0.5 font-mono text-[12px]">opendeploy reset-password</code>
          </p>
        </div>
      </div>
    </div>
  );
}
