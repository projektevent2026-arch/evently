// lib/eventFormat.tsx
//
// Współdzielone helpery formatowania dat/godzin i pomocnicze funkcje UI dla
// stron szczegółów wydarzenia oraz kart/list wydarzeń. Wcześniej te same
// koncepcje ("najbliższy termin", "czy to dziś/jutro") były reimplementowane
// niezależnie w kilku miejscach — EventPageClient.tsx/MobileEventDetail.tsx
// (dateRange/isMultiDay/durationLabel itd.), MobileHome.tsx (getDateParts/
// isToday/isTomorrow/thisWeekendRange), /ulubione (dateBadgeParts) i
// EventMap.tsx/mapa (formatDate/isToday/isTomorrow/isThisWeekend/haversineKm/
// formatDist). Jedno źródło prawdy eliminuje ryzyko, że poprawka w jednym
// miejscu zostanie zapomniana gdzie indziej — dokładnie tak powstał bug z
// "DZIŚ" na 2026-08-31, gaszony w kilku plikach osobno tego samego dnia.
// Kolejny przykład: hero na desktopie liczyło badge "DZIŚ/JUTRO" z surowego
// event.start_date zamiast najbliższego terminu cyklu (effectiveStartDate
// poniżej to naprawia); a EventMap.tsx (/mapa) miało WŁASNĄ, BŁĘDNĄ wersję
// isThisWeekend — dopasowywała KAŻDĄ sobotę/niedzielę w przyszłości, nie
// tylko najbliższy weekend, więc filtr "Weekend" działał tam inaczej niż na
// reszcie strony. Skonsolidowane poniżej naprawia to przy okazji.
// 2026-09-03: ten sam wzorzec bugu znaleziony w downloadIcs() — czytała
// surowe events.start_date/start_time zamiast najbliższego terminu z
// event_dates (patrz nextOccurrence() niżej), plus event.start_time w ogóle
// nie istnieje jako kolumna na events (godzina jest w start_date jako
// timestamptz) — więc export do kalendarza prawdopodobnie zawsze wychodził
// jako wydarzenie całodniowe, bez godziny.
// 2026-09-06: dopisane toggleBoldSelection() i rozszerzone linkify() o
// **pogrubienie** — wspólny mechanizm dla przycisku "Pogrub" w formularzu
// dodawania i edycji (AdminWydarzenie.tsx), żeby oba pisały/czytały ten sam
// format znaczników.
//
// Nazwy dat wejściowych to zwykle pełny timestamp albo sama data
// "YYYY-MM-DD" — funkcje tu operują na sufiksie .slice(0,10) i kotwiczą
// new Date(...) w południe lokalnym ("T12:00:00"), żeby uniknąć
// przesunięcia dnia przy konwersji stref (ten sam rodzaj bugu co
// toISOString() w todayStr() — patrz EventDatesList.tsx, AdminWydarzenie.tsx,
// app/dodaj-wydarzenie/page.tsx).

import type { EventDateRow } from "@/lib/getEventWithDates"

// ── Dzień kalendarzowy jako string, wyłącznie w czasie LOKALNYM ──────────
// Nigdy przez toISOString() (konwertuje na UTC, cofa datę o dzień wieczorem
// w Polsce). Budujemy string ręcznie z lokalnych getFullYear/getMonth/getDate.

export function localDateStr(d: Date): string {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, "0")
  const day = String(d.getDate()).padStart(2, "0")
  return `${y}-${m}-${day}`
}

export function todayStr(): string {
  return localDateStr(new Date())
}

export function addDaysStr(base: string, days: number): string {
  const d = new Date(base.slice(0, 10) + "T12:00:00")
  d.setDate(d.getDate() + days)
  return localDateStr(d)
}

// Ostatni dzień KALENDARZOWEGO miesiąca, do którego należy `base`.
export function endOfMonthStr(base: string): string {
  const d = new Date(base.slice(0, 10) + "T12:00:00")
  const end = new Date(d.getFullYear(), d.getMonth() + 1, 0)
  return localDateStr(end)
}

