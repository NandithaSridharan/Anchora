"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import SiteHeader from "../site-header";
import { apiUrl } from "../requests/request-api";
import { getSupabaseAuthClient } from "../coordinator/auth-client";

const fieldClass =
  "mt-1.5 w-full rounded-md border border-stone-300 bg-white px-3 py-2.5 text-sm font-normal outline-none focus:border-emerald-700 focus:ring-2 focus:ring-emerald-700/15";

export default function RegisterPage() {
  const router = useRouter();
  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  async function register(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setMessage("");
    const normalizedName = fullName.trim();
    const normalizedEmail = email.trim().toLowerCase();
    if (!normalizedName || normalizedName.length > 120) {
      setError("Enter your full name (up to 120 characters).");
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
      setError("Enter a valid email address.");
      return;
    }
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
    if (!auth) {
      setError("Registration is unavailable until Supabase Auth is configured.");
      return;
    }

    setBusy(true);
    try {
      const { data, error: signUpError } = await auth.auth.signUp({
        email: normalizedEmail,
        password,
        options: {
          data: { full_name: normalizedName },
          emailRedirectTo: `${window.location.origin}/login`,
        },
      });
      if (signUpError) {
        const detail = signUpError.message.toLowerCase();
        if (detail.includes("already") || detail.includes("registered")) {
          throw new Error(
            "An account may already use this email. Try signing in or resetting your password."
          );
        }
        throw new Error(signUpError.message);
      }
      if (!data.user) {
        throw new Error("Supabase did not return a registration result.");
      }
      if (data.user.identities?.length === 0) {
        setMessage(
          "If an account already uses this email, sign in or request a password reset."
        );
        return;
      }

      if (!data.session) {
        setMessage(
          "Your account was created. Check your email to confirm the address, then sign in."
        );
        return;
      }

      const response = await fetch(`${apiUrl}/api/auth/me`, {
        headers: { Authorization: `Bearer ${data.session.access_token}` },
        cache: "no-store",
      });
      const identity = await response.json().catch(() => null);
      if (
        !response.ok ||
        identity?.role !== "donor" ||
        identity?.user_id !== data.user.id
      ) {
        await auth.auth.signOut();
        throw new Error(
          typeof identity?.detail === "string"
            ? identity.detail
            : "Your donor profile could not be verified. Contact support before trying again."
        );
      }
      router.replace("/donor/dashboard");
    } catch (registrationError) {
      setError(
        registrationError instanceof Error
          ? registrationError.message
          : "Account creation could not be completed."
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="min-h-screen bg-stone-50 text-stone-900">
      <SiteHeader />
      <main className="mx-auto max-w-xl px-5 py-10 sm:px-6 sm:py-14">
        <p className="text-xs font-bold uppercase tracking-[0.16em] text-emerald-800">
          Join Anchora
        </p>
        <h1 className="mt-2 text-3xl font-bold tracking-tight">
          Create a donor account
        </h1>
        <p className="mt-2 text-sm leading-6 text-stone-600">
          Public registration creates donor accounts only. Coordinator access is
          provisioned separately by an administrator.
        </p>

        <form
          onSubmit={register}
          className="mt-7 space-y-5 rounded-lg border border-stone-200 bg-white p-5 sm:p-7"
        >
          <label className="block text-sm font-semibold text-stone-800">
            Full name
            <input
              type="text"
              autoComplete="name"
              maxLength={120}
              required
              value={fullName}
              onChange={(event) => setFullName(event.target.value)}
              className={fieldClass}
            />
          </label>
          <label className="block text-sm font-semibold text-stone-800">
            Email address
            <input
              type="email"
              autoComplete="email"
              required
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              className={fieldClass}
            />
          </label>
          <label className="block text-sm font-semibold text-stone-800">
            Password
            <span className="mt-1.5 flex rounded-md border border-stone-300 focus-within:border-emerald-700 focus-within:ring-2 focus-within:ring-emerald-700/15">
              <input
                type={showPassword ? "text" : "password"}
                autoComplete="new-password"
                required
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                className="min-w-0 flex-1 rounded-l-md px-3 py-2.5 text-sm font-normal outline-none"
              />
              <button
                type="button"
                onClick={() => setShowPassword((visible) => !visible)}
                aria-label={showPassword ? "Hide password" : "Show password"}
                className="rounded-r-md px-3 text-xs font-semibold text-emerald-800"
              >
                {showPassword ? "Hide" : "Show"}
              </button>
            </span>
            <span className="mt-1 block text-xs font-normal text-stone-500">
              At least 10 characters, including uppercase, lowercase, and a number.
            </span>
          </label>
          <label className="block text-sm font-semibold text-stone-800">
            Confirm password
            <input
              type="password"
              autoComplete="new-password"
              required
              value={confirmPassword}
              onChange={(event) => setConfirmPassword(event.target.value)}
              className={fieldClass}
            />
          </label>

          {error && (
            <p
              role="alert"
              className="rounded-md border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-900"
            >
              {error}
            </p>
          )}
          {message && (
            <p
              role="status"
              className="rounded-md border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900"
            >
              {message}
            </p>
          )}

          <button
            type="submit"
            disabled={busy}
            className="w-full rounded-md bg-emerald-800 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-900 disabled:opacity-60"
          >
            {busy ? "Creating account…" : "Create donor account"}
          </button>
          <p className="text-center text-sm text-stone-600">
            Already registered?{" "}
            <Link href="/login" className="font-semibold text-emerald-800 underline">
              Sign in
            </Link>
          </p>
        </form>
      </main>
    </div>
  );
}
