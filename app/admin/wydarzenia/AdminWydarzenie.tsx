"use client"

import { uploadEventImage } from "@/lib/uploadImage"
import { useState, useEffect, useRef } from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { supabase } from "@/lib/supabase"
import { safeUrl } from "@/lib/safeUrl"
import { safeTel } from "@/lib/safeTel"
import { cleanPriceNote } from "@/lib/formatPrice"
import dynamic from "next/dynamic"
const LocationPicker = dynamic(() => import("@/components/admin/LocationPicker"), { ssr: false })
import ImageUpload from "@/components/admin/ImageUpload"
import GalleryUpload, { GALLERY_MAX } from "@/components/admin/GalleryUpload"
import ScheduleEditor from "@/components/admin/ScheduleEditor"
import { classifySchedule, describeSchedule, type DateEntry } from "@/lib/scheduleType"
import { toggleBoldSelection } from "@/lib/eventFormat"
import { geocodeAddress } from "@/lib/geocodeAddress"
import { countryOptions, normalizeCountry, DEFAULT_COUNTRY } from "@/lib/countries"
import { revalidateHome } from "@/lib/revalidateHome"
import { findDuplicateCandidates, type DuplicateCandidate } from "@/lib/duplicateCandidates"

const CATEGORIES = ["festyny","kultura","muzyka","sport","targi","jedzenie"]
const CATEGORY_LABELS: Record<string,string> = {
  festyny:"🎪 Festyny", kultura:"🎭 Kultura", muzyka:"🎵 Muzyka", sport:"⚽ Sport", targi:"🏢 Targi/Biznes", jedzenie:"🍽️ Jedzenie"
}
const CATEGORY_COLORS: Record<string,string> = {
  festyny:"#f59e0b", kultura:"#7c3aed", muzyka:"#16a34a", sport:"#2563eb", targi:"#64748b", jedzenie:"#ec4899"
}

// Mapuje stare/legacy wartości kategorii z bazy na 4 docelowe kategorie
function normalizeCategory(raw: string | null | undefined): string {
  const c = (raw ?? "").toLowerCase().trim()
  if (c === "kultura" || c === "culture") return "kultura"
  if (c === "muzyka" || c === "music") return "muzyka"
  if (c === "sport") return "sport"
  if (c === "festyny" || c === "festiwal") return "festyny"
  if (c === "targi" || c === "biznes" || c === "business" || c === "fair") return "targi"
  if (c === "jedzenie" || c === "food" || c === "gastronomia" || c === "kulinaria" || c === "kulinarne") return "jedzenie"
  if (!c) return ""
  // family, technology, inne → festyny (rdzeń kategorii Evently)
  return "festyny"
}

// Zwraca dzisiejszą datę jako YYYY-MM-DD (do atrybutu min i porównań)
//
// UWAGA: nie liczyć tego przez toISOString(). setHours(0,0,0,0) ustawia
// północ w czasie LOKALNYM, ale toISOString() konwertuje na UTC — dla
// Polski (UTC+1/+2) to ZAWSZE cofa datę o jeden dzień, przez cały dzień,
// nie tylko wieczorem (lokalna północ = 22:00/23:00 poprzedniego dnia UTC).
// Ten sam bug złapany w components/EventDatesList.tsx — budujemy string
// ręcznie z lokalnych getFullYear/getMonth/getDate.
function localDateStr(d: Date): string {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, "0")
  const day = String(d.getDate()).padStart(2, "0")
  return `${y}-${m}-${day}`
}

function todayStr(): string {
  return localDateStr(new Date())
}

// Wyciąga datę (YYYY-MM-DD) i godzinę (HH:MM) wprost ze stringa timestampu
// zapisanego w bazie — BEZ przechodzenia przez new Date()/toISOString()/
// toTimeString(). Reszta apki (fmtClock w MobileEventDetail/EventPageClient)
// świadomie robi to tak samo, właśnie żeby uniknąć przeliczania stref —
// new Date() na timestampie bez offsetu i mieszanie UTC (data) z czasem
// lokalnym (godzina) z tego samego obiektu to dokładnie ten sam rodzaj
// błędu co w todayStr(), tylko w innym miejscu. To ścieżka EDYCJI — błąd
// tutaj może nadpisać poprawnie zapisane dane błędnymi przy zwykłym zapisie.
function splitStoredTimestamp(ts: string | null | undefined): { date: string; time: string } {
  if (!ts) return { date: "", time: "" }
  const s = String(ts)
  const date = s.slice(0, 10)
  const m = /[T ](\d{2}):(\d{2})/.exec(s)
  const time = m ? `${m[1]}:${m[2]}` : ""
  return { date, time }
}

// "2026-08-08" -> "8 sierpnia" (do opisu terminów)
const MONTHS_PL = ["stycznia","lutego","marca","kwietnia","maja","czerwca","lipca","sierpnia","września","października","listopada","grudnia"]
function isoToPl(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || "")
  if (!m) return iso
  return `${+m[3]} ${MONTHS_PL[+m[2]-1]}`
}

// Krótki opis (na kartę/listę) generowany z pełnego opisu — ucięty do ~160 znaków na całym słowie
function makeShort(desc: string, existing: string): string | null {
  const d = (desc || "").replace(/\s+/g, " ").trim()
  if (!d) return existing || null
  if (d.length <= 160) return d
  const cut = d.slice(0, 160)
  const sp = cut.lastIndexOf(" ")
  return (sp > 100 ? cut.slice(0, sp) : cut).trim() + "…"
}


const emptyForm = {
  title:"", slug:"", description:"", short_description:"",
  start_date:"", start_time:"", end_date:"", end_time:"",
  city:"Suwałki", address:"", venue_name:"", location_notes:"",
  country_code:DEFAULT_COUNTRY, postal_code:"",
  category:"", cover_image_url:"", ticket_url:"", website_url:"", photos_url:"", reservation_phone:"",
  image_url:"",
  gallery_urls:[] as string[],
  organizer_name:"", price_from:"0", price_currency:"PLN", price_note:"", is_free:true,
  latitude:"", longitude:"", status:"published",
  schedule:[] as {day:number;label:string;items:{time:string;title:string;description?:string}[]}[],
}

const SECTIONS = [
  { id:"basic", label:"Podstawowe", icon:"📋" },
  { id:"schedule", label:"Program", icon:"📅" },
  { id:"location", label:"Lokalizacja", icon:"📍" },
  { id:"media", label:"Zdjęcia i plakat", icon:"🖼️" },
  { id:"summary", label:"Podsumowanie", icon:"✅" },
]

