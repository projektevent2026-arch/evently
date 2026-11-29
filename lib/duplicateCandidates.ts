import { supabase } from "@/lib/supabase"
import { publishedFilter } from "@/lib/publishedFilter"

// Wspólne wyszukiwanie możliwych duplikatów przy DODAWANIU nowego wydarzenia (B58).
// Logika porównywania jest wzięta 1:1 z formularza organizatora (app/dodaj-wydarzenie/page.tsx,
// 2026-10-08 i B33 z 2026-11-02): ten sam termin (którykolwiek z dni) + podobny tytuł + to samo miejsce.
//
// To tylko OSTRZEŻENIE, nigdy blokada: cykliczne imprezy (ten sam tytuł, to samo miejsce, co tydzień)
// są legalne, więc decyzja zawsze zostaje po stronie osoby dodającej. Błąd zapytania NIE blokuje zapisu.
//
// scope:
//  - "public" (formularz organizatora): tylko wydarzenia opublikowane, przez widok public_events.
//    Dwa zgłoszenia oczekujące na moderację nie widzą się nawzajem.
//  - "staff" (formularz admina i moderatora): tabela events, wszystkie żywe statusy
//    (opublikowane, oczekujące, szkice), bez kosza i archiwum. Admin ma pełny SELECT przez RLS.

export type DuplicateCandidate = {
  id: string
  title: string
  slug: string
  city: string | null
  venue_name: string | null
  image_url: string | null
  cover_image_url: string | null
  status: string | null
}

export type DupPlace = { lat: number | null; lon: number | null; city: string }

export type DupScope = "public" | "staff"

function normalizeTitle(s: string): string {
  return s
    .toLowerCase()
    .replace(/ł/g, "l")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
}

export function titlesLookSimilar(a: string, b: string): boolean {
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

// Duplikat tylko, gdy to samo miejsce. Dwie pinezki: odległość < 2 km.
// Brak pinezki po którejś stronie: porównujemy miasto. Brak i miasta: zostaje ostrzeżenie jak dotąd.
const DUP_RADIUS_KM = 2

function distanceKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371
  const toRad = (d: number) => (d * Math.PI) / 180
  const dLat = toRad(lat2 - lat1)
  const dLon = toRad(lon2 - lon1)
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2
  return 2 * R * Math.asin(Math.sqrt(a))
}

export function samePlace(mine: DupPlace, row: { latitude: unknown; longitude: unknown; city: string | null }): boolean {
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

export async function findDuplicateCandidates(
  title: string,
  dateList: string[],
  place: DupPlace,
  scope: DupScope = "public"
): Promise<DuplicateCandidate[]> {
  try {
    const uniqueDates = Array.from(new Set(dateList.filter(Boolean)))
    if (!title.trim() || uniqueDates.length === 0) return []

    const columns = "id, title, slug, city, venue_name, image_url, cover_image_url, latitude, longitude, status, event_dates!inner(date)"

    const { data, error } = scope === "staff"
      ? await supabase
          .from("events")
          .select(columns)
          .in("event_dates.date", uniqueDates)
          .is("deleted_at", null)
          .in("status", ["published", "pending", "draft"])
          .limit(50)
      : await publishedFilter(
          supabase
            .from("public_events")
            .select(columns.replace(", status", ""))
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
        id: row.id,
        title: row.title,
        slug: row.slug,
        city: row.city ?? null,
        venue_name: row.venue_name ?? null,
        image_url: row.image_url ?? null,
        cover_image_url: row.cover_image_url ?? null,
        status: row.status ?? null,
      })
      if (out.length >= 3) break
    }
    return out
  } catch (err) {
    console.error("[Evently] Sprawdzanie duplikatów nie powiodło się:", err)
    return []
  }
}