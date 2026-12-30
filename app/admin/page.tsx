"use client"

import { useState, useEffect, useMemo } from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { revalidateHome } from "@/lib/revalidateHome"
import { supabase } from "@/lib/supabase"
import { RoleBadge } from "@/components/RoleBadge"
import { Plus, MapPin, Trash2, Edit, Copy, Check, X, Eye, RotateCcw } from "lucide-react"

// Sprowadza dowolną (także starą/legacy) kategorię z bazy do 4 docelowych
function normalizeCategory(raw: string | null | undefined): string {
  const c = (raw ?? "").toLowerCase().trim()
  if (c === "kultura" || c === "culture") return "kultura"
  if (c === "muzyka" || c === "music") return "muzyka"
  if (c === "sport") return "sport"
  if (c === "festyny" || c === "festiwal") return "festyny"
  if (c === "targi" || c === "biznes" || c === "business" || c === "fair") return "targi"
  if (c === "jedzenie" || c === "food" || c === "gastronomia" || c === "kulinaria" || c === "kulinarne") return "jedzenie"
  if (!c) return ""
  return "festyny"
}

const CAT_PILLS = [
  { id: "all", label: "Wszystkie" },
  { id: "festyny", label: "🎪 Festyny" },
  { id: "kultura", label: "🎭 Kultura" },
  { id: "muzyka", label: "🎵 Muzyka" },
  { id: "sport", label: "⚽ Sport" },
  { id: "targi", label: "🏢 Targi/Biznes" },
  { id: "jedzenie", label: "🍽️ Jedzenie" },
]
const CAT_LABEL: Record<string, string> = {
  festyny: "🎪 Festyny", kultura: "🎭 Kultura", muzyka: "🎵 Muzyka", sport: "⚽ Sport", targi: "🏢 Targi/Biznes", jedzenie: "🍽️ Jedzenie",
}
const CAT_COLOR: Record<string, string> = {
  festyny: "#f59e0b", kultura: "#7c3aed", muzyka: "#16a34a", sport: "#2563eb", targi: "#64748b", jedzenie: "#ec4899",
}

const STATUS_LABELS: Record<string, { label: string; color: string; bg: string }> = {
  published: { label: "Opublikowane", color: "#16a34a", bg: "#f0fdf4" },
  pending:   { label: "Oczekujące",   color: "#b45309", bg: "#fffbeb" },
  draft:     { label: "Szkic",        color: "#6b7280", bg: "#f3f4f6" },
  archived:  { label: "Archiwum",     color: "#9ca3af", bg: "#f9fafb" },
}

// Skąd wzięło się wydarzenie — dodane ręcznie przez Ciebie w panelu, czy
// przysłane przez kogoś innego przez publiczny formularz /dodaj-wydarzenie.
// Ustawiane raz przy tworzeniu (AdminWydarzenie.tsx / dodaj-wydarzenie/page.tsx),
// edycja istniejącego wydarzenia tego nie zmienia.
const SOURCE_LABELS: Record<string, { label: string; color: string; bg: string }> = {
  admin:  { label: "Admin",     color: "#6b7280", bg: "#f3f4f6" },
  public: { label: "Formularz", color: "#2563eb", bg: "#eff6ff" },
  organizer: { label: "Organizator", color: "#7c3aed", bg: "#f5f3ff" },
}

// ── B58: wykrywanie możliwych duplikatów ────────────────────────────────
// Dwa wydarzenia to "możliwy duplikat", gdy mają wspólny dzień ORAZ:
//  - ten sam albo bardzo podobny tytuł (min. 75% wspólnych słów), albo
//  - to samo miejsce (do 150 m albo ta sama nazwa lokalu w tym samym mieście)
//    i choć trochę podobny tytuł (min. 34% wspólnych słów).
// Pomija kosz i archiwum. To tylko podpowiedź dla admina, niczego nie usuwa.
function dupNorm(s: string): string {
  return (s || "").toLowerCase().replace(/ł/g, "l").normalize("NFD").replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim()
}
function dupTokens(title: string): Set<string> {
  // bez lat (2026) i dopisku "kopia" z przycisku Duplikuj
  return new Set(dupNorm(title).split(" ").filter(w => w.length >= 3 && w !== "kopia" && !/^\d{4}$/.test(w)))
}
function dupDates(e: any): string[] {
  const fromTerms: string[] = (e.event_dates || []).map((d: any) => d.date).filter(Boolean)
  if (fromTerms.length > 0) return fromTerms
  return e.start_date ? [String(e.start_date).slice(0, 10)] : []
}
function dupSim(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0
  let inter = 0
  a.forEach(w => { if (b.has(w)) inter++ })
  return inter / (a.size + b.size - inter)
}
function dupKm(a: any, b: any): number | null {
  if (a.latitude == null || a.longitude == null || b.latitude == null || b.longitude == null) return null
  const R = 6371, rad = Math.PI / 180
  const dLat = (b.latitude - a.latitude) * rad
  const dLon = (b.longitude - a.longitude) * rad
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(a.latitude * rad) * Math.cos(b.latitude * rad) * Math.sin(dLon / 2) ** 2
  return 2 * R * Math.asin(Math.sqrt(x))
}
function dupSamePlace(a: any, b: any): boolean {
  const km = dupKm(a, b)
  if (km !== null && km <= 0.15) return true
  const va = dupNorm(a.venue_name || "")
  return va.length >= 4 && va === dupNorm(b.venue_name || "") && dupNorm(a.city || "") === dupNorm(b.city || "")
}
// Zwraca mapę: id wydarzenia -> klucz grupy (tylko dla wydarzeń z możliwym duplikatem).
function findDuplicates(list: any[]): Map<string, string> {
  const live = list.filter(e => e.deleted_at === null && e.status !== "archived")
  const tok = new Map<string, Set<string>>()
  const title = new Map<string, string>()
  const byDate = new Map<string, any[]>()
  for (const e of live) {
    tok.set(e.id, dupTokens(e.title))
    title.set(e.id, dupNorm(e.title))
    for (const d of new Set(dupDates(e))) {
      const arr = byDate.get(d)
      if (arr) arr.push(e)
      else byDate.set(d, [e])
    }
  }
  const parent = new Map<string, string>()
  const find = (x: string): string => {
    let r = x
    while ((parent.get(r) ?? r) !== r) r = parent.get(r) as string
    parent.set(x, r)
    return r
  }
  const touched = new Set<string>()
  const seen = new Set<string>()
  byDate.forEach(group => {
    for (let i = 0; i < group.length; i++) {
      for (let j = i + 1; j < group.length; j++) {
        const a = group[i], b = group[j]
        const key = a.id < b.id ? a.id + "|" + b.id : b.id + "|" + a.id
        if (seen.has(key)) continue
        seen.add(key)
        const ta = title.get(a.id) as string, tb = title.get(b.id) as string
        const sim = dupSim(tok.get(a.id) as Set<string>, tok.get(b.id) as Set<string>)
        const same = (ta !== "" && ta === tb) || sim >= 0.75 || (sim >= 0.34 && dupSamePlace(a, b))
        if (!same) continue
        const ra = find(a.id), rb = find(b.id)
        if (ra !== rb) parent.set(ra < rb ? rb : ra, ra < rb ? ra : rb)
        touched.add(a.id)
        touched.add(b.id)
      }
    }
  })
  const out = new Map<string, string>()
  touched.forEach(id => out.set(id, find(id)))
  return out
}

