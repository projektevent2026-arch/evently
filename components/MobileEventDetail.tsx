'use client'

import PosterButton from '@/components/PosterButton'
import EventHero from '@/components/EventHero'
import EventGallery from '@/components/EventGallery'
import { useState, useEffect } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import Link from 'next/link'
import { MapPin } from 'lucide-react'
import dynamic from 'next/dynamic'
import { supabase } from '@/lib/supabase'
import EventSchedule from '@/components/EventSchedule'
import { isRedundantSchedule } from '@/lib/scheduleRedundancy'
import { navigationUrl } from '@/lib/navUrl'
import { useFavorites } from '@/hooks/useFavorites'
import { getEventWithDates, trackView } from '@/lib/getEventWithDates'
import EventDatesList from '@/components/EventDatesList'
import AddToCalendarButton from '@/components/AddToCalendarButton'
import { dateRange, isMultiDay, weekdayName, fmtClock, durationBetween, nextTermInfo, nextOccurrence, linkify, cleanUrlForDisplay } from '@/lib/eventFormat'
import { normalizeCategory, CATEGORY_LABELS, CATEGORY_BADGE_CLASSES, type CategoryKey } from '@/lib/eventCategory'
import { safeTel, telHref } from '@/lib/safeTel'
import { formatPrice, cleanPriceNote } from '@/lib/formatPrice'

// 2026-10-29: zaślepka na czas ładowania mapy (Leaflet ładuje się dopiero w przeglądarce). Wcześniej w tym czasie
// w zakładce "Lokalizacja" było widać pusty, ciemny prostokąt (ok. 0,5 s).
const EventMap = dynamic(() => import('@/components/event-map').then(m => m.EventMap), {
  ssr: false,
  loading: () => (
    <div className="flex h-full w-full items-center justify-center bg-zinc-900 text-[11px] text-zinc-500">
      Ładowanie mapy…
    </div>
  ),
})

const TABS = ['O wydarzeniu', 'Program', 'Lokalizacja']

// Gradient tła hero per kategoria — używany tylko tutaj, więc zostaje
// lokalny (nie w lib/eventCategory.ts). Rekeyowany na kanoniczne 4
// kategorie: wcześniej "technology" nie miało własnego wpisu i dostawało
// domyślny, szary gradient — teraz spójnie dostaje ten sam co "festyny".
const CAT_GRADIENT: Record<CategoryKey, string> = {
  muzyka: 'from-[#060e18] via-[#0e2040] to-[#2d5cbf]',
  sport: 'from-[#060f1a] via-[#0a1f35] to-[#1a3a5c]',
  kultura: 'from-[#120820] via-[#1e1040] to-[#3d1a6e]',
  festyny: 'from-[#1a0a00] via-[#2d1800] to-[#4a2800]',
  targi: 'from-[#0f1419] via-[#1f2937] to-[#3f4a5c]',
  jedzenie: 'from-[#1a0010] via-[#2d0019] to-[#4a0028]',
}

