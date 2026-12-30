import { NextRequest, NextResponse } from "next/server"
import { isAllowedOrigin } from "@/lib/verifyOrigin"
import { supabaseAdmin } from "@/lib/supabaseAdmin"
import { submitHourLimit, submitDayLimit, getClientIp, hashKey } from "@/lib/rateLimit"
import { verifyTurnstile } from "@/lib/turnstile"
import { isOwnEventImageUrl } from "@/lib/storageUrl"
import { safeUrl } from "@/lib/safeUrl"
import { safeTel } from "@/lib/safeTel"
import { cleanPriceNote } from "@/lib/formatPrice"
import { normalizeCountry } from "@/lib/countries"
import { classifySchedule } from "@/lib/scheduleType"

// ============================================================
// POST /api/submit-event
//
// 2026-12-30 (B6): jedyna droga, którą zgłoszenie wydarzenia od gościa (bez konta) trafia do bazy.
// Wcześniej przeglądarka wstawiała wiersze bezpośrednio przez klucz anon, więc bot mógł robić to samo
// z pominięciem formularza. Teraz (po migracji 0010) anon nie ma prawa INSERT do events, event_dates
// ani event_contacts, a zapis robi tylko ta trasa kluczem service_role, po kolei:
//   1) sprawdzenie domeny (Origin/Referer),
//   2) limit rozmiaru treści,
//   3) limity zgłoszeń na adres IP (5/h, 15/dobę),
//   4) token Cloudflare Turnstile,
//   5) walidacja i zbudowanie wiersza z BIAŁEJ LISTY pól (status, źródło, autor, liczniki ustawia serwer),
//   6) zapis wydarzenia, terminów i e-maila kontaktowego.
// Zalogowany organizator dalej dodaje wydarzenia bezpośrednio (RLS), ta trasa go nie dotyczy.
// Zgłoszenie zawsze ma status pending i czeka na moderację.
// ============================================================

const CATEGORIES = ["festyny", "kultura", "muzyka", "sport", "targi", "jedzenie"]
const MAX_BODY_CHARS = 120_000
const MAX_DATES = 60
const MAX_SCHEDULE_DAYS = 31
const MAX_SCHEDULE_ITEMS = 100
const MAX_SCHEDULE_JSON = 50_000

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/

class Bad extends Error {}

function bad(msg: string): never {
  throw new Bad(msg)
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v)
}

/** Tekst: przycięty, bez znaków sterujących poza nową linią. Pusty = null (gdy opcjonalny). */
function text(v: unknown, label: string, max: number, opts: { required?: boolean; noAngle?: boolean } = {}): string | null {
  if (v === undefined || v === null || v === "") {
    if (opts.required) bad(`Pole „${label}” jest wymagane.`)
    return null
  }
  if (typeof v !== "string") bad(`Pole „${label}” ma zły format.`)
  // eslint-disable-next-line no-control-regex
  const t = v.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "").trim()
  if (!t) {
    if (opts.required) bad(`Pole „${label}” jest wymagane.`)
    return null
  }
  if (t.length > max) bad(`Pole „${label}” jest za długie (maks. ${max} znaków).`)
  if (opts.noAngle && /[<>]/.test(t)) bad(`Pole „${label}” nie może zawierać znaków < ani >.`)
  return t
}

function validDate(s: string): boolean {
  if (!DATE_RE.test(s)) return false
  const [y, m, d] = s.split("-").map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d))
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d
}

/** Dzisiejsza data w Polsce (YYYY-MM-DD). Serwer Vercela działa w UTC, więc nie używamy lokalnej. */
function todayWarsaw(): string {
  return new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Warsaw" })
}

function link(v: unknown, label: string, max: number): string | null {
  const raw = text(v, label, 2000)
  if (!raw) return null
  const ok = safeUrl(raw)
  if (!ok) bad(`Pole „${label}” musi zaczynać się od http:// albo https://.`)
  if (ok.length > max) bad(`Pole „${label}” jest za długie (maks. ${max} znaków).`)
  return ok
}

function image(v: unknown, label: string): string | null {
  const raw = text(v, label, 1000)
  if (!raw) return null
  if (!isOwnEventImageUrl(raw)) bad(`Zdjęcie (${label}) musi być wgrane przez formularz.`)
  return raw
}

