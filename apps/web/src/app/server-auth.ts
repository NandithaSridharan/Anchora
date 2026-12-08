import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import type { ReactNode } from "react";
import type { User } from "@supabase/supabase-js";

const apiUrl = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8000";

export type AnchoraRole = "donor" | "coordinator";

export type AnchoraIdentity = {
  user_id: string;
  email: string | null;
  role: AnchoraRole;
  full_name: string | null;
};

export async function ServerRoleGate({
  expectedRole,
  children,
}: {
  expectedRole: AnchoraRole;
  children: ReactNode;
}) {
  await requireServerRole(expectedRole);
  return children;
}

function createServerAuthClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const publishableKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !publishableKey) return null;

  return cookies().then((cookieStore) =>
    createServerClient(url, publishableKey, {
      cookies: {
        getAll() {
          return cookieStore.getAll();
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value, options }) =>
            cookieStore.set(name, value, options)
          );
        },
      },
    })
  );
}

export async function requireServerRole(
  expectedRole: AnchoraRole
): Promise<{ user: User; identity: AnchoraIdentity }> {
  const auth = await createServerAuthClient();
  if (!auth) redirect("/login?error=auth_unconfigured");

  const { data: userData, error: userError } = await auth.auth.getUser();
  if (userError || !userData.user) {
    redirect(`/login?role=${expectedRole}`);
  }

  const { data: sessionData } = await auth.auth.getSession();
  const accessToken = sessionData.session?.access_token;
  if (!accessToken) redirect(`/login?role=${expectedRole}`);

  const response = await fetch(`${apiUrl}/api/auth/me`, {
    headers: { Authorization: `Bearer ${accessToken}` },
    cache: "no-store",
  });
  if (!response.ok) {
    if (response.status >= 500) {
      redirect("/login?error=role_check_unavailable");
    }
    redirect(`/login?error=access_denied&role=${expectedRole}`);
  }

  const identity = (await response.json()) as AnchoraIdentity;
  if (identity.role !== expectedRole || identity.user_id !== userData.user.id) {
    const destination =
      identity.role === "coordinator"
        ? "/coordinator/review"
        : identity.role === "donor"
          ? "/donor/dashboard"
          : "/login?error=access_denied";
    redirect(destination);
  }

  return { user: userData.user, identity };
}
