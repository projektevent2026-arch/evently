'use client'

import { matchesQuery } from '@/lib/searchEvent'
import { useEffect, useLayoutEffect, useState, useRef, useCallback } from 'react'
import { useRouter } from 'next/navigation'
import Link from 'next/link'
import Image, { getImageProps } from 'next/image'
import { useFavorites } from '@/hooks/useFavorites'
import PosterModal from '@/components/PosterModal'
import { dateBadgeParts, isToday, isTomorrow, isThisWeekend, isSameLocalDate, haversineKm, formatDist, distFromLabel, pluralWydarzenia } from '@/lib/eventFormat'
import { normalizeCategory, CATEGORY_LABELS as CAT_LABELS, CATEGORY_BADGE_CLASSES as CAT_COLORS } from '@/lib/eventCategory'

interface Event {
  id: string
  title: string
  start_date: string
  end_date: string | null
  start_time: string | null
  end_time: string | null
  next_date: string
  next_start_time: string | null
  next_end_time: string | null
  dates?: { date: string; start_time: string | null }[]
  schedule_type: string
  location_name: string | null
  venue_name: string | null
  address: string | null
  city: string | null
  category: string | null
  image_url: string | null
  cover_image_url: string | null
  is_free: boolean
  rsvp_count: number
  latitude: number | null
  longitude: number | null
}

const CITY_COORDS: Record<string, [number, number]> = {
  'Suwałki':   [54.1113, 22.9302],
  'Białystok': [53.1325, 23.1688],
  'Olsztyn':   [53.7784, 20.4801],
  'Łomża':     [53.1781, 22.0588],
  'Augustów':  [53.8435, 22.9796],
  'Elk':       [53.8278, 22.3576],
}

const CATEGORIES = [
  { id: 'all',     label: 'Wszystkie', emoji: '🏠' },
  { id: 'festyny', label: 'Festyny',   emoji: '🎪' },
  { id: 'kultura', label: 'Kultura',   emoji: '🎭' },
  { id: 'muzyka',  label: 'Muzyka',    emoji: '🎵' },
  { id: 'sport',   label: 'Sport',     emoji: '⚽' },
  { id: 'targi',   label: 'Targi/Biznes', emoji: '🏢' },
  { id: 'jedzenie', label: 'Jedzenie', emoji: '🍽️' },
]

const RADII = [5, 10, 25, 50]

// 2026-10-28 (B24): filtry listy (kategoria, data, wyszukiwanie) i pozycja przewijania
// przeżywają wejście w wydarzenie i cofnięcie. sessionStorage, nie localStorage:
// nowa sesja (zamknięta aplikacja) zaczyna od "Wszystkie", a zapis starszy niż 30 minut
// jest ignorowany, żeby "Dziś" nie zostało na jutro. Logo (goHome) czyści zapis.
const FILTERS_KEY = 'evently_home_filters'
const SCROLL_KEY = 'evently_home_scroll'
const FILTERS_TTL_MS = 30 * 60 * 1000
const VALID_DATES = ['all', 'today', 'tomorrow', 'weekend', 'custom']

type SavedFilters = {
  category: string
  date: 'all' | 'today' | 'tomorrow' | 'weekend' | 'custom'
  customDate: string
  search: string
}

function readSavedFilters(): SavedFilters | null {
  try {
    const raw = sessionStorage.getItem(FILTERS_KEY)
    if (!raw) return null
    const o = JSON.parse(raw)
    if (!o || typeof o.savedAt !== 'number' || Date.now() - o.savedAt > FILTERS_TTL_MS) return null
    if (!CATEGORIES.some(c => c.id === o.category)) return null
    if (!VALID_DATES.includes(o.date)) return null
    return {
      category: o.category,
      date: o.date,
      customDate: typeof o.customDate === 'string' ? o.customDate : '',
      search: typeof o.search === 'string' ? o.search : '',
    }
  } catch {
    return null
  }
}

// Klik w kartę: zapamiętaj przewijanie i odśwież czas ważności filtrów. Klik w "Plakat"
// (preventDefault) nie opuszcza listy, więc wtedy nic nie zapisujemy.
function rememberHomeState(e: { defaultPrevented: boolean }) {
  if (e.defaultPrevented) return
  try {
    sessionStorage.setItem(SCROLL_KEY, String(Math.round(window.scrollY)))
    const raw = sessionStorage.getItem(FILTERS_KEY)
    if (raw) {
      const o = JSON.parse(raw)
      o.savedAt = Date.now()
      sessionStorage.setItem(FILTERS_KEY, JSON.stringify(o))
    }
  } catch {}
}

// ─────────────────────────────────────────────────────────────
// FETCH z timeoutem + retry. To jest fix na P1 (nieskończone „Ładowanie").
// Jak zapytanie zawiśnie -> po TIMEOUT_MS abort -> ponów. Po MAX_RETRIES
// nieudanych prób -> rzuć błąd, żeby UI pokazało guzik „Spróbuj ponownie".
//
// ZMIANA: zamiast pytać Supabase bezpośrednio, pytamy współdzielony,
// cache'owany endpoint /api/events (revalidate: 60) — ten sam co
// EventsGrid i EventMap. Limit 100 zostaje zachowany, tylko przeniesiony
// na klienta (endpoint zwraca wszystko, bo EventsGrid go potrzebuje bez limitu).
// ─────────────────────────────────────────────────────────────
const TIMEOUT_MS = 8000
const MAX_RETRIES = 2

