
import Link from "next/link";
import SiteHeader from "./site-header";

export default function HomePage() {
  return (
    <div className="min-h-screen bg-stone-50 text-stone-900">
      <SiteHeader />
      <main className="mx-auto flex min-h-[calc(100vh-73px)] max-w-6xl flex-col justify-center px-6 py-16">
        <p className="text-sm font-semibold uppercase tracking-[0.16em] text-emerald-800">
          Disaster relief coordination
        </p>
        <h1 className="mt-4 max-w-3xl text-4xl font-bold tracking-tight sm:text-6xl">
          Clear requests. Grounded response.
        </h1>
        <p className="mt-5 max-w-2xl text-lg leading-8 text-stone-600">
          Record needs from affected communities and track campaign contributions in one place.
        </p>
        <div className="mt-8 flex flex-wrap gap-3">
          <Link href="/requests" className="rounded-md bg-emerald-800 px-5 py-3 font-semibold text-white hover:bg-emerald-900">
            Browse relief requests
          </Link>
          <Link href="/requests/new" className="rounded-md border border-stone-300 bg-white px-5 py-3 font-semibold text-stone-800 hover:bg-stone-100">
            Create a request
          </Link>
        </div>
      </main>
    </div>
  );
}
