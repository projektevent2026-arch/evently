"use client"

import { useState, useEffect } from "react"
import Link from "next/link"
import { MapPin } from "lucide-react"
import { RoleBadge } from "@/components/RoleBadge"

const ROLE_LABELS: Record<string, { label: string; color: string; bg: string }> = {
  admin:      { label: "Admin",       color: "#6b7280", bg: "#f3f4f6" },
  moderator:  { label: "Moderator",   color: "#0891b2", bg: "#ecfeff" },
  organizer:  { label: "Organizator", color: "#7c3aed", bg: "#f5f3ff" },
  user:       { label: "Użytkownik",  color: "#9ca3af", bg: "#f9fafb" },
}

interface UserRow {
  id: string
  email: string
  role: string
  organization_name?: string | null
  avatar_url?: string | null
  created_at: string
}

// B59b: logo organizatora z profilu (avatar_url). Gdy go nie ma albo się nie wczyta, kafelek z inicjałem w kolorze roli.
function Avatar({ url, label, bg, color }: { url?: string | null; label: string; bg: string; color: string }) {
  const [failed, setFailed] = useState(false)
  const initial = (label.trim()[0] || "?").toUpperCase()
  const box: React.CSSProperties = { width: 48, height: 48, borderRadius: 12, flexShrink: 0, overflow: "hidden", display: "flex", alignItems: "center", justifyContent: "center" }
  if (url && !failed) {
    return (
      <div style={{ ...box, background: "white", border: "1px solid #e5e7eb" }}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={url} alt="" onError={() => setFailed(true)} style={{ width: "100%", height: "100%", objectFit: "contain", display: "block" }} />
      </div>
    )
  }
  return <div style={{ ...box, background: bg, color, fontWeight: 800, fontSize: "1.1rem" }}>{initial}</div>
}