export default function MobileEventDetail({ slug, initialEvent }: { slug: string; initialEvent?: any }) {
  const router = useRouter()
  const searchParams = useSearchParams()
  const isPreview = searchParams.get('preview') === '1'
  // B31: wydarzenie z serwera (bez podgladu) = brak szkieletu, dane od razu
  const serverEvent = !isPreview && initialEvent ? initialEvent : null
  const [event, setEvent] = useState<any>(serverEvent)
  const [loading, setLoading] = useState(!serverEvent)
  const [activeTab, setActiveTab] = useState(0)

  // 2026-12-16 (C11): pasek informacji (data, godzina, cena, miejsce) przewija się poziomo i na wąskim
  // ekranie ostatnia pozycja bywała ucięta ("Wol") bez żadnego sygnału, że jest więcej. Pokazujemy
  // delikatne zanikanie przy prawej krawędzi, dopóki jest co przewijać.
  const [infoBarEl, setInfoBarEl] = useState<HTMLDivElement | null>(null)
  const [infoBarMore, setInfoBarMore] = useState(false)
  useEffect(() => {
    if (!infoBarEl) return
    const update = () => setInfoBarMore(infoBarEl.scrollWidth - infoBarEl.clientWidth - infoBarEl.scrollLeft > 4)
    update()
    infoBarEl.addEventListener('scroll', update, { passive: true })
    window.addEventListener('resize', update)
    return () => {
      infoBarEl.removeEventListener('scroll', update)
      window.removeEventListener('resize', update)
    }
  }, [infoBarEl])
  // Ulubione na localStorage — bez kont. Zsynchronizowane z kartami i stroną /ulubione.
  const { isFavorite, toggleFavorite } = useFavorites()

  useEffect(() => {
    // B31: dane przyszly z serwera, nie pobieramy drugi raz (tylko licznik wyswietlen)
    if (serverEvent) {
      trackView(serverEvent.id)
      return
    }
    async function load() {
      const data = await getEventWithDates(slug, isPreview)
      if (data) {
        setEvent(data)
        // Pobieranie RSVP (kto idzie) usunięte — RSVP wraca w tier D razem z kontami.
      }
      setLoading(false)
    }
    load()
  }, [slug, isPreview, serverEvent])

  const handleShare = async () => {
    if (navigator.share) await navigator.share({ title: event?.title, url: window.location.href })
    else navigator.clipboard.writeText(window.location.href)
  }

  // 2026-10-29: szkielet zamiast samego napisu "Ładowanie...". Układ (hero, pasek informacji, zakładki, tekst)
  // stoi od razu na miejscu, więc przejście do prawdziwej treści jest płynne. Link "evently" działa już w trakcie ładowania.
  if (loading) return (
    <div className="min-h-screen bg-[#0a0a0a] text-white pb-28" aria-busy="true">
      <div className="relative h-52 overflow-hidden bg-gradient-to-br from-zinc-900 to-zinc-800">
        <div className="absolute top-3 left-3 right-3 flex items-center justify-between z-10">
          <Link
            href="/"
            className="h-8 pl-1.5 pr-3 rounded-full bg-black/55 border border-white/18 flex items-center gap-1.5 text-white text-xs font-bold"
          >
            <span className="w-5 h-5 rounded-md bg-green-600 flex items-center justify-center flex-shrink-0">
              <MapPin size={11} color="white" />
            </span>
            evently
          </Link>
        </div>
        <div className="absolute bottom-0 left-0 right-0 p-3.5 z-10 animate-pulse">
          <div className="mb-2 h-4 w-16 rounded-lg bg-zinc-700" />
          <div className="mb-1.5 h-5 w-4/5 rounded bg-zinc-700" />
          <div className="h-5 w-3/5 rounded bg-zinc-700" />
        </div>
      </div>
      <div className="flex h-[38px] items-center gap-5 border-b border-zinc-800 bg-zinc-950 px-3 animate-pulse">
        <div className="h-4 w-20 rounded bg-zinc-800" />
        <div className="h-4 w-14 rounded bg-zinc-800" />
        <div className="h-4 w-16 rounded bg-zinc-800" />
        <div className="h-4 w-12 rounded bg-zinc-800" />
      </div>
      <div className="flex h-[37px] border-b border-zinc-800 bg-[#111]" />
      <div className="space-y-3 px-4 py-4 animate-pulse">
        <div className="h-3 w-full rounded bg-zinc-800" />
        <div className="h-3 w-full rounded bg-zinc-800" />
        <div className="h-3 w-11/12 rounded bg-zinc-800" />
        <div className="h-3 w-full rounded bg-zinc-800" />
        <div className="h-3 w-2/3 rounded bg-zinc-800" />
      </div>
    </div>
  )

  if (!event) return (
    <div className="min-h-screen bg-[#0a0a0a] flex flex-col items-center justify-center gap-5 px-6 text-center">
      <Link href="/" className="inline-flex items-center gap-2 text-white text-lg font-bold no-underline">
        <span className="w-8 h-8 rounded-lg bg-green-600 flex items-center justify-center flex-shrink-0">
          <MapPin size={18} color="white" />
        </span>
        evently
      </Link>
      <div className="text-zinc-500 text-sm">Nie znaleziono wydarzenia.</div>
      <Link href="/" className="text-green-500 font-semibold text-sm no-underline">Zobacz wszystkie wydarzenia →</Link>
    </div>
  )

  const cat = normalizeCategory(event.category)
  const gradient = CAT_GRADIENT[cat]
  const tagColor = CATEGORY_BADGE_CLASSES[cat]
  const tagLabel = CATEGORY_LABELS[cat]
  const mapsUrl = navigationUrl({ latitude: event.latitude, longitude: event.longitude, address: event.address, city: event.city })
  // 2026-10-08: program z jednym punktem powtarzającym tytuł wydarzenia nie jest pokazywany (zakładka ani podgląd).
  const hasTabs = event.schedule && event.schedule.length > 0 && !isRedundantSchedule(event.schedule, event.title)
  const tabs = hasTabs ? TABS : ['O wydarzeniu', 'Lokalizacja']
  // 2026-09-29: event.schedule to tablica DNI ({day, label, items}), nie
  // punktów programu — poniższy podgląd (pierwsze kilka punktów na
  // głównej karcie, przed wejściem w zakładkę "Program") czytał .time/
  // .title bezpośrednio z obiektu dnia, którego te pola w ogóle nie mają.
  // Renderowało się jako puste kropki, bez godziny i tytułu. Spłaszczone
  // tutaj do prawdziwej listy punktów, w kolejności dni.
  const scheduleItemsFlat: any[] = hasTabs
    ? event.schedule.flatMap((d: any) => d.items || [])
    : []
  // 2026-10-23: kolumna godziny w zajawce programu tylko gdy choć jeden z
  // pokazywanych punktów ma godzinę. Program z samą listą atrakcji (typowy
  // festyn) nie ma godzin, a stała kolumna zostawiała dziurę między kropką
  // a tekstem. Gdy część punktów ma godziny, a część nie, kolumna zostaje
  // wszędzie, żeby tytuły były równo pod sobą.
  const schedulePreviewHasTime = scheduleItemsFlat.slice(0, 4).some((item: any) => !!item?.time)

  // Godzina w pasku info: z NAJBLIŻSZEGO terminu (nextOccurrence), nie z
  // surowych start_date/end_date — patrz komentarz w EventPageClient.tsx
  // przy tej samej poprawce.
  const occ = nextOccurrence(event)
  const timeLabel = occ.startTime
    ? (occ.endTime && occ.endTime !== occ.startTime ? `${occ.startTime}–${occ.endTime}` : occ.startTime)
    : ''

  const nextTerm = nextTermInfo(event.event_dates)
  const phone = safeTel(event.reservation_phone)

  return (
    <div className="min-h-screen bg-[#0a0a0a] text-white pb-28">

{isPreview && event.status !== 'published' && event.status !== 'archived' && (
        <div className="bg-amber-500 text-black text-[11px] font-bold text-center py-1.5">
          🔍 Podgląd administratora — status: {event.status}, jeszcze niepubliczne
        </div>
      )}

      {/* ── HERO ── */}
      <div className={`relative h-52 overflow-hidden bg-gradient-to-br ${gradient}`}>
      <EventHero src={event.cover_image_url || event.image_url} alt={event.title} />
        {/* Top bar */}
        <div className="absolute top-3 left-3 right-3 flex items-center justify-between z-10">
        <Link
            href="/"
            className="h-8 pl-1.5 pr-3 rounded-full bg-black/55 border border-white/18 flex items-center gap-1.5 text-white text-xs font-bold"
          >
            <span className="w-5 h-5 rounded-md bg-green-600 flex items-center justify-center flex-shrink-0">
              <MapPin size={11} color="white" />
            </span>
            evently
          </Link>
          <div className="flex gap-2">
            <button
              onClick={() => toggleFavorite(event.id)}
              aria-label={isFavorite(event.id) ? 'Usuń z ulubionych' : 'Dodaj do ulubionych'}
              className={`w-8 h-8 rounded-full border flex items-center justify-center text-base transition-colors ${
                isFavorite(event.id)
                  ? 'bg-red-500 border-red-500 text-white'
                  : 'bg-black/55 border-white/18 text-white'
              }`}
            >
              {isFavorite(event.id) ? '♥' : '♡'}
            </button>
            <button
              onClick={handleShare}
              aria-label="Udostępnij wydarzenie"
              className="w-8 h-8 rounded-full bg-black/55 border border-white/18 flex items-center justify-center text-sm text-white"
            >
              ↗
            </button>
            <PosterButton src={event.image_url || event.cover_image_url} />
          </div>
        </div>

        {/* Bottom content */}
        <div className="absolute bottom-0 left-0 right-0 p-3.5 z-10">
          <span className={`text-[8px] font-black px-2.5 py-1 rounded-lg mb-2 inline-block ${tagColor}`}>
            {tagLabel}
          </span>
          <h1 className="text-[22px] font-black leading-tight tracking-tight mb-1.5">
            {event.title}
          </h1>

          {/* RSVP („Idę" + licznik + awatary) UKRYTE — wymaga kont/logowania (tier D). */}
        </div>
      </div>

      {/* ── INFO BAR ── */}
      <div className="relative">
      <div ref={setInfoBarEl} className="flex bg-zinc-950 border-b border-zinc-800 overflow-x-auto scrollbar-hide">
        {[
          {
            icon: '📅',
            value: nextTerm ? nextTerm.label : (dateRange(event.start_date, event.end_date) || '—'),
            subtext: nextTerm
              ? (nextTerm.remaining > 0 ? `+ ${nextTerm.remaining} ${nextTerm.remaining === 1 ? 'kolejny termin' : 'kolejne terminy'}` : '')
              : (!isMultiDay(event.start_date, event.end_date) ? weekdayName(event.start_date) : ''),
          },
          {
            icon: '⏰',
            value: timeLabel || '—',
            // Dla wydarzeń z event_dates (cykliczne) czas trwania liczymy
            // zawsze z konkretnego terminu (occ) — każdy wiersz w event_dates
            // to jeden dzień, więc "wielodniowość" CAŁEJ serii (pierwszy
            // termin vs ostatni, różne daty) nie ma tu znaczenia. isMultiDay
            // na surowych start_date/end_date zostaje tylko dla wydarzeń BEZ
            // event_dates, gdzie start_date/end_date faktycznie mogą
            // opisywać jedno, naprawdę wielodniowe wydarzenie.
            subtext: ((event.event_dates && event.event_dates.length > 0) || !isMultiDay(event.start_date, event.end_date))
              ? durationBetween(occ.startTime, occ.endTime)
              : '',
          },
          // Cena przed miastem: to najkrótsza i najważniejsza informacja (czy wstęp jest wolny), więc
          // nie powinna być tą, która ucina się na krawędzi.
          { icon: '🎟️', value: event.is_free ? 'Wolny' : (formatPrice(event.price_from, event.price_currency) ?? 'Płatne'), subtext: event.is_free ? '' : (cleanPriceNote(event.price_note) ?? ''), green: event.is_free },
          { icon: '📍', value: event.city || event.address || '—' },
        ].map((item, i) => (
          <div key={i} className="flex items-center gap-1.5 px-2 py-1.5 border-r border-zinc-800 flex-shrink-0 last:border-r-0">
            <div className="w-6 h-6 rounded-lg bg-zinc-800 flex items-center justify-center text-[10px] flex-shrink-0">
              {item.icon}
            </div>
            <div>
              <div className={`text-[11px] font-bold ${item.green ? 'text-green-400' : 'text-white'}`}>
                {item.value}
              </div>
              {item.subtext && (
                <div className="text-[9px] text-zinc-500 mt-0.5">{item.subtext}</div>
              )}
            </div>
          </div>
        ))}
      </div>
      {infoBarMore && (
        <div aria-hidden="true" className="pointer-events-none absolute inset-y-0 right-0 w-8 bg-gradient-to-l from-zinc-950 to-transparent" />
      )}
      </div>

      {/* ── TABS ── */}
      <div className="flex bg-[#111] border-b border-zinc-800">
        {tabs.map((tab, i) => (
          <button
            key={tab}
            onClick={() => setActiveTab(i)}
            className={`flex-1 py-2.5 text-[10px] font-semibold border-b-2 transition-colors ${
              activeTab === i
                ? 'text-green-400 border-green-500'
                : 'text-zinc-500 border-transparent'
            }`}
          >
            {tab}
          </button>
        ))}
      </div>

      {/* ── CONTENT ── */}
      <div className="px-4 py-4">

        {/* Tab 0: O wydarzeniu */}
        {activeTab === 0 && (
          <div>
<p className="text-[13.5px] text-zinc-200 leading-relaxed mb-4 whitespace-pre-line">
              {event.description || event.short_description
                ? linkify(event.description || event.short_description, 'dark')
                : 'Brak opisu.'}
            </p>
            <EventDatesList dates={event.event_dates} variant="dark" />

            {Array.isArray(event.gallery_urls) && event.gallery_urls.length > 0 && (
              <EventGallery urls={event.gallery_urls} title={event.title} variant="dark" />
            )}

            {/* Schedule preview */}
            {scheduleItemsFlat.slice(0, 4).map((item: any, i: number) => (
              <div key={i} className="flex items-center gap-3 mb-3">
                <div className="w-2 h-2 rounded-full bg-green-500 flex-shrink-0" />
                {schedulePreviewHasTime && (
                  <span className="text-[11px] font-bold text-green-400 min-w-[38px]">
                    {item.time}
                  </span>
                )}
                <span className="text-[11px] text-zinc-300">{item.title || item.name}</span>
              </div>
            ))}
            {scheduleItemsFlat.length > 4 && (
              <button
                onClick={() => setActiveTab(1)}
                className="text-[11px] text-green-400 font-semibold mt-1"
              >
                Zobacz cały program ›
              </button>
            )}

            {/* Organizer — 2026-09-23: cała karta jest teraz klikalna (nie
                tylko wąski napis z domeną), żeby trafienie palcem nie
                zależało od tego, jak krótka/długa jest wyświetlana
                etykieta. Gdy nie ma website_url, karta zostaje zwykłym,
                nieklikalnym <div> — nie ma dokąd prowadzić. */}
            {(event.organizer_name || event.website_url || event.organizer_profile) && (() => {
              const { href, label } = event.website_url ? cleanUrlForDisplay(event.website_url) : { href: "", label: "" }
              // 2026-10-02: do etykiety linku tylko domena (bez ścieżki) — pełna
              // ścieżka (np. soksuwalki.eu/class/pchli-targ-202695/) to szum.
              const host = (() => {
                try { return new URL(href).hostname.replace(/^www\./, "") } catch { return label }
              })()
              // 2026-09-30: dwa OSOBNE cele — cała karta prowadzi do
              // publicznego profilu organizatora w Evently (wszystkie jego
              // wydarzenia), tylko gdy powiązane z prawdziwym kontem
              // (created_by); strona zewnętrzna to osobny, mały link pod
              // spodem, nie wewnątrz tej samej karty (dwa zagnieżdżone
              // linki są nieprawidłowe w HTML).
              // 2026-10-06: etykieta "profil organizatora" tylko gdy karta faktycznie jest linkiem.
              // Bez nazwy i bez profilu nie pokazujemy karty organizatora wcale (zostaje sam link zewnętrzny).
              // 2026-10-08: logo i nazwa w karcie ZAWSZE z profilu konta (spójnie ze sobą),
              // gdy wydarzenie ma konto z profilem. Pole "Organizator" przy wydarzeniu
              // (organizer_name) jest wtedy tylko dopiskiem "Organizator wydarzenia: …",
              // i to tylko gdy różni się od nazwy w karcie (np. gmina, zespół). Bez konta
              // zostaje jak dotąd: sama nazwa z wydarzenia. Wcześniej logo z profilu mogło
              // stać obok nazwy innego podmiotu, z linkiem do profilu tego pierwszego.
              const hasProfileLink = !!(event.created_by && event.organizer_profile)
              const profileName = event.organizer_profile?.organization_name?.trim() || null
              const eventOrgName = event.organizer_name?.trim() || null
              const orgLabel = hasProfileLink ? (profileName || eventOrgName) : eventOrgName
              const extraOrg =
                hasProfileLink && eventOrgName && orgLabel && eventOrgName.toLowerCase() !== orgLabel.toLowerCase()
                  ? eventOrgName
                  : null
              const inner = (
                <>
         <div className={`w-10 h-10 rounded-xl flex items-center justify-center text-xl flex-shrink-0 overflow-hidden ${
  event.organizer_profile?.avatar_url ? "bg-white p-1" : "bg-green-500/10"
}`}>
  {event.organizer_profile?.avatar_url ? (
    <img src={event.organizer_profile.avatar_url} alt="" className="block w-full h-full object-contain" />
  ) : (
    "🏛️"
  )}
</div>
                  <div className="flex-1">
                    <div className="text-[12px] font-bold text-white">
                      {orgLabel || "Profil organizatora"}
                    </div>
                  </div>
                </>
              )
              const cardClass = "mt-5 flex items-center gap-3 bg-zinc-900 border border-zinc-800 rounded-xl p-3"
              return (
                <>
                  {hasProfileLink ? (
                    <Link href={`/organizator/${event.created_by}`} className={cardClass + " active:bg-zinc-800 transition-colors"}>
                      {inner}
                    </Link>
                  ) : orgLabel ? (
                    <div className={cardClass}>{inner}</div>
                  ) : null}
                  {extraOrg && (
                    <div className="mt-2 px-1 text-[12px] text-zinc-400">
                      Organizator wydarzenia: <span className="font-bold text-zinc-200">{extraOrg}</span>
                    </div>
                  )}
                  {event.website_url && (
                    <a
                      href={href}
                      target="_blank"
                      rel="noopener noreferrer"
                      className={`${orgLabel || hasProfileLink ? "mt-2" : "mt-5"} flex min-h-11 items-center justify-between gap-3 rounded-xl border border-zinc-800 bg-zinc-900 px-3 text-[13px] text-green-400 transition-colors active:bg-zinc-800`}
                    >
                      <span className="min-w-0 truncate">Więcej informacji · {host}</span>
                      <span aria-hidden="true">↗</span>
                    </a>
                  )}
                </>
              )
            })()}

            {/* Telefon do rezerwacji: cała karta jest przyciskiem tel: (duży cel dla kciuka). */}
            {phone && (
              <a
                href={telHref(phone) || undefined}
                className="mt-5 flex items-center justify-between gap-3 rounded-2xl border border-zinc-800 bg-zinc-900 px-4 py-3 active:bg-zinc-800"
              >
                <span className="min-w-0">
                  <span className="block text-[10px] font-semibold uppercase tracking-wide text-zinc-500">Rezerwacje</span>
                  <span className="block text-[15px] font-black text-white">{phone}</span>
                </span>
                <span className="flex-shrink-0 rounded-xl bg-green-500 px-4 py-2 text-[13px] font-black text-black">📞 Zadzwoń</span>
              </a>
            )}

            {/* Kup bilety + Dodaj do kalendarza obok siebie w jednym wierszu
                (jak na desktopie) — wcześniej każdy był osobnym, pełnoszerokim
                przyciskiem pod spodem. */}
            <div className="mt-5 flex gap-2">
              {/* 2026-10-07: jak na desktopie: przy wydarzeniach bezpłatnych ten sam link to "Rejestracja". */}
              {event.ticket_url && (
                <a
                  href={event.ticket_url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex-1 py-3.5 rounded-2xl text-[14px] font-black flex items-center justify-center gap-2 bg-green-500 text-black"
                >
                  {event.is_free ? "📝 Rejestracja" : "🎟️ Kup bilety"}
                </a>
              )}
              <AddToCalendarButton event={event} variant="dark" />
            </div>
          </div>
        )}

        {/* Tab 1: Program (jeśli jest) */}
        {activeTab === 1 && hasTabs && (
          <EventSchedule schedule={event.schedule} eventDate={event.start_date} variant="dark" />
        )}

        {/* Tab: Lokalizacja */}
        {((activeTab === 1 && !hasTabs) || (activeTab === 2 && hasTabs)) && (
          <div>
            <div className="rounded-xl overflow-hidden border border-zinc-800 h-48 mb-3">
              <EventMap
                city={event.city}
                location={event.address}
                latitude={event.latitude}
                longitude={event.longitude}
              />
            </div>
            <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-3 flex items-center justify-between">
              <div>
                <div className="text-[13px] font-bold text-white">
                  {event.venue_name || event.address || event.city}
                </div>
                {event.city && event.address && (
                  <div className="text-[11px] text-zinc-500 mt-0.5">{event.city}</div>
                )}
              </div>
              
              <a  href={mapsUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="text-[11px] font-bold text-black bg-green-500 px-3 py-2 rounded-lg flex items-center gap-1.5"
              >
                Nawiguj
              </a>
            </div>

            {event.location_notes && (
              <div className="mt-3 bg-zinc-900 border border-zinc-800 rounded-xl p-3 flex gap-2.5">
                <span className="text-[13px] flex-shrink-0">ℹ️</span>
                <p className="text-[12px] text-zinc-300 leading-relaxed whitespace-pre-line">
                  {event.location_notes}
                </p>
              </div>
            )}
          </div>
        )}
      </div>

    </div>
  )
}