export function isSameLocalDate(a: string, b: string): boolean {
  return a.slice(0, 10) === b.slice(0, 10)
}

export function isToday(dateStr: string): boolean {
  return dateStr.slice(0, 10) === todayStr()
}

export function isTomorrow(dateStr: string): boolean {
  return dateStr.slice(0, 10) === addDaysStr(todayStr(), 1)
}

// Zakres NAJBLIŻSZEGO weekendu jako pary stringów: piątek -> niedziela
// (włącznie). W sobotę/niedzielę zwraca trwający weekend (nie przeskakuje
// na następny). Pon–czw -> nadchodzący piątek. Czysto na stringach, bez
// arytmetyki na Date.getTime() — mniej podatne na pomyłki ze strefami.
export function thisWeekendRange(): [string, string] {
  const day = new Date().getDay() // 0=niedz, 1=pon, ... 5=pt, 6=sob
  const offsetToFriday = day === 0 ? -2 : 5 - day // sob(-1), niedz(-2), pt(0), pon(+4)...
  const start = addDaysStr(todayStr(), offsetToFriday)
  const end = addDaysStr(start, 2)
  return [start, end]
}

// UWAGA: to sprawdza czy `dateStr` mieści się w zakresie NAJBLIŻSZEGO
// weekendu (piątek–niedziela), NIE czy dzień tygodnia to sobota/niedziela
// w ogóle. Wcześniej EventMap.tsx (/mapa) miało własną, błędną wersję
// (`new Date(d).getDay() === 0 || === 6`), która dopasowywała KAŻDĄ przyszłą
// sobotę/niedzielę — filtr "Weekend" na mapie i na stronie głównej dawał
// różne wyniki. Po konsolidacji obie strony liczą to tak samo.
export function isThisWeekend(dateStr: string): boolean {
  const [start, end] = thisWeekendRange()
  const d = dateStr.slice(0, 10)
  return d >= start && d <= end
}

const MONTH_PL_SHORT = ["STY","LUT","MAR","KWI","MAJ","CZE","LIP","SIE","WRZ","PAŹ","LIS","GRU"]

// Dzień/miesiąc (skrót) + flagi dziś/jutro dla pojedynczej daty — używane na
// kartach wydarzeń (MobileHome.tsx) i badge'ach na /ulubione.
export function dateBadgeParts(dateStr: string): { day: number; month: string; isToday: boolean; isTomorrow: boolean } {
  const dOnly = dateStr.slice(0, 10)
  const dt = new Date(dOnly + "T12:00:00")
  return {
    day: dt.getDate(),
    month: MONTH_PL_SHORT[dt.getMonth()],
    isToday: isToday(dOnly),
    isTomorrow: isTomorrow(dOnly),
  }
}

// ── Najbliższy termin (wydarzenia cykliczne, tabela event_dates) ─────────

// Surowa data (YYYY-MM-DD) najbliższego NADCHODZĄCEGO terminu z listy, a
// jeśli wszystkie już minęły — data ostatniego (najnowszego z przeszłych).
// Wspólny rdzeń dla nextTermInfo() (poniżej) i effectiveStartDate().
function nextEventDateRaw(eventDates: EventDateRow[]): string {
  const today = todayStr()
  const sorted = [...eventDates].sort((a, b) => a.date.localeCompare(b.date))
  const upcoming = sorted.filter(d => d.date.slice(0, 10) >= today)
  const chosen = upcoming.length > 0 ? upcoming[0] : sorted[sorted.length - 1]
  return chosen.date.slice(0, 10)
}

// Dla eventu z wieloma terminami: najbliższy NADCHODZĄCY termin + licznik
// pozostałych. Jeśli WSZYSTKIE terminy już minęły, zwraca ostatni
// (najnowszy z przeszłych) — lepsze niż pusty pasek.
export function nextTermInfo(eventDates: EventDateRow[] | undefined | null): { label: string; remaining: number } | null {
  if (!eventDates || eventDates.length <= 1) return null
  const sorted = [...eventDates].sort((a, b) => a.date.localeCompare(b.date))
  const chosenDate = nextEventDateRaw(eventDates)
  const today = todayStr()
  const upcoming = sorted.filter(d => d.date.slice(0, 10) >= today)
  const remaining = upcoming.length > 0 ? upcoming.length - 1 : 0
  return { label: fmtDate(chosenDate), remaining }
}

