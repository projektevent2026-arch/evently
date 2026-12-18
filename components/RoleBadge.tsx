"use client"

import Link from "next/link"
import { useEffect, useState } from "react"
import { supabase } from "@/lib/supabase"

// 2026-10-06: mały znacznik "Administrator" / "Moderator" przy zalogowanym
// koncie personelu, żeby przy testowaniu różnych ról od razu było widać,
// na którym koncie jesteś. Dla organizatora, zwykłego użytkownika i
// niezalogowanych nie pokazuje nic. Rola pochodzi z tabeli profiles (ta sama
// kolumna, z której korzysta reszta aplikacji), a to tylko etykieta: samo
// uprawnienia nadaje RLS w bazie i kontrola w API, nie ten komponent.
const LABELS: Record<string, string> = {
  admin: "Administrator",
  moderator: "Moderator",
}

// Bez `href` odznaka jest zwykłą etykietą (strony admina). Z `href` staje się
// linkiem, np. w górnym pasku: kliknięcie "Administrator" prowadzi do panelu,
// więc osobny napis "Panel" nie jest potrzebny.
//
// 2026-12-18 (B12): opcjonalny `role` (z useAuth w górnym pasku). Gdy jest podany (nawet jako null),
// odznaka niczego sama nie pobiera i rysuje się od razu z podanej roli, więc nie wskakuje do nagłówka
// dopiero po własnych zapytaniach. Bez `role` (strony admina) działa jak dotąd.
export function RoleBadge({ className = "", href, role }: { className?: string; href?: string; role?: string | null }) {
  const controlled = role !== undefined
  const [fetched, setFetched] = useState<string | null>(null)

  useEffect(() => {
    if (controlled) return
    let cancelled = false

    async function load() {
      const { data: { user } } = await supabase.auth.getUser()
      if (!user) {
        if (!cancelled) setFetched(null)
        return
      }
      const { data } = await supabase.from("profiles").select("role").eq("id", user.id).single()
      if (!cancelled) setFetched(LABELS[data?.role ?? ""] ?? null)
    }

    load()
    const { data: listener } = supabase.auth.onAuthStateChange(() => { load() })
    return () => {
      cancelled = true
      listener.subscription.unsubscribe()
    }
  }, [controlled])

  const label = controlled ? (LABELS[role ?? ""] ?? null) : fetched
  if (!label) return null

  const base =
    "whitespace-nowrap rounded-full border border-primary/30 bg-primary/10 px-2 py-1 text-[11px] font-semibold leading-none text-primary"

  if (href) {
    return (
      <Link
        href={href}
        title="Przejdź do panelu"
        aria-label={`${label}: przejdź do panelu`}
        className={`${base} transition-colors hover:bg-primary/20 ${className}`}
      >
        {label}
      </Link>
    )
  }

  return <span className={`${base} ${className}`}>{label}</span>
}