"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { apiUrl } from "./requests/request-api";
import { getSupabaseAuthClient } from "./coordinator/auth-client";

type AppRole = "donor" | "coordinator";

type AuthIdentity = {
  role: AppRole;
  full_name: string | null;
};

const linkClass =
  "text-sm font-medium text-stone-600 transition-colors hover:text-emerald-800";

export default function SiteHeader() {
  const router = useRouter();
  const authConfigured = Boolean(
    process.env.NEXT_PUBLIC_SUPABASE_URL &&
      process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY
  );
  const [identity, setIdentity] = useState<AuthIdentity | null>(null);
  const [checking, setChecking] = useState(authConfigured);
  const [signingOut, setSigningOut] = useState(false);
  const [authMessage, setAuthMessage] = useState("");

  useEffect(() => {
    let active = true;
    const auth = getSupabaseAuthClient();
    if (!auth) return;

    async function verifySession(accessToken: string | null) {
      if (!active) return;
      if (!accessToken) {
        setIdentity(null);
        setChecking(false);
        return;
      }

      try {
        const response = await fetch(`${apiUrl}/api/auth/me`, {
          headers: { Authorization: `Bearer ${accessToken}` },
          cache: "no-store",
        });
        const result = await response.json().catch(() => null);
        if (!active) return;
        if (
          response.ok &&
          (result?.role === "donor" || result?.role === "coordinator")
        ) {
          setIdentity(result);
          setAuthMessage("");
        } else {
          setIdentity(null);
          setAuthMessage(
            typeof result?.detail === "string"
              ? result.detail
              : "Account access could not be verified."
          );
        }
      } catch {
        if (active) {
          setIdentity(null);
          setAuthMessage("Account access could not be verified right now.");
        }
      } finally {
        if (active) setChecking(false);
      }
    }

    void auth.auth.getSession().then(({ data }) =>
      verifySession(data.session?.access_token ?? null)
    );
    const { data: subscription } = auth.auth.onAuthStateChange((_event, session) => {
      window.setTimeout(() => {
        void verifySession(session?.access_token ?? null);
      }, 0);
    });

    return () => {
      active = false;
      subscription.subscription.unsubscribe();
    };
  }, []);

  async function signOut() {
    const auth = getSupabaseAuthClient();
    if (!auth) return;
    setSigningOut(true);
    const { error } = await auth.auth.signOut();
    if (error) {
      setSigningOut(false);
      setAuthMessage(error.message);
      return;
    }
    setIdentity(null);
    setAuthMessage("");
    router.replace("/");
    router.refresh();
  }

  return (
    <header className="border-b border-stone-200 bg-white">
      <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-x-8 gap-y-4 px-5 py-4 sm:px-6">
        <Link href="/" className="text-xl font-bold tracking-tight text-stone-900">
          Anchora
        </Link>
        <nav
          aria-label="Main navigation"
          className="flex flex-wrap items-center gap-x-5 gap-y-2"
        >
          
          <Link href="/dashboard" className={linkClass}>
            Dashboard
          </Link>
          <Link href="/campaigns" className={linkClass}>
            Campaigns
          </Link>
          <Link href="/requests" className={linkClass}>
            Relief requests
          </Link>
          <Link href="/requests/new" className={linkClass}>
            Create request
          </Link>
          
          {identity?.role === "coordinator" && (
            <>
              <Link href="/coordinator/review" className={linkClass}>
                Review
              </Link>
              <Link href="/coordinator/fulfilment" className={linkClass}>
                Fulfilment
              </Link>
              <Link href="/prioritization" className={linkClass}>
                Prioritization
              </Link>
              <Link href="/allocation" className={linkClass}>
                Allocation
              </Link>
              <Link href="/coordinator/studio" className={linkClass}>
  Studio
</Link>
            </>
          )}
          {!checking && !identity && (
            <Link
              href="/login"
              className="rounded-md bg-emerald-800 px-3 py-2 text-sm font-semibold text-white hover:bg-emerald-900"
            >
              Login
            </Link>
          )}
          {identity && (
            <button
              type="button"
              onClick={() => void signOut()}
              disabled={signingOut}
              className="text-sm font-semibold text-emerald-800 underline-offset-4 hover:underline disabled:opacity-60"
            >
              {signingOut ? "Signing out…" : "Log out"}
            </button>
          )}
          {checking && (
            <span className="text-xs text-stone-500" role="status">
              Checking account…
            </span>
          )}
        </nav>
        {authMessage && (
          <p role="alert" className="basis-full text-xs text-rose-800">
            {authMessage}
          </p>
        )}
      </div>
    </header>
  );
}
