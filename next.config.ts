import type { NextConfig } from "next";

// 2026-12-06 (audyt, clickjacking): bez tych nagłówków dowolna obca strona mogła osadzić
// /admin w ramce i nakłonić zalogowanego admina do kliknięcia "Zatwierdź" pod niewidoczną
// warstwą. SAMEORIGIN zamiast DENY, bo /dodaj-wydarzenie osadza własny podgląd
// (/events/<slug>) w <iframe>: DENY by go zepsuł. Dyrektywa frame-ancestors w CSP to
// nowoczesny odpowiednik X-Frame-Options (starsze przeglądarki czytają ten drugi).
// Celowo NIE ma tu pełnego CSP (script-src itd.): ten wymaga osobnej, ostrożnej pracy
// z inline skryptami Next.js i Leaflet i łatwo nim zepsuć stronę.
const securityHeaders = [
  { key: "X-Frame-Options", value: "SAMEORIGIN" },
  { key: "Content-Security-Policy", value: "frame-ancestors 'self'" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
]

const nextConfig: NextConfig = {
  async headers() {
    return [{ source: "/(.*)", headers: securityHeaders }]
  },
  images: {
    // 2026-09-20: hostname:"**" pozwalał next/image pobierać i przetwarzać
    // obrazek Z DOWOLNEJ strony internetu na żądanie kogokolwiek (nie tylko
    // z Twojego formularza) — otwarte proxy do cudzych obrazków, cudzym
    // kosztem transferu, Twoim kosztem limitu na Vercelu. Pole "Wklej link"
    // w publicznym formularzu jest już ukryte dla niezalogowanych (patrz
    // dodaj-wydarzenie/page.tsx) — ta lista to druga warstwa, dla
    // organizatora, który świadomie z tego korzysta. Dopisz kolejną domenę
    // tu, kiedy zaczniesz brać plakaty z nowego źródła.
    remotePatterns: [
      { protocol: "https", hostname: "nurenprqpecusrvmciit.supabase.co" },
      { protocol: "https", hostname: "soksuwalki.eu" },
      { protocol: "https", hostname: "*.soksuwalki.eu" },
      { protocol: "https", hostname: "kupbilecik.pl" },
      { protocol: "https", hostname: "*.kupbilecik.pl" },
      // 2026-12-15: zdjęcie zastępcze (FALLBACK_IMAGE w hero-section.tsx) jest na
      // Unsplash; bez tego wpisu /_next/image zwracał 400. pathname zawężony do
      // tego jednego zdjęcia, żeby nie otwierać proxy na cały Unsplash.
      { protocol: "https", hostname: "images.unsplash.com", pathname: "/photo-1459749411175-04bf5292ceea" },
    ],
  },
};

export default nextConfig;