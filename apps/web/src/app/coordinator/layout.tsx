
import { Suspense, type ReactNode } from "react";
import { connection } from "next/server";
import { ServerRoleGate } from "../server-auth";

async function CoordinatorAccessCheck({
  children,
}: {
  children: ReactNode;
}) {
  await connection();

  return (
    <ServerRoleGate expectedRole="coordinator">
      {children}
    </ServerRoleGate>
  );
}

export default function CoordinatorLayout({
  children,
}: {
  children: ReactNode;
}) {
  return (
    <Suspense fallback={<p role="status">Checking access…</p>}>
      <CoordinatorAccessCheck>{children}</CoordinatorAccessCheck>
    </Suspense>
  );
}
