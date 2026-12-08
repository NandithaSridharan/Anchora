
import { Suspense, type ReactNode } from "react";
import { connection } from "next/server";
import { ServerRoleGate } from "../server-auth";

async function DonorAccessCheck({
  children,
}: {
  children: ReactNode;
}) {
  await connection();

  return (
    <ServerRoleGate expectedRole="donor">
      {children}
    </ServerRoleGate>
  );
}

export default function DonorLayout({
  children,
}: {
  children: ReactNode;
}) {
  return (
    <Suspense fallback={<p role="status">Checking access…</p>}>
      <DonorAccessCheck>{children}</DonorAccessCheck>
    </Suspense>
  );
}