function shortDescription(t: string | null, maxLen = 160): string | null {
  const trimmed = (t || "").trim()
  if (!trimmed) return null
  if (trimmed.length <= maxLen) return trimmed
  const cut = trimmed.slice(0, maxLen)
  const lastSpace = cut.lastIndexOf(" ")
  return (lastSpace > 40 ? cut.slice(0, lastSpace) : cut).trim() + "…"
}

function slugFor(title: string): string {
  return (
    title.toLowerCase()
      .replace(/ą/g, "a").replace(/ę/g, "e").replace(/ó/g, "o")
      .replace(/ś/g, "s").replace(/ł/g, "l").replace(/ż/g, "z")
      .replace(/ź/g, "z").replace(/ć/g, "c").replace(/ń/g, "n")
      .replace(/\s+/g, "-").replace(/[^a-z0-9-]/g, "")
    + "-" + Date.now().toString(36)
  )
}

type CleanDate = { date: string; from: string; to: string }

function parseDates(v: unknown): CleanDate[] {
  if (!Array.isArray(v) || v.length === 0) bad("Podaj przynajmniej jeden termin wydarzenia.")
  if (v.length > MAX_DATES) bad(`Za dużo terminów (maks. ${MAX_DATES}).`)
  const today = todayWarsaw()
  const out: CleanDate[] = []
  for (const raw of v) {
    if (!isRecord(raw)) bad("Termin ma zły format.")
    const date = typeof raw.date === "string" ? raw.date : ""
    const from = typeof raw.from === "string" ? raw.from : ""
    const to = typeof raw.to === "string" ? raw.to : ""
    if (!validDate(date)) bad("Termin ma niepoprawną datę.")
    if (date < today) bad("Termin nie może być z przeszłości.")
    if (!TIME_RE.test(from)) bad("Każdy termin musi mieć godzinę „Od” w formacie GG:MM.")
    if (to && !TIME_RE.test(to)) bad("Godzina „Do” ma zły format (GG:MM).")
    out.push({ date, from, to })
  }
  return out.sort((a, b) => a.date.localeCompare(b.date) || a.from.localeCompare(b.from))
}

type ScheduleItem = { time: string; endTime?: string; title: string; description?: string }
type ScheduleDay = { day: number; label: string; items: ScheduleItem[] }

/** Program dnia: budujemy NOWE obiekty z dozwolonych pól, nic z wejścia nie przechodzi dalej "jak leci". */
function parseSchedule(v: unknown): ScheduleDay[] | null {
  if (v === undefined || v === null) return null
  if (!Array.isArray(v)) bad("Program ma zły format.")
  if (v.length === 0) return null
  if (v.length > MAX_SCHEDULE_DAYS) bad("Program ma za dużo dni.")
  const days: ScheduleDay[] = v.map((d, i) => {
    if (!isRecord(d)) bad("Program ma zły format.")
    const items = Array.isArray(d.items) ? d.items : []
    if (items.length > MAX_SCHEDULE_ITEMS) bad("Program ma za dużo punktów.")
    const day = typeof d.day === "number" && Number.isInteger(d.day) && d.day >= 0 && d.day < 1000 ? d.day : i
    return {
      day,
      label: text(d.label, "nazwa dnia programu", 100) ?? "",
      items: items.map((it): ScheduleItem => {
        if (!isRecord(it)) bad("Program ma zły format.")
        const row: ScheduleItem = {
          time: text(it.time, "godzina w programie", 10) ?? "",
          title: text(it.title, "tytuł w programie", 200) ?? "",
        }
        const endTime = text(it.endTime, "koniec w programie", 10)
        if (endTime) row.endTime = endTime
        const description = text(it.description, "opis w programie", 2000)
        if (description) row.description = description
        return row
      }),
    }
  })
  if (JSON.stringify(days).length > MAX_SCHEDULE_JSON) bad("Program jest za duży.")
  return days
}

function parseNumber(v: unknown): number | null {
  const n = typeof v === "number" ? v : typeof v === "string" ? parseFloat(v.replace(",", ".")) : NaN
  return Number.isFinite(n) ? n : null
}