async function fetchEventsWithRetry(): Promise<Event[]> {
  let lastErr: unknown = null

  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    const controller = new AbortController()
    const timeoutId = setTimeout(() => controller.abort(), TIMEOUT_MS)

    try {
      const res = await fetch('/api/events', { signal: controller.signal })
      clearTimeout(timeoutId)

      if (!res.ok) throw new Error('Błąd pobierania: ' + res.status)
        const data: Event[] = await res.json()
        return data.slice(0, 100)
    } catch (err) {
      clearTimeout(timeoutId)
      lastErr = err
      // krótka pauza przed kolejną próbą (0.8s, 1.6s)
      if (attempt < MAX_RETRIES) {
        await new Promise(r => setTimeout(r, 800 * (attempt + 1)))
      }
    }
  }

  throw lastErr ?? new Error('fetch events failed')
}

// Geokoder miast — ten sam wzorzec co LocationSidebar / EventMap (Nominatim + PL).
// countrycodes=pl -> „Ełk" trafia w polski Ełk, nie amerykański. Zwraca [lat, lon] albo null.
// To naprawia bug: miasto wpisane ręcznie (Olecko, Pisz, Gołdap) spoza CITY_COORDS
// nie dostawało współrzędnych -> brak dystansu i filtra promienia.
async function geocodeCity(query: string): Promise<[number, number] | null> {
  try {
    const url = `/api/nominatim?op=search&q=${encodeURIComponent(query)}&limit=1&fallback=world`
    const res = await fetch(url)
    const data = await res.json()
    if (Array.isArray(data) && data[0]) {
      const lat = parseFloat(data[0].lat)
      const lon = parseFloat(data[0].lon)
      if (!isNaN(lat) && !isNaN(lon)) return [lat, lon]
    }
    return null
  } catch {
    return null
  }
}


function CityDropdown({ city, onClose, onSelectGPS, onSelectCity, radius, onSetRadius }: {
  city: string; onClose: () => void
  onSelectGPS: () => void; onSelectCity: (c: string) => void
  radius: number; onSetRadius: (r: number) => void
}) {
  const [showSearch, setShowSearch] = useState(false)
  const [input, setInput] = useState('')
  const POPULAR = Object.keys(CITY_COORDS)

  return (
    <div className="fixed inset-0 z-50" onClick={onClose}>
      <div
        className="absolute top-[108px] left-4 w-72 bg-zinc-900 border border-zinc-700 rounded-2xl p-4 shadow-2xl"
        onClick={e => e.stopPropagation()}
      >
        <p className="text-[11px] text-zinc-400 font-semibold mb-3">Lokalizacja</p>

        <button onClick={() => { onSelectGPS(); onClose() }}
          className="w-full flex items-center gap-3 bg-zinc-800 rounded-xl px-3 py-3 mb-2 text-left">
          <div className="w-8 h-8 bg-green-500/20 rounded-lg flex items-center justify-center flex-shrink-0">
            <span className="text-green-400 text-base">↗</span>
          </div>
          <div>
            <div className="text-[13px] font-bold text-white">Moja lokalizacja</div>
            <div className="text-[11px] text-zinc-500">Wykryj moją pozycję</div>
          </div>
        </button>

        <button onClick={() => setShowSearch(!showSearch)}
          className="w-full flex items-center gap-3 bg-zinc-800 rounded-xl px-3 py-3 mb-4 text-left">
          <div className="w-8 h-8 bg-zinc-700 rounded-lg flex items-center justify-center flex-shrink-0">
            <span className="text-zinc-400 text-base">📍</span>
          </div>
          <div>
            <div className="text-[13px] font-bold text-white">Wybierz miasto</div>
            <div className="text-[11px] text-zinc-500">Szukaj miasta</div>
          </div>
        </button>

        {showSearch && (
          <div className="mb-4">
            <div className="bg-zinc-800 rounded-xl px-3 py-2.5 flex items-center gap-2 mb-2">
              <span className="text-zinc-500">🔍</span>
              <input
                className="flex-1 bg-transparent text-[12px] text-zinc-300 placeholder-zinc-600 outline-none"
                placeholder="Wpisz miasto..."
                value={input}
                onChange={e => setInput(e.target.value)}
                onKeyDown={e => {
                  if (e.key === 'Enter' && input.trim()) { onSelectCity(input.trim()); onClose() }
                }}
                autoFocus
                onClick={e => e.stopPropagation()}
              />
            </div>
            <div className="flex flex-wrap gap-1.5">
              {POPULAR.map(c => (
                <button key={c} onClick={() => { onSelectCity(c); onClose() }}
                  className={`px-2.5 py-1 rounded-lg text-[10px] font-bold border ${
                    c === city ? 'bg-green-500 text-black border-green-500' : 'bg-zinc-800 text-zinc-400 border-zinc-700'
                  }`}>
                  {c}
                </button>
              ))}
            </div>
          </div>
        )}

        <p className="text-[11px] text-zinc-400 font-semibold mb-2">Promień</p>
        <div className="flex gap-2">
          {RADII.map(r => (
            <button key={r} onClick={() => onSetRadius(r)}
              className={`flex-1 py-2 rounded-xl text-[11px] font-bold border transition-colors ${
                r === radius ? 'bg-green-500 text-black border-green-500' : 'bg-zinc-800 text-zinc-400 border-zinc-700'
              }`}>
              {r} km
            </button>
          ))}
        </div>
      </div>
    </div>
  )
}

