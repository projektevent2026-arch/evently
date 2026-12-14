import type { Metadata } from "next"

// 2026-12-15 (B4): tytuł dla strony klienckiej (patrz mapa/layout.tsx).
export const metadata: Metadata = {
  title: "Dodaj wydarzenie | Evently",
  description: "Dodaj darmowe wydarzenie z regionu Suwałk: wgraj plakat albo wpisz dane ręcznie.",
}

export default function DodajWydarzenieLayout({ children }: { children: React.ReactNode }) {
  return children
}