export default function AdminUzytkownicy() {
  const [users, setUsers] = useState<UserRow[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState("")
  const [savingId, setSavingId] = useState<string | null>(null)
  const [pendingRole, setPendingRole] = useState<Record<string, string>>({})
  const [currentUserId, setCurrentUserId] = useState<string | null>(null)

  async function load() {
    setLoading(true)
    setError("")
    try {
      const res = await fetch("/api/admin/users")
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || "Błąd pobierania")
      setUsers(data.users)
      setCurrentUserId(data.currentUserId ?? null)
    } catch (e: any) {
      setError(e.message)
    }
    setLoading(false)
  }

  useEffect(() => { load() }, [])

  const handleSave = async (id: string) => {
    const role = pendingRole[id]
    if (!role) return
    if (id === currentUserId) return
    setSavingId(id)
    try {
      const res = await fetch(`/api/admin/users/${id}/role`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ role }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || "Błąd zapisu")
      await load()
      setPendingRole(prev => { const next = { ...prev }; delete next[id]; return next })
    } catch (e: any) {
      alert("Nie udało się zapisać: " + e.message)
    }
    setSavingId(null)
  }

  const fmtDate = (d: string) =>
    d ? new Date(d).toLocaleDateString("pl-PL", { day: "numeric", month: "short", year: "numeric" }) : "—"

  return (
    <div style={{ display: "flex", minHeight: "100vh", fontFamily: "system-ui, sans-serif", background: "#f6f8fa" }}>
      {/* Ten sam wzorzec responsywności co app/admin/page.tsx (2026-09-21):
          sidebar znika poniżej 1100px, każdy wiersz użytkownika przechodzi
          z jednej ciasnej linii na dwie — góra: e-mail+data, dół: rola+
          select+przycisk, zawijane zamiast ściśnięte. */}
      <style>{`
        @media (max-width: 1100px) {
          .admin-sidebar { display: none !important; }
          .admin-users-main { padding: 14px 16px !important; }
          .admin-user-row { flex-wrap: wrap !important; }
          .admin-user-row > .admin-user-email-block { width: 100% !important; flex-basis: 100% !important; margin-bottom: 8px; }
          .admin-user-row select { flex: 1 !important; min-width: 100px !important; }
        }
      `}</style>

      <aside className="admin-sidebar" style={{ width: 220, background: "white", borderRight: "1px solid #e5e7eb", padding: "1.5rem 1rem", display: "flex", flexDirection: "column", gap: "0.5rem" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: "1.5rem" }}>
          <div style={{ width: 32, height: 32, borderRadius: 8, background: "#16a34a", display: "flex", alignItems: "center", justifyContent: "center" }}>
            <MapPin size={16} color="white" />
          </div>
          <span style={{ fontWeight: 700, fontSize: "1.1rem", color: "#16a34a" }}>evently</span>
          <RoleBadge />
        </div>
        <a href="/" style={{ padding: "0.6rem 0.75rem", borderRadius: 8, fontSize: "0.9rem", color: "#374151", textDecoration: "none" }}>Panel główny</a>
        <a href="/admin" style={{ padding: "0.6rem 0.75rem", borderRadius: 8, fontSize: "0.9rem", color: "#374151", textDecoration: "none" }}>Wydarzenia</a>
        <a href="/admin/uzytkownicy" style={{ padding: "0.6rem 0.75rem", borderRadius: 8, fontSize: "0.9rem", background: "#f0fdf4", color: "#16a34a", fontWeight: 600, textDecoration: "none" }}>Użytkownicy</a>
      </aside>

      <main className="admin-users-main" style={{ flex: 1, padding: "1.5rem", minWidth: 0 }}>
        <h1 style={{ fontSize: "1.5rem", fontWeight: 800, margin: "0 0 4px", color: "#111827" }}>Użytkownicy</h1>
        <p style={{ color: "#6b7280", fontSize: "0.9rem", margin: "0 0 1.5rem" }}>Logo, nazwa organizacji, e-mail i rola w jednym miejscu, bez przełączania się między zakładkami Supabase.</p>

        {loading ? (
          <p style={{ color: "#6b7280" }}>Ładowanie...</p>
        ) : error ? (
          <p style={{ color: "#ef4444" }}>{error}</p>
        ) : (
          <div style={{ background: "white", border: "1px solid #e5e7eb", borderRadius: 12, overflow: "hidden" }}>
            {users.map(u => {
              const current = ROLE_LABELS[u.role] || ROLE_LABELS.user
              const editing = pendingRole[u.id] !== undefined
              const isSelf = u.id === currentUserId
              return (
                <div key={u.id} className="admin-user-row" style={{ display: "flex", alignItems: "center", gap: 12, padding: "14px 16px", borderBottom: "1px solid #f3f4f6" }}>
                  <div className="admin-user-email-block" style={{ flex: 1, minWidth: 0, display: "flex", alignItems: "center", gap: 12 }}>
                    <Avatar url={u.avatar_url} label={u.organization_name || u.email} bg={current.bg} color={current.color} />
                    <div style={{ minWidth: 0, flex: 1 }}>
                      {/* Nazwa organizacji jest główną etykietą, a e-mail (login konta) drugorzędnym podpisem.
                          Konto bez nazwy pokazuje e-mail jako główną etykietę; organizator bez nazwy dostaje adnotację. */}
                      <Link
                        href={`/admin/organizator/${u.id}`}
                        style={{ fontSize: u.organization_name ? "0.95rem" : "0.9rem", fontWeight: u.organization_name ? 700 : 500, color: "#111827", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", display: "block", textDecoration: "none" }}
                        onMouseEnter={e => (e.currentTarget.style.textDecoration = "underline")}
                        onMouseLeave={e => (e.currentTarget.style.textDecoration = "none")}
                      >
                        {u.organization_name || u.email}
                      </Link>
                      {u.organization_name && (
                        <div style={{ fontSize: "0.78rem", color: "#6b7280", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{u.email}</div>
                      )}
                      {!u.organization_name && u.role === "organizer" && (
                        <div style={{ fontSize: "0.75rem", color: "#d97706" }}>brak nazwy organizacji w profilu</div>
                      )}
                      <div style={{ fontSize: "0.72rem", color: "#9ca3af" }}>Dołączył {fmtDate(u.created_at)}</div>
                    </div>
                  </div>
                  <span style={{ padding: "3px 10px", borderRadius: 20, fontSize: "0.75rem", fontWeight: 600, background: current.bg, color: current.color, flexShrink: 0 }}>
                    {current.label}
                  </span>
                  {isSelf ? (
                    <span style={{ fontSize: "0.75rem", color: "#9ca3af", flexShrink: 0 }}>
                      To Twoje konto — rolę zmienia inny administrator
                    </span>
                  ) : (
                    <>
                      <select
                        value={pendingRole[u.id] ?? u.role}
                        onChange={e => setPendingRole(prev => ({ ...prev, [u.id]: e.target.value }))}
                        style={{ padding: "6px 8px", borderRadius: 8, border: "1px solid #e5e7eb", fontSize: "0.8rem", background: "white", color: "#111827" }}
                      >
                        <option value="user">Użytkownik</option>
                        <option value="organizer">Organizator</option>
                        <option value="moderator">Moderator</option>
                        <option value="admin">Admin</option>
                      </select>
                      <button
                        onClick={() => handleSave(u.id)}
                        disabled={!editing || savingId === u.id}
                        style={{ padding: "6px 14px", borderRadius: 8, border: "none", background: editing ? "#16a34a" : "#e5e7eb", color: editing ? "white" : "#9ca3af", fontSize: "0.8rem", fontWeight: 600, cursor: editing ? "pointer" : "default", flexShrink: 0 }}
                      >
                        {savingId === u.id ? "Zapisywanie..." : "Zapisz"}
                      </button>
                    </>
                  )}
                </div>
              )
            })}
            {users.length === 0 && (
              <div style={{ padding: "2rem", textAlign: "center", color: "#9ca3af" }}>Brak użytkowników</div>
            )}
          </div>
        )}
      </main>
    </div>
  )
}