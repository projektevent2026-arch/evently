import { cache } from "react"
import { createClient } from "@supabase/supabase-js"
import type { Metadata } from "next"
import { notFound } from "next/navigation"
import EventDetailWrapper from "@/components/EventDetailWrapper"
import EndedEvent from "@/components/EndedEvent"
import { eventState } from "@/lib/eventState"
import { safeUrl } from "@/lib/safeUrl"
import { loadEvent } from "@/lib/loadEvent"
import { SITE_URL } from "@/lib/siteConfig"

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
)

// 2026-10-07: jedno zapytanie na żądanie (cache z Reacta) zamiast osobnych dla metadanych i strony.
// Pobieramy wydarzenie BEZ filtra statusu, bo musimy odróżnić "opublikowane" od "zarchiwizowane"
// (strona "wydarzenie zakończone"). To celowe odstępstwo od publishedFilter(): o tym, co z wiersza
// wolno pokazać, decyduje eventState() z lib/eventState.ts, a usunięte, oczekujące i szkice dają
// "hidden", czyli to samo co dotąd (nic nie ujawniamy).
// 2026-12-15 (B5): zwracamy też "failed" (błąd zapytania). Bez tego chwilowa awaria Supabase
// wyglądałaby jak "wydarzenie nie istnieje" i strona oddałaby 404 zamiast spróbować pobrać dane
// w przeglądarce. 404 wolno oddać tylko wtedy, gdy zapytanie się udało i wiersza naprawdę nie ma.
const getEventRow = cache(async (slug: string) => {
  const { data, error } = await supabase
    .from("public_events")
    .select("id, slug, title, short_description, cover_image_url, image_url, city, start_date, status, deleted_at, photos_url, updated_at")
    .eq(/^[0-9a-f-]{36}$/i.test(slug) ? "id" : "slug", slug)
    .maybeSingle()
  return { event: data, failed: !!error }
})
const getEvent = async (slug: string) => (await getEventRow(slug)).event

export async function generateMetadata(
  { params }: { params: Promise<{ slug: string }> }
): Promise<Metadata> {
  const { slug } = await params
  const event = await getEvent(slug)
  const state = eventState(event)

  if (!event || state === "hidden") {
    return {
      title: "Wydarzenie | Evently",
      description: "Odkrywaj lokalne wydarzenia w swojej okolicy.",
      robots: { index: false, follow: false },
    }
  }

  const date = event.start_date
    ? new Date(event.start_date).toLocaleDateString("pl-PL", {
        day: "numeric", month: "long", year: "numeric",
      })
    : ""

  // Zakończone wydarzenie: podgląd linku (Facebook, Messenger) zostaje z tytułem i zdjęciem,
  // ale z informacją, że już się odbyło, i bez indeksowania przez wyszukiwarki.
  const description = state === "ended"
    ? "To wydarzenie już się odbyło."
    : event.short_description || `${date}${event.city ? ` · ${event.city}` : ""}`

  // 2026-12-15: podgląd linku to plakat przerobiony na JPG 1200×630 (app/api/og/[id]/route.ts),
  // żeby pionowe plakaty też dawały duży podgląd na Facebooku. ?v= zmienia się przy każdej edycji
  // wydarzenia, więc Facebook i Messenger pobiorą nowy obrazek, gdy zmienisz plakat.
  // 2026-12-19 (B2): zdjęcie z `cover_image_url`, a gdy go brak, sam plakat (`image_url`). Endpoint
  // /api/og robi dokładnie ten sam wybór, więc wydarzenie z samym plakatem miało wcześniej grafikę
  // domyślną w podglądzie linku, choć obrazek był dostępny.
  const image = (event.cover_image_url || event.image_url)
    ? `${SITE_URL}/api/og/${event.id}?v=${event.updated_at ? Date.parse(event.updated_at) : 0}`
    : `${SITE_URL}/og-default.jpg`

  // 2026-12-15: jeden adres kanoniczny dla wyszukiwarek (canonical) i dla podglądu linku (og:url),
  // żeby Facebook, Messenger i WhatsApp traktowały wersję z UUID i ze slugiem jako to samo wydarzenie.
  const canonicalUrl = `${SITE_URL}/events/${event.slug || event.id}`

  return {
    title: `${event.title} | Evently`,
    description,
    // 2026-12-15 (B5): to samo wydarzenie jest pod UUID (karty na stronie głównej) i pod slugiem.
    // Canonical zawsze wskazuje slug (a gdy go brak, UUID), żeby wyszukiwarka nie liczyła dwóch stron.
    alternates: { canonical: canonicalUrl },
    ...(state === "ended" ? { robots: { index: false, follow: true } } : {}),
    openGraph: {
      url: canonicalUrl,
      title: event.title,
      description,
      images: [{ url: image, width: 1200, height: 630, alt: event.title }],
      type: "website",
      locale: "pl_PL",
      siteName: "Evently",
    },
    twitter: {
      card: "summary_large_image",
      title: event.title,
      description,
      images: [image],
    },
  }
}

