import { createClient } from '@supabase/supabase-js'

// Współdzielona funkcja pobierania opublikowanych wydarzeń.
// Wydzielona 2026-09-22 przy naprawie LCP na mobile (PageSpeed: 5,1s) —
// wcześniej ta sama query siedziała tylko w app/api/events/route.ts,
// więc SSR na app/page.tsx musiałby ją duplikować (dokładnie ten wzorzec,
// który już raz narobił bugów przy promieniu wyszukiwania — trzy kopie tej
// samej logiki w trzech plikach). Jedno miejsce, dwóch konsumentów:
// - app/api/events/route.ts — klient (refetch przy zmianie filtra/lokalizacji)
// - app/page.tsx — pierwsze wczytanie po stronie serwera (SSR)
//
// 2026-11-29 (B57): widok published_events_with_next_date zwraca JEDEN termin
// na wydarzenie (najbliższy, next_date). Filtry dnia na liście (dziś / jutro /
// weekend / kalendarz) patrzyły tylko na ten jeden termin, więc wydarzenie
// z kilkoma terminami (np. Arkadia 10, 14, 16, 20 grudnia) znikało przy
// wyborze dnia, który nie był jego najbliższym terminem. Dlatego każde
// wydarzenie dostaje tu też `dates` — listę WSZYSTKICH jego nadchodzących
// terminów. Widok i baza bez zmian (bez migracji).

export interface EventTerm {
  date: string // YYYY-MM-DD
  start_time: string | null // HH:MM:SS
}

interface EventDateRow {
  event_id: string
  date: string
  start_time: string | null
  end_time: string | null
}

// Aktualna data i godzina w Polsce. Widok liczy "czy termin już minął" w
// Europe/Warsaw, więc tu robimy dokładnie tak samo — inaczej wydarzenie
// z dzisiejszym, zakończonym już terminem wpadałoby do filtra "Dziś".
export function warsawNow(now: Date = new Date()): { date: string; time: string } {
  // locale 'sv-SE' daje format "2026-11-29 18:31:00"
  const s = now.toLocaleString('sv-SE', { timeZone: 'Europe/Warsaw' })
  return { date: s.slice(0, 10), time: s.slice(11, 19) }
}

// Czysta funkcja (bez bazy), żeby dało się ją przetestować osobno.
// Termin jest "żywy", gdy jest po dzisiejszym dniu albo dziś, a jego koniec
// (a bez godziny końca: 23:59:59) jeszcze nie minął — ta sama reguła co w widoku.
export function attachFutureDates<T extends { id: string }>(
  events: T[],
  rows: EventDateRow[],
  now: { date: string; time: string } = warsawNow()
): (T & { dates: EventTerm[] })[] {
  const byEvent = new Map<string, EventTerm[]>()

  for (const r of rows) {
    const date = String(r.date).slice(0, 10)
    const endsAt = r.end_time ?? '23:59:59'
    const live = date > now.date || (date === now.date && endsAt >= now.time)
    if (!live) continue

    const list = byEvent.get(r.event_id) ?? []
    list.push({ date, start_time: r.start_time })
    byEvent.set(r.event_id, list)
  }

  for (const list of byEvent.values()) {
    list.sort((a, b) =>
      a.date === b.date
        ? (a.start_time ?? '').localeCompare(b.start_time ?? '')
        : a.date.localeCompare(b.date)
    )
  }

  return events.map(e => ({ ...e, dates: byEvent.get(e.id) ?? [] }))
}

export async function getPublishedEvents(): Promise<any[]> {
  const supabase = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
  )

  const { data, error } = await supabase
    .from('published_events_with_next_date')
    .select('*')
    .order('next_date', { ascending: true })

  if (error) {
    throw new Error(error.message)
  }

  const events = data ?? []
  if (events.length === 0) return events

  // Wszystkie nadchodzące terminy. Pobieramy stronami po 1000, bo Supabase
  // domyślnie obcina odpowiedź do 1000 wierszy — bez tego po przekroczeniu
  // limitu terminy znikałyby po cichu (dokładnie ten typ błędu, który tu naprawiamy).
  const now = warsawNow()
  const rows: EventDateRow[] = []
  const PAGE = 1000
  for (let page = 0; page < 20; page++) {
    const { data: chunk, error: datesError } = await supabase
      .from('event_dates')
      .select('event_id, date, start_time, end_time')
      .gte('date', now.date)
      .order('date', { ascending: true })
      .order('id', { ascending: true })
      .range(page * PAGE, page * PAGE + PAGE - 1)

    if (datesError) {
      // Lista nie może paść przez brak terminów dodatkowych — wtedy filtr dnia
      // zadziała jak dotąd (po next_date), a błąd zostaje w logach Vercel.
      console.error('getPublishedEvents: event_dates', datesError.message)
      return events.map(e => ({ ...e, dates: [] }))
    }

    rows.push(...((chunk ?? []) as EventDateRow[]))
    if (!chunk || chunk.length < PAGE) break
  }

  return attachFutureDates(events, rows, now)
}