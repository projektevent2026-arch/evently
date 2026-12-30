"use client"

import PosterScanner from "@/components/admin/PosterScanner"
import PosterModal from "@/components/PosterModal"
import ImageUpload from "@/components/admin/ImageUpload"
import ScheduleEditor from "@/components/admin/ScheduleEditor"
import dynamic from "next/dynamic"
import { useState, useRef, useEffect, useLayoutEffect } from "react"
import { supabase } from "@/lib/supabase"
import { safeUrl } from "@/lib/safeUrl"
import { safeTel } from "@/lib/safeTel"
import { MapPin, ChevronRight, CheckCircle, ZoomIn } from "lucide-react"
import Link from "next/link"
import { classifySchedule, describeSchedule, type DateEntry } from "@/lib/scheduleType"
import { toggleBoldSelection } from "@/lib/eventFormat"
import { geocodeAddress } from "@/lib/geocodeAddress"
import { countryOptions, normalizeCountry, DEFAULT_COUNTRY } from "@/lib/countries"
import { splitPostalCode } from "@/lib/postalCode"
import { cleanPriceNote } from "@/lib/formatPrice"
import { revalidateHome } from "@/lib/revalidateHome"
import { publishedFilter } from "@/lib/publishedFilter"
import TurnstileWidget, { type TurnstileHandle } from "@/components/TurnstileWidget"

const LocationPicker = dynamic(
  () => import("@/components/admin/LocationPicker"),
  { ssr: false }
)

const CATEGORIES = ["festyny","kultura","muzyka","sport","targi","jedzenie"]
const CATEGORY_LABELS: Record<string,string> = {
  festyny:"Festyny 🎪", kultura:"Kultura 🎭", muzyka:"Muzyka 🎵", sport:"Sport ⚽", targi:"Targi/Biznes 🏢", jedzenie:"Jedzenie 🍽️"
}

// Zwraca dzisiejszą datę jako YYYY-MM-DD (do atrybutu min i porównań)
//
// UWAGA: nie liczyć tego przez toISOString(). setHours(0,0,0,0) ustawia
// północ w czasie LOKALNYM, ale toISOString() konwertuje na UTC — dla
// Polski (UTC+1/+2) to ZAWSZE cofa datę o jeden dzień, przez cały dzień.
// Ten sam bug znaleziony i naprawiony w components/EventDatesList.tsx
// oraz app/admin/wydarzenia/AdminWydarzenie.tsx — budujemy string ręcznie
// z lokalnych getFullYear/getMonth/getDate.
function localDateStr(d: Date): string {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, "0")
  const day = String(d.getDate()).padStart(2, "0")
  return `${y}-${m}-${day}`
}

function todayStr(): string {
  return localDateStr(new Date())
}

const emptyForm = {
  title: "", description: "",
  city: "", address: "", venue_name: "",
  // Kraj zapisujemy w events.country_code. Kod pocztowy służy TYLKO do znalezienia
  // pinezki (geokoder) i nie jest zapisywany — w bazie nie ma na niego kolumny.
  country_code: DEFAULT_COUNTRY, postal_code: "",
  category: "", cover_image_url: "", image_url: "",
  ticket_url: "", website_url: "", photos_url: "",
  reservation_phone: "", phone_declared: false,
  organizer_name: "", organizer_email: "",
  price_from: "0", price_currency: "PLN", price_note: "", is_free: true,
  latitude: "", longitude: "",
  location_notes: "",
  schedule: [] as any[],
}

// 2026-10-07: e-mail kontaktowy zgłaszającego trzymamy w osobnej tabeli event_contacts (RLS: personel
// i właściciel wydarzenia), a nie w events.organizer_email, bo tabela events jest czytelna dla każdego
// zalogowanego. Błąd zapisu e-maila celowo NIE przerywa zapisu wydarzenia (e-mail jest opcjonalny),
// ale trafia do konsoli, żeby zepsuta polityka nie przepadła bez śladu.
async function saveContactEmail(eventId: string, email: string) {
  const value = email.trim()
  const { error } = value
    ? await supabase.from("event_contacts").upsert({ event_id: eventId, email: value }, { onConflict: "event_id" })
    : await supabase.from("event_contacts").delete().eq("event_id", eventId)
  if (error) console.error("[Evently] Nie udało się zapisać e-maila kontaktowego:", error.message)
}

// 2026-10-08: ostrzeżenie o możliwym duplikacie. Przy DODAWANIU nowego wydarzenia (nie przy edycji)
// szukamy opublikowanych wydarzeń z którymkolwiek z tych samych terminów i podobnym tytułem.
// To tylko OSTRZEŻENIE, nigdy blokada: cykliczne imprezy (ten sam tytuł, to samo miejsce, co tydzień)
// są w pełni legalne, więc decyzja zawsze zostaje po stronie osoby dodającej.
// Widzi tylko wydarzenia opublikowane (widok public_events) — dwa zgłoszenia publiczne oczekujące
// na moderację nie zobaczą się nawzajem. Błąd zapytania NIE blokuje zapisu (fail-open).
type DuplicateCandidate = {
  id: string
  title: string
  slug: string
  city: string | null
  venue_name: string | null
  image_url: string | null
  cover_image_url: string | null
}

function DuplicatePreview({ slug, title }: { slug: string; title: string }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}
        style={{fontSize:"0.85rem",fontWeight:600,color:"#16a34a",background:"none",border:"none",cursor:"pointer",whiteSpace:"nowrap",padding:"0.4rem 0.2rem"}}>
        Podgląd
      </button>
      {open && (
        <div role="dialog" aria-modal="true" aria-label={`Podgląd: ${title}`}
          style={{position:"fixed",inset:0,zIndex:9999,background:"white",display:"flex",flexDirection:"column"}}>
          <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:8,padding:"0.6rem 0.8rem",borderBottom:"1px solid #e5e7eb",background:"white"}}>
            <span style={{fontWeight:600,fontSize:"0.9rem",color:"#111827",overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{title}</span>
            <button type="button" onClick={() => setOpen(false)}
              style={{padding:"0.5rem 0.9rem",background:"#16a34a",color:"white",border:"none",borderRadius:8,cursor:"pointer",fontWeight:600,fontSize:"0.85rem",flexShrink:0}}>
              Zamknij
            </button>
          </div>
          <iframe src={`/events/${slug}`} title={`Podgląd: ${title}`}
            style={{flex:1,width:"100%",border:"none"}} />
        </div>
      )}
    </>
  )
}

function normalizeTitle(s: string): string {
  return s
    .toLowerCase()
    .replace(/ł/g, "l")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
}

function titlesLookSimilar(a: string, b: string): boolean {
  const x = normalizeTitle(a)
  const y = normalizeTitle(b)
  if (!x || !y) return false
  if (x === y) return true
  const shorter = x.length <= y.length ? x : y
  const longer = x.length <= y.length ? y : x
  if (shorter.length >= 8 && longer.includes(shorter)) return true
  const tx = new Set(x.split(" ").filter(w => w.length > 2))
  const ty = new Set(y.split(" ").filter(w => w.length > 2))
  if (tx.size === 0 || ty.size === 0) return false
  let common = 0
  tx.forEach(w => { if (ty.has(w)) common++ })
  return common / (tx.size + ty.size - common) >= 0.6
}

// 2026-11-02 (B33): duplikat tylko, gdy to samo miejsce. Dwie pinezki: odległość < 2 km.
// Brak pinezki po którejś stronie: porównujemy miasto. Brak i miasta: zostaje ostrzeżenie jak dotąd.
const DUP_RADIUS_KM = 2

type DupPlace = { lat: number | null; lon: number | null; city: string }

function distanceKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371
  const toRad = (d: number) => (d * Math.PI) / 180
  const dLat = toRad(lat2 - lat1)
  const dLon = toRad(lon2 - lon1)
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2
  return 2 * R * Math.asin(Math.sqrt(a))
}

function samePlace(mine: DupPlace, row: { latitude: unknown; longitude: unknown; city: string | null }): boolean {
  const rLat = row.latitude != null ? Number(row.latitude) : NaN
  const rLon = row.longitude != null ? Number(row.longitude) : NaN
  if (mine.lat != null && mine.lon != null && Number.isFinite(rLat) && Number.isFinite(rLon)) {
    return distanceKm(mine.lat, mine.lon, rLat, rLon) < DUP_RADIUS_KM
  }
  const a = normalizeTitle(mine.city)
  const b = normalizeTitle(row.city ?? "")
  if (a && b) return a === b
  return true
}

async function findDuplicateCandidates(title: string, dateList: string[], place: DupPlace): Promise<DuplicateCandidate[]> {
  try {
    const uniqueDates = Array.from(new Set(dateList.filter(Boolean)))
    if (!title.trim() || uniqueDates.length === 0) return []
    const { data, error } = await publishedFilter(
      supabase
        .from("public_events")
        .select("id, title, slug, city, venue_name, image_url, cover_image_url, latitude, longitude, event_dates!inner(date)")
        .in("event_dates.date", uniqueDates)
    ).limit(50)
    if (error) {
      console.error("[Evently] Sprawdzanie duplikatów nie powiodło się:", error.message)
      return []
    }
    const seen = new Set<string>()
    const out: DuplicateCandidate[] = []
    for (const row of (data ?? []) as any[]) {
      if (seen.has(row.id) || !row.slug) continue
      if (!titlesLookSimilar(title, row.title ?? "")) continue
      if (!samePlace(place, row)) continue
      seen.add(row.id)
      out.push({
        id: row.id, title: row.title, slug: row.slug, city: row.city ?? null,
        venue_name: row.venue_name ?? null, image_url: row.image_url ?? null,
        cover_image_url: row.cover_image_url ?? null,
      })
      if (out.length >= 3) break
    }
    return out
  } catch (err) {
    console.error("[Evently] Sprawdzanie duplikatów nie powiodło się:", err)
    return []
  }
}

