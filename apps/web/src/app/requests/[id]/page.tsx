import { Suspense } from "react";
import RequestDetails from "./request-details";

export default function RequestDetailsPage() {
  return (
    <Suspense
      fallback={
        <main className="min-h-screen bg-stone-50 px-5 py-12 text-sm text-stone-600">
          Loading request…
        </main>
      }
    >
      <RequestDetails />
    </Suspense>
  );
}