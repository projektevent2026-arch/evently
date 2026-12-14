import type { Metadata } from "next"

// 2026-12-15 (B4): app/mapa/page.tsx jest komponentem klienckim ("use client"), który nie może
// eksportować metadanych, więc tytuł ustawia ten layout. Bez niego karta w przeglądarce, wyniki
// Google i podgląd linku miały ogólny tytuł strony głównej.
export const metadata: Metadata = {
  title: "Mapa wydarzeń | Evently",
  description: "Mapa darmowych wydarzeń w Suwałkach i okolicy: koncerty, festyny, sport, kultura.",
}

export default function MapaLayout({ children }: { children: React.ReactNode }) {
  return children
}