// "Efektywna" data startu wydarzenia do celów typu badge DZIŚ/JUTRO na
// hero: jeśli wydarzenie ma terminy w event_dates (cykliczne), bierze
// najbliższy nadchodzący (albo ostatni, jeśli wszystkie minęły) — NIE
// surowe events.start_date, które dla cyklu jest pierwszym, historycznym
// terminem serii.
export function effectiveStartDate(eventDates: EventDateRow[] | undefined | null, fallbackStart: string): string {
  if (eventDates && eventDates.length > 0) return nextEventDateRaw(eventDates)
  return fallbackStart.slice(0, 10)
}

// ── Formatowanie dat/godzin do wyświetlania ───────────────────────────────

// "2026-09-06..." -> "6 wrz 2026"
export function fmtDate(d?: string | null): string {
  if (!d) return ""
  const dt = new Date(d.slice(0, 10) + "T12:00:00")
  return `${dt.getDate()} ${MONTH_PL_SHORT[dt.getMonth()].toLowerCase()} ${dt.getFullYear()}`
}

// "2026-09-06..." -> "niedziela"
export function weekdayName(d?: string | null): string {
  if (!d) return ""
  const dt = new Date(d.slice(0, 10) + "T12:00:00")
  return dt.toLocaleDateString("pl-PL", { weekday: "long" })
}

// Zakres dat: "25–26 lipca 2026" gdy ten sam miesiąc, inaczej pełne obie
// daty. Jednodniowy -> sama data.
export function dateRange(start?: string | null, end?: string | null): string {
  if (!start) return ""
  const s = start.slice(0, 10)
  const e = end ? end.slice(0, 10) : ""
  if (!e || e === s) return fmtDate(s)
  if (s.slice(0, 7) === e.slice(0, 7)) {
    return `${parseInt(s.slice(8, 10), 10)}–${fmtDate(e)}`
  }
  return `${fmtDate(s)} – ${fmtDate(e)}`
}

// Czy event trwa więcej niż jeden dzień (porównanie samych dat, bez godzin).
export function isMultiDay(start?: string | null, end?: string | null): boolean {
  if (!start || !end) return false
  return start.slice(0, 10) !== end.slice(0, 10)
}

// Godzina wyciągana wprost ze stringa timestampu (np. "2026-09-06 16:00:00+00"
// albo "...T16:00"), BEZ new Date — żeby nie przeliczać stref.
export function fmtClock(ts?: string | null): string {
  if (!ts) return ""
  const m = /[T ](\d{2}):(\d{2})/.exec(String(ts))
  return m ? `${m[1]}:${m[2]}` : ""
}

// Różnica czasu trwania między dwiema GOTOWYMI godzinami "HH:MM" — używane
// bezpośrednio tam, gdzie godziny już pochodzą z nextOccurrence() (per
// najbliższy termin cyklu), nie z surowych timestampów.
export function durationBetween(startClock?: string | null, endClock?: string | null): string {
  const s = startClock || ""
  const e = endClock || ""
  if (!s || !e) return ""
  const [sh, sm] = s.split(":").map(Number)
  const [eh, em] = e.split(":").map(Number)
  const mins = (eh * 60 + em) - (sh * 60 + sm)
  if (mins <= 0) return ""
  const h = Math.floor(mins / 60)
  const m = mins % 60
  if (h === 0) return `${m} min`
  if (m === 0) return `${h} h`
  return `${h} h ${m} min`
}

// Czas trwania z surowych timestampów start/end — wyciąga godziny przez
// fmtClock() i deleguje do durationBetween(). Zostaje dla miejsc, które
// wciąż operują na pełnych events.start_date/end_date (np. panel
// "Szczegóły", gdzie celowo pokazujemy pełny zakres serii, nie najbliższy
// termin — patrz komentarz przy tym panelu w EventPageClient.tsx).
export function durationLabel(startTs?: string | null, endTs?: string | null): string {
  return durationBetween(fmtClock(startTs), fmtClock(endTs))
}