export async function POST(req: NextRequest) {
  // 1) domena
  if (!isAllowedOrigin(req)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 })
  }

  // 2) rozmiar i JSON
  let body: unknown
  try {
    const raw = await req.text()
    if (raw.length > MAX_BODY_CHARS) {
      return NextResponse.json({ error: "Zgłoszenie jest za duże." }, { status: 413 })
    }
    body = JSON.parse(raw)
  } catch {
    return NextResponse.json({ error: "Nieprawidłowe dane zgłoszenia." }, { status: 400 })
  }
  if (!isRecord(body)) {
    return NextResponse.json({ error: "Nieprawidłowe dane zgłoszenia." }, { status: 400 })
  }

  // 3) limity na adres IP (skrót, nie surowy adres)
  const ip = getClientIp(req)
  try {
    const key = hashKey(ip)
    const [hour, day] = await Promise.all([submitHourLimit.limit(key), submitDayLimit.limit(key)])
    if (!hour.success || !day.success) {
      return NextResponse.json(
        { error: "Zbyt wiele zgłoszeń z tego adresu. Spróbuj za godzinę albo napisz do nas." },
        { status: 429 }
      )
    }
  } catch (err) {
    // Redis niedostępny: Turnstile i moderacja dalej chronią, więc nie blokujemy uczciwych.
    console.error("[submit-event] limiter niedostępny, przepuszczam:", err)
  }

  // 4) Turnstile
  const captcha = await verifyTurnstile(body.turnstileToken, ip)
  if (!captcha.ok) {
    if (captcha.reason === "missing_secret") {
      return NextResponse.json({ error: "Formularz jest chwilowo niedostępny. Spróbuj później." }, { status: 503 })
    }
    if (captcha.reason === "unreachable") {
      return NextResponse.json({ error: "Nie udało się sprawdzić zabezpieczenia. Spróbuj za chwilę." }, { status: 503 })
    }
    return NextResponse.json(
      { error: "Weryfikacja zabezpieczenia nie powiodła się. Odśwież stronę i spróbuj ponownie." },
      { status: 400 }
    )
  }

  // 5) walidacja i budowa wiersza
  let eventRow: Record<string, unknown>
  let dates: CleanDate[]
  let email: string | null
  try {
    dates = parseDates(body.dates)

    const title = text(body.title, "Tytuł", 200, { required: true, noAngle: true })!
    const city = text(body.city, "Miejscowość", 100, { required: true, noAngle: true })!
    const description = text(body.description, "Opis", 10000)
    const category = typeof body.category === "string" ? body.category : ""
    if (!CATEGORIES.includes(category)) bad("Wybierz kategorię wydarzenia.")

    const lat = parseNumber(body.latitude)
    const lng = parseNumber(body.longitude)
    if (lat === null || lng === null || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
      bad("Brak pinezki na mapie. Wskaż miejsce wydarzenia w zakładce Lokalizacja.")
    }

    const phoneRaw = text(body.reservation_phone, "Telefon do rezerwacji", 40)
    const phone = phoneRaw ? safeTel(phoneRaw) : null
    if (phoneRaw && !phone) bad("Numer telefonu wygląda nieprawidłowo.")
    if (phone && body.phone_declared !== true) bad("Zaznacz oświadczenie, że masz prawo podać ten numer telefonu.")

    email = text(body.organizer_email, "Email kontaktowy", 254)
    if (email && !EMAIL_RE.test(email)) bad("Email kontaktowy wygląda nieprawidłowo.")

    const isFree = body.is_free !== false
    let priceFrom: number | null = null
    if (!isFree) {
      const p = parseNumber(body.price_from)
      if (p !== null && (p < 0 || p > 999999.99)) bad("Cena jest poza dozwolonym zakresem.")
      priceFrom = p && p > 0 ? p : null
    }

    const first = dates[0]
    const last = dates[dates.length - 1]
    // Te same reguły co w formularzu (A8): koniec imprezy kilkudniowej = "Do" ostatniego dnia, a gdy brak, "Od".
    const lastEnd = last.to && last.to > last.from ? last.to : last.from
    const start = first.date + "T" + first.from
    const end = last.date !== first.date ? (lastEnd ? last.date + "T" + lastEnd : last.date) : null

    eventRow = {
      title,
      description,
      short_description: shortDescription(description),
      start_date: start,
      end_date: end,
      schedule_type: classifySchedule(dates),
      city,
      address: text(body.address, "Adres", 250, { noAngle: true }),
      venue_name: text(body.venue_name, "Miejsce", 200, { noAngle: true }),
      country_code: normalizeCountry(body.country_code),
      category,
      cover_image_url: image(body.cover_image_url, "okładka"),
      image_url: image(body.image_url, "plakat"),
      ticket_url: link(body.ticket_url, "Bilety", 1000),
      website_url: link(body.website_url, "Strona www organizatora", 1000),
      photos_url: link(body.photos_url, "Zdjęcia", 500),
      reservation_phone: phone,
      organizer_name: text(body.organizer_name, "Organizator", 300),
      is_free: isFree,
      price_from: isFree ? null : priceFrom,
      price_currency: isFree ? "PLN" : body.price_currency === "EUR" ? "EUR" : "PLN",
      price_note: isFree ? null : cleanPriceNote(typeof body.price_note === "string" ? body.price_note : null),
      latitude: lat,
      longitude: lng,
      location_notes: text(body.location_notes, "Wskazówki dojazdu", 500),
      schedule: parseSchedule(body.schedule),
      // Pola administracyjne ustawia WYŁĄCZNIE serwer, nic z wejścia nie jest tu brane pod uwagę.
      status: "pending",
      source: "public",
      created_by: null,
      is_featured: false,
      view_count: 0,
      save_count: 0,
    }
  } catch (err) {
    if (err instanceof Bad) return NextResponse.json({ error: err.message }, { status: 400 })
    console.error("[submit-event] walidacja:", err)
    return NextResponse.json({ error: "Nieprawidłowe dane zgłoszenia." }, { status: 400 })
  }

  // 6) zapis. Id nadajemy sami (jak dotąd), slug ma znacznik czasu; przy zderzeniu jedna ponowna próba.
  const eventId = crypto.randomUUID()
  const title = eventRow.title as string
  const insertEvent = () =>
    supabaseAdmin.from("events").insert([{ ...eventRow, id: eventId, slug: slugFor(title) }])

  let { error: insertError } = await insertEvent()
  if (insertError?.code === "23505") {
    ;({ error: insertError } = await insertEvent())
  }
  if (insertError) {
    console.error("[submit-event] insert events:", insertError.code, insertError.message)
    if (insertError.code === "23514") {
      return NextResponse.json({ error: "Któreś pole ma niedozwoloną wartość albo jest za długie." }, { status: 400 })
    }
    return NextResponse.json({ error: "Nie udało się zapisać wydarzenia. Spróbuj ponownie." }, { status: 500 })
  }

  const dateRows = dates.map((d) => ({
    event_id: eventId,
    date: d.date,
    start_time: d.from || null,
    end_time: d.to || null,
    starts_at: d.from ? `${d.date}T${d.from}:00` : `${d.date}T00:00:00`,
  }))
  const { error: datesError } = await supabaseAdmin.from("event_dates").insert(dateRows)
  if (datesError) {
    // Bez terminów wydarzenie jest niekompletne: sprzątamy, żeby nie zostawić sieroty w kolejce.
    console.error("[submit-event] insert event_dates:", datesError.code, datesError.message)
    const { error: cleanupError } = await supabaseAdmin.from("events").delete().eq("id", eventId)
    if (cleanupError) console.error("[submit-event] sprzątanie po błędzie terminów nie powiodło się:", eventId, cleanupError.message)
    return NextResponse.json({ error: "Nie udało się zapisać terminów. Spróbuj ponownie." }, { status: 500 })
  }

  if (email) {
    // E-mail jest opcjonalny: jego błąd nie przekreśla zgłoszenia (tak samo jak dotąd), ale zostaje w logach.
    const { error: contactError } = await supabaseAdmin.from("event_contacts").insert({ event_id: eventId, email })
    if (contactError) console.error("[submit-event] insert event_contacts:", contactError.code, contactError.message)
  }

  return NextResponse.json({ ok: true })
}