export default function DodajWydarzenie() {
  const [form, setForm] = useState(emptyForm)
  const [dates, setDates] = useState<DateEntry[]>([{ date: "", from: "", to: "" }])
  const [activeTab, setActiveTab] = useState("basic")
  const [geocoding, setGeocoding] = useState(false)
  const [locationApprox, setLocationApprox] = useState(false)
  const [createdSlug, setCreatedSlug] = useState<string | null>(null)
  // Komunikat pod polem Adres (zakładka Lokalizacja). Wcześniej błędy geokodera szły do
  // `error`, który widać tylko na ostatniej zakładce, a brak wyniku nie dawał żadnej informacji.
  const [geoMsg, setGeoMsg] = useState("")
  const [submitting, setSubmitting] = useState(false)
  const [submitted, setSubmitted] = useState(false)
  const [dupes, setDupes] = useState<DuplicateCandidate[] | null>(null)
  const skipDupCheck = useRef(false)
  const dupBoxRef = useRef<HTMLDivElement>(null)
  const [error, setError] = useState("")
  const [improvingDesc, setImprovingDesc] = useState(false)
  const [improveError, setImproveError] = useState("")
  const [originalDescription, setOriginalDescription] = useState<string | null>(null)
  const [conciseVariant, setConciseVariant] = useState<string | null>(null)
  const [richVariant, setRichVariant] = useState<string | null>(null)
  const [currentVariant, setCurrentVariant] = useState<"concise" | "rich" | "original" | null>(null)

  // Rola organizatora: jeśli zalogowany i profiles.role === "organizer",
  // formularz publikuje od razu (status published, source organizer)
  // zamiast trafiać do kolejki "Oczekujące". editId obecny = edycja
  // WŁASNEGO istniejącego wydarzenia (?edit=<id> w adresie) zamiast
  // dodawania nowego — sprawdzane przez created_by przy wczytywaniu,
  // nie ma tu żadnego zaufania samej obecności parametru w adresie.
  const [userId, setUserId] = useState<string | null>(null)
  const [userRole, setUserRole] = useState<string | null>(null)
  // Bez tego: jeśli ktoś wypełni i wyśle formularz ZANIM asynchroniczne
  // sprawdzenie roli (poniżej, w init()) zdąży się zakończyć, kod widzi
  // jeszcze pustą, początkową wartość userRole i traktuje zalogowanego
  // organizatora jak anonimowe zgłoszenie publiczne — dokładnie to
  // wydarzyło się przy pierwszym teście. Przycisk "Wyślij" zostaje
  // zablokowany, dopóki roleChecked nie jest true.
  const [roleChecked, setRoleChecked] = useState(false)
  // 2026-12-30 (B6): Turnstile chroni zgłoszenia gości. Token jest jednorazowy, więc po każdej próbie
  // wysyłki widget dostaje reset() i wydaje nowy. Organizator (zalogowany) nie przechodzi Turnstile.
  const turnstileRef = useRef<TurnstileHandle>(null)
  const [turnstileToken, setTurnstileToken] = useState<string | null>(null)
  const [turnstileFailed, setTurnstileFailed] = useState(false)
  const turnstileSiteKey = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY || ""
  // 2026-12-13: ostatnio znany stan konta zapamiętany w przeglądarce (ten sam klucz co w
  // hooks/useAuth.ts). Służy WYŁĄCZNIE do tego, żeby podtytuł pod nagłówkiem od pierwszej klatki
  // mówił to, co będzie prawdą po sprawdzeniu roli, zamiast najpierw pokazać tekst dla gościa
  // ("po weryfikacji") i po chwili zmienić go na tekst dla organizatora ("od razu, bez kolejki").
  // Nigdy nie wpływa na status zgłoszenia ani uprawnienia: to nadal decyduje userRole.
  // 2026-12-16: undefined = podpowiedź jeszcze nieodczytana (serwer i pierwsza klatka przed
  // odczytem localStorage), null = odczytana, ale jej nie ma. Dopóki nic nie wiadomo, podtytuł
  // jest PUSTY (patrz niżej), zamiast pokazywać tekst dla gościa i zmieniać go po chwili.
  const [roleHint, setRoleHint] = useState<string | null | undefined>(undefined)
  useLayoutEffect(() => {
    try {
      setRoleHint(localStorage.getItem("evently_auth_hint"))
    } catch {
      setRoleHint(null)
    }
  }, [])
  // Tylko do napisu pod nagłówkiem. Po sprawdzeniu roli = prawdziwa rola.
  // "unknown" = jeszcze nie wiemy (pokazujemy pustą linię tej samej wysokości).
  const subtitleRole: string | null =
    roleChecked ? userRole
    : roleHint === "organizer" ? "organizer"
    : roleHint === "none" || roleHint === "user" ? "guest"
    : "unknown"
  const [editId, setEditId] = useState<string | null>(null)
  const [editNotAllowed, setEditNotAllowed] = useState(false)
  // 2026-09-30: status wydarzenia w momencie wczytania edycji — potrzebny
  // przy zapisie, żeby wiedzieć, czy zdjąć "archiwum" przy zmianie daty na
  // przyszłą (patrz przy budowaniu payloadu update niżej).
  const [existingStatus, setExistingStatus] = useState<string | null>(null)
  // Domyślnie true — baner "sprawdź dane" pokazuje się tylko PO skanie
  // plakatu, nigdy przy zwykłym, ręcznym wypełnianiu formularza.
  const [scanReviewed, setScanReviewed] = useState(true)
  // Miniatura zeskanowanego plakatu w żółtym banerze (porównanie bez wracania do galerii).
  const [scanPreview, setScanPreview] = useState<string | null>(null)
  const [scanPosterOpen, setScanPosterOpen] = useState(false)
  // Baner "sprawdź dane z plakatu" jest na pierwszej zakładce, a przycisk wysyłania
  // na ostatniej. Zamiast martwego, wyszarzonego przycisku: przenosimy użytkownika
  // do banera, tam potwierdza "OK, sprawdziłem".
  const goToScanReview = () => {
    setActiveTab("basic")
    setTimeout(() => {
      document.getElementById("scan-review-banner")?.scrollIntoView({ behavior: "smooth", block: "center" })
    }, 50)
  }

  useEffect(() => {
    async function init() {
      try {
        const params = new URLSearchParams(window.location.search)
        const editParam = params.get("edit")

        const { data: { user } } = await supabase.auth.getUser()
        if (!user) return

        setUserId(user.id)
        const { data: profile } = await supabase.from("profiles").select("role, organization_name").eq("id", user.id).single()
        setUserRole(profile?.role || null)

        if (editParam) {
          const { data: existing, error: fetchError } = await supabase
            .from("events")
            .select("*, event_dates(date, start_time, end_time)")
            .eq("id", editParam)
            .single()

          // Sprawdzenie po stronie apki, nie tylko RLS — jeśli to nie jego
          // wydarzenie, w ogóle nie wczytujemy cudzych danych do formularza.
          if (fetchError || !existing || existing.created_by !== user.id) {
            setEditNotAllowed(true)
            return
          }

          // e-mail kontaktowy z osobnej tabeli (widzi go tylko właściciel i personel)
          const { data: contact } = await supabase
            .from("event_contacts")
            .select("email")
            .eq("event_id", editParam)
            .maybeSingle()

          setEditId(editParam)
          setExistingStatus(existing.status || null)
          setForm({
            title: existing.title || "",
            description: existing.description || "",
            city: existing.city || "",
            address: existing.address || "",
            venue_name: existing.venue_name || "",
            country_code: normalizeCountry(existing.country_code),
            postal_code: "",
            category: existing.category || "",
            cover_image_url: existing.cover_image_url || "",
            image_url: existing.image_url || "",
            ticket_url: existing.ticket_url || "",
            website_url: existing.website_url || "",
            photos_url: existing.photos_url || "",
            reservation_phone: existing.reservation_phone || "",
            phone_declared: !!existing.reservation_phone,
            organizer_name: existing.organizer_name || "",
            organizer_email: contact?.email || "",
            price_from: existing.price_from != null ? String(existing.price_from) : "0",
            price_currency: existing.price_currency === "EUR" ? "EUR" : "PLN",
            price_note: existing.price_note || "",
            is_free: existing.is_free,
            latitude: existing.latitude != null ? String(existing.latitude) : "",
            longitude: existing.longitude != null ? String(existing.longitude) : "",
            location_notes: existing.location_notes || "",
            schedule: existing.schedule || [],
          })
          if (existing.event_dates && existing.event_dates.length > 0) {
            setDates(existing.event_dates.map((d: any) => ({
              date: d.date,
              from: d.start_time ? String(d.start_time).slice(0, 5) : "",
              to: d.end_time ? String(d.end_time).slice(0, 5) : "",
            })))
          }
        } else if (profile?.organization_name) {
          // 2026-09-29: nowe wydarzenie (nie edycja) — jeśli organizator ma
          // ustawioną nazwę organizacji w swoim profilu (/moje-wydarzenia/
          // profil), wypełnij nią pole od razu, zamiast wymagać wpisania
          // jej ręcznie za każdym razem. Celowo TYLKO tutaj, nie przy
          // edycji (gałąź wyżej) — tam pole już ma wartość zapisaną przy
          // TYM konkretnym wydarzeniu, której nie chcemy po cichu nadpisać
          // (organizator mógł świadomie wpisać coś innego dla tego eventu).
          // User i tak może to pole normalnie nadpisać przed zapisem.
          setForm(prev => ({ ...prev, organizer_name: profile.organization_name }))
        }
      } finally {
        // Niezależnie od tego, którą ścieżką funkcja się zakończyła
        // (brak logowania, błąd edycji, czy pełny sukces) — sprawdzenie
        // jest już zrobione, można bezpiecznie odblokować przycisk.
        setRoleChecked(true)
      }
    }
    init()
  }, [])
  const descriptionRef = useRef<HTMLTextAreaElement>(null)

  // Po pojawieniu się ostrzeżenia o duplikacie przewiń do niego (przycisk wysyłania jest na dole formularza).
  useEffect(() => {
    if (dupes && dupes.length > 0) dupBoxRef.current?.scrollIntoView({ behavior: "smooth", block: "center" })
  }, [dupes])

  const handleChange = (e: React.ChangeEvent<HTMLInputElement|HTMLTextAreaElement|HTMLSelectElement>) => {
    const { name, value, type } = e.target
    if (name === "title") setDupes(null)
    const checked = (e.target as HTMLInputElement).checked
    setForm(prev => ({
      ...prev,
      [name]: type === "checkbox" ? checked : value,
      ...(name === "is_free" && checked ? { price_from: "0", price_currency: "PLN", price_note: "" } : {}),
    }))
  }

  // Otacza zaznaczony fragment opisu znacznikami **pogrubienia** (albo je
  // zdejmuje, jeśli zaznaczenie jest już otoczone) i przywraca zaznaczenie
  // w textarea po re-renderze — żeby dało się kliknąć drugi raz i zdjąć
  // pogrubienie bez ponownego zaznaczania tego samego fragmentu.
  const handleBold = () => {
    const el = descriptionRef.current
    if (!el) return
    const result = toggleBoldSelection(form.description, el.selectionStart, el.selectionEnd)
    if (result.text === form.description) return // nic nie było zaznaczone
    setForm(prev => ({ ...prev, description: result.text }))
    requestAnimationFrame(() => {
      el.focus()
      el.setSelectionRange(result.start, result.end)
    })
  }

  const handleGeocode = async () => {
    if (!form.address && !form.city) return
    setGeocoding(true)
    setGeoMsg("")
    try {
      const result = await geocodeAddress(form.address, form.city, {
        countryCode: form.country_code,
        postalCode: form.postal_code,
      })
      if (!result) {
        const countryName = countryOptions(form.country_code).find(c => c.code === form.country_code)?.name || form.country_code
        setGeoMsg(`Nie znaleziono tego adresu (kraj: ${countryName}). Sprawdź kraj i pisownię, dodaj kod pocztowy albo wklej współrzędne lub zaznacz punkt na mapie.`)
      }
      if (result) {
        setForm(prev => {
          // Nadpisz Miasto tylko gdy to, co tam jest, wygląda na
          // "przypadkowe" — puste, albo dosłownie ta sama nazwa co w
          // adresie (jak w Tauroszyszkach: "Tauroszyszki" wpisane w oba
          // pola bez osobnego przemyślenia). Jeśli w Mieście jest coś
          // INNEGO niż to, co widać w adresie — to świadomy wybór
          // (możliwe, że trafniejszy niż gmina z Nominatim), i "Znajdź"
          // go NIE nadpisuje. 2026-09-23: bez tego warunku "Znajdź" po
          // cichu kasowało poprawne, celowo wpisane miasto.
          const cityLooksUnconsidered =
            !prev.city.trim() ||
            (!!prev.address.trim() && prev.address.toLowerCase().includes(prev.city.trim().toLowerCase()))
          const shouldUpdateCity = !!result.suggestedCity && result.suggestedCity !== prev.city && cityLooksUnconsidered
          // TypeScript nie widzi, że shouldUpdateCity=true gwarantuje, że
          // result.suggestedCity nie jest null — stąd osobna, zawężona
          // stała tuż przed użyciem (naprawia błąd builda: "Type 'string |
          // null' is not assignable to type 'string'").
          const suggestedCity = result.suggestedCity
          return {
            ...prev,
            latitude: parseFloat(result.lat).toFixed(6),
            longitude: parseFloat(result.lon).toFixed(6),
            ...(shouldUpdateCity && suggestedCity ? { city: suggestedCity } : {}),
          }
        })
      }
      if (result) {
        setLocationApprox(result.approximate)
        if (result.approximate) {
          setGeoMsg("Znaleziono tylko miejscowość, nie dokładny adres. Dotknij mapy i ustaw pinezkę w miejscu wydarzenia.")
        }
      }
    } catch (err: any) {
      setGeoMsg(err?.message || "Nie udało się wyszukać lokalizacji.")
    }
    setGeocoding(false)
  }

  const handleImproveDescription = async () => {
    if (improvingDesc) return

    // Jeśli tekst w polu nie pasuje ani do oryginału, ani do żadnego z
    // wygenerowanych wariantów — user go ręcznie zmienił od ostatniego
    // kliknięcia. Zaczynamy od nowa, żeby nie poprawiać już poprawionego
    // tekstu (to gubiło fakty, jak przy godzinie w teście z koncertem).
    const manuallyEdited =
      originalDescription !== null &&
      form.description !== originalDescription &&
      form.description !== conciseVariant &&
      form.description !== richVariant

    const baseText = (originalDescription === null || manuallyEdited) ? form.description : originalDescription
    if (!baseText.trim()) return

    if (manuallyEdited) {
      setConciseVariant(null)
      setRichVariant(null)
      setCurrentVariant(null)
    }
    if (originalDescription === null || manuallyEdited) {
      setOriginalDescription(baseText)
    }

    // Cykl: (nic/oryginał) -> zwięzła -> bogata -> oryginał -> zwięzła -> ...
    const nextVariant: "concise" | "rich" | "original" =
      (currentVariant === null || currentVariant === "original" || manuallyEdited) ? "concise"
      : currentVariant === "concise" ? "rich"
      : "original"

    // Oryginał to zawsze darmowy, lokalny podgląd — nigdy nie pytamy o niego AI.
    if (nextVariant === "original") {
      setForm(prev => ({ ...prev, description: baseText }))
      setCurrentVariant("original")
      return
    }

    const cached = nextVariant === "concise" ? (manuallyEdited ? null : conciseVariant) : (manuallyEdited ? null : richVariant)
    if (cached) {
      setForm(prev => ({ ...prev, description: cached }))
      setCurrentVariant(nextVariant)
      return
    }

    setImprovingDesc(true)
    setImproveError("")
    try {
      const res = await fetch("/api/improve-description", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: baseText, style: nextVariant }),
      })
      const data = await res.json()
      if (!res.ok || data.error) {
        setImproveError(data.error || `Błąd serwera (${res.status})`)
      } else if (data.description) {
        setForm(prev => ({ ...prev, description: data.description }))
        setCurrentVariant(nextVariant)
        if (nextVariant === "concise") setConciseVariant(data.description)
        else setRichVariant(data.description)
      } else {
        setImproveError("Pusta odpowiedź od AI")
      }
    } catch (err) {
      setImproveError("Błąd połączenia z serwerem")
    }
    setImprovingDesc(false)
  }

  const improveButtonLabel = improvingDesc
    ? "Poprawiam..."
    : currentVariant === "concise"
    ? "✨ Spróbuj bogatszy styl"
    : currentVariant === "rich"
    ? "📝 Pokaż oryginał"
    : currentVariant === "original"
    ? "✨ Wersja zwięzła"
    : "✨ Ulepsz opis AI"

  const generateSlug = (title: string) =>
    title.toLowerCase()
      .replace(/ą/g,"a").replace(/ę/g,"e").replace(/ó/g,"o")
      .replace(/ś/g,"s").replace(/ł/g,"l").replace(/ż/g,"z")
      .replace(/ź/g,"z").replace(/ć/g,"c").replace(/ń/g,"n")
      .replace(/\s+/g,"-").replace(/[^a-z0-9-]/g,"")
      + "-" + Date.now().toString(36)

  // Generuje krótki opis z pełnego opisu przy zapisie — bez osobnego pola w formularzu
  const generateShortDescription = (text: string, maxLen = 160) => {
    const trimmed = (text || "").trim()
    if (!trimmed) return ""
    if (trimmed.length <= maxLen) return trimmed
    const cut = trimmed.slice(0, maxLen)
    const lastSpace = cut.lastIndexOf(" ")
    return (lastSpace > 40 ? cut.slice(0, lastSpace) : cut).trim() + "…"
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    // "To inne wydarzenie, dodaj mimo to" ustawia ten znacznik tuż przed wysłaniem formularza.
    const skipDup = skipDupCheck.current
    skipDupCheck.current = false


// Walidacja: przynajmniej jeden termin z datą
const validDates = dates.filter(d => d.date)
if (validDates.length === 0) {
  setError("Podaj przynajmniej jeden termin wydarzenia.")
  setActiveTab("basic")
  return
}

// Walidacja: żaden termin nie może być z przeszłości
if (validDates.some(d => d.date < todayStr())) {
  setError("Termin nie może być z przeszłości.")
  setActiveTab("basic")
  return
}

// Walidacja: każdy termin musi mieć godzinę rozpoczęcia
if (validDates.some(d => !d.from)) {
  setError("Każdy termin musi mieć godzinę \"Od\".")
  setActiveTab("basic")
  return
}

// B34 (2026-11-02): nowe wydarzenie musi mieć pinezkę. Bez niej wydarzenie trafiało na listę bez
// odległości i pokazywało się w każdym mieście. Przy edycji nie wymagamy, żeby nie blokować starych.
if (!editId && (!form.latitude || !form.longitude)) {
  setError("Brak pinezki. Wejdź w zakładkę Lokalizacja, wpisz adres i kliknij „Znajdź” albo dotknij mapy.")
  setActiveTab("location")
  return
}

// B54 (2026-11-18): pinezka z samej miejscowości (plakat bez ulicy, nieznaleziony adres)
// nie przechodzi jako dokładna. Dotknięcie mapy albo dokładny adres zdejmują flagę.
if (!editId && locationApprox) {
  setError("Pinezka stoi tylko w środku miejscowości. Wejdź w zakładkę Lokalizacja i dotknij mapy tam, dokąd ma prowadzić nawigacja.")
  setActiveTab("location")
  return
}
// Walidacja: telefon do rezerwacji (opcjonalny). Jeśli podany, musi mieć poprawny format
// i zaznaczone oświadczenie, że organizator ma prawo go publicznie podać.
if (form.reservation_phone.trim()) {
  if (!safeTel(form.reservation_phone)) {
    setError("Numer telefonu wygląda nieprawidłowo. Użyj cyfr, np. 600 123 456 albo +48 600 123 456.")
    setActiveTab("media")
    return
  }
  if (!form.phone_declared) {
    setError("Zaznacz oświadczenie, że masz prawo podać ten numer telefonu.")
    setActiveTab("media")
    return
  }
}

// Ostrzeżenie o duplikacie: tylko przy nowym wydarzeniu, nie przy edycji.
if (!editId && !skipDup) {
  setSubmitting(true)
  const myLat = form.latitude ? parseFloat(form.latitude) : NaN
  const myLon = form.longitude ? parseFloat(form.longitude) : NaN
  const found = await findDuplicateCandidates(form.title, validDates.map(d => d.date), {
    lat: Number.isFinite(myLat) ? myLat : null,
    lon: Number.isFinite(myLon) ? myLon : null,
    city: form.city || "",
  })
  if (found.length > 0) {
    setDupes(found)
    setSubmitting(false)
    return
  }
}
setDupes(null)

setSubmitting(true)
setError("")

const sortedDates = [...validDates].sort((a, b) => a.date.localeCompare(b.date))
const scheduleType = classifySchedule(dates)

try {
  const first = sortedDates[0]
  const last = sortedDates[sortedDates.length - 1]
  const start = first.date + "T" + first.from
  // 2026-12-18 (A8): koniec imprezy kilkudniowej = godzina "Do" ostatniego dnia, a gdy jej brak, "Od".
  // Wcześniej brało zawsze "Od", więc impreza 10:00–16:00 kończyła się w bazie o 10:00 i mogła
  // zniknąć w trakcie ostatniego dnia. "Do" wcześniejsze niż "Od" (impreza po północy) pomijamy.
  const lastEnd = last.to && last.to > last.from ? last.to : last.from
  const end = last.date !== first.date
    ? (lastEnd ? last.date + "T" + lastEnd : last.date)
    : null

  const isOrganizer = userRole === "organizer"

  if (isOrganizer && editId) {
    // Edycja WŁASNEGO, już istniejącego wydarzenia — UPDATE, nie INSERT.
    // Dostęp do tego wydarzenia był już zweryfikowany przy wczytywaniu
    // (created_by === user.id), RLS to samo wymusza jeszcze raz po stronie bazy.
    // 2026-09-30: gdy organizator (tylko tu, nie w panelu admina — ten
    // dotyka innego komponentu) przesuwa termin zarchiwizowanego
    // wydarzenia na przyszłość, samo zdejmij "archiwum" i wróć do
    // "published" — inaczej poprawna data i tak zostaje niewidoczna
    // publicznie, co jest mylące. Świadomie TYLKO w tym kierunku
    // (archived → published), nie odwrotnie — cofnięcie daty do
    // przeszłości nie powinno nic samo archiwizować.
    const shouldUnarchive = existingStatus === "archived" && new Date(start) > new Date()

    const { error: updateError } = await supabase.from("events").update({
      title: form.title,
      description: form.description || null,
      short_description: generateShortDescription(form.description) || null,
      start_date: start,
      end_date: end,
      schedule_type: scheduleType,
      city: form.city,
      address: form.address || null,
      venue_name: form.venue_name || null,
      country_code: form.country_code,
      category: form.category,
      cover_image_url: form.cover_image_url || null,
      image_url: form.image_url || null,
      ticket_url: safeUrl(form.ticket_url),
      website_url: safeUrl(form.website_url),
      photos_url: safeUrl(form.photos_url),
      reservation_phone: safeTel(form.reservation_phone),
      organizer_name: form.organizer_name || null,
      is_free: form.is_free,
      price_from: form.is_free ? null : (parseFloat(form.price_from) || null),
      price_currency: form.is_free ? "PLN" : (form.price_currency === "EUR" ? "EUR" : "PLN"),
      price_note: form.is_free ? null : cleanPriceNote(form.price_note),
      latitude: form.latitude ? parseFloat(form.latitude) : null,
      longitude: form.longitude ? parseFloat(form.longitude) : null,
      location_notes: form.location_notes.trim() || null,
      schedule: form.schedule && form.schedule.length ? form.schedule : null,
      ...(shouldUnarchive ? { status: "published" } : {}),
    }).eq("id", editId)

    if (updateError) {
      setError("Błąd zapisu: " + updateError.message)
      setSubmitting(false)
      return
    }

    await saveContactEmail(editId, form.organizer_email)

    // 2026-09-28: usuń-i-wstaw terminów przez jedną transakcyjną funkcję
    // (replace_event_dates) zamiast dwóch osobnych zapytań — wcześniej,
    // gdyby DELETE się udał a INSERT padł w połowie, wydarzenie zostawało
    // publicznie widoczne z połową programu. RPC robi oba kroki atomowo:
    // albo wszystko się zapisze, albo nic.
    const editRows = sortedDates.map(d => ({
      date: d.date,
      start_time: d.from || null,
      end_time: d.to || null,
      starts_at: d.from ? `${d.date}T${d.from}:00` : `${d.date}T00:00:00`,
    }))
    const { error: editDatesError } = await supabase.rpc("replace_event_dates", {
      p_event_id: editId,
      p_dates: editRows,
    })
    if (editDatesError) {
      setError("Zapisano zmiany, ale wystąpił błąd zapisu terminów: " + editDatesError.message)
      setSubmitting(false)
      return
    }

    // Edycja organizatora publikuje się od razu — strona główna musi się
    // dowiedzieć o tym natychmiast, nie dopiero za 60s (revalidate w
    // app/page.tsx).
    await revalidateHome()
    setSubmitted(true)
    setSubmitting(false)
    return
  }

  // Nowe wydarzenie — formularz publiczny (status pending, source public)
  // albo organizator dodający coś nowego (status published od razu,
  // source organizer, created_by ustawiony żeby mógł to później edytować).
    // 2026-12-30 (B6): zgłoszenie gościa idzie przez /api/submit-event (Turnstile, limit na IP, walidacja
  // i zapis po stronie serwera). Anon nie ma już prawa INSERT do tabel wydarzeń (migracja 0010), więc
  // bezpośredni zapis z przeglądarki, jak ma organizator, dla gościa już by nie zadziałał.
  if (!isOrganizer) {
    if (!turnstileToken) {
      setError(turnstileFailed
        ? "Zabezpieczenie antyspamowe się nie załadowało. Wyłącz blokadę reklam dla tej strony, odśwież ją i spróbuj ponownie."
        : "Trwa sprawdzanie zabezpieczenia antyspamowego. Poczekaj chwilę i wyślij jeszcze raz.")
      return
    }
    let res: Response
    try {
      res = await fetch("/api/submit-event", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          turnstileToken,
          title: form.title,
          description: form.description,
          city: form.city,
          address: form.address,
          venue_name: form.venue_name,
          country_code: form.country_code,
          category: form.category,
          cover_image_url: form.cover_image_url,
          image_url: form.image_url,
          ticket_url: form.ticket_url,
          website_url: form.website_url,
          photos_url: form.photos_url,
          reservation_phone: form.reservation_phone,
          phone_declared: form.phone_declared,
          organizer_name: form.organizer_name,
          organizer_email: form.organizer_email,
          is_free: form.is_free,
          price_from: form.price_from,
          price_currency: form.price_currency,
          price_note: form.price_note,
          latitude: form.latitude,
          longitude: form.longitude,
          location_notes: form.location_notes,
          schedule: form.schedule,
          dates: sortedDates.map(d => ({ date: d.date, from: d.from, to: d.to })),
        }),
      })
    } catch {
      // Token mógł zostać zużyty mimo braku odpowiedzi, więc zawsze prosimy o nowy.
      turnstileRef.current?.reset()
      setError("Błąd sieci. Sprawdź połączenie i spróbuj ponownie.")
      return
    }
    const result = await res.json().catch(() => null)
    turnstileRef.current?.reset()
    if (!res.ok) {
      setError(result?.error || "Nie udało się wysłać zgłoszenia. Spróbuj ponownie.")
      return
    }
    setSubmitted(true)
    return
  }

  // Od tego miejsca tylko zalogowany organizator: zapis bezpośrednio, RLS pilnuje reszty.
  // B17/B8: id nadajemy sami, bo po zawężeniu polityki SELECT anonim nie odczyta własnego, jeszcze
  // oczekującego wiersza, więc zapis z .select("id") przestałby działać.
  const newEventId = crypto.randomUUID()
  let usedSlug = ""
  const insertEvent = () => supabase.from("events").insert([{
    id: newEventId,
    title: form.title,
    slug: (usedSlug = generateSlug(form.title)),
    description: form.description || null,
    short_description: generateShortDescription(form.description) || null,
    start_date: start,
    end_date: end,
    schedule_type: scheduleType,
    city: form.city,
    address: form.address || null,
    venue_name: form.venue_name || null,
    country_code: form.country_code,
    category: form.category,
    cover_image_url: form.cover_image_url || null,
    image_url: form.image_url || null,
    ticket_url: safeUrl(form.ticket_url),
    website_url: safeUrl(form.website_url),
    photos_url: safeUrl(form.photos_url),
    reservation_phone: safeTel(form.reservation_phone),
    organizer_name: form.organizer_name || null,
    is_free: form.is_free,
    price_from: form.is_free ? null : (parseFloat(form.price_from) || null),
    price_currency: form.is_free ? "PLN" : (form.price_currency === "EUR" ? "EUR" : "PLN"),
    price_note: form.is_free ? null : cleanPriceNote(form.price_note),
    latitude: form.latitude ? parseFloat(form.latitude) : null,
    longitude: form.longitude ? parseFloat(form.longitude) : null,
    location_notes: form.location_notes.trim() || null,
    schedule: form.schedule && form.schedule.length ? form.schedule : null,
    status: isOrganizer ? "published" : "pending",
    source: isOrganizer ? "organizer" : "public",
    created_by: userId || null,
  }])

  let { error: supabaseError } = await insertEvent()

  // 2026-09-27: slug ma wbudowany znacznik czasu w milisekundach
  // (generateSlug), więc realne zderzenie jest praktycznie niemożliwe —
  // ale skoro baza jest teraz tego pilnująca (unique index
  // events_slug_unique_active), obsłuż to niewidocznie dla usera zamiast
  // pokazywać mu awarię: spróbuj raz jeszcze ze świeżym slugiem (drugi
  // znacznik czasu prawie na pewno będzie inny). Kod 23505 = Postgres
  // unique_violation.
  if (supabaseError?.code === "23505") {
    ;({ error: supabaseError } = await insertEvent())
  }

    if (supabaseError) {
      setError(
        supabaseError.code === "23505"
          ? "Nie udało się zapisać wydarzenia — spróbuj ponownie."
          : "Błąd zapisu: " + supabaseError.message
      )
      setSubmitting(false)
      return
    }

    if (newEventId) {
      const rows = sortedDates.map(d => ({
        event_id: newEventId,
        date: d.date,
        start_time: d.from || null,
        end_time: d.to || null,
        starts_at: d.from ? `${d.date}T${d.from}:00` : `${d.date}T00:00:00`,
      }))
      const { error: datesError } = await supabase.from("event_dates").insert(rows)
      if (datesError) {
        setError("Wydarzenie zapisane, ale wystąpił błąd zapisu terminów: " + datesError.message)
        setSubmitting(false)
        return
      }

      // Zwykły insert (nie upsert): anonim dopisuje kontakt tylko do własnego, jeszcze oczekującego zgłoszenia.
      if (form.organizer_email.trim()) {
        const { error: contactError } = await supabase
          .from("event_contacts")
          .insert({ event_id: newEventId, email: form.organizer_email.trim() })
        if (contactError) console.error("[Evently] Nie udało się zapisać e-maila kontaktowego:", contactError.message)
      }
    }

    // Organizator publikuje od razu — strona główna musi się dowiedzieć
    // natychmiast. Zwykłe zgłoszenie (status "pending") nie jest jeszcze
    // widoczne publicznie, więc nie ma czego odświeżać.
    if (isOrganizer) await revalidateHome()
      if (isOrganizer) setCreatedSlug(usedSlug)
      setSubmitted(true)
  } catch (err) {
    setError("Błąd sieci. Sprawdź połączenie i spróbuj ponownie.")
  } finally {
    setSubmitting(false)
  }
}

  if (editNotAllowed) {
    return (
      <div style={{minHeight:"100vh",background:"#f9fafb",display:"flex",alignItems:"center",justifyContent:"center",fontFamily:"sans-serif",padding:20}}>
        <div style={{background:"white",borderRadius:16,padding:"3rem 2.5rem",maxWidth:480,width:"100%",textAlign:"center",boxShadow:"0 4px 24px rgba(0,0,0,0.08)"}}>
          <h1 style={{fontSize:"1.5rem",fontWeight:800,color:"#111827",marginBottom:12}}>Brak dostępu</h1>
          <p style={{color:"#6b7280",lineHeight:1.6,marginBottom:24}}>
            To wydarzenie nie istnieje albo nie masz uprawnień, żeby je edytować.
          </p>
          <Link href="/moje-wydarzenia" style={{display:"inline-block",background:"#16a34a",color:"white",padding:"0.75rem 2rem",borderRadius:10,fontWeight:700,textDecoration:"none",fontSize:"0.95rem"}}>
            Wróć do moich wydarzeń
          </Link>
        </div>
      </div>
    )
  }

  if (submitted) {
    return (
      <div style={{minHeight:"100vh",background:"#f9fafb",display:"flex",alignItems:"center",justifyContent:"center",fontFamily:"sans-serif",padding:20}}>
        <div style={{background:"white",borderRadius:16,padding:"3rem 2.5rem",maxWidth:480,width:"100%",textAlign:"center",boxShadow:"0 4px 24px rgba(0,0,0,0.08)"}}>
          <div style={{width:64,height:64,borderRadius:"50%",background:"#f0fdf4",display:"flex",alignItems:"center",justifyContent:"center",margin:"0 auto 1.5rem"}}>
            <CheckCircle size={32} color="#16a34a" />
          </div>
          <h1 style={{fontSize:"1.5rem",fontWeight:800,color:"#111827",marginBottom:12}}>Dziękujemy!</h1>
          <p style={{color:"#6b7280",lineHeight:1.6,marginBottom:24}}>
            {userRole === "organizer"
              ? (editId ? "Zmiany zostały zapisane." : "Twoje wydarzenie zostało opublikowane.")
              : "Twoje wydarzenie zostało przesłane do weryfikacji. Sprawdzimy je i opublikujemy tak szybko, jak to możliwe."}
          </p>
               {/* 2026-10-08: zwykły <a> zamiast <Link> — pełne przejście z pobraniem strony z serwera. <Link> korzystał z
              pamięci podręcznej routera w przeglądarce (do 5 minut dla stron statycznych) i pokazywał stronę główną
              sprzed dodania wydarzenia, dopóki ktoś nie odświeżył jej ręcznie. Dotyczy też linków poniżej. */}
          {(() => {
            const primary: React.CSSProperties = {display:"inline-block",background:"#16a34a",color:"white",padding:"0.75rem 2rem",borderRadius:10,fontWeight:700,textDecoration:"none",fontSize:"0.95rem"}
            const secondary: React.CSSProperties = {display:"inline-block",background:"white",color:"#16a34a",border:"1.5px solid #16a34a",padding:"0.7rem 2rem",borderRadius:10,fontWeight:700,textDecoration:"none",fontSize:"0.95rem"}
            const plain: React.CSSProperties = {display:"inline-block",color:"#6b7280",padding:"0.4rem",fontWeight:600,textDecoration:"none",fontSize:"0.9rem"}
            return (
              <div style={{display:"flex",flexDirection:"column",alignItems:"center",gap:10}}>
                {createdSlug && (
                  <>
                    {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
                    <a href={`/events/${createdSlug}`} style={{...primary, order:1}}>Zobacz wydarzenie</a>
                  </>
                )}
                {!editId && (
                  <>
                    {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
                    <a href="/dodaj-wydarzenie" style={{...secondary, order:2}}>Dodaj kolejne wydarzenie</a>
                  </>
                )}
                {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
                <a href="/" style={createdSlug ? {...plain, order:3} : {...primary, order:1}}>Wróć do strony głównej</a>
              </div>
            )
          })()}
          <p style={{marginTop:20,marginBottom:0,fontSize:"0.85rem",color:"#6b7280"}}>
            Masz uwagi albo pomysł?{" "}
            <Link href="/kontakt#inne" style={{color:"#16a34a",fontWeight:600}}>Napisz do nas</Link>
          </p>
        </div>
      </div>
    )
  }

  return (
    <div style={{minHeight:"100vh",background:"#f9fafb",fontFamily:"sans-serif"}}>
      <style>{`
        input::placeholder, textarea::placeholder { color: #6b7280; }
        input, textarea, select { color: #111827; }
        /* Pola daty: 2 kolumny na telefonie, 4 na szerszym ekranie */
        .date-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 0.5rem; }
        @media (min-width: 640px) { .date-grid { grid-template-columns: 1fr 1fr 1fr 1fr; } }
      `}</style>

      {/* Header */}
      <header style={{background:"white",borderBottom:"1px solid #e5e7eb",padding:"1rem 1.5rem",display:"flex",alignItems:"center",justifyContent:"space-between"}}>
        <Link href="/" style={{display:"flex",alignItems:"center",gap:8,textDecoration:"none"}}>
          <div style={{width:32,height:32,borderRadius:8,background:"#16a34a",display:"flex",alignItems:"center",justifyContent:"center"}}>
            <MapPin size={16} color="white" />
          </div>
          <span style={{fontWeight:700,fontSize:"1.1rem",color:"#16a34a"}}>evently</span>
        </Link>
        <span style={{fontSize:"0.85rem",color:"#6b7280"}}>Formularz zgłoszenia wydarzenia</span>
      </header>

      <div style={{maxWidth:760,margin:"2rem auto",padding:"0 1rem",paddingBottom:"calc(6rem + env(safe-area-inset-bottom))"}}>

      <div style={{marginBottom:"1.5rem"}}>
          <h1 style={{fontSize:"1.75rem",fontWeight:800,color:"#111827",margin:"0 0 6px"}}>
            {editId ? "Edytuj wydarzenie" : "Dodaj wydarzenie"}
          </h1>
          <p style={{color:"#6b7280",margin:0,minHeight:"1.5em"}}>
            {subtitleRole === "unknown"
              ? "\u00a0"
              : subtitleRole === "organizer"
                ? (editId ? "Zmiany zapiszą się od razu, bez kolejki." : "Twoje wydarzenie zostanie opublikowane od razu, bez kolejki.")
                : "Wypełnij formularz — opublikujemy je bezpłatnie po weryfikacji."}
          </p>
        </div>

        <div style={{background:"white",borderRadius:16,boxShadow:"0 2px 12px rgba(0,0,0,0.07)",overflow:"hidden"}}>

          <div style={{display:"flex",borderBottom:"1px solid #e5e7eb",padding:"0 1.5rem",overflowX:"auto"}}>
            {[
              ["basic","📋 Podstawowe"],
              ["schedule","📅 Program"],
              ["location","📍 Lokalizacja"],
              ["media","🖼️ Zdjęcia i linki"],
            ].map(([tab, label]) => (
              <button key={tab} onClick={() => setActiveTab(tab)} style={{
                background:"none",border:"none",cursor:"pointer",
                fontSize:"0.875rem",padding:"1rem 0",marginRight:"1.5rem",whiteSpace:"nowrap",
                fontWeight: activeTab === tab ? 600 : 400,
                color: activeTab === tab ? "#16a34a" : "#6b7280",
                borderBottom: activeTab === tab ? "2px solid #16a34a" : "2px solid transparent",
              }}>
                {label}
              </button>
            ))}
          </div>

          <form onSubmit={handleSubmit} style={{padding:"1.75rem",display:"flex",flexDirection:"column",gap:"1.25rem"}}>

          {error && activeTab !== "media" && <p style={{color:"#ef4444",fontSize:"0.875rem",margin:"0 0 0.75rem"}}>{error}</p>}
            {activeTab === "basic" && <>
              <div>
                <div style={{marginBottom:8}}>
                  <PosterScanner
                    onScanComplete={async (data, previewUrl) => {
                      setScanPreview(previewUrl ?? null)
                      // AI wpisuje kod pocztowy do adresu ("Rebenstraße, 66129 Bübingen") —
                      // wyciągamy go do osobnego pola (służy geokoderowi) i zdejmujemy z adresu.
                      const scanned = splitPostalCode(data.address || "")
                      // Kraj i kod pocztowy czytane przez AI wprost z plakatu (puste, gdy plakat ich nie podaje).
                      const scanCountry = typeof data.country_code === "string" && /^[A-Za-z]{2}$/.test(data.country_code)
                        ? data.country_code.toUpperCase() : ""
                      const scanPostal = scanned.postal || (typeof data.postal_code === "string" ? data.postal_code.trim() : "")
                      setForm(prev => ({
                        ...prev,
                        title: data.title || prev.title,
                        city: data.city || prev.city,
                        address: scanned.address || prev.address,
                        postal_code: scanPostal || prev.postal_code,
                        country_code: scanCountry || prev.country_code,
                        price_currency: data.price_currency === "EUR" ? "EUR" : prev.price_currency,
                        venue_name: data.venue_name || prev.venue_name,
                        description: data.description || prev.description,
                        organizer_name: data.organizer_name || prev.organizer_name,
                        category: data.category || prev.category,
                        is_free: data.is_free ?? prev.is_free,
                        price_from: data.price_from?.toString() || prev.price_from,
                        // Numer z plakatu tylko podpowiadamy. Oświadczenie "mam prawo podać ten numer"
                        // (phone_declared) zostaje niezaznaczone — organizator musi zaznaczyć je sam.
                        reservation_phone: data.reservation_phone || prev.reservation_phone,
                        // Brakowało tego mapowania — AI poprawnie wykrywało godziny
                        // programu (np. harmonogram zajęć), ale formularz publiczny
                        // nigdy ich nie przepisywał do form.schedule, w przeciwieństwie
                        // do AdminWydarzenie.tsx, gdzie ta sama logika grupowania
                        // po dniu już istniała.
                        schedule: data.schedule?.length
                          ? (() => {
                              const days: Record<number, any[]> = {}
                              data.schedule.forEach((item: any) => {
                                const d = item.day || 1
                                if (!days[d]) days[d] = []
                                days[d].push({ time: item.time, title: item.title, description: item.description })
                              })
                              return Object.entries(days).map(([d, items]) => ({
                                day: Number(d), label: `Dzień ${d}`, items
                              }))
                            })()
                          : prev.schedule,
                      }))
                      if (Array.isArray(data.dates) && data.dates.length > 0) {
                        setDates(data.dates.map((d: any) => ({
                          date: d.date || "",
                          from: d.start_time || "",
                          to: d.end_time || "",
                        })))
                      } else if (data.start_date) {
                        // fallback dla starszych odpowiedzi API bez pola dates
                        setDates([{
                          date: data.start_date,
                          from: data.start_time || "",
                          to: data.end_time || "",
                        }])
                      }
                      if (data.address || data.city) {
                        try {
                          const result = await geocodeAddress(scanned.address, data.city || "", { postalCode: scanPostal, countryCode: scanCountry || undefined })
                          if (result) {
                            setLocationApprox(result.approximate)
                            setForm(prev => {
                              // 2026-09-23: było "tylko gdy AI w ogóle nie
                              // odczytało miasta" — ale AI CZĘSTO odczytuje
                              // samą nazwę wsi jako miasto wprost z plakatu
                              // (np. tytuł "Dzień Kukurydzy Tauroszyszki"),
                              // więc ten warunek prawie nigdy się nie
                              // uruchamiał. Ten sam warunek co w ręcznym
                              // "Znajdź" (handleGeocode): nadpisz tylko gdy
                              // Miasto wygląda na przypadkowe — puste albo
                              // powtórzone z adresu — inaczej zostaw jak AI
                              // odczytało. Cały ten blok i tak jest objęty
                              // banerem "AI wypełniło formularz — sprawdź i
                              // popraw" niżej, więc przegląd nastąpi.
                              const cityLooksUnconsidered =
                                !prev.city.trim() ||
                                (!!prev.address.trim() && prev.address.toLowerCase().includes(prev.city.trim().toLowerCase()))
                              const suggestedCity = result.suggestedCity
                              return {
                                ...prev,
                                latitude: parseFloat(result.lat).toFixed(6),
                                longitude: parseFloat(result.lon).toFixed(6),
                                // Plakat z wydarzeniem za granicą: kraj z wyniku geokodera, żeby
                                // country_code nie zostało domyślnym PL. Widoczne i do poprawy
                                // w zakładce Lokalizacja (baner "sprawdź dane" i tak je obejmuje).
                                ...(result.countryCode ? { country_code: result.countryCode } : {}),
                                ...(suggestedCity && suggestedCity !== prev.city && cityLooksUnconsidered
                                  ? { city: suggestedCity }
                                  : {}),
                              }
                            })
                          }
                        } catch {}
                      }
                      // AI odczytuje plakat, ale bywa niedoskonałe (np. ozdobna
                      // czcionka: "Chopina" odczytane jako "Chłodna") — baner
                      // niżej wymusza świadome potwierdzenie, zamiast pozwolić
                      // wysłać formularz z niesprawdzonymi danymi.
                      setScanReviewed(false)
                    }}
                  />
                  <p style={{fontSize:"0.75rem",color:"#9ca3af",margin:"4px 0 0"}}>
                    Wgraj zdjęcie plakatu — AI automatycznie wypełni formularz.
                  </p>
                  {!scanReviewed && (
                    <div id="scan-review-banner" style={{display:"flex",gap:12,alignItems:"flex-start",background:"#fffbeb",border:"1px solid #fde68a",borderRadius:10,padding:"12px 14px",marginTop:10}}>
                      {scanPreview ? (
                        <button type="button" onClick={() => setScanPosterOpen(true)} aria-label="Powiększ plakat"
                          style={{position:"relative",flexShrink:0,width:76,height:95,padding:0,border:"1px solid #e5e7eb",borderRadius:8,overflow:"hidden",background:"white",cursor:"pointer"}}>
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img src={scanPreview} alt="Zeskanowany plakat" style={{width:76,height:95,objectFit:"cover",display:"block"}} />
                          <span style={{position:"absolute",right:4,bottom:4,width:24,height:24,borderRadius:12,background:"rgba(0,0,0,0.75)",display:"flex",alignItems:"center",justifyContent:"center",color:"white"}}>
                            <ZoomIn size={14} />
                          </span>
                        </button>
                      ) : (
                        <span style={{fontSize:18,lineHeight:1}}>🔍</span>
                      )}
                      <div style={{flex:1,minWidth:0}}>
                        <div style={{fontSize:13,fontWeight:600,color:"#b45309",marginBottom:2}}>AI wypełniło formularz — sprawdź i popraw</div>
                        <div style={{fontSize:12,color:"#92400e",lineHeight:1.5}}>
                          {scanPreview
                            ? "Porównaj z plakatem: adres, daty, godziny, cenę i opis. Dotknij plakatu, żeby go powiększyć."
                            : "Przejrzyj wszystkie pola, zwłaszcza adres, daty i godziny — AI mogło coś przeczytać źle (np. pomylić podobnie wyglądające litery w ozdobnej czcionce)."}
                        </div>
                        <button type="button" onClick={() => setScanReviewed(true)} style={{marginTop:8,minHeight:44,padding:"0 16px",border:"1px solid #f59e0b",borderRadius:8,background:"white",color:"#b45309",fontSize:12,fontWeight:600,cursor:"pointer"}}>OK, sprawdziłem</button>
                      </div>
                    </div>
                  )}
                  {scanPosterOpen && scanPreview && (
                    <PosterModal src={scanPreview} onClose={() => setScanPosterOpen(false)} />
                  )}
                </div>
                <label style={lbl} htmlFor="title">Nazwa wydarzenia *</label>
                <input id="title" name="title" value={form.title} onChange={handleChange} required
                  placeholder="np. Dni Suwałk 2026" style={inp} maxLength={100} />
                <div style={counter}>{form.title.length}/100</div>
              </div>

              <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:"1rem"}}>
                <div>
                  <label style={lbl} htmlFor="category">Kategoria *</label>
                  <select id="category" name="category" value={form.category} onChange={handleChange} required style={inp}>
                    <option value="" disabled>Wybierz kategorię...</option>
                    {CATEGORIES.map(c => <option key={c} value={c}>{CATEGORY_LABELS[c]}</option>)}
                  </select>
                </div>
                <div>
                  <label style={lbl} htmlFor="organizer_name">Organizator</label>
                  <input id="organizer_name" name="organizer_name" value={form.organizer_name} onChange={handleChange}
                    placeholder="np. Urząd Miasta" style={inp} />
                </div>
              </div>

              <div>
                <label style={lbl} htmlFor="organizer_email">Email kontaktowy</label>
                <input id="organizer_email" name="organizer_email" type="email" value={form.organizer_email} onChange={handleChange}
                  placeholder="kontakt@organizator.pl" style={inp} />
                <div style={{fontSize:"0.75rem",color:"#9ca3af",marginTop:4}}>Nie będzie widoczny publicznie. Użyjemy go tylko w razie pytań.</div>
              </div>

              <div>
                <label style={lbl}>Terminy *</label>
                <div style={{fontSize:"0.75rem",color:"#9ca3af",marginBottom:10,lineHeight:1.5}}>
                  Jeden termin albo kilka dni — każdy dzień jako osobny termin. Rozpoznamy, czy to impreza jedno- czy kilkudniowa.
                </div>
                {dates.map((en, i) => (
                  <div key={i} style={{background:"#f9fafb",border:"1px solid #e5e7eb",borderRadius:10,padding:12,marginBottom:10}}>
                    <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",marginBottom:10}}>
                      <span style={{fontSize:11,fontWeight:700,color:"#9ca3af",letterSpacing:"0.04em",textTransform:"uppercase"}}>Termin {i+1}</span>
                      <button type="button" disabled={dates.length === 1}
                        aria-label={`Usuń termin ${i + 1}`}
                        onClick={() => setDates(dates.filter((_, j) => j !== i))}
                        style={{border:"none",background:"none",color: dates.length === 1 ? "#e5e7eb" : "#ef4444",fontSize:16,cursor: dates.length === 1 ? "default" : "pointer",padding:"2px 4px",lineHeight:1}}>✕</button>
                    </div>
                    <label htmlFor={`date-${i}`} style={{fontSize:"0.75rem",color:"#9ca3af",marginBottom:4,display:"block"}}>Data</label>
                    <input id={`date-${i}`} type="date" min={todayStr()} value={en.date}
                      onChange={e => setDates(dates.map((d, j) => j === i ? { ...d, date: e.target.value } : d))} style={inp} />
                    <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:8,marginTop:8}}>
                      <div>
                        <label htmlFor={`time-from-${i}`} style={{fontSize:"0.75rem",color: en.date && !en.from ? "#ef4444" : "#9ca3af",marginBottom:4,fontWeight: en.date && !en.from ? 700 : 400,display:"block"}}>Od godziny {en.date && !en.from ? "*" : ""}</label>
                        <input id={`time-from-${i}`} type="time" value={en.from}
                          onChange={e => setDates(dates.map((d, j) => j === i ? { ...d, from: e.target.value } : d))}
                          style={en.date && !en.from ? { ...inp, borderColor:"#ef4444" } : inp} />
                      </div>
                      <div>
                        <label htmlFor={`time-to-${i}`} style={{fontSize:"0.75rem",color:"#9ca3af",marginBottom:4,display:"block"}}>Do godziny</label>
                        <input id={`time-to-${i}`} type="time" value={en.to}
                          onChange={e => setDates(dates.map((d, j) => j === i ? { ...d, to: e.target.value } : d))} style={inp} />
                      </div>
                    </div>
                  </div>
                ))}
                <button type="button"
                  onClick={() => setDates([...dates, { date:"", from: dates[dates.length-1]?.from || "", to: dates[dates.length-1]?.to || "" }])}
                  style={{width:"100%",padding:13,border:"1.5px dashed #cbd5e1",borderRadius:10,background:"white",color:"#6b7280",fontSize:"0.9rem",cursor:"pointer"}}>
                  + Dodaj termin
                </button>
                {(() => {
                  const info = describeSchedule(dates)
                  if (!info) return null
                  const warn = info.scheduleType === "recurring"
                  return (
                    <div style={{marginTop:14,padding:"13px 15px",borderRadius:10,background: warn ? "#fffbeb" : "#f0fdf4",border:`1px solid ${warn ? "#fde68a" : "#bbf7d0"}`,fontSize:13,lineHeight:1.5}}>
                      <span style={{fontWeight:700,color: warn ? "#b45309" : "#16a34a",display:"block",marginBottom:3}}>{info.kind}</span>
                      <span style={{color: warn ? "#92400e" : "#15803d"}}>{info.what}</span>
                    </div>
                  )
                })()}
              </div>

              <div>
                <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",marginBottom:6}}>
                  <label style={{...lbl,marginBottom:0}} htmlFor="description">Pełny opis</label>
                  <div style={{display:"flex",gap:6}}>
                    <button type="button" onClick={handleBold}
                      title="Zaznacz fragment tekstu i kliknij, żeby go pogrubić"
                      style={{
                        display:"flex",alignItems:"center",gap:4,padding:"4px 10px",
                        border:"1px solid #e5e7eb",borderRadius:20,background:"white",
                        color:"#374151",fontSize:"0.75rem",fontWeight:700,fontFamily:"inherit",
                        cursor:"pointer",
                      }}>
                      𝐁 Pogrub
                    </button>
                    <button type="button" onClick={handleImproveDescription}
                      disabled={improvingDesc || !form.description.trim()}
                      style={{
                        display:"flex",alignItems:"center",gap:4,padding:"4px 10px",
                        border:"1px solid #bbf7d0",borderRadius:20,background:"#f0fdf4",
                        color:"#16a34a",fontSize:"0.75rem",fontWeight:600,fontFamily:"inherit",
                        cursor: improvingDesc || !form.description.trim() ? "default" : "pointer",
                        opacity: improvingDesc || !form.description.trim() ? 0.5 : 1,
                      }}>
                      {improveButtonLabel}
                    </button>
                  </div>
                </div>
                <textarea id="description" ref={descriptionRef} name="description" value={form.description} onChange={handleChange}
                  placeholder="Opisz szczegóły, atrakcje, program..." style={{...inp,height:140,resize:"vertical"}} maxLength={2000} />
                {improveError && (
                  <div style={{fontSize:"0.78rem",color:"#ef4444",marginTop:4}}>⚠️ {improveError}</div>
                )}
                <div style={counter}>{form.description.length}/2000</div>
              </div>

              <div style={{display:"flex",alignItems:"center",gap:"1.5rem",flexWrap:"wrap"}}>
                <label style={{display:"flex",alignItems:"center",gap:8,cursor:"pointer",fontSize:"0.9rem",fontWeight:500}}>
                  <input name="is_free" type="checkbox" checked={form.is_free} onChange={handleChange} style={{width:16,height:16}} />
                  Wstęp wolny
                </label>
                {!form.is_free && (
                  <div style={{display:"flex",alignItems:"center",gap:8}}>
                    <label style={{...lbl,margin:0}} htmlFor="price_from">Cena biletu</label>
                    <input id="price_from" name="price_from" type="number" min="0" step="0.01"
                      value={form.price_from} onChange={handleChange} style={{...inp,width:100}} />
                    <select name="price_currency" aria-label="Waluta" value={form.price_currency} onChange={handleChange}
                      style={{...inp,width:"auto"}}>
                      <option value="PLN">zł</option>
                      <option value="EUR">€</option>
                    </select>
                  </div>
                )}
              </div>

              {!form.is_free && (
                <div>
                  <label style={lbl} htmlFor="price_note">Opis ceny <span style={{fontWeight:400,color:"#9ca3af"}}>(opcjonalnie)</span></label>
                  <input id="price_note" name="price_note" value={form.price_note} onChange={handleChange}
                    placeholder="np. dzieci do lat 12 wstęp wolny" maxLength={80} style={inp} />
                  <div style={counter}>{form.price_note.length}/80</div>
                </div>
              )}

              <div style={{display:"flex",justifyContent:"flex-end"}}>
                <button type="button" onClick={() => setActiveTab("schedule")} style={nextBtn}>
                  Dalej: Program <ChevronRight size={16} />
                </button>
              </div>
            </>}

            {activeTab === "schedule" && <>
              <div>
                <label style={lbl}>Program wydarzenia <span style={{fontWeight:400,color:"#9ca3af"}}>(opcjonalnie — godziny i punkty programu)</span></label>
                <ScheduleEditor
                  value={form.schedule}
                  onChange={(days) => setForm(prev => ({ ...prev, schedule: days }))}
                />
              </div>

              <div style={{display:"flex",justifyContent:"space-between"}}>
                <button type="button" onClick={() => setActiveTab("basic")} style={backBtn}>← Wstecz</button>
                <button type="button" onClick={() => setActiveTab("location")} style={nextBtn}>
                  Dalej: Lokalizacja <ChevronRight size={16} />
                </button>
              </div>
            </>}

            {activeTab === "location" && <>
              <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:"1rem"}}>
                <div>
                  <label style={lbl} htmlFor="country_code">Kraj *</label>
                  <select id="country_code" name="country_code" value={form.country_code} onChange={handleChange} style={inp}>
                    {countryOptions(form.country_code).map(c => <option key={c.code} value={c.code}>{c.name}</option>)}
                  </select>
                </div>
                <div>
                  <label style={lbl} htmlFor="postal_code">Kod pocztowy <span style={{fontWeight:400,color:"#9ca3af"}}>(opcjonalnie)</span></label>
                  <input id="postal_code" name="postal_code" value={form.postal_code} onChange={handleChange}
                    placeholder={form.country_code === "PL" ? "np. 16-400" : "np. 66763"} maxLength={12} autoComplete="postal-code" style={inp} />
                </div>
              </div>

              <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:"1rem"}}>
                <div>
                  <label style={lbl} htmlFor="city">Miasto *</label>
                  <input id="city" name="city" value={form.city} onChange={handleChange} required
                    placeholder="np. Suwałki" style={inp} />
                </div>
                <div>
                  <label style={lbl} htmlFor="venue_name">Nazwa miejsca</label>
                  <input id="venue_name" name="venue_name" value={form.venue_name} onChange={handleChange}
                    placeholder="np. Dom Kultury" style={inp} />
                </div>
              </div>

              <div>
                <label style={lbl} htmlFor="address">Adres</label>
                <div style={{display:"flex",gap:"0.5rem"}}>
                  <input id="address" name="address" value={form.address} onChange={handleChange}
                    placeholder="ul. Kościuszki 1 lub 54.10, 22.93" style={{...inp,flex:1}} />
                  <button type="button" onClick={handleGeocode} disabled={geocoding} style={geoBtn}>
                    {geocoding ? "..." : "📍 Znajdź"}
                  </button>
                </div>
                <div style={{fontSize:"0.75rem",color:"#9ca3af",marginTop:4}}>Wpisz adres (np. ul. Kościuszki 1) lub wklej współrzędne (54.10, 22.93) i kliknij "Znajdź". Możesz też zaznaczyć punkt bezpośrednio na mapie. Kod pocztowy pomaga znaleźć właściwą miejscowość (nie jest zapisywany).</div>
                {geoMsg && <div role="alert" style={{fontSize:"0.8rem",color:"#b45309",background:"#fffbeb",border:"1px solid #fde68a",borderRadius:8,padding:"8px 10px",marginTop:8,lineHeight:1.5}}>{geoMsg}</div>}
              </div>

              <LocationPicker
                latitude={form.latitude}
                longitude={form.longitude}
                onChange={(lat, lng) => { setLocationApprox(false); setForm(prev => ({...prev, latitude: lat, longitude: lng})) }}
              />

