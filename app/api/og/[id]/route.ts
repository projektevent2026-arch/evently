import sharp from "sharp"
import { createClient } from "@supabase/supabase-js"
import { SITE_URL } from "@/lib/siteConfig"

// 2026-12-15: obrazek do podglądu linku (Facebook, Messenger, WhatsApp) w formacie 1200×630 JPG.
// Pionowy plakat jest wpisany w poziomy kadr w całości (nic nie jest ucięte), a tło to ten sam
// plakat rozmyty i przyciemniony. Dzięki temu każde wydarzenie ma duży podgląd na tablicy Facebooka.
// Czytamy tylko z widoku public_events (opublikowane i archiwalne), więc szkic, wydarzenie
// oczekujące ani usunięte nie zostanie ujawnione. Przy jakimkolwiek błędzie: grafika domyślna.

export const runtime = "nodejs"

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
)

const W = 1200
const H = 630

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const fallback = () => Response.redirect(`${SITE_URL}/og-default.jpg`, 302)

  try {
    const { id } = await params
    if (!/^[0-9a-f-]{36}$/i.test(id)) return fallback()

    const { data, error } = await supabase
      .from("public_events")
      .select("cover_image_url, image_url")
      .eq("id", id)
      .maybeSingle()

    const src = data?.cover_image_url || data?.image_url
    if (error || !src) return fallback()

    const res = await fetch(src, { signal: AbortSignal.timeout(8000) })
    if (!res.ok) return fallback()
    const input = Buffer.from(await res.arrayBuffer())

    // Tło: plakat rozciągnięty na cały kadr, mocno rozmyty i przyciemniony.
    const background = await sharp(input)
      .resize(W, H, { fit: "cover" })
      .blur(40)
      .modulate({ brightness: 0.55 })
      .toBuffer()

    // Plakat w całości, wpisany w kadr (nie większy niż 1200×630).
    const poster = await sharp(input)
      .resize(W, H, { fit: "inside" })
      .toBuffer()

    const jpg = await sharp(background)
      .composite([{ input: poster, gravity: "centre" }])
      .jpeg({ quality: 82 })
      .toBuffer()

    return new Response(new Uint8Array(jpg), {
      headers: {
        "Content-Type": "image/jpeg",
        "Cache-Control": "public, max-age=86400, s-maxage=604800",
      },
    })
  } catch {
    return fallback()
  }
}