"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";
import SiteHeader from "../site-header";
import { getSupabaseAuthClient } from "../coordinator/auth-client";

export default function ForgotPasswordPage() {
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [sent, setSent] = useState(false);

  async function sendRecoveryEmail(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setSent(false);
    const auth = getSupabaseAuthClient();
    if (!auth) {
      setError("Password recovery is unavailable until Supabase Auth is configured.");
      return;
    }

    setBusy(true);
    try {
      const { error: recoveryError } = await auth.auth.resetPasswordForEmail(
        email.trim(),
        { redirectTo: `${window.location.origin}/reset-password` }
      );
      if (recoveryError) throw new Error(recoveryError.message);
      setSent(true);
    } catch (recoveryError) {
      setError(
        recoveryError instanceof Error
          ? recoveryError.message
          : "The recovery request could not be completed."
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="min-h-screen bg-stone-50 text-stone-900">
      <SiteHeader />
      <main className="mx-auto max-w-lg px-5 py-12 sm:px-6 sm:py-16">
        <p className="text-xs font-bold uppercase tracking-[0.16em] text-emerald-800">
          Account recovery
        </p>
        <h1 className="mt-2 text-3xl font-bold tracking-tight">
          Reset your password
        </h1>
        <p className="mt-2 text-sm leading-6 text-stone-600">
          Enter the email address on your account. If it is registered, Supabase
          will send a secure recovery link.
        </p>
        <form
          onSubmit={sendRecoveryEmail}
          className="mt-7 space-y-5 rounded-lg border border-stone-200 bg-white p-5 sm:p-7"
        >
          <label className="block text-sm font-semibold text-stone-800">
            Email address
            <input
              type="email"
              autoComplete="email"
              required
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              className="mt-1.5 w-full rounded-md border border-stone-300 px-3 py-2.5 text-sm font-normal outline-none focus:border-emerald-700 focus:ring-2 focus:ring-emerald-700/15"
            />
          </label>
          {error && (
            <p role="alert" className="rounded-md bg-rose-50 p-3 text-sm text-rose-900">
              {error}
            </p>
          )}
          {sent && (
            <p role="status" className="rounded-md bg-emerald-50 p-3 text-sm text-emerald-900">
              If an account is registered with that address, a recovery link is on its way.
            </p>
          )}
          <button
            type="submit"
            disabled={busy}
            className="w-full rounded-md bg-emerald-800 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-900 disabled:opacity-60"
          >
            {busy ? "Sending…" : "Send recovery link"}
          </button>
          <p className="text-center text-sm text-stone-600">
            Remembered your password?{" "}
            <Link href="/login" className="font-semibold text-emerald-800 underline">
              Back to sign in
            </Link>
          </p>
        </form>
      </main>
    </div>
  );
}
