"use client";

import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import { KeyRound, Loader2, RefreshCw, ShieldCheck } from "lucide-react";

export default function WorkspaceBootstrap({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false);
  const [needsPassword, setNeedsPassword] = useState(false);
  const [configError, setConfigError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);

  const establishWorkspace = useCallback(async () => {
    setError(null);
    setConfigError(false);
    try {
      const response = await fetch("/api/auth/workspace", {
        method: "GET",
        cache: "no-store",
        credentials: "same-origin",
      });
      const body = await response.json().catch(() => null) as
        | { ok?: boolean; requiresPassword?: boolean; error?: { code?: string; message?: string } }
        | null;
      if (response.status === 401 && body?.requiresPassword) {
        setNeedsPassword(true);
        return;
      }
      if (response.status === 503 && body?.error?.code === "ACCESS_CONTROL_NOT_CONFIGURED") {
        setConfigError(true);
        setError(body.error.message || "BoliNote access control is not configured.");
        return;
      }
      if (!response.ok || body?.ok !== true) throw new Error(body?.error?.message || "Workspace could not be initialized.");
      setNeedsPassword(false);
      setReady(true);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not establish a private workspace.");
    }
  }, []);

  useEffect(() => {
    void establishWorkspace();
  }, [establishWorkspace]);

  const unlock = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/auth/unlock", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ password }),
      });
      const body = await response.json().catch(() => null) as
        | { ok?: boolean; error?: { message?: string } }
        | null;
      if (!response.ok || body?.ok !== true) throw new Error(body?.error?.message || "Could not unlock BoliNote.");
      setPassword("");
      await establishWorkspace();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not unlock BoliNote.");
    } finally {
      setBusy(false);
    }
  };

  if (ready) return children;

  return (
    <main className="relative z-10 grid min-h-dvh place-items-center px-5">
      <div className="w-full max-w-sm rounded-xl border border-night-700 bg-night-900 p-6 shadow-sm">
        <div className="mx-auto grid h-12 w-12 place-items-center rounded-2xl border border-indigo-400/20 bg-indigo-400/10 text-indigo-200">
          {needsPassword ? <KeyRound className="h-5 w-5" aria-hidden="true" /> : configError ? <ShieldCheck className="h-5 w-5" aria-hidden="true" /> : <Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" />}
        </div>
        <h1 className="mt-4 text-center text-lg font-semibold text-slate-100">
          {needsPassword ? "Unlock BoliNote" : configError ? "Workspace setup required" : "Preparing your private workspace"}
        </h1>
        <p className="mt-2 text-center text-sm leading-6 text-slate-400">
          {needsPassword
            ? "Enter the workspace access password provided by your BoliNote administrator."
            : configError
              ? "The hosted app is closed until access control is configured."
              : error || "Preparing a private browser session…"}
        </p>

        {needsPassword && (
          <form onSubmit={unlock} className="mt-5 space-y-3">
            <label htmlFor="workspace-password" className="block text-xs font-medium text-slate-400">Workspace password</label>
            <input
              id="workspace-password"
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              required
              disabled={busy}
              className="w-full rounded-xl border border-night-700 bg-night-850 px-3 py-2.5 text-sm text-slate-100 focus:border-indigo-500/60 focus:outline-none disabled:opacity-60"
            />
            {error && <p role="alert" className="text-xs leading-5 text-rose-300">{error}</p>}
            <button
              type="submit"
              disabled={busy || !password}
              className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
            >
              {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
              Unlock workspace
            </button>
          </form>
        )}

        {configError && (
          <div className="mt-5 rounded-xl border border-amber-500/25 bg-amber-500/5 p-3 text-xs leading-5 text-amber-200">
            Set <code className="rounded bg-black/20 px-1">BOLINOTE_ACCESS_PASSWORD</code> to a random value with at least 16 characters, then restart the hosted app.
          </div>
        )}

        {!needsPassword && !configError && error && (
          <button
            type="button"
            onClick={() => void establishWorkspace()}
            className="mt-4 inline-flex w-full items-center justify-center gap-2 rounded-lg border border-night-600 bg-night-800 px-4 py-2 text-sm font-medium text-slate-300 hover:border-indigo-500/50"
          >
            <RefreshCw className="h-4 w-4" aria-hidden="true" /> Retry
          </button>
        )}
      </div>
    </main>
  );
}
