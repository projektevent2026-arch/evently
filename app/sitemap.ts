import type { MetadataRoute } from "next"
import { createClient } from "@supabase/supabase-js"
import { SITE_URL } from "@/lib/siteConfig"

// 2026-12-15 (B5): robots.txt wskazywał /sitemap.xml, którego nie było (404).
// Next sam serwuje ten plik pod /sitemap.xml. Odświeżany co godzinę, żeby nowe wydarzenia
// trafiały do mapy bez ręcznego wdrożenia.
// Lista wydarzeń pochodzi z tego samego widoku co strona główna (published_events_with_next_date:
// tylko opublikowane, nieusunięte, z przyszłym terminem), więc zakończone i ukryte się nie pojawią.
export const revalidate = 3600

const STATIC_PAGES: { path: string; priority: number }[] = [
  { path: "", priority: 1 },
  { path: "/mapa", priority: 0.7 },
  { path: "/faq", priority: 0.4 },
  { path: "/kontakt", priority: 0.3 },
  { path: "/regulamin", priority: 0.2 },
  { path: "/polityka-prywatnosci", priority: 0.2 },
]

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const entries: MetadataRoute.Sitemap = STATIC_PAGES.map(({ path, priority }) => ({
    url: `${SITE_URL}${path}`,
    priority,
  }))

  try {
    const supabase = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
    )
    const { data } = await supabase
      .from("published_events_with_next_date")
      .select("id, slug, updated_at, created_by")
      .limit(1000)

    const seenEvents = new Set<string>()
    const seenOrganizers = new Set<string>()
    for (const e of data ?? []) {
      if (seenEvents.has(e.id)) continue
      seenEvents.add(e.id)
      entries.push({
        url: `${SITE_URL}/events/${e.slug || e.id}`,
        lastModified: e.updated_at ? new Date(e.updated_at) : undefined,
        priority: 0.8,
      })
      if (e.created_by) seenOrganizers.add(e.created_by)
    }
    for (const id of seenOrganizers) {
      entries.push({ url: `${SITE_URL}/organizator/${id}`, priority: 0.5 })
    }
  } catch {
    // Awaria bazy nie może wywrócić mapy strony: zostają strony stałe.
  }

  return entries
}