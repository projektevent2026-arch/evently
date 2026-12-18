"use client"

import Link from "next/link"
import { Button } from "@/components/ui/button"
import { MapPin, Plus, Heart, User } from "lucide-react"
import { useEffect, useLayoutEffect, useRef, useState } from "react"
import { supabase } from "@/lib/supabase"
import { useFavorites } from "@/hooks/useFavorites"
import { useAuth } from "@/hooks/useAuth"
import { RoleBadge } from "@/components/RoleBadge"

// Ostatnio znany adres awatara organizatora (tylko do wyglądu, patrz niżej).
const AVATAR_HINT_KEY = "evently_avatar_hint"

export function Navbar() {
  // 2026-12-16 (B12): stan konta z jednego miejsca (useAuth) zamiast osobnego sprawdzania tutaj.
  // Wcześniej nagłówek najpierw dostawał samego użytkownika, a rolę osobnym zapytaniem, więc przez
  // chwilę pokazywał "Zaloguj się", potem zielone "Wyloguj się", a dopiero potem menu organizatora.
  // Teraz: dopóki nic nie wiadomo, prawa strona jest pusta; potem rysujemy ostatnio znany stan
  // (hint), a po potwierdzeniu sesji prawdziwy. Hint służy tylko do wyglądu, nigdy do uprawnień.
  const { user, role, loading, hint } = useAuth()

  // 2026-09-30: awatar + rozwijane menu (Mój profil / Wyloguj się) zamiast
  // samego tekstowego "Wyloguj się" — wizualny znak zalogowania, tylko dla
  // organizatorów (mają stronę profilu; admin na razie nie).
  const [avatarUrl, setAvatarUrl] = useState("")
  const [menuOpen, setMenuOpen] = useState(false)
  const menuRef = useRef<HTMLDivElement>(null)

  // 2026-09-30: nasłuch na całym dokumencie zamiast niewidocznej warstwy
  // "fixed inset-0" — ta druga nie działała poprawnie, bo nagłówek ma
  // backdrop-blur-xl, a filtr/backdrop-filter na przodku tworzy nowy
  // "containing block" dla potomków position:fixed w przeglądarkach —
  // fixed-warstwa była wtedy ograniczona do granic samego nagłówka
  // (64px), nie całej strony, więc klik niżej na stronie jej nie trafiał.
  useEffect(() => {
    if (!menuOpen) return
    function handleClickOutside(e: MouseEvent) {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false)
      }
    }
    document.addEventListener("mousedown", handleClickOutside)
    return () => document.removeEventListener("mousedown", handleClickOutside)
  }, [menuOpen])

  // Ulubione na localStorage — NIE wymagają konta. Licznik zsynchronizowany z sercami.
  const { count } = useFavorites()

  // 2026-12-18 (B12): awatar organizatora też ma "ostatnio znaną" wartość w localStorage, tak jak
  // hint roli. Wcześniej ikona użytkownika zamieniała się na zdjęcie dopiero po osobnym zapytaniu,
  // już po tym, jak reszta nagłówka była gotowa (widoczny przeskok). Odczyt w layout effect, czyli
  // przed pierwszym rysowaniem po hydracji. Służy tylko do wyglądu.
  useLayoutEffect(() => {
    try {
      const saved = localStorage.getItem(AVATAR_HINT_KEY)
      if (saved) setAvatarUrl(saved)
    } catch {
      // localStorage niedostępny: bez podpowiedzi awatar pojawi się po zapytaniu, jak dotąd
    }
  }, [])

  // Awatar pobieramy tylko dla potwierdzonego organizatora (nie z hintu). Dopóki sesja jest
  // sprawdzana (loading), nic nie czyścimy, bo user i role są wtedy jeszcze puste i skasowalibyśmy
  // zapamiętany awatar przy każdym wejściu na stronę.
  const userId = user?.id ?? null
  useEffect(() => {
    if (loading) return
    if (!userId || role !== "organizer") {
      setAvatarUrl("")
      try { localStorage.removeItem(AVATAR_HINT_KEY) } catch {}
      return
    }
    let cancelled = false
    supabase
      .from("profiles")
      .select("avatar_url")
      .eq("id", userId)
      .single()
      .then(({ data, error }) => {
        // Błąd zapytania: zostawiamy to, co jest (nie kasujemy zapamiętanego awatara).
        if (cancelled || error) return
        const url = data?.avatar_url || ""
        setAvatarUrl(url)
        try {
          if (url) localStorage.setItem(AVATAR_HINT_KEY, url)
          else localStorage.removeItem(AVATAR_HINT_KEY)
        } catch {}
      })
    return () => { cancelled = true }
  }, [userId, role, loading])

  // Co rysujemy po prawej stronie:
  //  - unknown: sesja jeszcze sprawdzana i brak ostatnio znanego stanu -> puste miejsce,
  //  - w trakcie sprawdzania z hintem -> ostatnio znany stan,
  //  - po sprawdzeniu -> prawdziwy stan.
  const unknown = loading && (hint === undefined || hint === null)
  const shownLoggedIn = loading ? hint !== "none" : !!user
  const shownRole = loading ? hint : role
  const isAdmin = shownLoggedIn && (shownRole === "admin" || shownRole === "moderator")
  const isOrganizer = shownLoggedIn && shownRole === "organizer"

  // 2026-12-16 (C12): scope "local" = wylogowanie tylko na tym urządzeniu (wcześniej domyślnie
  // "global" wylogowywało też telefon, gdy ktoś wylogował się na komputerze).
  const handleLogout = async () => {
    setMenuOpen(false)
    await supabase.auth.signOut({ scope: "local" })
    window.location.href = "/"
  }

  return (
    <header className="sticky top-0 z-50 w-full border-b border-border/50 bg-background/80 backdrop-blur-xl">
      <div className="mx-auto flex h-16 max-w-6xl items-center justify-between px-4">
      {/* Link zamiast zwykłego <a> — <a> wymuszał pełne przeładowanie strony
          przez przeglądarkę (jak F5), co dawało zauważalny "skok" i migający
          ekran ładowania przy powrocie na stronę główną z innej podstrony. */}
      <Link href="/" className="flex items-center gap-2">
          <div className="flex size-8 items-center justify-center rounded-lg bg-primary">
            <MapPin className="size-4 text-primary-foreground" />
          </div>
          <span className="text-lg font-semibold tracking-tight text-foreground">evently</span>
        </Link>

        <nav className="flex items-center gap-3">
          <Link
            href="/mapa"
            className="hidden sm:block text-sm font-medium text-muted-foreground hover:text-foreground transition-colors"
          >
            Mapa
          </Link>

          {/* Ulubione — WIDOCZNE ZAWSZE (localStorage, bez konta). Licznik pokazuje zapisane. */}
          <Link
            href="/ulubione"
            className="hidden sm:flex items-center gap-1.5 text-sm font-medium text-muted-foreground hover:text-foreground transition-colors"
          >
            <div className="relative">
              <Heart className={`size-4 ${count > 0 ? "fill-red-500 text-red-500" : ""}`} />
              {count > 0 && (
                <span className="absolute -top-1.5 -right-2 min-w-[15px] h-[15px] px-1 rounded-full bg-red-500 text-white text-[9px] font-bold flex items-center justify-center">
                  {count > 9 ? "9+" : count}
                </span>
              )}
            </div>
            Ulubione
          </Link>

          {!unknown && isAdmin && (
            // Osobnego napisu "Panel" już nie ma: odznaka (Administrator/Moderator)
            // jest linkiem do /admin. Poniżej breakpointu sm panel jest w "Więcej".
            // 2026-12-18 (B12): rola przekazana z useAuth (hint albo potwierdzona). Bez tego odznaka
            // robiła własne zapytania i pojawiała się dopiero po nich, już po reszcie nagłówka.
            <RoleBadge href="/admin" role={shownRole ?? null} className="hidden sm:inline-block" />
          )}

          {!unknown && isOrganizer && (
            <Link
              href="/moje-wydarzenia"
              className="hidden sm:block text-sm font-medium text-muted-foreground hover:text-foreground transition-colors"
            >
              Moje wydarzenia
            </Link>
          )}

          {unknown ? (
            // Puste miejsce na czas sprawdzania sesji: bez "Zaloguj się" ani "Wyloguj się",
            // które za chwilę by zniknęły.
            <span aria-hidden="true" className="inline-block size-8" />
          ) : isOrganizer ? (
            <div className="relative" ref={menuRef}>
              <button
                onClick={() => setMenuOpen(v => !v)}
                className="flex items-center justify-center size-8 rounded-full bg-muted overflow-hidden border border-border"
                aria-label="Menu konta"
              >
                {avatarUrl ? (
                  <img src={avatarUrl} alt="" className="size-full object-cover" />
                ) : (
                  <User className="size-4 text-muted-foreground" />
                )}
              </button>
              {menuOpen && (
                <div className="absolute right-0 top-10 z-50 w-44 rounded-lg border border-border bg-background shadow-lg py-1">
                  <Link
                    href="/moje-wydarzenia/profil"
                    onClick={() => setMenuOpen(false)}
                    className="block px-3 py-2 text-sm text-foreground hover:bg-muted"
                  >
                    Mój profil
                  </Link>
                  <button
                    onClick={handleLogout}
                    className="block w-full text-left px-3 py-2 text-sm text-foreground hover:bg-muted"
                  >
                    Wyloguj się
                  </button>
                </div>
              )}
            </div>
          ) : shownLoggedIn ? (
            <button
              onClick={handleLogout}
              className="text-sm font-medium text-primary hover:underline"
            >
              Wyloguj się
            </button>
          ) : (
            <Link href="/login" className="text-sm font-medium text-primary hover:underline">
              Zaloguj się
            </Link>
          )}

          <Button
            asChild
            size="sm"
            className="rounded-full bg-primary px-4 font-medium text-primary-foreground hover:bg-primary/90"
          >
            <Link href="/dodaj-wydarzenie">
              <Plus className="mr-1 size-4" />
              Dodaj wydarzenie
            </Link>
          </Button>
        </nav>
      </div>
    </header>
  )
}