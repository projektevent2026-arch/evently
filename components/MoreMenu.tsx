"use client"

import Link from "next/link"
import type { LucideIcon } from "lucide-react"
import {
  Building2, CalendarDays, ChevronRight, CircleHelp, FileText, Flag,
  LayoutDashboard, LogIn, LogOut, Mail, ShieldCheck, User,
} from "lucide-react"
import { supabase } from "@/lib/supabase"
import { useAuth } from "@/hooks/useAuth"

// 2026-10-07: ekran "Więcej" (piąta zakładka dolnego menu na telefonie i w PWA). Dwie sekcje:
//  - "Konto": logowanie organizatora i skróty do jego paneli (wcześniej logowanie na telefonie było
//    ukryte w małej ikonie obok logo),
//  - "Informacje": kontakt, FAQ, zgłaszanie treści, regulamin, polityka prywatności (wymóg łatwego dostępu).
// Gdy pojawią się konta dla wszystkich użytkowników, zakładkę można przemianować na "Profil", a sekcję "Konto"
// rozbudować; sekcja "Informacje" zostaje bez zmian.
type Item = { href: string; icon: LucideIcon; label: string; hint?: string }

const INFO: Item[] = [
  { href: "/kontakt", icon: Mail, label: "Kontakt" },
  { href: "/faq", icon: CircleHelp, label: "Pytania i odpowiedzi" },
  { href: "/kontakt#zglos-tresc", icon: Flag, label: "Zgłoś treść" },
  { href: "/regulamin", icon: FileText, label: "Regulamin" },
  { href: "/polityka-prywatnosci", icon: ShieldCheck, label: "Polityka prywatności" },
  { href: "/kontakt#organizator", icon: Building2, label: "Dla organizatorów" },
]

const rowClass =
  "flex min-h-14 w-full items-center gap-3 px-4 py-3 text-left text-[15px] text-white transition-colors active:bg-zinc-800"

function LinkRow({ href, icon: Icon, label, hint }: Item) {
  return (
    <li>
      <Link href={href} className={rowClass}>
        <Icon size={20} className="shrink-0 text-green-500" aria-hidden="true" />
        <span className="min-w-0 flex-1">
          {label}
          {hint && <span className="block text-xs text-zinc-400">{hint}</span>}
        </span>
        <ChevronRight size={18} className="shrink-0 text-zinc-500" aria-hidden="true" />
      </Link>
    </li>
  )
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="mt-6">
      <h2 className="mb-2 px-1 text-xs font-bold uppercase tracking-wide text-zinc-400">{title}</h2>
      <ul className="divide-y divide-zinc-800 overflow-hidden rounded-2xl border border-zinc-800 bg-zinc-900">
        {children}
      </ul>
    </section>
  )
}

// Ile wierszy ma sekcja "Konto" dla danego stanu konta (musi się zgadzać z renderowaniem niżej):
// organizator = Mój profil + Moje wydarzenia + Wyloguj (3), admin/moderator = Panel admina + Wyloguj (2),
// pozostali zalogowani = Wyloguj (1), niezalogowany = Zaloguj się (1).
function expectedAccountRows(hint: string | null | undefined): number {
  if (hint === "organizer") return 3
  if (hint === "admin" || hint === "moderator") return 2
  return 1
}

export default function MoreMenu() {
  const { user, role, loading, hint } = useAuth()

  // 2026-12-16 (C12): scope "local" = wylogowanie tylko na tym urządzeniu.
  async function logout() {
    await supabase.auth.signOut({ scope: "local" })
    window.location.href = "/"
  }

  // 2026-12-13: zanim Supabase potwierdzi sesję, rysujemy sekcję "Konto" z ostatnio znanego stanu
  // konta (hint z localStorage) zamiast zaślepek, więc "Więcej" od pierwszej klatki pokazuje
  // prawdziwe wiersze (Mój profil itd.) i nic nie przeskakuje. Hint służy TYLKO do wyglądu menu,
  // nigdy do uprawnień: dostępu do /admin i /moje-wydarzenia pilnuje proxy.ts po stronie serwera,
  // a po załadowaniu sesji wiersze są i tak przeliczone z prawdziwych danych (user, role).
  // Zaślepki zostają tylko, gdy hintu jeszcze nie ma: przed jego odczytem (undefined, m.in. HTML
  // z serwera) i przy pierwszej wizycie na tym urządzeniu (null). 2026-12-16: wcześniej przy
  // undefined/null nie było zaślepek i sekcja "Konto" przez chwilę była pusta.
  const showSkeleton = loading && (hint === undefined || hint === null)
  const shownUser = loading ? hint !== "none" : !!user
  const shownRole = loading ? hint : role
  const isStaff = shownRole === "admin" || shownRole === "moderator"

  return (
    <main className="min-h-screen bg-[#0a0a0a] pb-28 text-white">
      <div className="mx-auto max-w-xl px-4 pt-6">
        <h1 className="text-2xl font-black tracking-tight">Więcej</h1>

        {/* 2026-10-28: sekcja "Konto" jest od razu na miejscu. Na czas sprawdzania logowania ma
            zaślepki. 2026-10-29: liczba zaślepek = liczba wierszy, które sekcja będzie miała
            (z ostatnio znanego stanu konta), więc "Informacje" nie przeskakują po załadowaniu. */}
        {showSkeleton ? (
          <Section title="Konto">
            {Array.from({ length: expectedAccountRows(hint) }).map((_, i) => (
              <li key={i} aria-hidden="true" className="flex min-h-14 items-center gap-3 px-4 py-3">
                <span className="h-5 w-5 shrink-0 animate-pulse rounded bg-zinc-800" />
                <span className="h-4 w-32 animate-pulse rounded bg-zinc-800" />
              </li>
            ))}
          </Section>
        ) : (
          <Section title="Konto">
            {!shownUser && <LinkRow href="/login" icon={LogIn} label="Zaloguj się" hint="Konto organizatora" />}
            {shownUser && shownRole === "organizer" && (
              <>
                <LinkRow href="/moje-wydarzenia/profil" icon={User} label="Mój profil" />
                <LinkRow href="/moje-wydarzenia" icon={CalendarDays} label="Moje wydarzenia" />
              </>
            )}
            {shownUser && isStaff && <LinkRow href="/admin" icon={LayoutDashboard} label="Panel admina" />}
            {shownUser && (
              <li>
                <button type="button" onClick={logout} className={rowClass}>
                  <LogOut size={20} className="shrink-0 text-green-500" aria-hidden="true" />
                  <span className="flex-1">Wyloguj się</span>
                </button>
              </li>
            )}
          </Section>
        )}

        <Section title="Informacje">
          {INFO.map((item) => (
            <LinkRow key={item.href} {...item} />
          ))}
        </Section>

        <p className="mt-6 text-center text-xs text-zinc-500">© 2026 Evently</p>
      </div>
    </main>
  )
}