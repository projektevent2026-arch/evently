import sharp from "sharp"
import { createClient } from "@supabase/supabase-js"
import { SITE_URL } from "@/lib/siteConfig"

// 2026-12-15: obrazek do podglądu linku (Facebook, Messenger, WhatsApp) w formacie 1200×630 JPG.
// Pionowy plakat jest wpisany w poziomy kadr w całości (nic nie jest ucięte), a tło to ten sam
// plakat rozmyty i przyciemniony. Dzięki temu każde wydarzenie ma duży podgląd na tablicy Facebooka.
// Czytamy tylko z widoku public_events (opublikowane i archiwalne), więc szkic, wydarzenie
// oczekujące ani usunięte nie zostanie ujawnione. Przy jakimkolwiek błędzie: grafika domyślna.
//
// 2026-12-19 (B1): serwer pobiera obraz tylko z publicznego bucketu event-images NASZEGO Supabase
// (host z NEXT_PUBLIC_SUPABASE_URL i ścieżka /storage/v1/object/public/event-images/). Wcześniej
// fetch szedł pod dowolny adres zapisany w wydarzeniu, więc link do cudzego serwera (panel admina
// nadal pozwala wkleić adres) zmuszał nasz serwer do pobrania go (SSRF, ruch na cudzy koszt).
// Dodatkowo: limit 10 MB (nagłówek i faktycznie odczytane bajty), brak przekierowań i limit pikseli
// dla sharp (ochrona przed obrazem-bombą). Wydarzenie z obrazem spoza Storage dostaje grafikę domyślną.

export const runtime = "nodejs"

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
)

const W = 1200
const H = 630

const MAX_BYTES = 10 * 1024 * 1024
const MAX_PIXELS = 50_000_000
const STORAGE_PATH_PREFIX = "/storage/v1/object/public/event-images/"
const SUPABASE_HOST = (() => {
  try {
    return new URL(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "").hostname
  } catch {
    return ""
  }
})()

// Czy ten adres wskazuje plik w naszym bucketcie event-images.
function isOwnStorageImage(src: string): boolean {
  try {
    const u = new URL(src)
    return (
      u.protocol === "https:" &&
      !!SUPABASE_HOST &&
      u.hostname === SUPABASE_HOST &&
      u.pathname.startsWith(STORAGE_PATH_PREFIX)
    )
  } catch {
    return false
  }
}

// Czyta odpowiedź do limitu bajtów. Zwraca null, gdy plik jest większy (nie wczytujemy go do końca).
async function readLimited(res: Response, maxBytes: number): Promise<Buffer | null> {
  const declared = Number(res.headers.get("content-length") ?? 0)
  if (declared > maxBytes) return null
  if (!res.body) return null
  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > maxBytes) {
      await reader.cancel()
      return null
    }
    chunks.push(value)
  }
  return Buffer.concat(chunks)
}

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

    if (!isOwnStorageImage(src)) return fallback()

    const res = await fetch(src, { signal: AbortSignal.timeout(8000), redirect: "error" })
    if (!res.ok) return fallback()
    const input = await readLimited(res, MAX_BYTES)
    if (!input) return fallback()

    // Tło: plakat rozciągnięty na cały kadr, mocno rozmyty i przyciemniony.
    const background = await sharp(input, { limitInputPixels: MAX_PIXELS })
      .resize(W, H, { fit: "cover" })
      .blur(40)
      .modulate({ brightness: 0.55 })
      .toBuffer()

    // Plakat w całości, wpisany w kadr (nie większy niż 1200×630).
    const poster = await sharp(input, { limitInputPixels: MAX_PIXELS })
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