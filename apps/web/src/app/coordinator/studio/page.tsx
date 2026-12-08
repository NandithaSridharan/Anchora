
import StudioClient from "./studio-client";

export default function CoordinatorStudioPage() {
  return (
    <main className="min-h-screen bg-stone-50 text-stone-900">
      <header className="border-b border-stone-200 bg-white px-6 py-5">
        <div className="mx-auto max-w-[1600px]">
          <p className="text-xs font-semibold uppercase tracking-[0.2em] text-emerald-700">
            Anchora / Coordinator Workspace
          </p>

          <h1 className="mt-2 text-2xl font-bold tracking-tight">
            Intelligence Studio
          </h1>

          <p className="mt-1 text-sm text-stone-500">
            Explore campaign funding, relief requests,
            allocation and fulfilment data.
          </p>
        </div>
      </header>

      <section className="mx-auto max-w-[1600px] px-4 py-5 sm:px-6">
        <StudioClient />
      </section>
    </main>
  );
}