export default function AdminWydarzenie({ eventId }: { eventId?: string }) {
  const router = useRouter()
    const [posterPreviewUrl, setPosterPreviewUrl] = useState("")
  const [form, setForm] = useState(emptyForm)
  const [dates, setDates] = useState<DateEntry[]>([{ date:"", from:"", to:"" }])
  const [section, setSection] = useState("basic")
  const [saving, setSaving] = useState(false)
  const [msg, setMsg] = useState("")
  // 2026-11-29 (B58): ostrzeżenie o możliwym duplikacie przy DODAWANIU nowego wydarzenia (nie przy edycji).
  // dupStatus pamięta, jakim przyciskiem zapisywano (szkic / publikacja), żeby "zapisz mimo to" zrobiło to samo.
  const [dupes, setDupes] = useState<DuplicateCandidate[] | null>(null)
  const [dupStatus, setDupStatus] = useState<string | undefined>(undefined)
  // 2026-09-29: licznik wyświetleń — tylko do wyświetlenia, nie edytowalne,
  // stąd osobny stan zamiast dokładania pola do `form`.
  const [viewCount, setViewCount] = useState<number | null>(null)
  const [geocoding, setGeocoding] = useState(false)
  const [scanning, setScanning] = useState(false)
  const [scanStatus, setScanStatus] = useState("")
  const [showPreview, setShowPreview] = useState(false)
  const [scanReviewed, setScanReviewed] = useState(false)
  const [improvingDesc, setImprovingDesc] = useState(false)
  const [improveError, setImproveError] = useState("")
  const [originalDescription, setOriginalDescription] = useState<string | null>(null)
  const [conciseVariant, setConciseVariant] = useState<string | null>(null)
  const [richVariant, setRichVariant] = useState<string | null>(null)
  const [currentVariant, setCurrentVariant] = useState<"concise" | "rich" | "original" | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const cameraRef = useRef<HTMLInputElement>(null)
  const descriptionRef = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    if (eventId) loadEvent(eventId)
  }, [eventId])

  // Terminy są źródłem prawdy dla dat; start_date/end_date wyliczamy z nich,
  // żeby reszta apki (karty, filtry, podgląd) czytała jak dotąd — bez migracji.
  function applyDates(next: DateEntry[]) {
    setDupes(null)
    setDates(next.length ? next : [{ date:"", from:"", to:"" }])
    const valid = next.filter(d => d.date).sort((a,b) => a.date.localeCompare(b.date))
    if (!valid.length) {
      setForm(p => ({ ...p, start_date:"", start_time:"", end_date:"", end_time:"" }))
      return
    }
    const first = valid[0]
    const last = valid[valid.length - 1]
    setForm(p => ({
      ...p,
      start_date: first.date,
      start_time: first.from || "",
      end_date: last.date,
      end_time: last.to || first.to || "",
    }))
  }

  // Odtwarza karty Terminów z zapisanych start_date/end_date (edycja + skan)
  function datesFromStartEnd(sd: string, st: string, ed: string, et: string): DateEntry[] {
    if (!sd) return [{ date:"", from:"", to:"" }]
    if (ed && ed !== sd) return [{ date: sd, from: st, to: "" }, { date: ed, from: "", to: et }]
    return [{ date: sd, from: st, to: et }]
  }

  async function loadEvent(id: string) {
    const { data } = await supabase.from("events").select("*").eq("id", id).single()
    if (!data) return
    setViewCount(typeof data.view_count === "number" ? data.view_count : 0)
  
    // Terminy czytamy z event_dates — to jest teraz źródło prawdy, nie start_date/end_date
    const { data: dateRows } = await supabase
      .from("event_dates")
      .select("date, start_time, end_time")
      .eq("event_id", id)
      .order("date", { ascending: true })
  
    const loadedDates: DateEntry[] = (dateRows && dateRows.length > 0)
      ? dateRows.map(r => ({
          date: r.date,
          from: r.start_time ? r.start_time.slice(0, 5) : "",
          to: r.end_time ? r.end_time.slice(0, 5) : "",
        }))
      : [{ date: "", from: "", to: "" }]
  
    const { date: sd, time: st } = splitStoredTimestamp(data.start_date)
    const { date: ed, time: et } = splitStoredTimestamp(data.end_date)
  
    setForm({
      title: data.title || "",
      slug: data.slug || "",
      description: data.description || "",
      short_description: data.short_description || "",
      start_date: sd,
      start_time: st,
      end_date: ed,
      end_time: et,
      city: data.city || "",
      address: data.address || "",
      venue_name: data.venue_name || "",
      country_code: normalizeCountry(data.country_code),
      postal_code: "",
      location_notes: data.location_notes || "",
      category: normalizeCategory(data.category),
      cover_image_url: data.cover_image_url || "",
      ticket_url: data.ticket_url || "",
      website_url: data.website_url || "",
      photos_url: data.photos_url || "",
      reservation_phone: data.reservation_phone || "",
      image_url: data.image_url || "",
      gallery_urls: Array.isArray(data.gallery_urls) ? data.gallery_urls : [],
      organizer_name: data.organizer_name || "",
      price_from: data.price_from?.toString() || "0",
      price_currency: data.price_currency === "EUR" ? "EUR" : "PLN",
      price_note: data.price_note || "",
      is_free: data.is_free ?? true,
      latitude: data.latitude?.toString() || "",
      longitude: data.longitude?.toString() || "",
      status: data.status || "published",
      schedule: data.schedule || [],
    })
    setDates(loadedDates)
  }


  const handleChange = (e: React.ChangeEvent<HTMLInputElement|HTMLTextAreaElement|HTMLSelectElement>) => {
    const { name, value, type } = e.target
    if (name === "title") setDupes(null)
    const checked = (e.target as HTMLInputElement).checked
    setForm(prev => ({
      ...prev,
      [name]: type === "checkbox" ? checked : value,
      // Slug podąża za tytułem TYLKO przy tworzeniu nowego wydarzenia.
      // Przy edycji istniejącego (eventId) zmiana tytułu (np. poprawka
      // literówki) nie może cichcem zmieniać adresu URL — łamałoby to
      // każdy udostępniony/zapisany link, a bez sufiksu czasowego (jak
      // w formularzu organizatora) dwa wydarzenia o tym samym tytule
      // dostałyby identyczny slug.
      ...(name === "title" && !eventId ? {
        slug: value.toLowerCase()
          .replace(/ą/g,"a").replace(/ę/g,"e").replace(/ó/g,"o")
          .replace(/ś/g,"s").replace(/ł/g,"l").replace(/ż/g,"z")
          .replace(/ź/g,"z").replace(/ć/g,"c").replace(/ń/g,"n")
          .replace(/\s+/g,"-").replace(/[^a-z0-9-]/g,"")
          + "-" + Date.now().toString(36)
      } : {}),
    }))
  }

  // Otacza zaznaczony fragment opisu znacznikami **pogrubienia** (albo je
  // zdejmuje, jeśli zaznaczenie jest już otoczone) i przywraca zaznaczenie
  // w textarea po re-renderze — ten sam mechanizm co w dodaj-wydarzenie/page.tsx,
  // dzięki toggleBoldSelection() w lib/eventFormat.tsx oba miejsca piszą
  // ten sam format znaczników, który linkify() jednolicie odczytuje.
  const handleBold = () => {
    const el = descriptionRef.current
    if (!el) return
    const result = toggleBoldSelection(form.description, el.selectionStart, el.selectionEnd)
    if (result.text === form.description) return // nic nie było zaznaczone
    setForm(prev => ({ ...prev, description: result.text }))
    requestAnimationFrame(() => {
      el.focus()
      el.setSelectionRange(result.start, result.end)
    })
  }

  const handleGeocode = async () => {
    if (!form.address && !form.city) return
    setGeocoding(true)
    try {
      const result = await geocodeAddress(form.address, form.city, { countryCode: form.country_code, postalCode: form.postal_code })
      if (!result) setMsg("Nie znaleziono tego adresu w wybranym kraju. Sprawdź kraj i pisownię, dodaj kod pocztowy albo wklej współrzędne.")
      if (result) {
        setForm(prev => {
          // Ten sam warunek co w formularzu publicznym: nadpisz Miasto
          // tylko gdy wygląda na "przypadkowe" (puste albo powtórzone
          // z adresu) — świadomie inne miasto zostaje nietknięte.
          const cityLooksUnconsidered =
            !prev.city.trim() ||
            (!!prev.address.trim() && prev.address.toLowerCase().includes(prev.city.trim().toLowerCase()))
          return {
            ...prev,
            latitude: parseFloat(result.lat).toFixed(6),
            longitude: parseFloat(result.lon).toFixed(6),
            ...(result.suggestedCity && result.suggestedCity !== prev.city && cityLooksUnconsidered
              ? { city: result.suggestedCity }
              : {}),
          }
        })
      }
    } catch (err: any) {
      setMsg(err?.message || "Nie udało się wyszukać lokalizacji.")
    }
    setGeocoding(false)
  }

  const handleImproveDescription = async () => {
    if (improvingDesc) return

    const manuallyEdited =
      originalDescription !== null &&
      form.description !== originalDescription &&
      form.description !== conciseVariant &&
      form.description !== richVariant

    const baseText = (originalDescription === null || manuallyEdited) ? form.description : originalDescription
    if (!baseText.trim()) return

    if (manuallyEdited) {
      setConciseVariant(null)
      setRichVariant(null)
      setCurrentVariant(null)
    }
    if (originalDescription === null || manuallyEdited) {
      setOriginalDescription(baseText)
    }

    // Cykl: (nic/oryginał) -> zwięzła -> bogata -> oryginał -> zwięzła -> ...
    const nextVariant: "concise" | "rich" | "original" =
      (currentVariant === null || currentVariant === "original" || manuallyEdited) ? "concise"
      : currentVariant === "concise" ? "rich"
      : "original"

    if (nextVariant === "original") {
      setForm(prev => ({ ...prev, description: baseText }))
      setCurrentVariant("original")
      return
    }

    const cached = nextVariant === "concise" ? (manuallyEdited ? null : conciseVariant) : (manuallyEdited ? null : richVariant)
    if (cached) {
      setForm(prev => ({ ...prev, description: cached }))
      setCurrentVariant(nextVariant)
      return
    }

    setImprovingDesc(true)
    setImproveError("")
    try {
      const res = await fetch("/api/improve-description", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: baseText, style: nextVariant }),
      })
      const data = await res.json()
      if (!res.ok || data.error) {
        setImproveError(data.error || `Błąd serwera (${res.status})`)
      } else if (data.description) {
        setForm(prev => ({ ...prev, description: data.description }))
        setCurrentVariant(nextVariant)
        if (nextVariant === "concise") setConciseVariant(data.description)
        else setRichVariant(data.description)
      } else {
        setImproveError("Pusta odpowiedź od AI")
      }
    } catch {
      setImproveError("Błąd połączenia z serwerem")
    }
    setImprovingDesc(false)
  }

  const improveButtonLabel = improvingDesc
    ? "Poprawiam..."
    : currentVariant === "concise"
    ? "✨ Spróbuj bogatszy styl"
    : currentVariant === "rich"
    ? "📝 Pokaż oryginał"
    : currentVariant === "original"
    ? "✨ Wersja zwięzła"
    : "✨ Ulepsz opis AI"

  const compressImage = (file: File): Promise<{base64:string;mediaType:string}> => {
    return new Promise((resolve) => {
      const reader = new FileReader()
      reader.onload = (e) => {
        const img = new Image()
        img.onload = () => {
          const MAX = 1200
          let { width, height } = img
          if (width > MAX || height > MAX) {
            if (width > height) { height = Math.round(height * MAX / width); width = MAX }
            else { width = Math.round(width * MAX / height); height = MAX }
          }
          const canvas = document.createElement("canvas")
          canvas.width = width; canvas.height = height
          canvas.getContext("2d")!.drawImage(img, 0, 0, width, height)
          const compressed = canvas.toDataURL("image/jpeg", 0.8)
          resolve({ base64: compressed.split(",")[1], mediaType: "image/jpeg" })
        }
        img.src = e.target!.result as string
      }
      reader.readAsDataURL(file)
    })
  }

  const handleScan = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    const localPreview = URL.createObjectURL(file)
    setPosterPreviewUrl(localPreview)
    setScanning(true)
    setScanStatus("Analizuję plakat...")
    setScanReviewed(false)

    // Wgraj oryginalny plik do Supabase Storage równolegle ze skanowaniem AI —
    // żeby zeskanowany plakat automatycznie stał się plakatem/zdjęciem eventu
    const uploadPromise = (async () => {
      try {
        // Dozwolone tylko jpeg/png/webp (tak jak w buckecie); inny typ = brak wgrania, skan i tak działa.
        if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) return null
        const res = await uploadEventImage(file, file.type)
        return "url" in res ? res.url : null
      } catch {
        return null
      }
    })()

    try {
      const { base64, mediaType } = await compressImage(file)
      const res = await fetch("/api/scan-poster", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ imageBase64: base64, mediaType }),
      })
      const data = await res.json()
      if (data.error) { setScanStatus("Błąd: " + data.error) }
      else {
        const uploadedUrl = await uploadPromise
        setForm(prev => ({
          ...prev,
          title: data.title || prev.title,
          // Tak samo jak przy ręcznym wpisywaniu tytułu — slug zmienia
          // się tylko dla nowego wydarzenia, nigdy przy edycji istniejącego.
          slug: !eventId
            ? (data.title || "").toLowerCase()
              .replace(/ą/g,"a").replace(/ę/g,"e").replace(/ó/g,"o")
              .replace(/ś/g,"s").replace(/ł/g,"l").replace(/ż/g,"z")
              .replace(/ź/g,"z").replace(/ć/g,"c").replace(/ń/g,"n")
              .replace(/\s+/g,"-").replace(/[^a-z0-9-]/g,"")
              + "-" + Date.now().toString(36)
            : prev.slug,
          city: data.city || prev.city,
          address: data.address || prev.address,
          venue_name: data.venue_name || prev.venue_name,
          start_date: data.start_date || prev.start_date,
          start_time: data.start_time || prev.start_time,
          end_date: data.end_date || prev.end_date,
          end_time: data.end_time || prev.end_time,
          description: data.description || prev.description,
          short_description: data.short_description || prev.short_description,
          organizer_name: data.organizer_name || prev.organizer_name,
          category: data.category ? normalizeCategory(data.category) : prev.category,
          is_free: data.is_free ?? prev.is_free,
          price_from: data.price_from?.toString() || prev.price_from,
          reservation_phone: data.reservation_phone || prev.reservation_phone,
          image_url: uploadedUrl || prev.image_url,
          cover_image_url: prev.cover_image_url || uploadedUrl || prev.cover_image_url,
          schedule: data.schedule?.length
            ? (() => {
                const days: Record<number,any[]> = {}
                data.schedule.forEach((item: any) => {
                  const d = item.day || 1
                  if (!days[d]) days[d] = []
                  days[d].push({ time: item.time, title: item.title, description: item.description })
                })
                return Object.entries(days).map(([d, items]) => ({
                  day: Number(d), label: `Dzień ${d}`, items
                }))
              })()
            : prev.schedule,
        }))
        // Zasil karty Terminów z tego, co odczytał skaner — pełna lista
        // wykrytych dat, nie tylko pierwsza/ostatnia
        if (Array.isArray(data.dates) && data.dates.length > 0) {
          setDates(data.dates.map((d: any) => ({
            date: d.date || "",
            from: d.start_time || "",
            to: d.end_time || "",
          })))
        } else if (data.start_date) {
          // fallback dla starszych odpowiedzi API bez pola dates
          setDates(datesFromStartEnd(data.start_date, data.start_time || "", data.end_date || "", data.end_time || ""))
        }
        setScanStatus(uploadedUrl
          ? "✅ Formularz wypełniony automatycznie, plakat zapisany"
          : "✅ Formularz wypełniony (plakat nie zapisał się — wgraj go ręcznie w zakładce Zdjęcia)")
        const cleanAddress = (data.address || "").replace(/ul\.\s*/gi,"").trim()
        // Brak ulicy na plakacie (plac, rynek, park): szukaj po nazwie miejsca, nie tylko po mieście.
        const geoStreet = cleanAddress || (typeof data.venue_name === "string" ? data.venue_name.trim() : "")
        if (cleanAddress || data.city) {
          await fetch("/api/geocode?q=" + encodeURIComponent([geoStreet, data.city].filter(Boolean).join(", ")))
            .then(r => r.json())
            .then(d => { if (d[0]) setForm(prev => ({ ...prev, latitude: parseFloat(d[0].lat).toFixed(6), longitude: parseFloat(d[0].lon).toFixed(6) })) })
            .catch(() => {})
        }
      }
    } catch { setScanStatus("Błąd połączenia z AI") }
    setScanning(false)
    if (e.target) e.target.value = ""
  }

  const handleSave = async (statusOverride?: string, skipDup = false) => {
    // Walidacja: przynajmniej JEDEN termin z serii musi być w przyszłości —
    // nie blokujemy publikacji, jeśli tylko PIERWSZY termin (form.start_date)
    // już minął, bo eventy cykliczne w trakcie sezonu mają to normalnie
    // (część terminów już się odbyła, kolejne wciąż nadchodzą).
    if (statusOverride !== "draft") {
      const validDates = dates.filter(d => d.date)
      const hasUpcoming = validDates.some(d => d.date >= todayStr())
      if (validDates.length > 0 && !hasUpcoming) {
        setMsg("Błąd: Wszystkie terminy tego wydarzenia są już z przeszłości")
        setSection("basic")
        return
      }
    }
    if (statusOverride !== "draft" && form.end_date && form.start_date && form.end_date < form.start_date) {
      setMsg("Błąd: Data zakończenia nie może być wcześniejsza niż rozpoczęcia")
      setSection("basic")
      return
    }
    // Walidacja: każdy termin z wypełnioną datą musi mieć też godzinę rozpoczęcia —
    // bez tego zapisywało się po cichu jako północ (00:00), dając eventy z błędną
    // godziną w panelu bez żadnego ostrzeżenia. To jest fix na przyszłość dla bugu
    // "brakujące start_time" znalezionego 2026-08-09.
    if (statusOverride !== "draft") {
      const missingTime = dates.some(d => d.date && !d.from)
      if (missingTime) {
        setMsg("Błąd: Każdy termin z ustawioną datą musi mieć też godzinę \"Od\"")
        setSection("basic")
        return
      }
    }
    if (form.reservation_phone.trim() && !safeTel(form.reservation_phone)) {
      setMsg("Błąd: Numer telefonu wygląda nieprawidłowo (cyfry, np. 600 123 456 albo +48 600 123 456)")
      setSection("basic")
      return
    }
    // B58: ostrzeżenie o duplikacie (tylko nowe wydarzenie). To tylko ostrzeżenie, decyzja zostaje po stronie
    // admina; błąd zapytania nie blokuje zapisu. Opis zasad: lib/duplicateCandidates.ts.
    if (!eventId && !skipDup) {
      setSaving(true)
      setMsg("Sprawdzam duplikaty...")
      const myLat = form.latitude ? parseFloat(form.latitude) : NaN
      const myLon = form.longitude ? parseFloat(form.longitude) : NaN
      const found = await findDuplicateCandidates(
        form.title,
        dates.filter(d => d.date).map(d => d.date),
        { lat: Number.isFinite(myLat) ? myLat : null, lon: Number.isFinite(myLon) ? myLon : null, city: form.city || "" },
        "staff"
      )
      if (found.length > 0) {
        setDupes(found)
        setDupStatus(statusOverride)
        setMsg("")
        setSaving(false)
        window.scrollTo({ top: 0, behavior: "smooth" })
        return
      }
    }
    setDupes(null)
    setSaving(true)
    setMsg("Zapisywanie...")
    const start = form.start_date && form.start_time ? form.start_date + "T" + form.start_time : form.start_date
    const end = form.end_date && form.end_time ? form.end_date + "T" + form.end_time : (form.end_date || null)
    const shortDesc = makeShort(form.description, form.short_description)
    const payload = {
      title: form.title, slug: form.slug,
      description: form.description || null,
      short_description: shortDesc,
      start_date: start, end_date: end,
      city: form.city, address: form.address || null,
      venue_name: form.venue_name || null,
      country_code: form.country_code,
      location_notes: form.location_notes || null,
      category: form.category,
      cover_image_url: form.cover_image_url || null,
      image_url: form.image_url || null,
      gallery_urls: (form.gallery_urls || []).slice(0, GALLERY_MAX),
      ticket_url: safeUrl(form.ticket_url),
      website_url: safeUrl(form.website_url),
      photos_url: safeUrl(form.photos_url),
      reservation_phone: safeTel(form.reservation_phone),
      organizer_name: form.organizer_name || null,
      is_free: form.is_free,
      price_from: form.is_free ? null : (parseFloat(form.price_from) || null),
      price_currency: form.is_free ? "PLN" : (form.price_currency === "EUR" ? "EUR" : "PLN"),
      price_note: form.is_free ? null : cleanPriceNote(form.price_note),
      latitude: form.latitude ? parseFloat(form.latitude) : null,
      longitude: form.longitude ? parseFloat(form.longitude) : null,
      status: statusOverride || form.status,
      schedule: form.schedule,
    }
    const scheduleType = classifySchedule(dates)
    const payloadWithType = { ...payload, schedule_type: scheduleType }

    // created_by tylko przy TWORZENIU nowego wydarzenia — dzięki temu badge
    // "Admin"/"Organizator" na liście da się kliknąć i zobaczyć kto je dodał.
    // Przy EDYCJI świadomie tego nie ruszamy: jeśli admin poprawia wydarzenie
    // dodane wcześniej przez organizatora, własność (created_by) ma zostać
    // przy oryginalnym autorze, nie przeskoczyć na edytującego admina.
    let insertPayload: typeof payloadWithType & { created_by?: string | null } = payloadWithType
    if (!eventId) {
      const { data: { user } } = await supabase.auth.getUser()
      insertPayload = { ...payloadWithType, created_by: user?.id || null }
    }

    const { data: savedEvent, error } = eventId
      ? await supabase.from("events").update(payloadWithType).eq("id", eventId).select("id").single()
      : await supabase.from("events").insert([insertPayload]).select("id").single()

    if (error) {
      setMsg("Błąd: " + error.message)
      setSaving(false)
      return
    }

    const savedEventId = savedEvent?.id || eventId
    const validDates = dates.filter(d => d.date)

    if (savedEventId && validDates.length > 0) {
      // 2026-09-28: usuń-i-wstaw przez jedną transakcyjną funkcję
      // (replace_event_dates) zamiast dwóch osobnych zapytań — patrz
      // ten sam komentarz w dodaj-wydarzenie/page.tsx.
      const rows = validDates.map(d => ({
        date: d.date,
        start_time: d.from || null,
        end_time: d.to || null,
        starts_at: d.from ? `${d.date}T${d.from}:00` : `${d.date}T00:00:00`,
      }))

      const { error: datesError } = await supabase.rpc("replace_event_dates", {
        p_event_id: savedEventId,
        p_dates: rows,
      })
      if (datesError) {
        setMsg("Błąd zapisu terminów: " + datesError.message)
        setSaving(false)
        return
      }
    }

    setMsg(statusOverride === "published" ? "✅ Opublikowano!" : "✅ Zapisano szkic!")
    // Tylko publikacja zmienia to, co widać na stronie głównej — szkic
    // nie jest tam nigdy widoczny, nie ma czego odświeżać.
    if (statusOverride === "published") revalidateHome()
    setTimeout(() => { router.push("/admin") }, 1500)
    setSaving(false)
  }
  
  const formatDate = (date: string, time: string) => {
    if (!date) return null
    try {
      const d = new Date(date + (time ? "T" + time : ""))
      return d.toLocaleDateString("pl-PL", { day:"numeric", month:"long", year:"numeric" }) + (time ? `, ${time}` : "")
    } catch { return date }
  }


  const sidebarW = 200
  const previewW = 320
  const stepIndex = Math.max(0, SECTIONS.findIndex(s => s.id === section))
  // Na wąskim ekranie chowamy panele boczne i rozciągamy formularz na całość.

  return (
    <div style={{ display:"flex", minHeight:"100vh", background:"#f8fafc", fontFamily:"system-ui, sans-serif" }}>
<style>{`
  @media (max-width: 1100px) {
    html, body { overflow-x: hidden !important; }
    .admin-sidebar, .admin-preview { display: none !important; }
    .admin-main { margin-left: 0 !important; margin-right: 0 !important; padding-bottom: calc(80px + env(safe-area-inset-bottom)) !important; overflow-x: hidden !important; max-width: 100vw !important; }
        .admin-pills { display: flex !important; }
        .admin-main [style*="grid"] { grid-template-columns: 1fr !important; }
        .admin-header-actions { display: none !important; }
        .admin-scanner { flex-direction: column !important; align-items: stretch !important; gap: 10px !important; margin: 16px !important; }
        .admin-scanner > button { width: 100% !important; }
        .admin-main .admin-terminy { grid-template-columns: 1fr 1fr !important; }
        .admin-preview-btn { display: flex !important; }
        .admin-preview.show { display: block !important; width: 100% !important; z-index: 50 !important; }
        .admin-preview-close { display: flex !important; }
        .admin-progress { display: block !important; }
  }
`}</style>

      {/* LEWE MENU */}
      <aside className="admin-sidebar" style={{ width:sidebarW, background:"white", borderRight:"1px solid #e5e7eb", display:"flex", flexDirection:"column", position:"fixed", top:0, left:0, bottom:0, zIndex:10 }}>
        
        {/* Logo */}
        <div style={{ padding:"20px 16px", borderBottom:"1px solid #f3f4f6", display:"flex", alignItems:"center", gap:10 }}>
          <div style={{ width:32, height:32, background:"#16a34a", borderRadius:8, display:"flex", alignItems:"center", justifyContent:"center", fontSize:16 }}>📍</div>
          <span style={{ fontWeight:700, fontSize:16, color:"#16a34a" }}>evently</span>
        </div>

        {/* Powrót */}
        <Link href="/admin" style={{ display:"flex", alignItems:"center", gap:8, padding:"12px 16px", borderBottom:"1px solid #f3f4f6", color:"#6b7280", fontSize:13, textDecoration:"none" }}>
          ← Lista wydarzeń
        </Link>

        {/* Sekcje */}
        <nav style={{ padding:"12px 8px", flex:1 }}>
          {SECTIONS.map(s => (
            <button key={s.id} onClick={() => setSection(s.id)} style={{
              display:"flex", alignItems:"center", gap:10, width:"100%", padding:"10px 12px",
              borderRadius:8, border:"none", cursor:"pointer", fontSize:13, textAlign:"left", marginBottom:2,
              background: section === s.id ? "#f0fdf4" : "transparent",
              color: section === s.id ? "#16a34a" : "#374151",
              fontWeight: section === s.id ? 600 : 400,
              borderLeft: section === s.id ? "3px solid #16a34a" : "3px solid transparent",
            }}>
              <span>{s.icon}</span>
              <span>{s.label}</span>
            </button>
          ))}
        </nav>

        {/* Status info */}
        <div style={{ padding:"12px 16px", borderTop:"1px solid #f3f4f6" }}>
          <label htmlFor="status" style={{ fontSize:11, color:"#9ca3af", marginBottom:4, display:"block" }}>Status</label>
          <select id="status" name="status" value={form.status} onChange={handleChange} style={{ width:"100%", padding:"6px 8px", border:"1px solid #e5e7eb", borderRadius:6, fontSize:12, color:"#374151" }}>
            <option value="published">Opublikowane</option>
            <option value="draft">Szkic</option>
          </select>
        </div>
      </aside>

      {/* ŚRODEK: FORMULARZ */}
      <main className="admin-main" style={{ marginLeft:sidebarW, marginRight:previewW, flex:1, minHeight:"100vh", background:"#f8fafc" }}>
        {/* PIGUŁKI SEKCJI — tylko mobile */}
        <div className="admin-pills" style={{ display:"none", gap:8, overflowX:"auto", padding:"12px 16px", borderBottom:"1px solid #e5e7eb", background:"white", position:"sticky", top:0, zIndex:6, WebkitOverflowScrolling:"touch" }}>
          {SECTIONS.map(s => (
            <button key={s.id} onClick={() => setSection(s.id)} style={{
              display:"flex", alignItems:"center", gap:6, padding:"8px 14px", borderRadius:999,
              border:"1px solid", whiteSpace:"nowrap", fontSize:13, cursor:"pointer", flexShrink:0,
              background: section === s.id ? "#16a34a" : "white",
              color: section === s.id ? "white" : "#374151",
              borderColor: section === s.id ? "#16a34a" : "#e5e7eb",
              fontWeight: section === s.id ? 600 : 400,
            }}>
              <span>{s.icon}</span>
              <span>{s.label}</span>
            </button>
          ))}
        </div>

        {/* Pasek postępu — tylko mobile */}
        <div className="admin-progress" style={{ display:"none", padding:"12px 16px 0", background:"white" }}>
          <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center", marginBottom:6 }}>
            <span style={{ fontSize:12, color:"#374151", fontWeight:600 }}>Krok {stepIndex+1} z {SECTIONS.length}</span>
            <span style={{ fontSize:12, color:"#9ca3af" }}>{SECTIONS[stepIndex].label}</span>
          </div>
          <div style={{ height:4, background:"#e5e7eb", borderRadius:999 }}>
            <div style={{ height:4, width:`${(stepIndex+1)/SECTIONS.length*100}%`, background:"#16a34a", borderRadius:999, transition:"width .2s" }} />
          </div>
        </div>

        {/* Header */}
        <div style={{ padding:"20px 32px 16px", borderBottom:"1px solid #e5e7eb", background:"white", position:"sticky", top:0, zIndex:5, display:"flex", alignItems:"center", justifyContent:"space-between" }}>
          <div>
            <h1 style={{ margin:0, fontSize:18, fontWeight:700, color:"#111827" }}>
              {eventId ? "Edytuj wydarzenie" : "Dodaj wydarzenie"}
              {eventId && viewCount !== null && (
                <span style={{ marginLeft:10, fontSize:13, fontWeight:500, color:"#6b7280" }}>
                  · 👁 {viewCount} {viewCount === 1 ? "wyświetlenie" : viewCount < 5 ? "wyświetlenia" : "wyświetleń"}
                </span>
              )}
            </h1>
            {msg && <p style={{ margin:"4px 0 0", fontSize:13, color: msg.includes("Błąd") ? "#ef4444" : "#16a34a" }}>{msg}</p>}
          </div>
          <div className="admin-header-actions" style={{ display:"flex", gap:10 }}>
            <button onClick={() => handleSave("draft")} disabled={saving} style={{ padding:"9px 18px", border:"1px solid #e5e7eb", borderRadius:8, background:"white", fontSize:13, color:"#374151", cursor:"pointer", fontWeight:500 }}>
              💾 Zapisz szkic
            </button>
            <button onClick={() => handleSave("published")} disabled={saving || !form.title || !form.start_date} style={{
              padding:"9px 18px", border:"none", borderRadius:8, fontSize:13, fontWeight:600, cursor:"pointer",
              background: (!form.title || !form.start_date) ? "#d1fae5" : "#16a34a",
              color: (!form.title || !form.start_date) ? "#6b7280" : "white",
            }}>
              🚀 Opublikuj wydarzenie
            </button>
          </div>
          <button className="admin-preview-btn" onClick={() => setShowPreview(true)} style={{ display:"none", alignItems:"center", gap:6, padding:"8px 14px", border:"1px solid #e5e7eb", borderRadius:999, background:"white", fontSize:13, fontWeight:500, color:"#374151", cursor:"pointer" }}>
            👁 Podgląd
          </button>
        </div>

        {/* B58: ostrzeżenie o możliwym duplikacie (tylko przy dodawaniu nowego wydarzenia) */}
        {dupes && dupes.length > 0 && (
          <div role="alert" style={{ margin:"20px 32px 0", background:"#fffbeb", border:"1px solid #fcd34d", borderRadius:12, padding:"14px 16px" }}>
            <p style={{ margin:"0 0 10px", fontWeight:700, fontSize:14, color:"#92400e" }}>
              ⚠️ {dupes.length === 1 ? "Takie wydarzenie już jest w Evently" : "Podobne wydarzenia już są w Evently"}
            </p>
            <div style={{ display:"flex", flexDirection:"column", gap:8 }}>
              {dupes.map(d => {
                const thumb = d.image_url || d.cover_image_url
                const statusLabel = d.status === "published" ? "Opublikowane" : d.status === "pending" ? "Oczekujące" : d.status === "draft" ? "Szkic" : d.status
                return (
                  <div key={d.id} style={{ display:"flex", alignItems:"center", gap:12, background:"white", border:"1px solid #fde68a", borderRadius:10, padding:"8px 10px" }}>
                    {thumb
                      ? <img src={thumb} alt="" width={48} height={48} style={{ width:48, height:48, objectFit:"cover", borderRadius:8, flexShrink:0 }} />
                      : <div style={{ width:48, height:48, borderRadius:8, background:"#f3f4f6", flexShrink:0 }} />}
                    <div style={{ flex:1, minWidth:0 }}>
                      <div style={{ fontWeight:600, fontSize:14, color:"#111827", overflow:"hidden", textOverflow:"ellipsis", whiteSpace:"nowrap" }}>{d.title}</div>
                      <div style={{ fontSize:12, color:"#6b7280", overflow:"hidden", textOverflow:"ellipsis", whiteSpace:"nowrap" }}>
                        {[statusLabel, d.city, d.venue_name].filter(Boolean).join(" · ")}
                      </div>
                    </div>
                    <a href={`/admin/wydarzenia?id=${d.id}`} target="_blank" rel="noopener noreferrer"
                      style={{ fontSize:13, fontWeight:600, color:"#16a34a", textDecoration:"none", whiteSpace:"nowrap", padding:"6px 4px" }}>
                      Otwórz ↗
                    </a>
                  </div>
                )
              })}
            </div>
            <p style={{ margin:"12px 0", fontSize:13, color:"#78350f", lineHeight:1.5 }}>
              Jeśli to to samo wydarzenie, nie dodawaj go drugi raz (otwórz istniejące i je popraw). Jeśli inne (np. inna godzina albo miejsce), zapisz mimo to.
            </p>
            <div style={{ display:"flex", gap:8, flexWrap:"wrap" }}>
              <button type="button" onClick={() => setDupes(null)}
                style={{ padding:"9px 16px", background:"white", border:"1px solid #e5e7eb", borderRadius:8, cursor:"pointer", fontWeight:600, fontSize:13, color:"#374151" }}>
                Wróć do formularza
              </button>
              <button type="button" disabled={saving} onClick={() => handleSave(dupStatus, true)}
                style={{ padding:"9px 16px", background:"#16a34a", color:"white", border:"none", borderRadius:8, cursor:"pointer", fontWeight:600, fontSize:13, opacity: saving ? 0.7 : 1 }}>
                To inne wydarzenie, zapisz mimo to
              </button>
            </div>
          </div>
        )}

        {/* Skaner AI */}
        <div className="admin-scanner" style={{ margin:"20px 32px", background:"#f0fdf4", border:"1.5px dashed #16a34a", borderRadius:12, padding:"14px 20px", display:"flex", alignItems:"center", justifyContent:"space-between" }}>
          <div>
            <div style={{ fontWeight:600, fontSize:14, color:"#16a34a", marginBottom:2 }}>🤖 Skanuj plakat AI</div>
            <div style={{ fontSize:12, color:"#6b7280" }}>Prześlij plakat, a AI automatycznie wypełni pola</div>
            {scanStatus && <div style={{ fontSize:12, color: scanStatus.startsWith("✅") ? "#16a34a" : "#ef4444", marginTop:4 }}>{scanStatus}</div>}
            {scanStatus?.startsWith("✅") && posterPreviewUrl && (
  <div style={{marginTop:8, position:"relative", display:"inline-block"}}>
    <img 
      src={posterPreviewUrl} 
      alt="Plakat"
      style={{height:80, borderRadius:8, cursor:"pointer", border:"2px solid #16a34a"}}
      onClick={() => window.open(posterPreviewUrl, "_blank")}
    />
    <div style={{fontSize:11, color:"#16a34a", marginTop:4, textAlign:"center"}}>
      👆 Kliknij aby zobaczyć pełny plakat
    </div>
  </div>
)}
          </div>
          <button onClick={() => inputRef.current?.click()} disabled={scanning} style={{ padding:"9px 20px", background:"#16a34a", border:"none", borderRadius:8, fontSize:13, color:"white", cursor:"pointer", fontWeight:600 }}>
            {scanning ? "Analizuje..." : "Skanuj plakat AI"}
          </button>
        </div>
        <input ref={inputRef} type="file" onChange={handleScan} style={{ display:"none" }} />
        <input ref={cameraRef} type="file" capture="environment" onChange={handleScan} style={{ display:"none" }} />

        {/* Zawartość sekcji */}
        <div style={{ padding:"0 32px 40px" }}>

          {/* PODSTAWOWE */}
          {section === "basic" && (
            <div style={{ display:"flex", flexDirection:"column", gap:20 }}>
              {scanStatus.startsWith("✅") && !scanReviewed && (
                <div style={{ display:"flex", gap:12, alignItems:"flex-start", background:"#fffbeb", border:"1px solid #fde68a", borderRadius:10, padding:"12px 14px" }}>
                  <span style={{ fontSize:18, lineHeight:1 }}>🔍</span>
                  <div style={{ flex:1 }}>
                    <div style={{ fontSize:13, fontWeight:600, color:"#b45309", marginBottom:2 }}>AI wypełniło formularz — sprawdź i popraw</div>
                    <div style={{ fontSize:12, color:"#92400e", lineHeight:1.5 }}>Przejrzyj pola, zwłaszcza daty, godziny i pisownię — AI mogło coś przeczytać źle.</div>
                    <button type="button" onClick={() => setScanReviewed(true)} style={{ marginTop:8, padding:"6px 12px", border:"1px solid #f59e0b", borderRadius:8, background:"white", color:"#b45309", fontSize:12, fontWeight:600, cursor:"pointer" }}>OK, sprawdziłem</button>
                  </div>
                </div>
              )}
              <SectionTitle>Podstawowe informacje</SectionTitle>

              <Field label="Nazwa wydarzenia *" htmlFor="title">
                <input id="title" name="title" value={form.title} onChange={handleChange} placeholder="np. Dni Suwałk 2026" required style={inp} maxLength={100} />
                <Counter cur={form.title.length} max={100} />
              </Field>

              <div style={{ display:"grid", gridTemplateColumns:"1fr 1fr", gap:16 }}>
                <Field label="Kategoria *" htmlFor="category">
                  <select id="category" name="category" value={form.category} onChange={handleChange} required style={inp}>
                    <option value="" disabled>Wybierz kategorię...</option>
                    {CATEGORIES.map(c => <option key={c} value={c}>{CATEGORY_LABELS[c]}</option>)}
                  </select>
                </Field>
                <Field label="Organizator" htmlFor="organizer_name">
                  <input id="organizer_name" name="organizer_name" value={form.organizer_name} onChange={handleChange} placeholder="np. Urząd Miasta Suwałki" style={inp} />
                </Field>
              </div>

              {/* TERMINY — źródło prawdy dla dat */}
              <Field label="Terminy *">
                <div style={{ fontSize:12, color:"#9ca3af", lineHeight:1.5, margin:"0 0 12px" }}>
                  Jeden termin albo kilka dni — każdy dzień jako osobny termin. Apka rozpozna, czy to impreza jedno- czy kilkudniowa. Godzina "Od" jest wymagana przy publikowaniu.
                </div>
                {dates.map((en, i) => {
                  const isPast = en.date && en.date < todayStr()
                  return (
                  <div key={i} style={{ background: isPast ? "#f9fafb" : "white", border: isPast ? "1px solid #e5e7eb" : "1px solid #e5e7eb", borderRadius:10, padding:12, marginBottom:10, opacity: isPast ? 0.7 : 1 }}>
                    <div style={{ display:"flex", alignItems:"center", justifyContent:"space-between", marginBottom:10 }}>
                      <span style={{ fontSize:11, fontWeight:700, color:"#9ca3af", letterSpacing:"0.04em", textTransform:"uppercase" }}>
                        Termin {i+1}
                        {isPast && <span style={{ marginLeft:8, color:"#ef4444", fontWeight:700 }}>· JUŻ MINĄŁ</span>}
                      </span>
                      <button type="button" disabled={dates.length === 1}
                        aria-label={`Usuń termin ${i + 1}`}
                        onClick={() => applyDates(dates.filter((_, j) => j !== i))}
                        style={{ border:"none", background:"none", color: dates.length === 1 ? "#e5e7eb" : "#ef4444", fontSize:16, cursor: dates.length === 1 ? "default" : "pointer", padding:"2px 4px", lineHeight:1 }}>✕</button>
                    </div>
                    <label htmlFor={`admin-date-${i}`} style={{ fontSize:11, color:"#9ca3af", marginBottom:4, display:"block" }}>Data</label>
                    <input id={`admin-date-${i}`} type="date" min={todayStr()} value={en.date}
                      onChange={e => applyDates(dates.map((d, j) => j === i ? { ...d, date: e.target.value } : d))} style={inp} />
                    <div className="admin-terminy" style={{ display:"grid", gridTemplateColumns:"1fr 1fr", gap:8, marginTop:8 }}>
                      <div>
                        <label htmlFor={`admin-time-from-${i}`} style={{ fontSize:11, color: en.date && !en.from ? "#ef4444" : "#9ca3af", marginBottom:4, fontWeight: en.date && !en.from ? 700 : 400, display:"block" }}>Od godziny {en.date && !en.from ? "*" : ""}</label>
                        <input id={`admin-time-from-${i}`} type="time" value={en.from}
                          onChange={e => applyDates(dates.map((d, j) => j === i ? { ...d, from: e.target.value } : d))}
                          style={en.date && !en.from ? { ...inp, borderColor:"#ef4444" } : inp} />
                      </div>
                      <div>
                        <label htmlFor={`admin-time-to-${i}`} style={{ fontSize:11, color:"#9ca3af", marginBottom:4, display:"block" }}>Do godziny</label>
                        <input id={`admin-time-to-${i}`} type="time" value={en.to}
                          onChange={e => applyDates(dates.map((d, j) => j === i ? { ...d, to: e.target.value } : d))} style={inp} />
                      </div>
                      </div>
                  </div>
                  )
                })}
                <button type="button"
                  onClick={() => applyDates([...dates, { date:"", from: dates[dates.length-1]?.from || "", to: dates[dates.length-1]?.to || "" }])}
                  style={{ width:"100%", padding:13, border:"1.5px dashed #cbd5e1", borderRadius:10, background:"white", color:"#6b7280", fontSize:14, cursor:"pointer" }}>
                  + Dodaj termin
                </button>
                {(() => {
  const info = describeSchedule(dates)
  if (!info) return null
  const warn = info.scheduleType === "recurring"
  return (
    <div style={{ marginTop:14, padding:"13px 15px", borderRadius:10, background: warn ? "#fffbeb" : "#f0fdf4", border:`1px solid ${warn ? "#fde68a" : "#bbf7d0"}`, fontSize:13, lineHeight:1.5 }}>
      <span style={{ fontWeight:700, color: warn ? "#b45309" : "#16a34a", display:"block", marginBottom:3 }}>{info.kind}</span>
      <span style={{ color: warn ? "#92400e" : "#15803d" }}>{info.what}</span>
    </div>
  )
})()}
              </Field>

              <div>
                <div style={{ display:"flex", alignItems:"center", justifyContent:"space-between", marginBottom:6 }}>
                  <label htmlFor="description" style={{ fontSize:13, fontWeight:500, color:"#374151" }}>Opis wydarzenia</label>
                  <div style={{ display:"flex", gap:6 }}>
                    <button type="button" onClick={handleBold}
                      title="Zaznacz fragment tekstu i kliknij, żeby go pogrubić"
                      style={{
                        display:"flex", alignItems:"center", gap:4, padding:"4px 10px",
                        border:"1px solid #e5e7eb", borderRadius:20, background:"white",
                        color:"#374151", fontSize:12, fontWeight:700, fontFamily:"inherit",
                        cursor:"pointer",
                      }}>
                      𝐁 Pogrub
                    </button>
                    <button type="button" onClick={handleImproveDescription}
                      disabled={improvingDesc || !form.description.trim()}
                      style={{
                        display:"flex", alignItems:"center", gap:4, padding:"4px 10px",
                        border:"1px solid #bbf7d0", borderRadius:20, background:"#f0fdf4",
                        color:"#16a34a", fontSize:12, fontWeight:600, fontFamily:"inherit",
                        cursor: improvingDesc || !form.description.trim() ? "default" : "pointer",
                        opacity: improvingDesc || !form.description.trim() ? 0.5 : 1,
                      }}>
                      {improveButtonLabel}
                    </button>
                  </div>
                </div>
                <textarea id="description" ref={descriptionRef} name="description" value={form.description} onChange={handleChange} placeholder="Opisz wydarzenie — pierwsze zdania pokażą się na liście i mapie..." style={{ ...inp, height:160, resize:"vertical" }} maxLength={2000} />
                {improveError && (
                  <div style={{ fontSize:12, color:"#ef4444", marginTop:4 }}>⚠️ {improveError}</div>
                )}
                <Counter cur={form.description.length} max={2000} />
              </div>

              <div style={{ display:"flex", alignItems:"center", gap:12 }}>
                <label style={{ display:"flex", alignItems:"center", gap:8, cursor:"pointer", fontSize:14 }}>
                  <input name="is_free" type="checkbox" checked={form.is_free} onChange={handleChange} style={{ width:16, height:16 }} />
                  <span style={{ fontWeight:500 }}>Wstęp wolny</span>
                </label>
                {!form.is_free && (
                  <div style={{ display:"flex", alignItems:"center", gap:8 }}>
                    <span style={{ fontSize:13, color:"#6b7280" }}>Cena biletu:</span>
                    <input name="price_from" aria-label="Cena biletu" type="number" min="0" step="0.01" value={form.price_from} onChange={handleChange} style={{ ...inp, width:100 }} />
                    <select name="price_currency" aria-label="Waluta" value={form.price_currency} onChange={handleChange} style={{ ...inp, width:"auto" }}>
                      <option value="PLN">zł</option>
                      <option value="EUR">€</option>
                    </select>
                  </div>
                )}
              </div>

              {!form.is_free && (
                <Field label="Opis ceny (opcjonalnie)" htmlFor="price_note">
                  <input id="price_note" name="price_note" value={form.price_note} onChange={handleChange} placeholder="np. dzieci do lat 12 wstęp wolny" maxLength={80} style={inp} />
                </Field>
              )}

              <div style={{ display:"grid", gridTemplateColumns:"1fr 1fr", gap:16 }}>
                <Field label={form.is_free ? "Link do rejestracji" : "Link do biletów"} htmlFor="ticket_url">
                  <input id="ticket_url" name="ticket_url" value={form.ticket_url} onChange={handleChange} placeholder="https://..." style={inp} />
                </Field>
                <Field label="Strona www" htmlFor="website_url">
                  <input id="website_url" name="website_url" value={form.website_url} onChange={handleChange} placeholder="https://..." style={inp} />
                </Field>
              </div>

              <Field label="Link do zdjęć z wydarzenia (opcjonalnie)" htmlFor="photos_url">
                <input id="photos_url" name="photos_url" value={form.photos_url} onChange={handleChange} placeholder="https://... (album na Facebooku, Google Photos itp.)" style={inp} />
              </Field>

              <Field label="Telefon do rezerwacji" htmlFor="reservation_phone">
                <input id="reservation_phone" name="reservation_phone" type="tel" inputMode="tel" autoComplete="off" value={form.reservation_phone} onChange={handleChange} placeholder="np. 600 123 456 albo +48 600 123 456" style={inp} />
              </Field>

              <div style={navRow}>
                <button type="button" onClick={() => setSection("schedule")} style={navNext}>Dalej: Program →</button>
              </div>
            </div>
          )}

          {/* ZDJĘCIA */}
          {section === "media" && (
            <div style={{ display:"flex", flexDirection:"column", gap:20 }}>
              <SectionTitle>Zdjęcia i plakat</SectionTitle>
              <Field label="Zdjęcie okładki" htmlFor="cover_image_url">
                <ImageUpload currentUrl={form.cover_image_url} onUploadComplete={(url) => setForm(prev => ({ ...prev, cover_image_url: url }))} />
                <div style={{ display:"flex", alignItems:"center", gap:8, margin:"10px 0" }}>
                  <div style={{ flex:1, height:1, background:"#e5e7eb" }} />
                  <span style={{ fontSize:12, color:"#9ca3af" }}>lub wklej URL</span>
                  <div style={{ flex:1, height:1, background:"#e5e7eb" }} />
                </div>
                <input id="cover_image_url" name="cover_image_url" value={form.cover_image_url} onChange={handleChange} placeholder="https://..." style={inp} />
              </Field>
              {form.cover_image_url && (
                <img src={form.cover_image_url} alt="podgląd" style={{ width:"100%", height:220, objectFit:"cover", borderRadius:10 }} />
              )}
              <Field label="Plakat wydarzenia (pionowy)" htmlFor="image_url">
                <ImageUpload currentUrl={form.image_url||""} onUploadComplete={(url) => setForm(prev => ({ ...prev, image_url: url }))} />
                <div style={{ display:"flex", alignItems:"center", gap:8, margin:"10px 0" }}>
                  <div style={{ flex:1, height:1, background:"#e5e7eb" }} />
                  <span style={{ fontSize:12, color:"#9ca3af" }}>lub wklej URL</span>
                  <div style={{ flex:1, height:1, background:"#e5e7eb" }} />
                </div>
                <input id="image_url" name="image_url" value={form.image_url||""} onChange={handleChange} placeholder="https://... wklej URL plakatu" style={inp} />
                {form.image_url && (
                  <img src={form.image_url} alt="podgląd plakatu" style={{ width:"100%", maxHeight:280, objectFit:"contain", borderRadius:10, marginTop:10, background:"#f3f4f6" }} />
                )}
              </Field>
              <Field label={`Galeria zdjęć (do ${GALLERY_MAX})`} htmlFor="gallery_urls">
                <GalleryUpload value={form.gallery_urls} onChange={(next) => setForm(prev => ({ ...prev, gallery_urls: next }))} />
                <p style={{ fontSize:12, color:"#9ca3af", margin:"8px 0 0" }}>Zdjęcia zapisują się razem z wydarzeniem (przycisk Zapisz).</p>
              </Field>

              <div style={navRow}>
                <button type="button" onClick={() => setSection("location")} style={navBack}>← Wstecz</button>
                <button type="button" onClick={() => setSection("summary")} style={navNext}>Dalej: Podsumowanie →</button>
              </div>
            </div>
          )}

          {/* LOKALIZACJA */}
          {section === "location" && (
            <div style={{ display:"flex", flexDirection:"column", gap:20 }}>
              <SectionTitle>Lokalizacja</SectionTitle>
              <div style={{ display:"grid", gridTemplateColumns:"1fr 1fr", gap:16 }}>
                <Field label="Kraj *" htmlFor="admin-country">
                  <select id="admin-country" name="country_code" value={form.country_code} onChange={handleChange} style={inp}>
                    {countryOptions(form.country_code).map(c => <option key={c.code} value={c.code}>{c.name}</option>)}
                  </select>
                </Field>
                <Field label="Kod pocztowy (opcjonalnie, tylko do geokodera)" htmlFor="admin-postal">
                  <input id="admin-postal" name="postal_code" value={form.postal_code} onChange={handleChange} placeholder="np. 16-400" maxLength={12} style={inp} />
                </Field>
              </div>
              <div style={{ display:"grid", gridTemplateColumns:"1fr 1fr", gap:16 }}>
                <Field label="Miasto *" htmlFor="admin-city">
                  <input id="admin-city" name="city" value={form.city} onChange={handleChange} placeholder="np. Suwałki" style={inp} />
                </Field>
                <Field label="Nazwa miejsca" htmlFor="venue_name">
                  <input id="venue_name" name="venue_name" value={form.venue_name} onChange={handleChange} placeholder="np. Dom Kultury" style={inp} />
                </Field>
              </div>
              <Field label="Adres" htmlFor="address">
                <div style={{ display:"flex", gap:8 }}>
                  <input id="address" name="address" value={form.address} onChange={handleChange} placeholder="ul. Kościuszki 1" style={{ ...inp, flex:1 }} />
                  <button type="button" onClick={handleGeocode} disabled={geocoding} style={{ padding:"0 16px", border:"1px solid #e5e7eb", borderRadius:8, background:"#f9fafb", cursor:"pointer", fontSize:13, whiteSpace:"nowrap" }}>
                    {geocoding ? "..." : "📍 Geocode"}
                  </button>
                </div>
              </Field>
              <div style={{ display:"grid", gridTemplateColumns:"1fr 1fr", gap:12 }}>
                <Field label="Szerokość geograficzna" htmlFor="latitude">
                  <input id="latitude" name="latitude" value={form.latitude} onChange={handleChange} placeholder="54.1116" style={{ ...inp, background:"#f9fafb" }} />
                </Field>
                <Field label="Długość geograficzna" htmlFor="longitude">
                  <input id="longitude" name="longitude" value={form.longitude} onChange={handleChange} placeholder="22.9302" style={{ ...inp, background:"#f9fafb" }} />
                </Field>
              </div>
              <LocationPicker
                latitude={form.latitude}
                longitude={form.longitude}
                onChange={(lat, lng) => setForm(prev => ({ ...prev, latitude: lat, longitude: lng }))}
              />

              <Field label="Przydatne informacje o lokalizacji" htmlFor="location_notes">
                <textarea id="location_notes" name="location_notes" value={form.location_notes} onChange={handleChange} placeholder="np. Parking płatny, wjazd od ul. Kościuszki" style={{ ...inp, height:80, resize:"vertical" }} maxLength={300} />
                <Counter cur={form.location_notes.length} max={300} />
              </Field>

              <div style={navRow}>
                <button type="button" onClick={() => setSection("schedule")} style={navBack}>← Wstecz</button>
                <button type="button" onClick={() => setSection("media")} style={navNext}>Dalej: Zdjęcia →</button>
              </div>
            </div>
          )}

          {/* PROGRAM */}
          {section === "schedule" && (
            <div style={{ display:"flex", flexDirection:"column", gap:20 }}>
              <SectionTitle>Program imprezy</SectionTitle>
              <ScheduleEditor
                value={form.schedule}
                onChange={(items) => setForm(prev => ({ ...prev, schedule: items }))}
              />

              <div style={navRow}>
                <button type="button" onClick={() => setSection("basic")} style={navBack}>← Wstecz</button>
                <button type="button" onClick={() => setSection("location")} style={navNext}>Dalej: Lokalizacja →</button>
              </div>
            </div>
          )}

          {/* PODSUMOWANIE */}
          {section === "summary" && (
            <div style={{ display:"flex", flexDirection:"column", gap:16 }}>
              <SectionTitle>Podsumowanie</SectionTitle>
              <div style={{ background:"white", border:"1px solid #e5e7eb", borderRadius:12, padding:"20px 24px", display:"flex", flexDirection:"column", gap:12 }}>
                {[
                  { label:"Nazwa", value: form.title, ok: !!form.title },
                  { label:"Data", value: formatDate(form.start_date, form.start_time), ok: !!form.start_date },
                  { label:"Miasto", value: form.city, ok: !!form.city },
                  { label:"Opis", value: form.description ? "✓ Wypełniony" : null, ok: !!form.description },
                  { label:"Zdjęcie", value: form.cover_image_url ? "✓ Dodane" : null, ok: !!form.cover_image_url },
                  { label:"Lokalizacja GPS", value: form.latitude ? `${form.latitude}, ${form.longitude}` : null, ok: !!form.latitude },
                ].map(({ label, value, ok }) => (
                  <div key={label} style={{ display:"flex", alignItems:"center", gap:12 }}>
                    <span style={{ fontSize:18 }}>{ok ? "✅" : "⚠️"}</span>
                    <span style={{ width:120, fontSize:13, color:"#6b7280", flexShrink:0 }}>{label}</span>
                    <span style={{ fontSize:13, color: ok ? "#111827" : "#9ca3af" }}>{value || "Brak"}</span>
                  </div>
                ))}
              </div>
              <div style={{ display:"flex", gap:12, marginTop:8 }}>
                <button onClick={() => handleSave("draft")} style={{ flex:1, padding:"12px", border:"1px solid #e5e7eb", borderRadius:8, background:"white", fontSize:14, cursor:"pointer" }}>Zapisz szkic</button>
                <button onClick={() => handleSave("published")} disabled={!form.title || !form.start_date} style={{ flex:2, padding:"12px", border:"none", borderRadius:8, background:"#16a34a", color:"white", fontSize:14, fontWeight:600, cursor:"pointer" }}>🚀 Opublikuj wydarzenie</button>
              </div>
            </div>
          )}
        </div>

      </main>

      {/* PRAWA: PODGLĄD NA ŻYWO */}
      <aside className={"admin-preview" + (showPreview ? " show" : "")} style={{ width:previewW, position:"fixed", top:0, right:0, bottom:0, background:"#f1f5f9", borderLeft:"1px solid #e5e7eb", overflow:"auto" }}>
        <button className="admin-preview-close" onClick={() => setShowPreview(false)} style={{ display:"none", width:"100%", alignItems:"center", justifyContent:"center", gap:8, padding:"14px", border:"none", borderBottom:"1px solid #e5e7eb", background:"#16a34a", color:"white", fontSize:14, fontWeight:600, cursor:"pointer" }}>
          ✕ Zamknij podgląd
        </button>
        <div style={{ padding:"16px 16px 12px", borderBottom:"1px solid #e5e7eb", background:"white", display:"flex", alignItems:"center", justifyContent:"space-between" }}>
          <span style={{ fontSize:13, fontWeight:600, color:"#374151" }}>Podgląd na żywo</span>
          <span style={{ width:8, height:8, borderRadius:"50%", background:"#16a34a", display:"inline-block" }} />
        </div>

        <div style={{ padding:16 }}>
          {/* Karta eventu */}
          <div style={{ background:"white", borderRadius:12, border:"1px solid #e5e7eb", overflow:"hidden", boxShadow:"0 1px 4px rgba(0,0,0,0.06)" }}>
            
            {/* Zdjęcie */}
            <div style={{ height:160, background: form.cover_image_url ? undefined : "#1e293b", position:"relative", overflow:"hidden" }}>
              {form.cover_image_url ? (
                <img src={form.cover_image_url} alt="" style={{ width:"100%", height:"100%", objectFit:"cover" }} />
              ) : (
                <div style={{ display:"flex", alignItems:"center", justifyContent:"center", height:"100%", color:"rgba(255,255,255,0.2)", fontSize:32 }}>🖼️</div>
              )}
              <div style={{ position:"absolute", inset:0, background:"linear-gradient(to top, rgba(0,0,0,0.5) 0%, transparent 60%)" }} />
              {form.is_free && (
                <div style={{ position:"absolute", top:10, left:10, background:"#16a34a", color:"white", fontSize:11, fontWeight:600, padding:"3px 10px", borderRadius:20 }}>Bezpłatne</div>
              )}
              {form.category && (
                <div style={{ position:"absolute", top:10, right:10, background:CATEGORY_COLORS[form.category] || "#6b7280", color:"white", fontSize:11, padding:"3px 10px", borderRadius:20 }}>
                  {CATEGORY_LABELS[form.category]}
                </div>
              )}
            </div>

            {/* Treść */}
            <div style={{ padding:"14px 16px" }}>
              <h2 style={{ margin:"0 0 10px", fontSize:16, fontWeight:700, color:"#111827", lineHeight:1.3 }}>
                {form.title || <span style={{ color:"#d1d5db" }}>Nazwa wydarzenia</span>}
              </h2>

              {form.start_date && (
                <div style={{ display:"flex", alignItems:"center", gap:6, marginBottom:5 }}>
                  <span style={{ fontSize:14 }}>📅</span>
                  <span style={{ fontSize:12, color:"#374151" }}>
                    {formatDate(form.start_date, form.start_time)}
                    {form.end_date && form.end_date !== form.start_date && ` – ${formatDate(form.end_date, form.end_time)}`}
                  </span>
                </div>
              )}

              {(form.city || form.address) && (
                <div style={{ display:"flex", alignItems:"center", gap:6, marginBottom:10 }}>
                  <span style={{ fontSize:14 }}>📍</span>
                  <span style={{ fontSize:12, color:"#374151" }}>
                    {[form.venue_name, form.address, form.city].filter(Boolean).join(", ")}
                  </span>
                </div>
              )}

              {form.short_description && (
                <p style={{ fontSize:12, color:"#6b7280", margin:"0 0 14px", lineHeight:1.6 }}>
                  {form.short_description}
                </p>
              )}

              <button style={{ width:"100%", padding:"10px", background:"#16a34a", color:"white", border:"none", borderRadius:8, fontSize:13, fontWeight:600, cursor:"pointer" }}>
                Weź udział →
              </button>
            </div>
          </div>

          {/* Co dalej */}
          <div style={{ marginTop:16, background:"white", borderRadius:10, border:"1px solid #e5e7eb", padding:"14px 16px" }}>
            <div style={{ fontSize:13, fontWeight:600, color:"#374151", marginBottom:10 }}>Co dalej?</div>
            {[
              { label:"Dodaj zdjęcia", done: !!form.cover_image_url, section:"media" },
              { label:"Uzupełnij lokalizację", done: !!form.city && !!form.latitude, section:"location" },
              { label:"Dodaj program", done: form.schedule.length > 0, section:"schedule" },
              { label:"Sprawdź podsumowanie", done: false, section:"summary" },
            ].map(item => (
              <button key={item.label} onClick={() => setSection(item.section)} style={{
                display:"flex", alignItems:"center", gap:10, width:"100%", padding:"7px 0",
                background:"none", border:"none", cursor:"pointer", textAlign:"left",
                borderBottom:"1px solid #f3f4f6",
              }}>
                <span style={{ fontSize:14 }}>{item.done ? "✅" : "⭕"}</span>
                <span style={{ fontSize:12, color: item.done ? "#6b7280" : "#111827", textDecoration: item.done ? "line-through" : "none" }}>{item.label}</span>
              </button>
            ))}
          </div>

          <p style={{ fontSize:11, color:"#9ca3af", textAlign:"center", marginTop:12 }}>Podgląd aktualizuje się na żywo</p>
        </div>
      </aside>
    </div>
  )
}