{(() => {
                const hasPin = !!form.latitude && !!form.longitude
                const needsCheck = !scanReviewed
                const warn = !hasPin || needsCheck || locationApprox
                return (
                  <div style={{
                    fontSize:"0.8rem", lineHeight:1.5, borderRadius:10, padding:"8px 12px",
                    background: warn ? "#fffbeb" : "#f9fafb",
                    border: `1px solid ${warn ? "#fde68a" : "#e5e7eb"}`,
                    color: warn ? "#92400e" : "#6b7280",
                  }}>
                    {locationApprox
                      ? "Pinezka stoi tylko w środku miejscowości, nie w miejscu wydarzenia. Dotknij mapy tam, dokąd ma prowadzić nawigacja (wejście, parking)."
                      : hasPin
                      ? "Sprawdź, czy pinezka stoi tam, dokąd ma prowadzić nawigacja (wejście, parking, wjazd na teren). Dotknij mapy, żeby ją przesunąć."
                      : "Brak pinezki. Wpisz adres i kliknij „Znajdź” albo dotknij mapy. Bez tego nawigacja użyje samego adresu, a przy wydarzeniu w terenie może wskazać złe miejsce."}
                  </div>
                )
              })()}

              <div>
                <label style={lbl} htmlFor="location_notes">Ważne informacje o dojeździe <span style={{fontWeight:400,color:"#9ca3af"}}>(opcjonalnie)</span></label>
                <textarea id="location_notes" name="location_notes" value={form.location_notes} onChange={handleChange}
                  placeholder="np. Parking płatny, wjazd od ul. Kościuszki" style={{...inp,height:70,resize:"vertical"}} maxLength={300} />
                <div style={counter}>{form.location_notes.length}/300</div>
              </div>

              <div style={{display:"flex",justifyContent:"space-between"}}>
                <button type="button" onClick={() => setActiveTab("schedule")} style={backBtn}>← Wstecz</button>
                <button type="button" onClick={() => setActiveTab("media")} style={nextBtn}>
                  Dalej: Zdjęcia <ChevronRight size={16} />
                </button>
              </div>
            </>}

            {activeTab === "media" && <>
              <div>
                <label style={lbl}>Zdjęcie</label>
                <ImageUpload
                  currentUrl={form.cover_image_url}
                  onUploadComplete={(url) => setForm(prev => ({ ...prev, cover_image_url: url }))}
                />
                {/* 2026-10-29 (B29): pole "Wklej link" usunięte z formularza organizatora — linki do cudzych
                    serwerów wygasają (tokeny Facebooka), ujawniają IP odwiedzających i omijają kontrolę
                    pliku. Zostaje wyłącznie wgrywanie (kompresja do WebP). Już zapisany link zostaje
                    nietknięty przy edycji (form.cover_image_url dalej trafia do payloadu). Pole linku
                    jest nadal w panelu admina. */}
                <div style={{fontSize:"0.75rem",color:"#9ca3af",marginTop:4}}>Wgraj zdjęcie z dysku (max 5MB).</div>
              </div>

              {form.cover_image_url && (
                <img src={form.cover_image_url} alt="podgląd"
                  style={{width:"100%",height:200,objectFit:"cover",borderRadius:10}} />
              )}

              <div>
                <label style={lbl}>Plakat wydarzenia <span style={{fontWeight:400,color:"#9ca3af"}}>(opcjonalnie, jeśli masz osobny od zdjęcia)</span></label>
                <ImageUpload
                  currentUrl={form.image_url}
                  onUploadComplete={(url) => setForm(prev => ({ ...prev, image_url: url }))}
                />
                <div style={{fontSize:"0.75rem",color:"#9ca3af",marginTop:4}}>Jeśli nie dodasz, w przycisku "Plakat" pokaże się zdjęcie powyżej.</div>
              </div>

              {form.image_url && (
                <img src={form.image_url} alt="podgląd plakatu"
                  style={{width:"100%",maxHeight:280,objectFit:"contain",borderRadius:10,background:"#f3f4f6"}} />
              )}

              <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:"1rem"}}>
                <div>
                  <label style={lbl} htmlFor="ticket_url">{form.is_free ? "Link do rejestracji" : "Link do biletów"}</label>
                  <input id="ticket_url" name="ticket_url" value={form.ticket_url} onChange={handleChange}
                    placeholder="https://..." style={inp} />
                </div>
                <div>
                  <label style={lbl} htmlFor="website_url">Strona www organizatora</label>
                  <input id="website_url" name="website_url" value={form.website_url} onChange={handleChange}
                    placeholder="https://..." style={inp} />
                </div>
              </div>

              <div>
                <label style={lbl} htmlFor="reservation_phone">Telefon do rezerwacji <span style={{fontWeight:400,color:"#9ca3af"}}>(opcjonalnie)</span></label>
                <input id="reservation_phone" name="reservation_phone" type="tel" inputMode="tel" autoComplete="off"
                  value={form.reservation_phone} onChange={handleChange}
                  placeholder="np. 600 123 456 albo +48 600 123 456" style={inp} />
                <div style={{fontSize:"0.75rem",color:"#9ca3af",marginTop:4}}>
                  Numer będzie widoczny publicznie na stronie wydarzenia, z przyciskiem „Zadzwoń" na telefonie.
                </div>
                {form.reservation_phone.trim() && (
                  <label style={{display:"flex",alignItems:"flex-start",gap:8,cursor:"pointer",fontSize:"0.8rem",color:"#374151",marginTop:8,lineHeight:1.4}}>
                    <input name="phone_declared" type="checkbox" checked={form.phone_declared} onChange={handleChange} style={{width:16,height:16,marginTop:1,flexShrink:0}} />
                    <span>Oświadczam, że mam prawo podać ten numer telefonu i zgadzam się na jego publiczne wyświetlanie przy wydarzeniu.</span>
                  </label>
                )}
              </div>

              {error && <p style={{color:"#ef4444",fontSize:"0.875rem",margin:0}}>{error}</p>}

              {dupes && dupes.length > 0 && (
                <div ref={dupBoxRef} role="alert" style={{background:"#fffbeb",border:"1px solid #fcd34d",borderRadius:12,padding:"1rem"}}>
                  <p style={{margin:"0 0 0.75rem",fontWeight:700,fontSize:"0.95rem",color:"#92400e"}}>
                    ⚠️ {dupes.length === 1 ? "Takie wydarzenie już jest w Evently" : "Podobne wydarzenia już są w Evently"}
                  </p>
                  <div style={{display:"flex",flexDirection:"column",gap:8}}>
                    {dupes.map(d => {
                      const thumb = d.image_url || d.cover_image_url
                      return (
                        <div key={d.id} style={{display:"flex",alignItems:"center",gap:12,background:"white",border:"1px solid #fde68a",borderRadius:10,padding:"0.6rem"}}>
                          {thumb
                            // eslint-disable-next-line @next/next/no-img-element
                            ? <img src={thumb} alt="" width={56} height={56} style={{width:56,height:56,objectFit:"cover",borderRadius:8,flexShrink:0}} />
                            : <div style={{width:56,height:56,borderRadius:8,background:"#f3f4f6",flexShrink:0}} />}
                          <div style={{flex:1,minWidth:0}}>
                            <div style={{fontWeight:600,fontSize:"0.9rem",color:"#111827",overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{d.title}</div>
                            <div style={{fontSize:"0.8rem",color:"#6b7280",overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>
                              {[d.city, d.venue_name].filter(Boolean).join(" · ")}
                            </div>
                          </div>
                          <DuplicatePreview slug={d.slug} title={d.title} />
                        </div>
                      )
                    })}
                  </div>
                  <p style={{margin:"0.75rem 0",fontSize:"0.85rem",color:"#78350f",lineHeight:1.5}}>
                    Jeśli to to samo wydarzenie, nie dodawaj go drugi raz. Jeśli inne (np. inna godzina albo miejsce), dodaj mimo to.
                  </p>
                  <div style={{display:"flex",gap:8,flexWrap:"wrap"}}>
                    <button type="button" onClick={() => setDupes(null)} style={{padding:"0.6rem 1rem",background:"white",border:"1px solid #e5e7eb",borderRadius:8,cursor:"pointer",fontWeight:600,fontSize:"0.85rem",color:"#374151"}}>
                      Wróć do formularza
                    </button>
                    <button type="submit" disabled={submitting} onClick={() => { skipDupCheck.current = true }}
                      style={{padding:"0.6rem 1rem",background:"#16a34a",color:"white",border:"none",borderRadius:8,cursor:"pointer",fontWeight:600,fontSize:"0.85rem",opacity:submitting?0.7:1}}>
                      To inne wydarzenie, dodaj mimo to
                    </button>
                  </div>
                </div>
              )}

              {roleChecked && userRole !== "organizer" && (
                <div>
                  <TurnstileWidget
                    ref={turnstileRef}
                    siteKey={turnstileSiteKey}
                    onToken={setTurnstileToken}
                    onUnavailable={() => setTurnstileFailed(true)}
                  />
                  {turnstileFailed && (
                    <p style={{color:"#b45309",fontSize:"0.8rem",margin:"0.5rem 0 0",lineHeight:1.4}}>
                      Nie udało się uruchomić zabezpieczenia antyspamowego. Wyłącz blokadę reklam dla tej strony i odśwież ją, inaczej nie wyślesz zgłoszenia.
                    </p>
                  )}
                </div>
              )}

              <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",paddingTop:"0.5rem",borderTop:"1px solid #f3f4f6"}}>
                <button type="button" onClick={() => setActiveTab("location")} style={backBtn}>← Wstecz</button>
                <button
                  type={roleChecked && !scanReviewed ? "button" : "submit"}
                  disabled={submitting || !roleChecked}
                  onClick={roleChecked && !scanReviewed ? goToScanReview : undefined}
                  style={{
                  display:"flex",alignItems:"center",gap:8,
                  padding:"0.8rem 2rem",background: roleChecked && !scanReviewed ? "#d97706" : "#16a34a",color:"white",
                  border:"none",borderRadius:10,cursor:"pointer",
                  fontWeight:700,fontSize:"1rem",opacity: submitting ? 0.7 : 1,
                }}>
                  {!roleChecked
                    ? "Sprawdzanie..."
                    : !scanReviewed
                      ? "Sprawdź dane z plakatu ↑"
                      : submitting
                        ? "Wysyłanie..."
                        : userRole === "organizer"
                          ? (editId ? "💾 Zapisz zmiany" : "✅ Opublikuj wydarzenie")
                          : "✅ Wyślij do weryfikacji"}
                </button>
              </div>
            </>}

          </form>
        </div>

        <p style={{textAlign:"center",color:"#9ca3af",fontSize:"0.8rem",marginTop:"1.5rem"}}>
          Zgłaszając wydarzenie akceptujesz{" "}
          <Link href="/regulamin" style={{color:"#16a34a",textDecoration:"underline"}}>regulamin serwisu</Link>{" "}
          oraz{" "}
          <Link href="/polityka-prywatnosci" style={{color:"#16a34a",textDecoration:"underline"}}>politykę prywatności</Link>.
          {" "}Evently zastrzega sobie prawo do odmowy publikacji. Odpowiadasz za poprawność
          podanych danych (w tym danych odczytanych automatycznie z plakatu) — Evently
          nie ponosi odpowiedzialności za błędy w treści zgłoszonego wydarzenia.
        </p>
      </div>
    </div>
  )
}

const lbl: React.CSSProperties = {display:"block",fontSize:"0.875rem",fontWeight:500,color:"#374151",marginBottom:6}
const inp: React.CSSProperties = {padding:"0.65rem 0.75rem",borderRadius:8,border:"1px solid #e5e7eb",fontSize:"0.9rem",width:"100%",boxSizing:"border-box",outline:"none"}
const counter: React.CSSProperties = {fontSize:"0.75rem",color:"#9ca3af",textAlign:"right",marginTop:4}
const geoBtn: React.CSSProperties = {padding:"0.65rem 0.75rem",borderRadius:8,border:"1px solid #e5e7eb",background:"#f3f4f6",cursor:"pointer",fontSize:"0.85rem",whiteSpace:"nowrap"}
const nextBtn: React.CSSProperties = {display:"flex",alignItems:"center",gap:6,padding:"0.7rem 1.25rem",background:"#16a34a",color:"white",border:"none",borderRadius:8,cursor:"pointer",fontWeight:600,fontSize:"0.9rem"}
const backBtn: React.CSSProperties = {padding:"0.7rem 1.25rem",background:"white",border:"1px solid #e5e7eb",borderRadius:8,cursor:"pointer",fontSize:"0.9rem",color:"#6b7280"}