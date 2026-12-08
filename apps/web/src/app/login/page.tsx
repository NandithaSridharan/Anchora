"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { apiUrl } from "../requests/request-api";
import { getSupabaseAuthClient } from "../coordinator/auth-client";

type LoginRole = "donor" | "coordinator";

type VerifiedIdentity = {
  user_id: string;
  role: LoginRole;
};

export default function LoginPage() {
  const router = useRouter();
  const [role, setRole] = useState<LoginRole>("donor");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const timer = window.setTimeout(() => {
      if (params.get("role") === "coordinator") setRole("coordinator");
      if (params.get("message") === "password_updated") {
        setNotice("Password updated. Sign in with your new password.");
      }
      if (params.get("error") === "access_denied") {
        setError("This account is not authorized to open that portal.");
      } else if (params.get("error") === "role_check_unavailable") {
        setError("Role verification is temporarily unavailable. Please try again.");
      } else if (params.get("error") === "auth_unconfigured") {
        setError("Supabase Auth is not configured for this application.");
      }
    }, 0);
    return () => window.clearTimeout(timer);
  }, []);

  async function signIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setLoading(true);
    const auth = getSupabaseAuthClient();
    if (!auth) {
      setError("Sign in is unavailable until Supabase Auth is configured.");
      setLoading(false);
      return;
    }

    let authenticated = false;
    try {
      const { data, error: signInError } = await auth.auth.signInWithPassword({
        email: email.trim(),
        password,
      });
      if (signInError || !data.session) {
        throw new Error(
          signInError?.message ?? "Supabase did not return an authenticated session."
        );
      }
      authenticated = true;

      const response = await fetch(`${apiUrl}/api/auth/me`, {
        headers: { Authorization: `Bearer ${data.session.access_token}` },
        cache: "no-store",
      });
      const identity = await response.json().catch(() => null);
      if (!response.ok) {
        throw new Error(
          typeof identity?.detail === "string"
            ? identity.detail
            : "Anchora could not verify access for this account."
        );
      }
      if (
        typeof identity?.user_id !== "string" ||
        !["donor", "coordinator"].includes(identity?.role)
      ) {
        throw new Error("Anchora returned an invalid account role.");
      }

      const verifiedIdentity = identity as VerifiedIdentity;
      authenticated = false;
      router.replace(
        verifiedIdentity.role === "coordinator"
          ? "/coordinator/review"
          : "/donor/dashboard"
      );
    } catch (signInError) {
      let message =
        signInError instanceof Error
          ? signInError.message
          : "Sign in could not be completed.";
      if (authenticated) {
        try {
          const { error: signOutError } = await auth.auth.signOut();
          if (signOutError) {
            message += ` Your session could not be cleared: ${signOutError.message}`;
          }
        } catch (signOutError) {
          message += ` Your session could not be cleared: ${
            signOutError instanceof Error
              ? signOutError.message
              : "Supabase sign out failed."
          }`;
        }
      }
      setError(
        message
      );
    } finally {
      setLoading(false);
    }
  }

  return (
    <main className="grid min-h-screen bg-white lg:grid-cols-[1.05fr_0.95fr]">
      <section
        className="relative flex min-h-[38vh] flex-col justify-end overflow-hidden bg-stone-800 bg-cover bg-center px-7 py-9 text-white sm:px-12 sm:py-12 lg:min-h-screen lg:px-16 lg:py-16"
        style={{
          backgroundImage:
            "linear-gradient(180deg, rgba(20,35,29,.18), rgba(20,35,29,.88)), url('https://images.unsplash.com/photo-1593113598332-cd288d649433?auto=format&fit=crop&w=1800&q=85')",
        }}
        role="img"
        aria-label="Community volunteers working together to provide relief"
      >
        <Link
          href="/"
          className="absolute left-7 top-7 text-2xl font-bold tracking-tight sm:left-12 sm:top-10"
        >
          Anchora
        </Link>
        <div className="relative max-w-xl">
          <p className="text-xs font-bold uppercase tracking-[0.2em] text-emerald-200">
            When it matters most
          </p>
          <h1 className="mt-4 text-3xl font-bold leading-tight sm:text-5xl">
            Relief starts with people standing together.
          </h1>
          <p className="mt-4 max-w-lg text-sm leading-6 text-white/85 sm:text-base sm:leading-7">
            Connect communities, coordinate trusted response, and help support
            recovery with clarity and care.
          </p>
        </div>
      </section>

      <section className="flex items-center justify-center px-6 py-10 sm:px-10 lg:px-14">
        <div className="w-full max-w-md">
          <Link
            href="/"
            className="text-xl font-bold tracking-tight text-stone-900 lg:hidden"
          >
            Anchora
          </Link>
          <p className="mt-8 text-sm font-semibold text-emerald-800 lg:mt-0">
            Welcome back
          </p>
          <h2 className="mt-2 text-3xl font-bold tracking-tight text-stone-900">
            Sign in to Anchora
          </h2>
          <p className="mt-2 text-sm leading-6 text-stone-600">
            One secure sign-in for donors and authorized coordinators.
          </p>

          <form onSubmit={signIn} className="mt-8 space-y-5">
            <fieldset>
              <legend className="text-sm font-semibold text-stone-800">
                I am signing in as
              </legend>
              <div className="mt-2 grid grid-cols-2 gap-2 rounded-lg bg-stone-100 p-1">
                {(["donor", "coordinator"] as const).map((option) => (
                  <button
                    key={option}
                    type="button"
                    aria-pressed={role === option}
                    onClick={() => setRole(option)}
                    className={`rounded-md px-3 py-2.5 text-sm font-semibold capitalize transition ${
                      role === option
                        ? "bg-white text-emerald-900 shadow-sm"
                        : "text-stone-600 hover:text-stone-900"
                    }`}
                  >
                    {option}
                  </button>
                ))}
              </div>
            </fieldset>

            <label className="block text-sm font-semibold text-stone-800">
              Email address
              <input
                type="email"
                name="email"
                autoComplete="email"
                required
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                className="mt-1.5 w-full rounded-md border border-stone-300 px-3 py-3 font-normal outline-none focus:border-emerald-700 focus:ring-2 focus:ring-emerald-700/15"
              />
            </label>

            <label className="block text-sm font-semibold text-stone-800">
              Password
              <span className="mt-1.5 flex rounded-md border border-stone-300 focus-within:border-emerald-700 focus-within:ring-2 focus-within:ring-emerald-700/15">
                <input
                  type={showPassword ? "text" : "password"}
                  name="password"
                  autoComplete="current-password"
                  required
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  className="min-w-0 flex-1 rounded-l-md px-3 py-3 font-normal outline-none"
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
            </label>

            <div className="flex justify-end">
              <Link
                href="/forgot-password"
                className="text-sm font-semibold text-emerald-800 underline-offset-4 hover:underline"
              >
                Forgot password?
              </Link>
            </div>

            {notice && (
              <p
                role="status"
                className="rounded-md border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900"
              >
                {notice}
              </p>
            )}
            {error && (
              <p
                role="alert"
                className="rounded-md border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-900"
              >
                {error}
              </p>
            )}

            <button
              type="submit"
              disabled={loading}
              className="w-full rounded-md bg-emerald-800 px-4 py-3 text-sm font-semibold text-white transition hover:bg-emerald-900 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {loading ? "Verifying account…" : "Sign in"}
            </button>
            <p className="text-center text-sm text-stone-600">
              New to Anchora?{" "}
              <Link
                href="/register"
                className="font-semibold text-emerald-800 underline-offset-4 hover:underline"
              >
                Create a donor account
              </Link>
            </p>
            <p className="text-xs leading-5 text-stone-500">
              The role selector only guides your sign-in experience. Anchora
              verifies your actual access with Supabase and its server-side
              coordinator allowlist.
            </p>
          </form>
        </div>
      </section>
    </main>
  );
}