function SectionTitle({ children }: { children: React.ReactNode }) {
  return <h2 style={{ fontSize:16, fontWeight:700, color:"#111827", margin:"20px 0 4px", paddingBottom:10, borderBottom:"1px solid #f3f4f6" }}>{children}</h2>
}

function Field({ label, htmlFor, children }: { label: string; htmlFor?: string; children: React.ReactNode }) {
  return (
    <div>
      <label htmlFor={htmlFor} style={{ display:"block", fontSize:13, fontWeight:500, color:"#374151", marginBottom:6 }}>{label}</label>
      {children}
    </div>
  )
}

function Counter({ cur, max }: { cur: number; max: number }) {
  return <div style={{ fontSize:11, color:"#9ca3af", textAlign:"right", marginTop:3 }}>{cur}/{max}</div>
}

const inp: React.CSSProperties = {
  padding:"9px 12px", borderRadius:8, border:"1px solid #e5e7eb",
  fontSize:14, width:"100%", boxSizing:"border-box", outline:"none",
  background:"white", color:"#111827",
}

const navRow: React.CSSProperties = { display:"flex", justifyContent:"space-between", gap:12, marginTop:8, paddingTop:16, borderTop:"1px solid #f3f4f6" }
const navNext: React.CSSProperties = { marginLeft:"auto", display:"flex", alignItems:"center", gap:6, padding:"12px 22px", background:"#16a34a", color:"white", border:"none", borderRadius:10, cursor:"pointer", fontWeight:600, fontSize:15 }
const navBack: React.CSSProperties = { display:"flex", alignItems:"center", gap:6, padding:"12px 18px", background:"white", border:"1px solid #e5e7eb", borderRadius:10, cursor:"pointer", fontSize:15, color:"#374151" }