// Rozgrzewa obraz hero strony wydarzenia: to samo żądanie, które potem zrobi EventHero
// (te same sizes i ten sam srcSet, więc przeglądarka wybiera ten sam adres /_next/image).
function warmHero(src?: string | null) {
  if (!src || typeof window === 'undefined') return
  try {
    const { props } = getImageProps({ src, alt: '', fill: true, sizes: '100vw' })
    const im = new window.Image()
    im.sizes = '100vw'
    if (props.srcSet) im.srcset = props.srcSet
    im.src = props.src
  } catch {}
}

function EventCard({ event, distance, distFrom }: { event: Event; distance: number | null; distFrom: string }) {
  const [posterSrc, setPosterSrc] = useState<string | null>(null)
  // Ulubione na localStorage — bez kont.
  const { isFavorite, toggleFavorite } = useFavorites()
  const liked = isFavorite(event.id)
  const normCat = normalizeCategory(event.category)
  const tagColor = CAT_COLORS[normCat] ?? 'bg-zinc-600 text-white'
  const tagLabel = CAT_LABELS[normCat] ?? normCat
  const { day, month, isToday: today, isTomorrow: tomorrow } = dateBadgeParts(event.next_date)
  const time = event.next_start_time?.slice(0, 5)
  const img = event.cover_image_url || event.image_url
  const posterImg = event.image_url || event.cover_image_url

  return (
    <>
      {posterSrc && <PosterModal src={posterSrc} onClose={() => setPosterSrc(null)} />}
      <Link href={`/events/${event.id}`} onClick={(e) => { rememberHomeState(e); if (!e.defaultPrevented) warmHero(event.cover_image_url) }} className="block mb-3">
        <div className="rounded-2xl border border-zinc-800 bg-zinc-900 overflow-hidden">
          <div className="p-3">
            <div className="flex items-start justify-between mb-2">
              <span className={`text-[9px] font-black px-2 py-1 rounded-lg ${tagColor}`}>
                {tagLabel.toUpperCase()}
              </span>
              <div className="flex items-center gap-2">
                <button
                  onClick={e => { e.preventDefault(); toggleFavorite(event.id) }}
                  aria-label={liked ? 'Usuń z ulubionych' : 'Dodaj do ulubionych'}
                  className={`w-8 h-8 rounded-full flex items-center justify-center text-sm transition-colors ${
                    liked ? 'bg-red-500 text-white' : 'bg-zinc-800 text-zinc-400'
                  }`}
                >
                  {liked ? '♥' : '♡'}
                </button>
                {event.schedule_type === 'recurring' ? (
                  <div className="flex flex-col items-center px-2.5 py-1 rounded-xl min-w-[42px] bg-purple-500">
                    <span className="text-[9px] font-black leading-none text-white text-center">CYKL.</span>
                    <span className="text-[8px] font-bold text-white/80 leading-none mt-0.5">{day} {month}</span>
                  </div>
                ) : (
                  <div className={`flex flex-col items-center px-2.5 py-1 rounded-xl min-w-[42px] ${
                    today ? 'bg-green-500' : tomorrow ? 'bg-yellow-400' : 'bg-zinc-800'
                  }`}>
                    <span className={`text-[16px] font-black leading-none ${
                      today || tomorrow ? 'text-black' : 'text-white'
                    }`}>{today ? 'DZIŚ' : tomorrow ? 'JUTRO' : day}</span>
                    {!today && !tomorrow && (
                      <span className="text-[9px] font-bold text-zinc-400 leading-none mt-0.5">{month}</span>
                    )}
                  </div>
                )}
              </div>
            </div>

            <div className="flex gap-3">
              <div className="flex-1 min-w-0">
                <p className="text-[15px] font-black text-white leading-tight mb-1 line-clamp-2">
                  {event.title}
                </p>
                {(event.venue_name || event.location_name) && (
                  <p className="text-[11px] text-zinc-400 mb-0.5">
                    👥 {event.venue_name || event.location_name}
                  </p>
                )}
                {event.address && (
                  <p className="text-[10px] text-zinc-500 mb-0.5">
                    📍 {event.address}{event.city ? `, ${event.city}` : ''}
                  </p>
                )}
                {distance !== null && (
                  <p className="text-[11px] font-semibold text-green-400">
                    📍 {formatDist(distance, distFrom)}
                  </p>
                )}
                {time && (
                  <p className="text-[10px] text-zinc-500 mt-0.5">
                    🕐 {time}{event.end_time ? ` – ${event.end_time.slice(0,5)}` : ''}
                  </p>
                )}
                <span className={`inline-block mt-1 text-[9px] font-bold px-2 py-0.5 rounded-lg border ${
                  event.is_free
                    ? 'text-green-400 bg-green-500/10 border-green-500/20'
                    : 'text-red-400 bg-red-500/10 border-red-500/20'
                }`}>
                  {event.is_free ? 'Wstęp wolny' : 'Wstęp płatny'}
                </span>
              </div>

              {/* Zdjęcie + przycisk "Plakat" razem w prawej kolumnie, pod
                  miniaturką — wcześniej "Plakat" był osobnym, pełnoszerokim
                  wierszem na samym dole karty, wizualnie oderwanym od
                  "Wstęp wolny" w lewej kolumnie. Teraz oba lądują na
                  podobnej wysokości, blisko siebie. */}
              {img && (
                <div className="flex-shrink-0 w-20 flex flex-col gap-1.5">
                  <div className="relative w-20 h-20 rounded-xl overflow-hidden border border-zinc-700">
                    <Image src={img} alt={event.title} fill sizes="80px" className="object-cover" />
                  </div>
                  {posterImg && (
                    <button
                      onClick={e => { e.preventDefault(); setPosterSrc(posterImg) }}
                      className="w-full flex items-center justify-center gap-1 text-[9px] font-bold text-green-400 border border-green-500/30 bg-green-500/10 px-1 py-1.5 rounded-lg">
                      👁 Plakat
                    </button>
                  )}
                </div>
              )}
            </div>

            {/* Osobny wiersz ze strzałką ">" usunięty — cała karta jest i tak
                klikalna (owinięta w <Link>), a ten wiersz tylko generował
                pusty pas pod przyciskiem "Plakat" bez żadnej dodatkowej
                funkcji. */}
          </div>
        </div>
      </Link>
    </>
  )
}