export default async function EventPage(
  { params, searchParams }: {
    params: Promise<{ slug: string }>
    searchParams: Promise<{ preview?: string | string[] }>
  }
) {
  const { slug } = await params
  // 2026-11-03: ?preview=1 przy zakończonym wydarzeniu pokazuje PEŁNĄ stronę (terminy, mapa, cena)
  // zamiast widoku "zakończone". Używa tego karta archiwalnego wydarzenia w Moich wydarzeniach.
  // Dane archiwalnych wydarzeń i tak są publiczne (polityka SELECT: published + archived), więc to
  // niczego nie ujawnia. Wyszukiwarki dalej dostają noindex (generateMetadata dla stanu "ended").
  const { preview } = await searchParams
  const isPreview = preview === "1"
  // 2026-11-02 (B31): pełne dane wydarzenia (terminy, profil organizatora) pobieramy na serwerze,
  // RÓWNOLEGLE z wąskim zapytaniem do metadanych, żeby nie wydłużać odpowiedzi o drugi krok.
  // loadEvent zwraca null dla niepublikowanych i usuniętych, a gdy cokolwiek pójdzie nie tak,
  // komponenty pobierają dane w przeglądarce jak dotychczas (initialEvent = null).
  const [{ event, failed }, fullEvent] = await Promise.all([
    getEventRow(slug),
    loadEvent(supabase, slug, false),
  ])

  // 2026-12-15 (B5): nieistniejące (albo ukryte: usunięte, oczekujące, szkic) wydarzenie dawało
  // status 200 z napisem "Nie znaleziono" w środku, więc Google traktował je jak normalną stronę.
  // Teraz prawdziwy 404. Wyjątki: ?preview=1 (admin i organizator oglądają własne, jeszcze
  // niepublikowane wydarzenia, które ładują się w przeglądarce) oraz błąd zapytania do bazy.
  if (!isPreview && !failed && (!event || eventState(event) === "hidden")) notFound()

  const ended = !!event && eventState(event) === "ended"

  if (ended && !isPreview) {
    // Ten sam widok co lista na stronie głównej: tylko opublikowane i jeszcze nie zakończone terminy.
    const { data: upcoming } = await supabase
      .from("published_events_with_next_date")
      .select("id, slug, title, city, next_date, next_start_time")
      .order("next_date", { ascending: true })
      .limit(4)

    return <EndedEvent title={event.title} city={event.city} upcoming={upcoming ?? []} photosUrl={safeUrl(event.photos_url)} />
  }

  // Dla zakończonego wydarzenia w podglądzie nie przekazujemy danych z serwera (loadEvent zwraca
  // tylko opublikowane): komponenty pobiorą je w przeglądarce w trybie podglądu.
  const initialEvent = event && !ended && eventState(event) !== "hidden" ? fullEvent : null
  return <EventDetailWrapper slug={slug} initialEvent={initialEvent} endedPreview={ended} />
}