// ── Najbliższy termin Z GODZINĄ (do eksportu do kalendarza) ──────────────
// Podobne do effectiveStartDate(), ale zwraca też start_time/end_time z
// KONKRETNEGO wiersza event_dates najbliższego terminu — nie surowe
// events.start_date/end_date, które dla wydarzenia cyklicznego trzymają
// pierwszy, historyczny termin całej serii (z potencjalnie nieaktualną
// godziną). Gdy event nie ma w ogóle wierszy w event_dates, godzina jest
// wyciągana z events.start_date/end_date przez fmtClock() — NIE z
// event.start_time/event.end_time, bo tych kolumn nie ma w tabeli events
// (godzina żyje w start_date jako timestamptz, patrz nagłówek pliku).
// Używane przez downloadIcs(), googleCalendarUrl() i outlookCalendarUrl(),
// żeby wszystkie trzy formaty liczyły ten sam, poprawny termin.
interface Occurrence { date: string; startTime: string; endTime: string }

export function nextOccurrence(event: any): Occurrence {
  const eventDates: EventDateRow[] | undefined = event?.event_dates
  if (eventDates && eventDates.length > 0) {
    const today = todayStr()
    const sorted = [...eventDates].sort((a, b) => a.date.localeCompare(b.date))
    const upcoming = sorted.filter(d => d.date.slice(0, 10) >= today)
    const chosen = upcoming.length > 0 ? upcoming[0] : sorted[sorted.length - 1]
    return {
      date: chosen.date.slice(0, 10),
      startTime: (chosen.start_time || "").slice(0, 5),
      endTime: (chosen.end_time || "").slice(0, 5),
    }
  }
  return {
    date: (event?.start_date || "").slice(0, 10),
    startTime: fmtClock(event?.start_date),
    endTime: fmtClock(event?.end_date),
  }
}

// Koniec terminu do kalendarza: jeśli jest osobna godzina końca, użyj jej;
// jeśli jest tylko start, dodaj 2h (to samo założenie co dawniej w .ics:
// DURATION:PT2H), z poprawnym przejściem na następny dzień gdy start jest
// późno wieczorem (np. 22:00 + 2h = 00:00 następnego dnia — realny
// przypadek, nie teoretyczny, patrz przykładowy event ATB o 22:00).
// Współdzielone przez downloadIcs(), googleCalendarUrl() i
// outlookCalendarUrl(), żeby czas trwania nie rozjeżdżał się między
// trzema formatami.
function resolveEnd(date: string, startTime: string, endTime: string): { date: string; time: string } {
  if (endTime) return { date, time: endTime }
  const [h, m] = startTime.split(":").map(Number)
  const totalMin = h * 60 + m + 120
  const dayOverflow = Math.floor(totalMin / 1440)
  const minsInDay = totalMin % 1440
  const eh = String(Math.floor(minsInDay / 60)).padStart(2, "0")
  const em = String(minsInDay % 60).padStart(2, "0")
  const endDate = dayOverflow > 0 ? addDaysStr(date, dayOverflow) : date
  return { date: endDate, time: `${eh}:${em}` }
}

// ── Odległość (Haversine) ─────────────────────────────────────────────────
// Wcześniej zduplikowane pod dwiema nazwami: haversine() w MobileHome.tsx i
// haversineKm() w EventMap.tsx — identyczna matematyka. formatDist() też
// była zduplikowana 1:1 w obu plikach.

export function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371
  const dLat = (lat2 - lat1) * Math.PI / 180
  const dLng = (lng2 - lng1) * Math.PI / 180
  const a = Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) * Math.sin(dLng / 2) ** 2
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))
}