export default function AdminPage() {
  const router = useRouter()
  const [events, setEvents] = useState<any[]>([])
  // event_id -> e-mail kontaktowy zgłaszającego (tabela event_contacts, RLS: personel
  // widzi wszystkie, organizator tylko swoje). Mapa osobno, bo events.* nie zawiera e-maila.
  const [contactEmails, setContactEmails] = useState<Record<string, string>>({})
  const [currentUserId, setCurrentUserId] = useState<string | null>(null)
  const [onlyMine, setOnlyMine] = useState(false)
  const [dateFrom, setDateFrom] = useState("")
  const [dateTo, setDateTo] = useState("")
  const [filterStatus, setFilterStatus] = useState("all")
  const [catFilter, setCatFilter] = useState("all")
  const [search, setSearch] = useState("")
  const [sortBy, setSortBy] = useState("date_desc")
  const [previewEvent, setPreviewEvent] = useState<any>(null)
  // 2026-09-29: id wydarzenia, którego okienko statystyk (po kliknięciu
  // w 👁) jest aktualnie otwarte — null gdy żadne.
  const [statsPopupId, setStatsPopupId] = useState<string | null>(null)
  const [selected, setSelected] = useState<Set<string>>(new Set())

  useEffect(() => { fetchEvents() }, [])

  useEffect(() => {
    supabase.auth.getUser().then(({ data: { user } }) => setCurrentUserId(user?.id || null))
  }, [])

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === "/" && document.activeElement?.tagName !== "INPUT" && document.activeElement?.tagName !== "TEXTAREA") {
        e.preventDefault()
        document.getElementById("admin-search-input")?.focus()
      }
    }
    window.addEventListener("keydown", handler)
    return () => window.removeEventListener("keydown", handler)
  }, [])

  async function fetchEvents() {
    const { data } = await supabase
      .from("events")
      .select("*, event_dates(date)")
      .order("start_date", { ascending: false })
    setEvents(data || [])

    // E-mail zgłaszającego: osobne zapytanie, żeby brak dostępu/błąd nie psuł listy wydarzeń.
    const { data: contacts, error: contactsError } = await supabase
      .from("event_contacts")
      .select("event_id, email")
    if (contactsError) {
      console.error("Nie udało się pobrać kontaktów:", contactsError.message)
      return
    }
    const map: Record<string, string> = {}
    for (const c of contacts || []) if (c.email) map[c.event_id] = c.email
    setContactEmails(map)
  }

  const norm = (s: string) =>
    s.toLowerCase().replace(/ł/g, "l").normalize("NFD").replace(/[\u0300-\u036f]/g, "")

  // B58: wydarzenia z możliwym duplikatem (id -> klucz grupy), liczone raz na zmianę listy.
  const dupMap = useMemo(() => findDuplicates(events), [events])

  const filtered = events
    .filter(e => !onlyMine || e.created_by === currentUserId)
    .filter(e => filterStatus === "trash" ? e.deleted_at !== null : e.deleted_at === null)
    .filter(e => filterStatus === "all" || filterStatus === "trash" || filterStatus === "dups" || e.status === filterStatus)
    .filter(e => filterStatus !== "dups" || dupMap.has(e.id))
    .filter(e => catFilter === "all" || normalizeCategory(e.category) === catFilter)
    .filter(e => {
      if (!dateFrom && !dateTo) return true
      const dates: string[] = (e.event_dates && e.event_dates.length > 0)
        ? e.event_dates.map((d: any) => d.date)
        : (e.start_date ? [e.start_date.slice(0, 10)] : [])
      return dates.some(d => (!dateFrom || d >= dateFrom) && (!dateTo || d <= dateTo))
    })
    .filter(e => {
      const q = norm(search.trim())
      if (!q) return true
      const hay = norm([e.title, e.city, e.venue_name, e.organizer_name].filter(Boolean).join(" "))
      return q.split(/\s+/).every(w => hay.includes(w))
    })
    .sort((a, b) => {
      // w zakładce Duplikaty podobne wydarzenia leżą obok siebie
      if (filterStatus === "dups") {
        const ga = dupMap.get(a.id) || "", gb = dupMap.get(b.id) || ""
        if (ga !== gb) return ga.localeCompare(gb)
        return (a.start_date || "").localeCompare(b.start_date || "")
      }
      if (sortBy === "date_asc") return (a.start_date || "").localeCompare(b.start_date || "")
      if (sortBy === "title") return (a.title || "").localeCompare(b.title || "", "pl")
      if (sortBy === "newest") return (b.created_at || "").localeCompare(a.created_at || "")
      return (b.start_date || "").localeCompare(a.start_date || "")
    })

  // 2026-09-23: było window.location.href — pełne przeładowanie strony
  // (cały HTML/JS/CSS od nowa) zamiast szybkiego przejścia w obrębie
  // aplikacji. router.push() (Next.js) robi to samo przejście bez
  // przeładowania — dokładnie ten sam problem co przy linkach "Dodaj
  // wydarzenie"/"Użytkownicy" niżej w tym pliku.
  const handleEdit = (event: any) => { router.push(`/admin/wydarzenia?id=${event.id}`) }

  const handleApprove = async (id: string) => {
    // Ta sama ochrona co w edytorze i formularzu publicznym — bez tego
    // "Zatwierdź" tutaj omijało walidację godziny dodaną dziś w obu innych
    // miejscach, bo robi surową zmianę statusu bez sprawdzania danych.
    const event = events.find(e => e.id === id)
    if (event?.start_date) {
      const t = new Date(event.start_date)
      if (t.getUTCHours() === 0 && t.getUTCMinutes() === 0) {
        alert("To wydarzenie nie ma ustawionej godziny rozpoczęcia. Kliknij ✎ Edytuj, uzupełnij godzinę w sekcji Terminy, i opublikuj stamtąd.")
        return
      }
    }
    // .select("id") po update — bez tego RLS mógł po cichu zablokować
    // zmianę (0 wierszy, ZERO błędu z Postgresa) i UI i tak pokazywało
    // sukces. To dotyczy każdego update/delete w tym pliku, nie tylko tu.
    const { data, error } = await supabase.from("events").update({ status: "published" }).eq("id", id).select("id")
    if (error) { alert("Błąd zatwierdzania: " + error.message); return }
    if (!data || data.length === 0) { alert("Nie udało się zatwierdzić — brak uprawnień albo wydarzenie już nie istnieje."); return }
    revalidateHome()
    fetchEvents()
  }
  const handleReject = async (id: string) => {
    if (!confirm("Odrzucić i usunąć to zgłoszenie?")) return
    const { data, error } = await supabase.from("events").delete().eq("id", id).select("id")
    if (error) { alert("Błąd odrzucania: " + error.message); return }
    if (!data || data.length === 0) { alert("Nie udało się odrzucić — brak uprawnień albo zgłoszenie już nie istnieje."); return }
    fetchEvents()
  }
  const handleDelete = async (id: string) => {
    if (!confirm("Przenieść wydarzenie do kosza?")) return
    const { data, error } = await supabase.from("events").update({ deleted_at: new Date().toISOString() }).eq("id", id).select("id")
    if (error) { alert("Błąd przenoszenia do kosza: " + error.message); return }
    if (!data || data.length === 0) { alert("Nie udało się przenieść do kosza — brak uprawnień albo wydarzenie już nie istnieje."); return }
    revalidateHome()
    fetchEvents()
  }
  const handleDuplicate = async (event: any) => {
    const { id, created_at, event_dates, ...rest } = event
    const copy = {
      ...rest,
      title: (event.title || "") + " (kopia)",
      slug: (event.slug || "") + "-kopia-" + Date.now(),
      status: "draft",
    }
    const { error } = await supabase.from("events").insert([copy])
    if (error) { alert("Błąd kopiowania: " + error.message); return }
    fetchEvents()
  }

  const toggleSelect = (id: string) => {
    setSelected(prev => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const selectAll = () => setSelected(new Set(filtered.map(e => e.id)))
  const clearSelection = () => setSelected(new Set())

  const handleBulkDelete = async () => {
    const answer = prompt(`Przenosisz ${selected.size} wydarzeń do kosza.\nWpisz liczbę ${selected.size}, żeby potwierdzić:`)
    if (answer === null) return
    if (answer.trim() !== String(selected.size)) {
      alert("Liczba się nie zgadza — nic nie przeniesiono.")
      return
    }
    const ids = Array.from(selected)
    const { data, error } = await supabase.from("events").update({ deleted_at: new Date().toISOString() }).in("id", ids).select("id")
    if (error) alert("Błąd przenoszenia do kosza: " + error.message)
    else if (!data || data.length < ids.length) alert(`Przeniesiono do kosza tylko ${data?.length ?? 0} z ${ids.length} — sprawdź uprawnienia do pozostałych.`)
    revalidateHome()
    clearSelection()
    fetchEvents()
  }
  const handleBulkArchive = async () => {
    if (!confirm(`Przenieść ${selected.size} wydarzeń do archiwum?`)) return
    const ids = Array.from(selected)
    const { data, error } = await supabase.from("events").update({ status: "archived" }).in("id", ids).select("id")
    if (error) alert("Błąd archiwizacji: " + error.message)
    else if (!data || data.length < ids.length) alert(`Zarchiwizowano tylko ${data?.length ?? 0} z ${ids.length} — sprawdź uprawnienia do pozostałych.`)
    revalidateHome()
    clearSelection()
    fetchEvents()
  }
  const handleBulkApprove = async () => {
    if (!confirm(`Zatwierdzić ${selected.size} wydarzeń?`)) return
    const ids = Array.from(selected)
    const { data, error } = await supabase.from("events").update({ status: "published" }).in("id", ids).select("id")
    if (error) alert("Błąd zatwierdzania: " + error.message)
    else if (!data || data.length < ids.length) alert(`Zatwierdzono tylko ${data?.length ?? 0} z ${ids.length} — sprawdź uprawnienia do pozostałych.`)
    revalidateHome()
    clearSelection()
    fetchEvents()
  }
  const handleBulkRestore = async () => {
    if (!confirm(`Przywrócić ${selected.size} wydarzeń z archiwum?`)) return
    const ids = Array.from(selected)
    const { data, error } = await supabase.from("events").update({ status: "published" }).in("id", ids).select("id")
    if (error) alert("Błąd przywracania: " + error.message)
    else if (!data || data.length < ids.length) alert(`Przywrócono tylko ${data?.length ?? 0} z ${ids.length} — sprawdź uprawnienia do pozostałych.`)
    revalidateHome()
    clearSelection()
    fetchEvents()
  }

  const handleRestore = async (id: string) => {
    const { data, error } = await supabase.from("events").update({ deleted_at: null }).eq("id", id).select("id")
    if (error) { alert("Błąd przywracania: " + error.message); return }
    if (!data || data.length === 0) { alert("Nie udało się przywrócić — brak uprawnień albo wydarzenie już nie istnieje."); return }
    revalidateHome()
    fetchEvents()
  }
  const handlePermanentDelete = async (id: string) => {
    if (!confirm("Usunąć na stałe? Tej operacji NIE da się cofnąć.")) return
    const { data, error } = await supabase.from("events").delete().eq("id", id).select("id")
    if (error) { alert("Błąd usuwania: " + error.message); return }
    if (!data || data.length === 0) { alert("Nie udało się usunąć — brak uprawnień albo wydarzenie już nie istnieje."); return }
    fetchEvents()
  }
  const handleBulkRestoreFromTrash = async () => {
    const ids = Array.from(selected)
    const { data, error } = await supabase.from("events").update({ deleted_at: null }).in("id", ids).select("id")
    if (error) alert("Błąd przywracania: " + error.message)
    else if (!data || data.length < ids.length) alert(`Przywrócono tylko ${data?.length ?? 0} z ${ids.length} — sprawdź uprawnienia do pozostałych.`)
    revalidateHome()
    clearSelection()
    fetchEvents()
  }
  const handleBulkPermanentDelete = async () => {
    const answer = prompt(`Usuwasz NA STAŁE ${selected.size} wydarzeń — to jest nieodwracalne.\nWpisz liczbę ${selected.size}, żeby potwierdzić:`)
    if (answer === null) return
    if (answer.trim() !== String(selected.size)) {
      alert("Liczba się nie zgadza — nic nie usunięto.")
      return
    }
    const ids = Array.from(selected)
    const { data, error } = await supabase.from("events").delete().in("id", ids).select("id")
    if (error) alert("Błąd usuwania: " + error.message)
    else if (!data || data.length < ids.length) alert(`Usunięto na stałe tylko ${data?.length ?? 0} z ${ids.length} — sprawdź uprawnienia do pozostałych.`)
    clearSelection()
    fetchEvents()
  }

  const countBase = onlyMine ? events.filter(e => e.created_by === currentUserId) : events
  const counts = {
    all: countBase.filter(e => e.deleted_at === null).length,
    pending: countBase.filter(e => e.status === "pending" && e.deleted_at === null).length,
    published: countBase.filter(e => e.status === "published" && e.deleted_at === null).length,
    draft: countBase.filter(e => e.status === "draft" && e.deleted_at === null).length,
    archived: countBase.filter(e => e.status === "archived" && e.deleted_at === null).length,
    trash: countBase.filter(e => e.deleted_at !== null).length,
    dups: countBase.filter(e => dupMap.has(e.id)).length,
  }

  const fmtDate = (d: string) => d ? new Date(d).toLocaleDateString("pl-PL", { day: "numeric", month: "long", year: "numeric" }) : "—"

  // Dzień i godzina dodania wydarzenia (created_at), zawsze w czasie polskim.
  const fmtAdded = (iso: string | null | undefined): string =>
    iso
      ? new Date(iso).toLocaleString("pl-PL", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Warsaw" })
      : "—"

  // Format "X temu" dla okienka statystyk po kliknięciu w 👁 — celowo
  // względny czas, nie dokładna data/godzina, bo o to chodziło w pomyśle
  // ("tempo", nie precyzyjny log).
  const timeAgo = (iso: string | null): string => {
    if (!iso) return "—"
    const diffMs = Date.now() - new Date(iso).getTime()
    const min = Math.floor(diffMs / 60000)
    if (min < 1) return "przed chwilą"
    if (min < 60) return `${min} ${min === 1 ? "minutę" : min < 5 ? "minuty" : "minut"} temu`
    const godz = Math.floor(min / 60)
    if (godz < 24) return `${godz} ${godz === 1 ? "godzinę" : godz < 5 ? "godziny" : "godzin"} temu`
    const dni = Math.floor(godz / 24)
    return `${dni} ${dni === 1 ? "dzień" : dni < 5 ? "dni" : "dni"} temu`
  }

  const daysUntilPurge = (deletedAt: string): number => {
    const deleted = new Date(deletedAt)
    const purgeDate = new Date(deleted)
    purgeDate.setDate(purgeDate.getDate() + 30)
    const diffMs = purgeDate.getTime() - Date.now()
    return Math.max(0, Math.ceil(diffMs / (1000 * 60 * 60 * 24)))
  }

  return (
    <div style={{ display: "flex", minHeight: "100vh", fontFamily: "system-ui, sans-serif", background: "#f6f8fa" }}>
      <style>{`
        @media (max-width: 1100px) {
          html, body { overflow-x: hidden; }
          .admin-sidebar { display: none !important; }
          .admin-list-main { padding: 0 !important; padding-bottom: calc(80px + env(safe-area-inset-bottom)) !important; }
          .admin-list-head { flex-direction: column !important; align-items: stretch !important; gap: 12px !important; }
          .admin-add-btn { justify-content: center !important; width: 100% !important; }
          .admin-list-pad { padding: 14px 16px !important; }
          .admin-mobile-nav { display: flex !important; }
          /* Większe cele dotykowe na wąskim ekranie — te same elementy,
             tylko łatwiejsze do trafienia palcem niż kursorem myszy. */
          .admin-tab-btn { padding: 10px 2px !important; font-size: 0.95rem !important; }
          .admin-pill-btn { padding: 10px 16px !important; font-size: 0.9rem !important; }
          /* Cień na prawej krawędzi przewijanych rzędów — sygnalizuje
             "jest więcej, przewiń", zamiast wyglądać jak ucięte na sztywno. */
          .admin-scroll-fade { display: block !important; }
          /* Szukaj + daty + sortowanie: to samo co na desktopie, tylko
             każde w swojej linii zamiast wciśnięte w jeden ciasny rząd. */
          .admin-filters-row { flex-direction: column !important; align-items: stretch !important; }
          .admin-filters-row > * { width: 100% !important; }
          .admin-date-group { display: flex !important; gap: 8px !important; width: 100% !important; }
          .admin-date-group input { flex: 1 !important; min-width: 0 !important; }
        }
      `}</style>

      {/* LEWE MENU — chowane na telefonie */}
      <aside className="admin-sidebar" style={{ width: 220, background: "white", borderRight: "1px solid #e5e7eb", padding: "1.5rem 1rem", flexDirection: "column", gap: "0.5rem", display: "flex" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: "1.5rem" }}>
          <div style={{ width: 32, height: 32, borderRadius: 8, background: "#16a34a", display: "flex", alignItems: "center", justifyContent: "center" }}>
            <MapPin size={16} color="white" />
          </div>
          <span style={{ fontWeight: 700, fontSize: "1.1rem", color: "#16a34a" }}>evently</span>
          <RoleBadge />
        </div>
        <a href="/" style={navItem(false)}>Panel główny</a>
        <button onClick={() => setOnlyMine(false)} style={{ ...navItem(!onlyMine), width: "100%", textAlign: "left", border: "none", background: !onlyMine ? "#f0fdf4" : "transparent" }}>Wydarzenia</button>
        <button onClick={() => setOnlyMine(true)} style={{ ...navItem(onlyMine), width: "100%", textAlign: "left", border: "none", background: onlyMine ? "#f0fdf4" : "transparent" }}>Moje wydarzenia</button>
        <Link href="/admin/wydarzenia" style={navItem(false)}>Dodaj wydarzenie</Link>
        <Link href="/admin/uzytkownicy" style={navItem(false)}>Użytkownicy</Link>
      </aside>

      {/* LISTA */}
      <main className="admin-list-main" style={{ flex: 1, padding: "1.5rem", minWidth: 0 }}>

        {/* Mobilny pasek nawigacji — widoczny TYLKO poniżej 1100px (patrz
            .admin-mobile-nav w media query wyżej), dokładnie tam gdzie
            sidebar (jedyne miejsce z tymi linkami) się chowa. Bez tego
            "Moje wydarzenia" i "Użytkownicy" były na telefonie całkowicie
            niedostępne — nie ukryte za czymś, tylko dosłownie znikały. */}
        <div className="admin-mobile-nav" style={{ display: "none", gap: 8, padding: "12px 16px 0", overflowX: "auto", scrollbarWidth: "none" }}>
          <button onClick={() => setOnlyMine(false)} style={{ flexShrink: 0, padding: "8px 14px", borderRadius: 20, border: "1px solid " + (!onlyMine ? "#16a34a" : "#e5e7eb"), background: !onlyMine ? "#f0fdf4" : "white", color: !onlyMine ? "#16a34a" : "#374151", fontSize: 13, fontWeight: 600, whiteSpace: "nowrap" }}>Wydarzenia</button>
          <button onClick={() => setOnlyMine(true)} style={{ flexShrink: 0, padding: "8px 14px", borderRadius: 20, border: "1px solid " + (onlyMine ? "#16a34a" : "#e5e7eb"), background: onlyMine ? "#f0fdf4" : "white", color: onlyMine ? "#16a34a" : "#374151", fontSize: 13, fontWeight: 600, whiteSpace: "nowrap" }}>Moje wydarzenia</button>
          <Link href="/admin/uzytkownicy" style={{ flexShrink: 0, padding: "8px 14px", borderRadius: 20, border: "1px solid #e5e7eb", background: "white", color: "#374151", fontSize: 13, fontWeight: 600, whiteSpace: "nowrap", textDecoration: "none" }}>Użytkownicy</Link>
        </div>

        {/* Nagłówek */}
        <div className="admin-list-pad">
          <div className="admin-list-head" style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 16, marginBottom: "1.25rem" }}>
            <div>
            <h1 style={{ fontSize: "1.5rem", fontWeight: 800, margin: 0, color: "#111827" }}>{onlyMine ? "Moje wydarzenia" : "Wydarzenia"}</h1>
              <p style={{ color: "#6b7280", fontSize: "0.9rem", margin: "4px 0 0" }}>{onlyMine ? "Wydarzenia, które dodałeś jako admin" : "Zarządzaj wszystkimi wydarzeniami"}</p>
            </div>
            <Link href="/admin/wydarzenia" className="admin-add-btn" style={{ display: "flex", alignItems: "center", gap: 6, background: "#16a34a", color: "white", borderRadius: 10, padding: "0.75rem 1.1rem", fontWeight: 600, fontSize: "0.95rem", textDecoration: "none", whiteSpace: "nowrap" }}>
              <Plus size={18} /> Dodaj wydarzenie
            </Link>
          </div>

          {/* Zakładki statusu */}
          <div style={{ position: "relative" }}>
          <div style={{ display: "flex", gap: "1.25rem", marginBottom: "1rem", borderBottom: "1px solid #e5e7eb", overflowX: "auto", scrollbarWidth: "none" }}>
          {(["all", "pending", "published", "draft", "archived", "dups", "trash"] as const).map(val => (
              <button key={val} className="admin-tab-btn" onClick={() => setFilterStatus(val)} style={{
                background: "none", border: "none", cursor: "pointer", fontSize: "0.9rem", whiteSpace: "nowrap",
                fontWeight: filterStatus === val ? 600 : 400,
                color: filterStatus === val ? "#16a34a" : "#6b7280",
                borderBottom: filterStatus === val ? "2px solid #16a34a" : "2px solid transparent",
                paddingBottom: "0.6rem",
              }}>
                               {val === "all" ? "Wszystkie" : val === "pending" ? "Oczekujące" : val === "published" ? "Opublikowane" : val === "draft" ? "Szkice" : val === "archived" ? "Archiwum" : val === "dups" ? "Duplikaty" : "Kosz"}
                {" "}<span style={{ fontSize: "0.78rem", color: "#9ca3af" }}>{counts[val]}</span>
              </button>
            ))}
          </div>
          <div className="admin-scroll-fade" style={{ display: "none", position: "absolute", right: 0, top: 0, bottom: "1rem", width: 32, background: "linear-gradient(to right, transparent, #f6f8fa)", pointerEvents: "none" }} />
          </div>

          {/* Pigułki kategorii */}
          <div style={{ position: "relative" }}>
          <div style={{ display: "flex", gap: 8, overflowX: "auto", paddingBottom: 12, scrollbarWidth: "none" }}>
            {CAT_PILLS.map(c => (
              <button key={c.id} className="admin-pill-btn" onClick={() => setCatFilter(c.id)} style={{
                flexShrink: 0, padding: "8px 14px", borderRadius: 999, whiteSpace: "nowrap",
                border: "1px solid", cursor: "pointer", fontSize: "0.85rem", fontFamily: "inherit",
                background: catFilter === c.id ? "#16a34a" : "white",
                color: catFilter === c.id ? "white" : "#374151",
                borderColor: catFilter === c.id ? "#16a34a" : "#e5e7eb",
                fontWeight: catFilter === c.id ? 600 : 400,
              }}>{c.label}</button>
            ))}
          </div>
          <div className="admin-scroll-fade" style={{ display: "none", position: "absolute", right: 0, top: 0, bottom: 12, width: 32, background: "linear-gradient(to right, transparent, #f6f8fa)", pointerEvents: "none" }} />
          </div>

          {/* Szukaj + sortowanie */}
          <div className="admin-filters-row" style={{ display: "flex", gap: "0.6rem", marginBottom: "0.75rem", flexWrap: "wrap", alignItems: "center" }}>
            <div style={{ position: "relative", flex: 1, minWidth: 180 }}>
            <input
                id="admin-search-input"
                value={search}
                onChange={e => setSearch(e.target.value)}
                placeholder="Szukaj po nazwie, mieście, organizatorze... (/)"
                style={{ padding: "0.7rem 2rem 0.7rem 0.85rem", borderRadius: 10, border: "1px solid #e5e7eb", fontSize: "0.9rem", width: "100%", boxSizing: "border-box", outline: "none", background: "white", color: "#111827" }}
              />
              {search && (
                <button onClick={() => setSearch("")} style={{ position: "absolute", right: 10, top: "50%", transform: "translateY(-50%)", background: "none", border: "none", cursor: "pointer", color: "#9ca3af", fontSize: 18, lineHeight: 1 }}>×</button>
              )}
            </div>
            <div className="admin-date-group">
            <input type="date" value={dateFrom} onChange={e => setDateFrom(e.target.value)}
              style={{ padding: "0.7rem 0.6rem", borderRadius: 10, border: "1px solid #e5e7eb", fontSize: "0.85rem", background: "white", color: "#111827" }} />
            <span style={{ color: "#9ca3af", fontSize: "0.85rem" }}>–</span>
            <input type="date" value={dateTo} onChange={e => setDateTo(e.target.value)}
              style={{ padding: "0.7rem 0.6rem", borderRadius: 10, border: "1px solid #e5e7eb", fontSize: "0.85rem", background: "white", color: "#111827" }} />
            </div>
            <select value={sortBy} onChange={e => setSortBy(e.target.value)}
              style={{ padding: "0.7rem 0.85rem", borderRadius: 10, border: "1px solid #e5e7eb", fontSize: "0.9rem", background: "white", color: "#111827", cursor: "pointer" }}>
              <option value="date_desc">Data: od najnowszych</option>
              <option value="date_asc">Data: od najstarszych</option>
              <option value="newest">Ostatnio dodane</option>
              <option value="title">Nazwa A-Z</option>
            </select>
          </div>
          <p style={{ fontSize: "0.8rem", color: "#6b7280", margin: "0 0 12px" }}>{filtered.length} z {countBase.length}</p>
          {selected.size > 0 && (
            <div style={{ display: "flex", alignItems: "center", gap: 8, padding: "10px 14px", background: "#f0fdf4", border: "1px solid #bbf7d0", borderRadius: 10, marginBottom: 12, flexWrap: "wrap" }}>
              <span style={{ fontSize: "0.85rem", fontWeight: 600, color: "#166534" }}>{selected.size} zaznaczonych</span>
              {filterStatus === "trash" ? (
                <>
                  <button onClick={handleBulkRestoreFromTrash} style={{ padding: "6px 12px", background: "#16a34a", color: "white", border: "none", borderRadius: 8, fontSize: "0.8rem", fontWeight: 600, cursor: "pointer" }}>Przywróć z kosza</button>
                  <button onClick={handleBulkPermanentDelete} style={{ padding: "6px 12px", background: "#fef2f2", color: "#ef4444", border: "1px solid #fecaca", borderRadius: 8, fontSize: "0.8rem", fontWeight: 600, cursor: "pointer" }}>Usuń na stałe</button>
                </>
              ) : (
                <>
                  <button onClick={handleBulkApprove} style={{ padding: "6px 12px", background: "#16a34a", color: "white", border: "none", borderRadius: 8, fontSize: "0.8rem", fontWeight: 600, cursor: "pointer" }}>Zatwierdź</button>
                  <button onClick={handleBulkArchive} style={{ padding: "6px 12px", background: "white", color: "#374151", border: "1px solid #e5e7eb", borderRadius: 8, fontSize: "0.8rem", fontWeight: 600, cursor: "pointer" }}>Archiwizuj</button>
                  <button onClick={handleBulkRestore} style={{ padding: "6px 12px", background: "white", color: "#374151", border: "1px solid #e5e7eb", borderRadius: 8, fontSize: "0.8rem", fontWeight: 600, cursor: "pointer" }}>Przywróć</button>
                  <button onClick={handleBulkDelete} style={{ padding: "6px 12px", background: "#fef2f2", color: "#ef4444", border: "1px solid #fecaca", borderRadius: 8, fontSize: "0.8rem", fontWeight: 600, cursor: "pointer" }}>Do kosza</button>
                </>
              )}
              <button onClick={clearSelection} style={{ padding: "6px 12px", background: "none", color: "#9ca3af", border: "none", fontSize: "0.8rem", cursor: "pointer", marginLeft: "auto" }}>Odznacz wszystkie</button>
            </div>
          )}
          {selected.size === 0 && filtered.length > 0 && (
            <button onClick={selectAll} style={{ fontSize: "0.8rem", color: "#16a34a", background: "none", border: "none", cursor: "pointer", marginBottom: 12, padding: 0 }}>Zaznacz wszystkie</button>
          )}
        </div>

        {/* KARTY */}
        <div className="admin-list-pad" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          {filtered.map(event => {
            const cat = normalizeCategory(event.category)
            const st = STATUS_LABELS[event.status]
            return (
              <div key={event.id} style={{ background: "white", border: selected.has(event.id) ? "1px solid #16a34a" : "1px solid #e5e7eb", borderRadius: 12, padding: 12, display: "flex", gap: 12 }}>
                <input type="checkbox" checked={selected.has(event.id)} onChange={() => toggleSelect(event.id)}
                  style={{ width: 18, height: 18, marginTop: 4, flexShrink: 0, cursor: "pointer" }} />
                <img src={event.cover_image_url || event.image_url || "/images/event-concert.jpg"} alt=""
                  onClick={() => { setPreviewEvent(event); setStatsPopupId(null) }}
                  style={{ width: 60, height: 78, borderRadius: 8, objectFit: "cover", flexShrink: 0, background: "#f3f4f6", cursor: "pointer" }} />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div onClick={() => { setPreviewEvent(event); setStatsPopupId(null) }} style={{ cursor: "pointer" }}>
                    <div style={{ fontWeight: 600, fontSize: "0.98rem", lineHeight: 1.3, marginBottom: 4, color: "#111827" }}>{event.title}</div>
                    <div style={{ fontSize: "0.8rem", color: "#6b7280", marginBottom: 2, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>📍 {event.address || event.city || "—"}</div>
                    <div style={{ fontSize: "0.8rem", color: "#6b7280", marginBottom: 2, position: "relative" }}>
                      📅 {fmtDate(event.start_date)} ·{" "}
                      <span
                        onClick={e => { e.stopPropagation(); setStatsPopupId(statsPopupId === event.id ? null : event.id) }}
                        style={{ cursor: "pointer", textDecoration: "underline dotted" }}
                      >
                        👁 {event.view_count ?? 0}
                      </span>
                      {statsPopupId === event.id && (
                        <div
                          onClick={e => e.stopPropagation()}
                          style={{
                            position: "absolute", top: "100%", left: 0, marginTop: 4, zIndex: 10,
                            background: "white", border: "1px solid #e5e7eb", borderRadius: 8,
                            padding: "10px 14px", boxShadow: "0 4px 12px rgba(0,0,0,0.1)",
                            fontSize: "0.78rem", color: "#374151", whiteSpace: "nowrap",
                          }}
                        >
                          <div style={{ fontWeight: 600, marginBottom: 4 }}>{event.view_count ?? 0} wyświetleń</div>
                          <div>Pierwsze: {timeAgo(event.first_viewed_at)}</div>
                          <div>Ostatnie: {timeAgo(event.last_viewed_at)}</div>
                        </div>
                      )}
                    </div>
                    <div style={{ fontSize: "0.8rem", color: "#6b7280", marginBottom: 8 }}>🕐 Dodano: {fmtAdded(event.created_at)}</div>
                    {contactEmails[event.id] && (
                      <div style={{ fontSize: "0.8rem", color: "#6b7280", marginBottom: 8 }}>
                        ✉️ Kontakt: <a href={`mailto:${contactEmails[event.id]}`} style={{ color: "#2563eb" }}>{contactEmails[event.id]}</a>
                      </div>
                    )}
                  </div>
                  {event.deleted_at && (
                    <div style={{ fontSize: "0.8rem", color: "#ef4444", marginBottom: 8, fontWeight: 600 }}>
                      🗑️ Usunięto {fmtDate(event.deleted_at)} — na stałe za {daysUntilPurge(event.deleted_at)} {daysUntilPurge(event.deleted_at) === 1 ? "dzień" : "dni"}
                    </div>
                  )}

                  <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap", marginBottom: 8 }}>
                    <span style={{ padding: "2px 9px", borderRadius: 20, fontSize: "0.72rem", fontWeight: 600, background: st?.bg || "#f3f4f6", color: st?.color || "#6b7280" }}>
                      {st?.label || event.status}
                    </span>
                    {dupMap.has(event.id) && (
                      <button
                        onClick={() => setFilterStatus("dups")}
                        title="Podobne wydarzenie tego samego dnia. Kliknij, żeby zobaczyć wszystkie możliwe duplikaty."
                        style={{ padding: "2px 9px", borderRadius: 20, fontSize: "0.72rem", fontWeight: 600, background: "#fffbeb", color: "#b45309", border: "1px solid #fde68a", cursor: "pointer", fontFamily: "inherit" }}
                      >
                        ⚠ Możliwy duplikat
                      </button>
                    )}
                    {cat && (
                      <span style={{ padding: "2px 9px", borderRadius: 20, fontSize: "0.72rem", fontWeight: 600, background: CAT_COLOR[cat], color: "white" }}>
                        {CAT_LABEL[cat]}
                      </span>
                    )}
                    {event.source && SOURCE_LABELS[event.source] && (
                      event.created_by ? (
                        <Link
                          href={`/admin/organizator/${event.created_by}`}
                          onClick={e => e.stopPropagation()}
                          style={{ padding: "2px 9px", borderRadius: 20, fontSize: "0.72rem", fontWeight: 600, background: SOURCE_LABELS[event.source].bg, color: SOURCE_LABELS[event.source].color, textDecoration: "none" }}
                        >
                          {SOURCE_LABELS[event.source].label}
                        </Link>
                      ) : (
                        <span style={{ padding: "2px 9px", borderRadius: 20, fontSize: "0.72rem", fontWeight: 600, background: SOURCE_LABELS[event.source].bg, color: SOURCE_LABELS[event.source].color }}>
                          {SOURCE_LABELS[event.source].label}
                        </span>
                      )
                    )}
                  </div>

                  <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                    {event.status === "pending" && <>
                      <button onClick={() => handleApprove(event.id)} style={{ display: "flex", alignItems: "center", gap: 4, background: "#16a34a", color: "white", border: "none", borderRadius: 8, padding: "6px 12px", fontSize: "0.78rem", fontWeight: 600, cursor: "pointer" }}>
                        <Check size={14} /> Zatwierdź
                      </button>
                      <button onClick={() => handleReject(event.id)} style={{ display: "flex", alignItems: "center", gap: 4, background: "#fef2f2", color: "#ef4444", border: "1px solid #fecaca", borderRadius: 8, padding: "6px 12px", fontSize: "0.78rem", fontWeight: 600, cursor: "pointer" }}>
                        <X size={14} /> Odrzuć
                      </button>
                    </>}
                    <button onClick={() => setPreviewEvent(event)} title="Podgląd" style={actBtn}><Eye size={16} /></button>
                    <button onClick={() => handleEdit(event)} title="Edytuj" style={actBtn}><Edit size={16} /></button>
                    <button onClick={() => handleDuplicate(event)} title="Duplikuj" style={actBtn}><Copy size={16} /></button>
                    {filterStatus === "trash" ? (
                      <>
                        <button onClick={() => handleRestore(event.id)} title="Przywróć" style={{ ...actBtn, color: "#16a34a" }}><RotateCcw size={16} /></button>
                        <button onClick={() => handlePermanentDelete(event.id)} title="Usuń na stałe" style={{ ...actBtn, color: "#ef4444" }}><Trash2 size={16} /></button>
                      </>
                    ) : (
                      <button onClick={() => handleDelete(event.id)} title="Przenieś do kosza" style={{ ...actBtn, color: "#ef4444" }}><Trash2 size={16} /></button>
                    )}
                  </div>
                </div>
              </div>
            )
          })}
          {filtered.length === 0 && (
            <div style={{ textAlign: "center", padding: "3rem 1rem", color: "#9ca3af" }}>Brak wydarzeń</div>
          )}
        </div>
      </main>

      {/* MODAL PODGLĄDU */}
      {previewEvent && (
        <div onClick={() => setPreviewEvent(null)} style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.6)", zIndex: 100, display: "flex", alignItems: "center", justifyContent: "center", padding: 20 }}>
          <div onClick={e => e.stopPropagation()} style={{ background: "white", borderRadius: 16, maxWidth: 360, width: "100%", overflow: "hidden", boxShadow: "0 20px 60px rgba(0,0,0,0.3)", maxHeight: "90vh", overflowY: "auto" }}>
            <div style={{ position: "relative" }}>
              <button onClick={() => setPreviewEvent(null)} style={{ position: "absolute", top: 10, right: 10, width: 32, height: 32, borderRadius: "50%", background: "white", border: "none", display: "flex", alignItems: "center", justifyContent: "center", cursor: "pointer", zIndex: 2, boxShadow: "0 2px 8px rgba(0,0,0,0.15)" }}>
                <X size={16} />
              </button>
              <div style={{ height: 180, background: previewEvent.cover_image_url ? undefined : "#1e293b", position: "relative", overflow: "hidden" }}>
                {previewEvent.cover_image_url ? (
                  <img src={previewEvent.cover_image_url} alt="" style={{ width: "100%", height: "100%", objectFit: "cover" }} />
                ) : (
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "center", height: "100%", color: "rgba(255,255,255,0.2)", fontSize: 32 }}>🖼️</div>
                )}
                <div style={{ position: "absolute", inset: 0, background: "linear-gradient(to top, rgba(0,0,0,0.5) 0%, transparent 60%)" }} />
                {previewEvent.is_free && (
                  <div style={{ position: "absolute", top: 10, left: 10, background: "#16a34a", color: "white", fontSize: 11, fontWeight: 600, padding: "3px 10px", borderRadius: 20 }}>Bezpłatne</div>
                )}
                {normalizeCategory(previewEvent.category) && (
                  <div style={{ position: "absolute", bottom: 10, right: 10, background: CAT_COLOR[normalizeCategory(previewEvent.category)], color: "white", fontSize: 11, padding: "3px 10px", borderRadius: 20 }}>
                    {CAT_LABEL[normalizeCategory(previewEvent.category)]}
                  </div>
                )}
              </div>
            </div>
            <div style={{ padding: "16px 18px" }}>
              <h2 style={{ margin: "0 0 10px", fontSize: 17, fontWeight: 700, color: "#111827", lineHeight: 1.3 }}>{previewEvent.title}</h2>

              {previewEvent.start_date && (
                <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 6 }}>
                  <span style={{ fontSize: 14 }}>📅</span>
                  <span style={{ fontSize: 13, color: "#374151" }}>{fmtDate(previewEvent.start_date)}</span>
                </div>
              )}

              {(previewEvent.city || previewEvent.address) && (
                <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 10 }}>
                  <span style={{ fontSize: 14 }}>📍</span>
                  <span style={{ fontSize: 13, color: "#374151" }}>
                    {[previewEvent.venue_name, previewEvent.address, previewEvent.city].filter(Boolean).join(", ")}
                  </span>
                </div>
              )}

              {previewEvent.short_description && (
                <p style={{ fontSize: 13, color: "#6b7280", margin: "0 0 14px", lineHeight: 1.6 }}>{previewEvent.short_description}</p>
              )}

              <a
                href={`/events/${previewEvent.slug || previewEvent.id}?preview=1`}
                target="_blank"
                rel="noopener noreferrer"
                style={{ display: "block", textAlign: "center", width: "100%", padding: "9px", marginBottom: 8, background: "white", color: "#16a34a", border: "1px solid #bbf7d0", borderRadius: 8, fontSize: 13, fontWeight: 600, textDecoration: "none" }}
              >
                Zobacz pełną stronę →
              </a>

              <button style={{ width: "100%", padding: "11px", background: "#16a34a", color: "white", border: "none", borderRadius: 8, fontSize: 14, fontWeight: 600, cursor: "pointer" }}>
                Weź udział →
              </button>

              {previewEvent.status === "pending" && (
                <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
                  <button onClick={() => { handleApprove(previewEvent.id); setPreviewEvent(null) }} style={{ flex: 1, display: "flex", alignItems: "center", justifyContent: "center", gap: 4, background: "#16a34a", color: "white", border: "none", borderRadius: 8, padding: "9px 12px", fontSize: 13, fontWeight: 600, cursor: "pointer" }}>
                    <Check size={14} /> Zatwierdź
                  </button>
                  <button onClick={() => { setPreviewEvent(null); handleReject(previewEvent.id) }} style={{ flex: 1, display: "flex", alignItems: "center", justifyContent: "center", gap: 4, background: "#fef2f2", color: "#ef4444", border: "1px solid #fecaca", borderRadius: 8, padding: "9px 12px", fontSize: 13, fontWeight: 600, cursor: "pointer" }}>
                    <X size={14} /> Odrzuć
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

const navItem = (active: boolean): React.CSSProperties => ({
  padding: "0.6rem 0.75rem", borderRadius: 8, fontSize: "0.9rem",
  background: active ? "#f0fdf4" : "transparent",
  color: active ? "#16a34a" : "#374151",
  fontWeight: active ? 600 : 400,
  cursor: "pointer", textDecoration: "none", display: "block",
})
const actBtn: React.CSSProperties = {
  width: 34, height: 34, display: "flex", alignItems: "center", justifyContent: "center",
  border: "1px solid #e5e7eb", borderRadius: 8, background: "white", color: "#6b7280", cursor: "pointer",
}