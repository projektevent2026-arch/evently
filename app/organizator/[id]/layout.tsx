import type { Metadata } from "next"
import { createClient } from "@supabase/supabase-js"
import { SITE_URL } from "@/lib/siteConfig"

// 2026-12-15 (B4): strona organizatora (page.tsx) ładuje dane w przeglądarce, więc wyszukiwarka,
// Facebook i Messenger widziały pusty, ogólny tytuł. Ten layout pobiera na serwerze tylko to, co
// potrzebne do tytułu i podglądu linku, z tego samego wąskiego widoku co strona
// (public_organizer_profiles: bez telefonu i roli). Treść strony zostaje po stronie przeglądarki.
const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
)

const UUID = /^[0-9a-f-]{36}$/i

export async function generateMetadata(
  { params }: { params: Promise<{ id: string }> }
): Promise<Metadata> {
  const { id } = await params
  // Nieznany organizator albo profil bez nazwy: ogólny tytuł i bez indeksowania.
  const fallback: Metadata = { title: "Organizator | Evently", robots: { index: false, follow: true } }
  if (!UUID.test(id)) return fallback

  const { data } = await supabase
    .from("public_organizer_profiles")
    .select("organization_name, avatar_url, bio, city")
    .eq("id", id)
    .maybeSingle()

  const name = data?.organization_name?.trim()
  if (!data || !name) return fallback

  const bio = data.bio?.trim()
  const description = bio
    ? (bio.length > 160 ? `${bio.slice(0, 157).trimEnd()}...` : bio)
    : `Wydarzenia organizatora ${name}${data.city ? ` (${data.city})` : ""} na Evently.`
  const title = `${name} | Evently`

  return {
    title,
    description,
    alternates: { canonical: `${SITE_URL}/organizator/${id}` },
    openGraph: {
      title: name,
      description,
      images: data.avatar_url ? [{ url: data.avatar_url, alt: name }] : [{ url: `${SITE_URL}/og-default.jpg`, width: 1200, height: 630, alt: "Evently" }],
      type: "website",
      locale: "pl_PL",
      siteName: "Evently",
    },
    twitter: {
      card: data.avatar_url ? "summary" : "summary_large_image",
      title: name,
      description,
      images: [data.avatar_url || `${SITE_URL}/og-default.jpg`],
    },
  }
}

export default function OrganizatorLayout({ children }: { children: React.ReactNode }) {
  return children
}