// from = skąd liczymy odległość. Domyślnie "od Ciebie", ale TYLKO gdy punkt
// odniesienia to faktyczna pozycja GPS użytkownika. Bez zgody na lokalizację
// liczymy od wybranego miasta (domyślnie centrum Suwałk), więc napis musi to
// mówić (distFromLabel niżej), inaczej ktoś we Francji widzi "903 m od Ciebie".
export function formatDist(km: number, from: string = 'od Ciebie'): string {
  return km < 1 ? `${Math.round(km * 1000)} m ${from}` : `${km.toFixed(1)} km ${from}`
}

export function distFromLabel(city: string | null | undefined, fromGps: boolean): string {
  if (fromGps) return 'od Ciebie'
  const c = (city ?? '').trim()
  // "Moja lokalizacja" bez potwierdzonego GPS = zgoda jeszcze nie padła albo
  // została odrzucona, a odległość liczy się z poprzedniego punktu.
  if (!c || c === 'Moja lokalizacja') return 'od wybranego punktu'
  if (c === 'Suwałki') return 'od centrum Suwałk'
  return `od: ${c}`
}

// ── Pogrubienie w opisie (**tekst**) ──────────────────────────────────────

// Otacza zaznaczony fragment znacznikami **pogrubienia** (albo je zdejmuje,
// jeśli zaznaczenie jest już otoczone) — używane przez przycisk "Pogrub" w
// obu formularzach (dodaj-wydarzenie i edycja w AdminWydarzenie.tsx), żeby
// oba pisały ten sam format i linkify() (niżej) mógł go jednolicie
// odczytać przy wyświetlaniu. Zwraca nowy tekst + pozycję zaznaczenia do
// przywrócenia w textarea, żeby dało się kliknąć drugi raz i zdjąć
// pogrubienie z tego samego fragmentu bez ponownego zaznaczania.
export function toggleBoldSelection(text: string, start: number, end: number): { text: string; start: number; end: number } {
  if (start === end) return { text, start, end } // nic nie zaznaczono — nic nie rób

  const before = text.slice(0, start)
  const selected = text.slice(start, end)
  const after = text.slice(end)

  const alreadyWrapped = before.endsWith("**") && after.startsWith("**")
  if (alreadyWrapped) {
    const newText = before.slice(0, -2) + selected + after.slice(2)
    return { text: newText, start: start - 2, end: end - 2 }
  }

  const newText = before + "**" + selected + "**" + after
  return { text: newText, start: start + 2, end: end + 2 }
}

// Parametry śledzące, które platformy społecznościowe/reklamowe doklejają
// do linków (fbclid przy kopiowaniu z Facebooka, utm_* z kampanii, itd.).
// Nie mają znaczenia dla docelowej strony, tylko brudzą to, co widać.
const TRACKING_PARAMS = [
  "fbclid", "gclid", "gbraid", "wbraid", "msclkid",
  "igshid", "mc_cid", "mc_eid",
  "utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content", "utm_id",
]

// Czyści URL ze śledzenia i zwraca krótką, czytelną etykietę do
// wyświetlenia (domena + ścieżka, bez protokołu/www/query śledzącego) —
// href pod spodem prowadzi dalej do pełnego, poprawnego adresu.
// 2026-09-22: dodane po tym, jak wklejony link z Facebooka ("skopiuj link
// do posta") pokazywał całe zdanie surowego adresu z fbclid= na końcu —
// technicznie działał, ale wyglądał jak spam.
export function cleanUrlForDisplay(rawUrl: string): { href: string; label: string } {
  try {
    const url = new URL(rawUrl)
    TRACKING_PARAMS.forEach((p) => url.searchParams.delete(p))
    // url.pathname jest zawsze zakodowane (np. polskie znaki jako %C5%82) —
    // dekodujemy TYLKO do wyświetlenia, href pod spodem zostaje jak było
    // (poprawnie zakodowany, bo tego wymaga faktyczna nawigacja).
    let path = url.pathname === "/" ? "" : url.pathname
    try {
      path = decodeURIComponent(path)
    } catch {
      // ciąg z nieprawidłowym % — zostaw jak było, nie psuj wyświetlania
    }
    const query = url.search // to, co zostało po odsianiu śledzenia — zwykle nic
    let label = `${url.hostname.replace(/^www\./, "")}${path}${query}`
    // 2026-09-23: sama ścieżka (bez żadnego trackingu) bywa długa sama w
    // sobie — np. link do wydarzenia na Facebooku niesie w adresie cały
    // slug tytułu. Twardy limit, żeby karta organizatora nigdy nie
    // rozjeżdżała się na kilka linijek niezależnie od długości oryginału.
    const MAX_LABEL_LENGTH = 42
    if (label.length > MAX_LABEL_LENGTH) {
      label = label.slice(0, MAX_LABEL_LENGTH - 1) + "…"
    }
    return { href: url.toString(), label }
  } catch {
    // Coś nietypowego (np. URL bez protokołu, którego new URL() nie strawił)
    // — nie psuj linku, po prostu nie czyść go.
    return { href: rawUrl.startsWith("http") ? rawUrl : `https://${rawUrl}`, label: rawUrl }
  }
}

