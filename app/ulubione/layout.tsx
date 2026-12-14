import type { Metadata } from "next"

// 2026-12-15 (B4): tytuł dla strony klienckiej (patrz mapa/layout.tsx). Ulubione są zapisane
// w przeglądarce użytkownika, więc dla wyszukiwarki to pusta strona: noindex.
export const metadata: Metadata = {
  title: "Ulubione | Evently",
  robots: { index: false, follow: true },
}

export default function UlubioneLayout({ children }: { children: React.ReactNode }) {
  return children
}