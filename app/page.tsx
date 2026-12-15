import { Suspense } from "react"
import { Navbar } from "@/components/navbar"
import { HeroSection } from "@/components/hero-section"
import { EventsGrid } from "@/components/events-grid"
import { LocationSidebar } from "@/components/location-sidebar"
import { MobileHome } from "@/components/MobileHome"
import { getPublishedEvents } from "@/lib/getPublishedEvents"

export const revalidate = 60

// Szkielet siatki wydarzeń (nagłówek + pigułki kategorii + 8 kart) o tym samym układzie kolumn
// co EventsGrid: sm 2 kolumny, lg 4 kolumny.
function EventsGridSkeleton() {
  return (
    <div aria-hidden="true" className="pb-8">
      <div className="h-8 w-64 rounded-lg bg-muted animate-pulse" />
      <div className="mt-2 h-4 w-32 rounded bg-muted animate-pulse" />
      <div className="mt-6 flex gap-2">
        {[0, 1, 2, 3, 4].map(i => (
          <div key={i} className="h-8 w-24 rounded-full bg-muted animate-pulse" />
        ))}
      </div>
      <div className="mt-6 grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
        {Array.from({ length: 8 }).map((_, i) => (
          <div key={i} className="h-72 rounded-2xl bg-muted animate-pulse" />
        ))}
      </div>
    </div>
  )
}

export default async function HomePage() {
  // Pierwsze wczytanie wydarzeń PO STRONIE SERWERA — trafia od razu do
  // HTML-a, zamiast czekać na fetch w przeglądarce po hydratacji.
  // To był główny powód LCP 5,1s na mobile w PageSpeed z 22.09.2026
  // (pierwszy HTML pokazywał "0 wydarzeń" / "Ładowanie...", karty
  // doklejały się dopiero po JS-ie).
  //
  // Jeśli zapytanie się wywali, initialEvents zostaje undefined — oba
  // komponenty (MobileHome, EventsGrid) mają wbudowany fallback: wtedy
  // po prostu wracają do swojego dotychczasowego fetcha po stronie
  // klienta, więc strona nie pada, tylko traci przyspieszenie.
  let initialEvents: any[] | undefined
  try {
    initialEvents = await getPublishedEvents()
  } catch (err) {
    console.error('[Evently] SSR: nie udało się pobrać wydarzeń:', err)
    initialEvents = undefined
  }

  return (
    <>
      {/* ── MOBILE / PWA ── */}
      <div className="block md:hidden">
        <MobileHome initialEvents={initialEvents} />
      </div>

      {/* ── DESKTOP ── */}
      <div className="hidden md:flex min-h-screen flex-col">
        <Navbar />
        <main className="flex-1">
          {/* 2026-12-15 (B2): HeroSection i EventsGrid używają useSearchParams, więc w HTML-u z serwera
              jest tylko fallback, a prawdziwa treść pojawia się po hydratacji. Fallback "null" i mały napis
              "Ładowanie..." dawały przesunięcie układu (CLS 0,147): hero wskakiwał z wysokością 0 na ~550 px
              i spychał całą siatkę. Teraz fallbacki rezerwują miejsce o wysokości zbliżonej do docelowej
              (hero: py-16 + karuzela 420 px na lg), więc nic się nie przesuwa. */}
          <Suspense fallback={<div aria-hidden="true" className="min-h-[430px] lg:min-h-[548px]" />}>
            <HeroSection />
          </Suspense>
          <div className="mx-auto max-w-7xl px-6 lg:px-8 py-8">
            <div className="flex flex-col gap-8 lg:flex-row">
              <aside className="w-full lg:w-72 lg:shrink-0">
                <Suspense fallback={null}>
                  <LocationSidebar />
                </Suspense>
              </aside>
              <div className="flex-1 min-w-0">
                <Suspense fallback={<EventsGridSkeleton />}>
                  <EventsGrid initialEvents={initialEvents} />
                </Suspense>
              </div>
            </div>
          </div>
        </main>
      </div>
    </>
  )
}