// Zamienia URL-e w tekście na klikalne linki i **tekst** na pogrubienie.
// Reszta tekstu (w tym akapity dzięki whitespace-pre-line w otaczającym
// <p>) zostaje bez zmian. Końcowa interpunkcja (., ,) nie wpada do linka.
// variant="light" -> inline style (EventPageClient/desktop, jasne tło),
// variant="dark" -> tailwind className (MobileEventDetail, ciemne tło).
export function linkify(text: string, variant: "light" | "dark" = "light") {
  const parts = text.split(/(\*\*[^*]+\*\*|https?:\/\/[^\s]+|www\.[^\s]+)/g)
  const linkStyle = variant === "light"
    ? { color: "#16a34a", textDecoration: "underline", wordBreak: "break-all" as const }
    : undefined
  const linkClassName = variant === "dark" ? "text-green-400 underline break-all" : undefined

  return parts.map((part, i) => {
    if (/^\*\*[^*]+\*\*$/.test(part)) {
      const boldStyle = variant === "light" ? { fontWeight: 800, color: "#0f172a" } : undefined
      const boldClassName = variant === "dark" ? "font-extrabold text-white" : undefined
      return <strong key={i} style={boldStyle} className={boldClassName}>{part.slice(2, -2)}</strong>
    }
    if (/^(https?:\/\/|www\.)/.test(part)) {
      const trailing = part.match(/[.,);]+$/)?.[0] ?? ""
      const cleanPart = trailing ? part.slice(0, part.length - trailing.length) : part
      const rawHref = cleanPart.startsWith("http") ? cleanPart : `https://${cleanPart}`
      const { href, label } = cleanUrlForDisplay(rawHref)
      return (
        <span key={i}>
          <a href={href} target="_blank" rel="noopener noreferrer" style={linkStyle} className={linkClassName}>
            {label}
          </a>
          {trailing}
        </span>
      )
    }
    return part ? <span key={i}>{part}</span> : null
  })
}

// Escapowanie tekstu do formatu .ics.
export function icsEscape(s: string) {
  return String(s || "")
    .replace(/\\/g, "\\\\")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,")
    .replace(/\r?\n/g, "\\n")
}

// ── Linki do dodania w kalendarzu (Google / Outlook / .ics) ──────────────
// Wszystkie trzy liczą termin przez nextOccurrence() — patrz komentarz przy
// tej funkcji dla wyjaśnienia dlaczego to jest ważne dla wydarzeń
// cyklicznych i dlaczego godzina NIE jest brana z event.start_time.

