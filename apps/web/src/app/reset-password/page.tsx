"use client";

import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import SiteHeader from "../site-header";
import { getSupabaseAuthClient } from "../coordinator/auth-client";

export default function ResetPasswordPage() {
  const router = useRouter();
  const authConfigured = Boolean(
    process.env.NEXT_PUBLIC_SUPABASE_URL &&
      process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY
  );
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [checking, setChecking] = useState(authConfigured);
  const [recoverySession, setRecoverySession] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(
    authConfigured
      ? ""
      : "Password recovery is unavailable until Supabase Auth is configured."
  );

  useEffect(() => {
    const auth = getSupabaseAuthClient();
    if (!auth) return;

    let active = true;
    auth.auth.getSession().then(({ data, error: sessionError }) => {
      if (!active) return;
      if (sessionError) {
        setError(sessionError.message);
      } else {
        setRecoverySession(Boolean(data.session));
        if (!data.session) {
          setError("This recovery link is invalid or has expired. Request a new one.");
        }
      }
      setChecking(false);
    });

    return () => {
      active = false;
    };
  }, []);

  async function updatePassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    if (
      password.length < 10 ||
      !/[a-z]/.test(password) ||
      !/[A-Z]/.test(password) ||
      !/\d/.test(password)
    ) {
      setError(
        "Use at least 10 characters with an uppercase letter, a lowercase letter, and a number."
      );
      return;
    }
    if (password !== confirmPassword) {
      setError("The passwords do not match.");
      return;
    }
    const auth = getSupabaseAuthClient();
    if (!auth || !recoverySession) {
      setError("Open a valid Supabase recovery link before changing your password.");
      return;
    }

    setBusy(true);
    try {
      const { error: updateError } = await auth.auth.updateUser({ password });
      if (updateError) throw new Error(updateError.message);
      const { error: signOutError } = await auth.auth.signOut();
      if (signOutError) throw new Error(signOutError.message);
      router.replace("/login?message=password_updated");
    } catch (updateError) {
      setError(
        updateError instanceof Error
          ? updateError.message
          : "The password could not be updated."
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
          Choose a new password
        </h1>
        <form
          onSubmit={updatePassword}
          className="mt-7 space-y-5 rounded-lg border border-stone-200 bg-white p-5 sm:p-7"
        >
          <label className="block text-sm font-semibold text-stone-800">
            New password
            <input
              type="password"
              autoComplete="new-password"
              required
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              className="mt-1.5 w-full rounded-md border border-stone-300 px-3 py-2.5 text-sm font-normal outline-none focus:border-emerald-700 focus:ring-2 focus:ring-emerald-700/15"
            />
          </label>
          <label className="block text-sm font-semibold text-stone-800">
            Confirm new password
            <input
              type="password"
              autoComplete="new-password"
              required
              value={confirmPassword}
              onChange={(event) => setConfirmPassword(event.target.value)}
              className="mt-1.5 w-full rounded-md border border-stone-300 px-3 py-2.5 text-sm font-normal outline-none focus:border-emerald-700 focus:ring-2 focus:ring-emerald-700/15"
            />
          </label>
          <p className="text-xs text-stone-500">
            At least 10 characters, including uppercase, lowercase, and a number.
          </p>
          {error && (
            <p role="alert" className="rounded-md bg-rose-50 p-3 text-sm text-rose-900">
              {error}
            </p>
          )}
          <button
            type="submit"
            disabled={checking || busy || !recoverySession}
            className="w-full rounded-md bg-emerald-800 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-900 disabled:opacity-60"
          >
            {checking ? "Checking recovery link…" : busy ? "Updating…" : "Update password"}
          </button>
          <Link
            href="/forgot-password"
            className="block text-center text-sm font-semibold text-emerald-800 underline"
          >
            Request another recovery link
          </Link>
        </form>
      </main>
    </div>
  );
}