export function MobileHome({ initialEvents }: { initialEvents?: Event[] }) {
  const router = useRouter()
  const dateInputRef = useRef<HTMLInputElement>(null)

  // Pierwszy render: initialEvents z SSR (app/page.tsx) — zero pustego
  // stanu "Ładowanie..." na starcie (to był główny powód LCP 5,1s na
  // mobile w PageSpeed z 22.09.2026). Jeśli SSR się wywalił,
  // initialEvents jest undefined i wraca normalny fetch po stronie
  // klienta jak dawniej.
  const [events, setEvents] = useState<Event[]>(initialEvents ?? [])
  const [loading, setLoading] = useState(!initialEvents)
  const [loadError, setLoadError] = useState(false)
  const [userLat, setUserLat] = useState<number | null>(null)
  const [userLon, setUserLon] = useState<number | null>(null)
  const [gpsActive, setGpsActive] = useState(false)
  const [gpsLoading, setGpsLoading] = useState(false)
  const [city, setCity] = useState('Suwałki')
  // Współrzędne wybranego miasta. Dla miast z CITY_COORDS bierzemy je od razu,
  // dla wpisanych ręcznie dociągamy z Nominatim. Domyślnie Suwałki.
  const [cityCoords, setCityCoords] = useState<[number, number] | null>(CITY_COORDS['Suwałki'] ?? null)
  const [cityLoading, setCityLoading] = useState(false)
  const [showCityDropdown, setShowCityDropdown] = useState(false)
  // Promień był zwykłym useState(25) — resetował się do 25 przy KAŻDYM
  // odświeżeniu strony, bo nic go nigdzie nie zapisywało. events-grid.tsx
  // (inny komponent na tej samej stronie) trzyma to samo w URL i przez to
  // przetrwa odświeżenie — tu robimy to przez localStorage, bo ten komponent
  // nie operuje na parametrach URL.
  // Domyślny promień 50 km (było 25): Pułsk (27,5 km), Sejny (27 km) i Augustów (30 km) leżą poza 25 km od Suwałk, więc ich wydarzenia były domyślnie niewidoczne.
  // Zapisaną wartość wczytuje useLayoutEffect niżej. Czytanie localStorage w inicjalizatorze dawało hydration mismatch (serwer 50, klient np. 25).
  const [radius, setRadius] = useState(50)
  const [activeDate, setActiveDate] = useState<'all'|'today'|'tomorrow'|'weekend'|'custom'>('all')
  const [customDate, setCustomDate] = useState('')
  const [activeCategory, setActiveCategory] = useState('all')
  const [search, setSearch] = useState('')

  // B24: odtworzenie filtrów po powrocie z wydarzenia. Layout effect działa przed
  // pierwszym malowaniem, więc nie ma mignięcia listy "Wszystkie". Zapis (niżej) czeka na
  // filtersLoaded, żeby domyślne wartości nie nadpisały zapisanych przed odczytem.
  const [filtersLoaded, setFiltersLoaded] = useState(false)
  useLayoutEffect(() => {
    const saved = readSavedFilters()
    if (saved) {
      setActiveCategory(saved.category)
      setActiveDate(saved.date)
      setCustomDate(saved.customDate)
      setSearch(saved.search)
    }
    try {
      const parsed = parseInt(localStorage.getItem('evently_radius') ?? '', 10)
      if ([5, 10, 25, 50].includes(parsed)) setRadius(parsed)
    } catch {}
    setFiltersLoaded(true)
  }, [])

  useEffect(() => {
    if (!filtersLoaded) return
    try {
      sessionStorage.setItem(FILTERS_KEY, JSON.stringify({
        category: activeCategory, date: activeDate, customDate, search, savedAt: Date.now(),
      }))
    } catch {}
  }, [filtersLoaded, activeCategory, activeDate, customDate, search])

  // B24: przewinięcie do miejsca, z którego wyszliśmy w wydarzenie (jednorazowo, dopiero
  // gdy lista jest już wyrenderowana z odtworzonymi filtrami).
  const scrollRestored = useRef(false)
  useEffect(() => {
    if (!filtersLoaded || loading || scrollRestored.current) return
    scrollRestored.current = true
    try {
      const raw = sessionStorage.getItem(SCROLL_KEY)
      if (!raw) return
      sessionStorage.removeItem(SCROLL_KEY)
      const y = parseInt(raw, 10)
      if (!isNaN(y) && y > 0 && readSavedFilters()) {
        requestAnimationFrame(() => window.scrollTo(0, y))
      }
    } catch {}
  }, [filtersLoaded, loading])

  useEffect(() => {
    if (!filtersLoaded) return
    try { localStorage.setItem('evently_radius', String(radius)) } catch {}
  }, [filtersLoaded, radius])

  const effLat = gpsActive ? userLat : (cityCoords?.[0] ?? null)
  const effLon = gpsActive ? userLon : (cityCoords?.[1] ?? null)

  // Wybór miasta (z listy popularnych albo wpisane ręcznie). Ustala współrzędne:
  // najpierw słownik CITY_COORDS, a jak nie ma -> geokoder Nominatim.
  const selectCity = async (name: string) => {
    setGpsActive(false)
    localStorage.removeItem('evently_lat')
    localStorage.removeItem('evently_lon')
    setCity(name)
    localStorage.setItem('evently_city', name)
    localStorage.setItem('evently_mode', 'city')

    let coords: [number, number] | null = CITY_COORDS[name] ?? null
    if (!coords) {
      setCityLoading(true)
      coords = await geocodeCity(name)
      setCityLoading(false)
    }
    setCityCoords(coords)
    if (coords) {
      localStorage.setItem('evently_city_lat', String(coords[0]))
      localStorage.setItem('evently_city_lon', String(coords[1]))
    } else {
      localStorage.removeItem('evently_city_lat')
      localStorage.removeItem('evently_city_lon')
    }
  }

  const applyPosition = async (lat: number, lon: number) => {
    setUserLat(lat)
    setUserLon(lon)
    setGpsActive(true)
    setGpsLoading(false)
    localStorage.setItem('evently_lat', String(lat))
    localStorage.setItem('evently_lon', String(lon))
    try {
      const res = await fetch(`/api/nominatim?op=reverse&lat=${lat}&lon=${lon}`)
      const data = await res.json()
      const name = data.address?.city || data.address?.town || data.address?.village || 'Moja lokalizacja'
      setCity(name)
      localStorage.setItem('evently_city', name)
      localStorage.setItem('evently_mode', 'gps')
    } catch {
      setCity('Moja lokalizacja')
    }
  }

  const requestGPS = () => {
    if (!navigator.geolocation) return
    setGpsLoading(true)

    const watchId = navigator.geolocation.watchPosition(
      p => {
        const isStale = p.timestamp < Date.now() - 5000
        if (isStale) return
        navigator.geolocation.clearWatch(watchId)
        applyPosition(p.coords.latitude, p.coords.longitude)
      },
      () => setGpsLoading(false),
      { maximumAge: 0, timeout: 15000, enableHighAccuracy: true }
    )

    setTimeout(() => {
      navigator.geolocation.clearWatch(watchId)
      setGpsLoading(false)
    }, 8000)
  }

  // loadEvents wydzielone, żeby guzik „Spróbuj ponownie" mógł je wywołać.
  const loadEvents = useCallback(async () => {
    setLoading(true)
    setLoadError(false)
    try {
      const list = await fetchEventsWithRetry()
      setEvents(list)
    } catch (err) {
      console.error('[Evently] Nie udało się pobrać wydarzeń:', err)
      setLoadError(true)
    } finally {
      setLoading(false)
    }
  }, [])

  // Logo w headerze: reset filtrów do stanu domyślnego + świeże dane z serwera
  // (router.refresh() wymusza ominięcie cache'u routera dla strony z
  // export const revalidate = 60) + fetch listy wydarzeń jeszcze raz.
  const goHome = useCallback(() => {
    setSearch('')
    setActiveCategory('all')
    setActiveDate('all')
    setCustomDate('')
    try { sessionStorage.removeItem(SCROLL_KEY) } catch {}
    window.scrollTo({ top: 0, behavior: 'smooth' })
    router.refresh()
    loadEvents()
  }, [router, loadEvents])


  // Powrót do aplikacji po dłuższej przerwie (PWA w tle): ciche odświeżenie listy,
  // żeby nie pokazywać wydarzeń, które się skończyły lub zostały usunięte, i żeby
  // plakietki "DZIŚ"/"JUTRO" przeliczyły się od nowa. Bez spinnera; przy błędzie
  // zostaje dotychczasowa lista.
  const hiddenAtRef = useRef<number | null>(null)
  useEffect(() => {
    const STALE_MS = 5 * 60 * 1000
    const onVisibilityChange = async () => {
      if (document.visibilityState === 'hidden') {
        hiddenAtRef.current = Date.now()
        return
      }
      const hiddenAt = hiddenAtRef.current
      hiddenAtRef.current = null
      if (hiddenAt === null || Date.now() - hiddenAt < STALE_MS) return
      try {
        const list = await fetchEventsWithRetry()
        setEvents(list)
      } catch {
        // cicho: lepsza stara lista niż ekran z błędem po powrocie do aplikacji
      }
    }
    document.addEventListener('visibilitychange', onVisibilityChange)
    return () => document.removeEventListener('visibilitychange', onVisibilityChange)
  }, [])

  useEffect(() => {
    const savedLat = localStorage.getItem('evently_lat')
    const savedLon = localStorage.getItem('evently_lon')
    const savedCity = localStorage.getItem('evently_city')
    const savedMode = localStorage.getItem('evently_mode')

    if (savedCity) setCity(savedCity)

    if (savedLat && savedLon && savedMode === 'gps') {
      setUserLat(parseFloat(savedLat))
      setUserLon(parseFloat(savedLon))
      setGpsActive(true)
      requestGPS()
    } else if (savedMode === 'city') {
      setGpsActive(false)
      // Odtwórz współrzędne miasta: zapisane z geokodera -> słownik -> null.
      const cLat = localStorage.getItem('evently_city_lat')
      const cLon = localStorage.getItem('evently_city_lon')
      if (cLat && cLon) {
        setCityCoords([parseFloat(cLat), parseFloat(cLon)])
      } else if (savedCity && CITY_COORDS[savedCity]) {
        setCityCoords(CITY_COORDS[savedCity])
      } else {
        setCityCoords(null)
      }
    } else {
      requestGPS()
    }
  }, [])

  useEffect(() => {
    // Dane już są z SSR — pierwszy fetch niepotrzebny. goHome() (klik
    // w logo) dalej może wywołać loadEvents() ręcznie, to się nie zmienia.
    if (initialEvents) return
    loadEvents()
  }, [loadEvents, initialEvents])

  const distFrom = distFromLabel(city, gpsActive)
  const withDistance = events.map(e => ({
    ...e,
    distance: (effLat !== null && effLon !== null && e.latitude !== null && e.longitude !== null)
      ? haversineKm(effLat, effLon, e.latitude, e.longitude) : null
  }))

  // Promień decyduje TYLKO promień (bez chipów daty/kategorii): jeśli w wybranym
  // 50 km nie ma nic ze znaną odległością, rozszerzamy raz do 100 km.
  const RADIUS_FALLBACK = 100
  const isSearching = search.trim() !== ''
  const cityUnknown = !gpsActive && !gpsLoading && !cityLoading && effLat === null
  const countWithin = (r: number) =>
    withDistance.filter(e => e.distance !== null && e.distance <= r).length
  const expanded = !cityUnknown && !isSearching && radius === 50 && countWithin(50) === 0
  const effRadius = expanded ? RADIUS_FALLBACK : radius

  // 2026-11-29 (B57): filtr dnia sprawdza WSZYSTKIE nadchodzące terminy wydarzenia
  // (e.dates z getPublishedEvents), nie tylko najbliższy (next_date). Wydarzenie
  // z terminami 10, 14, 16 i 20 grudnia ma się pokazać po wybraniu każdego z tych dni.
  // Gdy dates brakuje (np. błąd zapytania o terminy), działa jak dawniej: po next_date.
  const dayFilterOn = activeDate !== 'all' && !(activeDate === 'custom' && !customDate)
  const dayMatches = (d: string) =>
    activeDate === 'today' ? isToday(d)
    : activeDate === 'tomorrow' ? isTomorrow(d)
    : activeDate === 'weekend' ? isThisWeekend(d)
    : isSameLocalDate(d, customDate)
  const matchTerm = (e: { dates?: { date: string; start_time: string | null }[]; next_date: string; next_start_time: string | null }) => {
    if (!dayFilterOn) return null
    const terms = e.dates && e.dates.length > 0 ? e.dates : [{ date: e.next_date, start_time: e.next_start_time }]
    return terms.find(t => dayMatches(t.date)) ?? null
  }

  // Filtry wspólne dla listy I dla liczenia kategorii (patrz categoryCounts
  // niżej) — wydzielone, żeby nie utrzymywać dwóch kopii tych samych
  // czterech warunków. Celowo BEZ filtra kategorii — to jest właśnie ta
  // różnica, dzięki której można policzyć "ile jest w KAŻDEJ kategorii",
  // nie tylko w aktywnie wybranej.
  const passesNonCategoryFilters = (e: typeof withDistance[number]) => {
    // Przy aktywnym wyszukiwaniu promień nie odcina — szukasz konkretnej rzeczy,
    // masz ją znaleźć niezależnie od odległości. Dystans dalej liczy się na karcie.
    if (cityUnknown && !isSearching) return false
    if (!isSearching && e.distance !== null && e.distance > effRadius) return false
    if (dayFilterOn && !matchTerm(e)) return false
    if (search.trim() && !matchesQuery(e, search)) return false
    return true
  }

  const filtered = withDistance
    .filter(e => passesNonCategoryFilters(e) && (activeCategory === 'all' || normalizeCategory(e.category) === activeCategory))
    // Karta ma pokazać dzień, który użytkownik wybrał (np. 14 gru), a nie najbliższy termin (10 gru).
    .map(e => {
      const t = matchTerm(e)
      return t ? { ...e, next_date: t.date, next_start_time: t.start_time } : e
    })
    // 2026-10-29 (B28): kolejność zależy od tego, czy wybrano datę.
    //  - "Wszystkie" (bez wybranej daty): po NAJBLIŻSZYM TERMINIE, przy tym samym terminie po odległości.
    //    Wcześniej lista była zawsze sortowana po odległości, więc wydarzenia z 31 grudnia stały nad tymi z tego tygodnia.
    //  - Dziś / Jutro / Weekend / wybrany dzień: po ODLEGŁOŚCI (wszystkie wydarzenia są z tego samego dnia lub weekendu,
    //    więc o kolejności decyduje to, co jest najbliżej), przy tej samej odległości po godzinie.
    .sort((a, b) => {
      const ta = new Date(a.next_date).getTime()
      const tb = new Date(b.next_date).getTime()
      const byTime = !Number.isNaN(ta) && !Number.isNaN(tb) && ta !== tb ? ta - tb : 0
      const byDistance = a.distance !== null && b.distance !== null && a.distance !== b.distance ? a.distance - b.distance : 0
      const dateChosen = activeDate !== 'all' && !(activeDate === 'custom' && !customDate)
      return dateChosen ? (byDistance || byTime) : (byTime || byDistance)
    })

  // 2026-09-27: kolejność pigułek kategorii odzwierciedla, ile wydarzeń jest
  // w KAŻDEJ z nich przy obecnym promieniu/dacie/wyszukiwaniu — "Wszystkie"
  // zawsze pierwsza, reszta malejąco po liczbie wydarzeń. Samo się dostosowuje
  // do sezonu (festyny latem, mniej zimą) i do zmiany promienia — bez
  // ręcznego przestawiania kolejności co kilka miesięcy.
  const categoryCounts: Record<string, number> = {}
  for (const e of withDistance) {
    if (!passesNonCategoryFilters(e)) continue
    const k = normalizeCategory(e.category)
    categoryCounts[k] = (categoryCounts[k] ?? 0) + 1
  }
  const sortedCategories = [
    CATEGORIES[0],
    ...CATEGORIES.slice(1).sort((a, b) => (categoryCounts[b.id] ?? 0) - (categoryCounts[a.id] ?? 0)),
  ]

  return (
    <div className="min-h-screen bg-[#0a0a0a] text-white pb-[calc(9rem+env(safe-area-inset-bottom))]">
      {showCityDropdown && (
        <CityDropdown
          city={city}
          onClose={() => setShowCityDropdown(false)}
          onSelectGPS={() => { requestGPS(); setCity('Moja lokalizacja') }}
          onSelectCity={c => { selectCity(c) }}
          radius={radius}
          onSetRadius={setRadius}
        />
      )}

      {/* Header — samo logo, klikalne: reset filtrów + odświeżenie listy (goHome).
          Ikona logowania celowo ZDJĘTA (2026-09-21) — Rafał uznał, że
          widoczna ikona konta zmienia odczucie strony z "serwis
          informacyjny" na "platforma z kontami", zbyt wcześnie na tym
          etapie. /login nadal istnieje i działa pod swoim adresem —
          w razie potrzeby logowania z telefonu wejdź tam bezpośrednio
          (albo zapisz jako zakładkę). Dzwonek (push) i avatar-atrapa
          (/profil 404) zostają ukryte do tier D, jak wcześniej. */}
      <div className="px-4 pt-5 pb-3">
        <div className="flex items-center justify-between mb-3">
          <button
            onClick={goHome}
            className="text-[18px] font-black text-green-500 tracking-tight"
          >
            ● evently
          </button>
        </div>

        <button
          onClick={() => setShowCityDropdown(true)}
          className="flex items-center gap-2 bg-zinc-900 border border-zinc-800 rounded-xl px-3 py-2 mb-3"
        >
          <span className="text-green-500 text-sm">📍</span>
          <span className="text-[13px] text-green-500 font-semibold">
            {gpsLoading || cityLoading ? '📡 Szukam...' : city} ▾
          </span>
          {!cityUnknown && <span className="text-[11px] text-zinc-600">• {effRadius} km</span>}
          <span className="text-[11px] text-zinc-500 ml-1">{filtered.length} {pluralWydarzenia(filtered.length)}</span>
        </button>

        <h1 className="text-[22px] font-black leading-tight tracking-tight mb-3">
          Co dzieje się <span className="text-green-500">w pobliżu?</span>
        </h1>

        <div className="bg-zinc-900 border border-zinc-800 rounded-xl px-3 py-2.5 flex items-center gap-2 mb-3">
          <span className="text-zinc-600">🔍</span>
          <input
            className="flex-1 bg-transparent text-[12px] text-zinc-300 placeholder-zinc-600 outline-none"
            placeholder="Szukaj wydarzeń, miejsc, kategorii..."
            value={search}
            onChange={e => setSearch(e.target.value)}
          />
          {search && <button onClick={() => setSearch('')} aria-label="Wyczyść wyszukiwanie" className="text-zinc-600 text-sm">✕</button>}
        </div>

        <div className="flex gap-2 overflow-x-auto scrollbar-hide pb-1 mb-2">
          {sortedCategories.map(cat => (
            <button key={cat.id}
              onClick={e => {
                setActiveCategory(cat.id)
                e.currentTarget.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' })
              }}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[11px] font-bold border transition-colors flex-shrink-0 ${
                activeCategory === cat.id ? 'bg-green-500 text-black border-green-500' : 'bg-zinc-900 text-zinc-400 border-zinc-800'
              }`}>
              <span>{cat.emoji}</span><span>{cat.label}</span>
            </button>
          ))}
        </div>

        <div className="flex gap-2 overflow-x-auto scrollbar-hide pb-1">
          {([
            { id: 'all', label: 'Wszystkie' },
            { id: 'today', label: 'Dziś' },
            { id: 'tomorrow', label: 'Jutro' },
            { id: 'weekend', label: 'Weekend' },
          ] as const).map(d => (
            <button key={d.id}
              onClick={e => {
                setActiveDate(d.id)
                setCustomDate('')
                e.currentTarget.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' })
              }}
              className={`px-3 py-1.5 rounded-lg text-[11px] font-bold border transition-colors flex-shrink-0 ${
                activeDate === d.id ? 'bg-green-500 text-black border-green-500' : 'bg-zinc-900 text-zinc-400 border-zinc-800'
              }`}>
              {d.label}
            </button>
          ))}
          <div className="relative flex-shrink-0">
            <button
              onClick={() => dateInputRef.current?.showPicker?.() || dateInputRef.current?.click()}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[11px] font-bold border transition-colors ${
                activeDate === 'custom' ? 'bg-green-500 text-black border-green-500' : 'bg-zinc-900 text-zinc-400 border-zinc-800'
              }`}>
              📅 {activeDate === 'custom' && customDate
                ? new Date(customDate).toLocaleDateString('pl-PL', { day:'2-digit', month:'2-digit' })
                : 'Kalendarz'}
            </button>
            <input ref={dateInputRef} type="date"
              className="absolute inset-0 opacity-0 w-full cursor-pointer"
              value={customDate}
              onChange={e => { setCustomDate(e.target.value); setActiveDate('custom') }}
            />
          </div>
        </div>
      </div>

      <div className="px-4">
        {loading ? (
          <div className="space-y-3">
            {[1,2,3].map(i => (
              <div key={i} className="rounded-2xl border border-zinc-800 bg-zinc-900 p-3">
                <div className="flex justify-between mb-2">
                  <div className="h-6 w-20 bg-zinc-800 rounded-lg animate-pulse" />
                  <div className="h-10 w-12 bg-zinc-800 rounded-xl animate-pulse" />
                </div>
                <div className="h-5 bg-zinc-800 rounded animate-pulse w-3/4 mb-2" />
                <div className="h-3 bg-zinc-800 rounded animate-pulse w-1/2 mb-1" />
                <div className="h-3 bg-zinc-800 rounded animate-pulse w-2/3" />
              </div>
            ))}
          </div>
        ) : loadError ? (
          <div className="text-center py-16">
            <div className="text-4xl mb-3">📡</div>
            <p className="text-zinc-300 text-sm font-semibold">Nie udało się załadować wydarzeń</p>
            <p className="text-zinc-600 text-xs mt-1 mb-4">Sprawdź połączenie i spróbuj ponownie</p>
            <button
              onClick={loadEvents}
              className="bg-green-500 text-black text-[13px] font-bold px-6 py-2.5 rounded-xl">
              Spróbuj ponownie
            </button>
          </div>
        ) : cityUnknown && !isSearching ? (
          <div className="text-center py-16">
            <div className="text-4xl mb-3">📍</div>
            <p className="text-zinc-400 text-sm font-semibold">Nie znaleziono tego miasta</p>
            <p className="text-zinc-600 text-xs mt-1">Wybierz inne miasto z listy albo użyj lokalizacji GPS</p>
          </div>
        ) : filtered.length === 0 ? (
          <div className="text-center py-16">
            <div className="text-4xl mb-3">🔍</div>
            <p className="text-zinc-400 text-sm font-semibold">
              {countWithin(effRadius) === 0 && !isSearching
                ? `Brak wydarzeń w promieniu ${effRadius} km`
                : 'Brak wydarzeń dla wybranych filtrów'}
            </p>
            <p className="text-zinc-600 text-xs mt-1">Zmień filtry lub miasto</p>
          </div>
        ) : (
          <>
            {expanded && (
              <p className="text-[11px] text-zinc-500 mb-2">
                W promieniu {radius} km nic nie ma, pokazujemy do {effRadius} km.
              </p>
            )}
            {filtered.map(e => <EventCard key={e.id} event={e} distance={e.distance} distFrom={distFrom} />)}
          </>
        )}
      </div>

      {/* Banner skanera — prowadzi do /dodaj-wydarzenie (skaner AI jest w formularzu).
          Wczesniej linkowal do /skanuj -> 404 */}
      <div className="fixed bottom-[72px] left-4 right-4 z-40">
        <Link href="/dodaj-wydarzenie"
          className="bg-zinc-900/95 backdrop-blur border border-zinc-700 rounded-xl px-3 py-2.5 flex items-center gap-3 block shadow-xl">
          <div className="w-9 h-9 bg-green-500/10 rounded-xl flex items-center justify-center text-lg flex-shrink-0">📷</div>
          <div className="flex-1">
            <div className="text-[11px] font-bold text-white flex items-center gap-2">
              Znalazłeś plakat?
              <span className="bg-green-500 text-black text-[7px] font-black px-1.5 py-0.5 rounded">AI</span>
            </div>
            <div className="text-[10px] text-zinc-500">Zeskanuj i dodaj wydarzenie dla całego miasta</div>
          </div>
          <span className="text-zinc-500 text-sm font-bold">›</span>
        </Link>
      </div>
    </div>
  )
}