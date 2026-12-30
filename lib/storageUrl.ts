// lib/storageUrl.ts
//
// 2026-12-30 (B6): sprawdza, czy adres zdjęcia wskazuje na NASZ bucket event-images w Supabase Storage.
// Formularz gościa wgrywa zdjęcia wyłącznie przez /api/upload-url (pole "Wklej link" jest usunięte),
// więc każdy inny adres w zgłoszeniu to albo próba nadużycia, albo błąd. Dzięki temu zgłoszenie nie
// może podpiąć obcego obrazka, np. śledzącego odwiedzających czy zmieniającego się po moderacji.
//
// Akceptowany jest tylko dokładny kształt:
//   https://<nasz-host-supabase>/storage/v1/object/public/event-images/<nazwa-pliku>
// bez zapytania (?), fragmentu (#), loginu, hasła i dodatkowych katalogów.
export function isOwnEventImageUrl(value: string): boolean {
  const base = process.env.NEXT_PUBLIC_SUPABASE_URL
  if (!base || value.length > 1000) return false

  let url: URL
  let baseUrl: URL
  try {
    url = new URL(value)
    baseUrl = new URL(base)
  } catch {
    return false
  }

  if (url.protocol !== "https:") return false
  if (url.host !== baseUrl.host) return false
  if (url.username || url.password || url.search || url.hash) return false
  return /^\/storage\/v1\/object\/public\/event-images\/[A-Za-z0-9._-]+$/.test(url.pathname)
}
