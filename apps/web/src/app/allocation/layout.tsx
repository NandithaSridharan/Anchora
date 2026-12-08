
import { Suspense } from "react";
import { connection } from "next/server";
import { ServerRoleGate } from "../server-auth";

async function AllocationAccess({
  children,
}: {
  children: React.ReactNode;
}) {
  await connection();

  return (
    <ServerRoleGate expectedRole="coordinator">
      {children}
    </ServerRoleGate>
  );
}

export default function AllocationLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <Suspense fallback={<p role="status">Checking access...</p>}>
      <AllocationAccess>{children}</AllocationAccess>
    </Suspense>
  );
}