// Generuje i pobiera plik .ics. Na telefonie tapnięcie od razu otwiera
// Kalendarz (Google/Apple) z gotowym wpisem = darmowe przypomnienie bez push.
export function downloadIcs(event: any) {
  const occ = nextOccurrence(event)
  if (!occ.date) return
  const startDate = occ.date.replace(/-/g, "")
  const startT = occ.startTime.replace(":", "")

  const dtstamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "")

  let timeLines: string[]
  if (occ.startTime) {
    const end = resolveEnd(occ.date, occ.startTime, occ.endTime)
    const endDate = end.date.replace(/-/g, "")
    const endT = end.time.replace(":", "")
    timeLines = [`DTSTART:${startDate}T${startT}00`, `DTEND:${endDate}T${endT}00`]
  } else {
    const endDate = addDaysStr(occ.date, 1).replace(/-/g, "")
    timeLines = [`DTSTART;VALUE=DATE:${startDate}`, `DTEND;VALUE=DATE:${endDate}`]
  }

  const loc = [event.venue_name, event.address, event.city].filter(Boolean).join(", ")

  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Evently//PL//EN",
    "CALSCALE:GREGORIAN",
    "BEGIN:VEVENT",
    `UID:${event.id || event.slug || "evently"}@evently`,
    `DTSTAMP:${dtstamp}`,
    ...timeLines,
    `SUMMARY:${icsEscape(event.title)}`,
    loc ? `LOCATION:${icsEscape(loc)}` : "",
    event.description ? `DESCRIPTION:${icsEscape(event.description)}` : "",
    "END:VEVENT",
    "END:VCALENDAR",
  ].filter(Boolean)

  const ics = lines.join("\r\n")
  const blob = new Blob([ics], { type: "text/calendar;charset=utf-8" })
  const url = URL.createObjectURL(blob)
  const a = document.createElement("a")
  a.href = url
  a.download = `${event.slug || "wydarzenie"}.ics`
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

// Link do dodania wydarzenia w Google Calendar (otwiera stronę Google z
// gotowym formularzem w nowej karcie — bez OAuth, bez backendu).
export function googleCalendarUrl(event: any): string {
  const occ = nextOccurrence(event)
  if (!occ.date) return ""
  const loc = [event.venue_name, event.address, event.city].filter(Boolean).join(", ")
  const details = String(event.short_description || event.description || "").slice(0, 500)
  const d = occ.date.replace(/-/g, "")

  let datesParam: string
  if (occ.startTime) {
    const end = resolveEnd(occ.date, occ.startTime, occ.endTime)
    datesParam = `${d}T${occ.startTime.replace(":", "")}00/${end.date.replace(/-/g, "")}T${end.time.replace(":", "")}00`
  } else {
    // Cały dzień: Google traktuje datę końca jako WYŁĄCZNĄ, stąd +1 dzień.
    const endD = addDaysStr(occ.date, 1).replace(/-/g, "")
    datesParam = `${d}/${endD}`
  }

  const params = new URLSearchParams({
    action: "TEMPLATE",
    text: event.title || "",
    dates: datesParam,
    details,
    location: loc,
  })
  return `https://calendar.google.com/calendar/render?${params.toString()}`
}

// Link do dodania wydarzenia w Outlook (kalendarz webowy) — ten sam
// mechanizm co Google, prefilled URL bez backendu/OAuth.
export function outlookCalendarUrl(event: any): string {
  const occ = nextOccurrence(event)
  if (!occ.date) return ""
  const loc = [event.venue_name, event.address, event.city].filter(Boolean).join(", ")
  const details = String(event.short_description || event.description || "").slice(0, 500)

  const params = new URLSearchParams({
    path: "/calendar/action/compose",
    rru: "addevent",
    subject: event.title || "",
    location: loc,
    body: details,
  })

  if (occ.startTime) {
    const end = resolveEnd(occ.date, occ.startTime, occ.endTime)
    params.set("startdt", `${occ.date}T${occ.startTime}:00`)
    params.set("enddt", `${end.date}T${end.time}:00`)
  } else {
    params.set("allday", "true")
    params.set("startdt", occ.date)
    params.set("enddt", addDaysStr(occ.date, 1))
  }

  return `https://outlook.live.com/calendar/0/deeplink/compose?${params.toString()}`
}
// 1 wydarzenie; 2–4 (oprócz 12–14) wydarzenia; reszta i 0 wydarzeń
export function pluralWydarzenia(n: number): string {
  const m10 = n % 10
  const m100 = n % 100
  if (n === 1) return 'wydarzenie'
  if (m10 >= 2 && m10 <= 4 && !(m100 >= 12 && m100 <= 14)) return 'wydarzenia'
  return 'wydarzeń'
}