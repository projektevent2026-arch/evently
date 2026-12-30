import "server-only"

// ============================================================
// lib/turnstile.ts
//
// 2026-12-30 (B6): sprawdzanie tokenu Cloudflare Turnstile po stronie serwera.
// Widget w przeglądarce (components/TurnstileWidget.tsx) daje jednorazowy token; to, czy jest prawdziwy,
// rozstrzyga dopiero zapytanie do Cloudflare z tajnym kluczem. Samo wyświetlenie widgetu nic nie chroni.
//
// Zmienne środowiskowe (Vercel: Production i Preview, lokalnie .env.local):
//   NEXT_PUBLIC_TURNSTILE_SITE_KEY  — klucz publiczny widgetu
//   TURNSTILE_SECRET_KEY            — klucz tajny (nigdy z prefiksem NEXT_PUBLIC_)
// Lokalnie można użyć kluczy testowych Cloudflare:
//   site 1x00000000000000000000AA  secret 1x0000000000000000000000000000000AA  (zawsze przechodzi)
//   site 2x00000000000000000000AB  secret 2x0000000000000000000000000000000AA  (zawsze odrzuca)
//
// Brak klucza tajnego = zgłoszenia są ODRZUCANE (503), nie przepuszczane. To celowe: bez tego brak zmiennej
// na Vercelu po cichu wyłączałby całą ochronę.
// Hostname i akcję widgetu pilnuje panel Cloudflare (lista dozwolonych domen widgetu), tu ich nie powtarzamy.
// ============================================================

const SITEVERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify"

export type TurnstileResult =
  | { ok: true }
  | { ok: false; reason: "missing_secret" | "missing_token" | "rejected" | "unreachable" }

export async function verifyTurnstile(token: unknown, ip: string | null): Promise<TurnstileResult> {
  const secret = process.env.TURNSTILE_SECRET_KEY
  if (!secret) {
    console.error("[turnstile] brak TURNSTILE_SECRET_KEY, zgłoszenia są odrzucane")
    return { ok: false, reason: "missing_secret" }
  }

  // Cloudflare podaje maks. 2048 znaków tokenu; dłuższy to na pewno nie token.
  if (typeof token !== "string" || token.length === 0 || token.length > 2048) {
    return { ok: false, reason: "missing_token" }
  }

  const form = new URLSearchParams()
  form.set("secret", secret)
  form.set("response", token)
  if (ip && ip !== "unknown") form.set("remoteip", ip)

  try {
    const res = await fetch(SITEVERIFY_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: form,
      signal: AbortSignal.timeout(5000),
    })
    if (!res.ok) {
      console.error("[turnstile] siteverify HTTP", res.status)
      return { ok: false, reason: "unreachable" }
    }
    const data = (await res.json()) as { success?: boolean; "error-codes"?: string[] }
    if (data.success === true) return { ok: true }
    console.warn("[turnstile] token odrzucony:", (data["error-codes"] || []).join(","))
    return { ok: false, reason: "rejected" }
  } catch (err) {
    console.error("[turnstile] siteverify niedostępny:", err)
    return { ok: false, reason: "unreachable" }
  }
}
