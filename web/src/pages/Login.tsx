import { Fingerprint } from "lucide-react";
import { useEffect, useState } from "react";
import { Logo } from "@/components/Logo";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { login } from "@/lib/api";

export function LoginPage() {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [passkeyOk, setPasskeyOk] = useState(false);
  const [passkeyMsg, setPasskeyMsg] = useState<string | null>(null);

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
      window.location.href = "/";
    } else {
      setError("Invalid email or password.");
    }
  };

  return (
    <div className="container relative flex min-h-svh w-full flex-col items-center justify-center lg:grid lg:max-w-none lg:grid-cols-2 lg:px-0">
      <div className="relative hidden h-full flex-col p-10 text-foreground lg:flex" style={{ background: "hsl(var(--muted))" }}>
        <a href="/login" className="flex items-center gap-4">
          <Logo className="size-10" />
          <span className="text-lg font-medium">OpenDeploy</span>
        </a>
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
                onClick={() => setPasskeyMsg("Passkey sign-in is available on the classic login page.")}
              >
                <Fingerprint className="size-4" /> Sign in with Passkey
              </Button>
              {passkeyMsg && (
                <p className="text-center text-[13px] text-muted-foreground">
                  {passkeyMsg} <a className="underline" href="/login">Open classic login</a>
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
