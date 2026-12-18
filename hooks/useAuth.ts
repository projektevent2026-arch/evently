import { useEffect, useLayoutEffect, useState } from "react"
import { supabase } from "@/lib/supabase"
import type { User } from "@supabase/supabase-js"

// 2026-10-28: `loading` zostaje true, dopóki nie znamy też roli. Wcześniej loading kończył się po
// getSession(), a rola dochodziła osobnym zapytaniem chwilę później. Ekran "Więcej" pokazywał wtedy
// najpierw samo "Wyloguj się", a "Mój profil" i "Moje wydarzenia" dopiero po chwili (przeskok układu).
//
// 2026-10-29: `hint` = ostatnio znany stan konta zapamiętany w przeglądarce ("none" albo rola).
// Służy WYŁĄCZNIE do wyglądu (co narysować, zanim Supabase potwierdzi sesję), nigdy do uprawnień:
// prawdziwe dane (user, role) i tak przychodzą z Supabase, a dostępu pilnuje proxy.ts na serwerze.
//
// 2026-12-16: hint ma trzy stany:
//   undefined = jeszcze nieodczytany (serwer i pierwsza klatka przed odczytem localStorage),
//   null      = odczytany, ale go nie ma (pierwsza wizyta na tym urządzeniu),
//   string    = ostatnio znany stan ("none", "organizer", "admin", ...).
// Komponenty w stanie undefined/null rysują puste miejsce albo zaślepkę, a NIGDY wersję dla gościa.
// Wcześniej startowało od null i serwer zawsze wysyłał "niezalogowany", więc nagłówek pokazywał
// "Zaloguj się", a potem "Wyloguj się", zanim pojawiło się właściwe menu (błąd B12 z raportu QA).
//
// 2026-12-18 (C): dwie poprawki odporności.
//  1) Błąd zapytania o rolę (np. chwilowy brak sieci) nie zmienia już roli ani nie zapisuje hintu.
//     Wcześniej błąd dawał rolę "user" i ten fałszywy stan lądował w localStorage, więc organizator
//     widział zwykłe "Wyloguj się" bez swojego menu także przy następnej wizycie.
//     Brak wiersza w profiles to nadal rola "user" (maybeSingle zwraca wtedy data = null bez błędu).
//  2) `loading` kończy się zawsze (try/finally), także gdy getSession() rzuci wyjątek albo zwróci
//     błąd. Przy błędzie getSession hint też zostaje nietknięty.
//  3) Zdarzenie INITIAL_SESSION pomijamy w nasłuchu: stan początkowy ustawia już getSession() niżej,
//     więc to samo zapytanie o rolę szło dwa razy na każde wejście na stronę.
export const HINT_KEY = "evently_auth_hint"

function readHint(): string | null {
  try {
    return localStorage.getItem(HINT_KEY)
  } catch {
    return null
  }
}

function writeHint(value: string) {
  try {
    localStorage.setItem(HINT_KEY, value)
  } catch {
    // localStorage niedostępny (tryb prywatny): hint jest tylko dla wygody
  }
}

export function useAuth() {
  const [user, setUser] = useState<User | null>(null)
  const [role, setRole] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [hint, setHint] = useState<string | null | undefined>(undefined)

  // Layout effect (przed pierwszym rysowaniem po hydracji), żeby nie było klatki z błędnym stanem.
  useLayoutEffect(() => {
    setHint(readHint())
  }, [])

  async function fetchRole(userId: string) {
    const { data, error } = await supabase
      .from("profiles")
      .select("role")
      .eq("id", userId)
      .maybeSingle()
    if (error) {
      // Nie wiemy, jaka jest rola: zostawiamy poprzedni stan i NIE zapisujemy hintu.
      console.error("[Evently] Nie udało się pobrać roli:", error.message)
      return
    }
    const r = data?.role ?? "user"
    setRole(r)
    writeHint(r)
  }

  useEffect(() => {
    let active = true

    async function init() {
      try {
        const { data: { session }, error } = await supabase.auth.getSession()
        if (!active) return
        if (error) {
          console.error("[Evently] Nie udało się sprawdzić sesji:", error.message)
          return
        }
        const u = session?.user ?? null
        setUser(u)
        if (u) await fetchRole(u.id)
        else { setRole(null); writeHint("none") }
      } catch (err) {
        console.error("[Evently] Błąd sprawdzania sesji:", err)
      } finally {
        if (active) setLoading(false)
      }
    }
    init()

    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === "INITIAL_SESSION") return
      const u = session?.user ?? null
      setUser(u)
      if (u) fetchRole(u.id)
      else { setRole(null); writeHint("none") }
    })

    return () => {
      active = false
      subscription.unsubscribe()
    }
  }, [])

  return { user, role, loading, hint }
}