// public/sw.js
//
// 2026-12-16 (B1): NAJPROSTSZY możliwy service worker. Robi dokładnie jedną rzecz: gdy nie ma
// internetu i użytkownik otwiera dowolną stronę, pokazuje /offline.html zamiast systemowego
// dinozaura/komunikatu przeglądarki.
//
// Czego celowo NIE robi: nie cache'uje stron, danych ani plików aplikacji. Wszystko, poza
// samym zapasowym ekranem, idzie normalnie do sieci, więc po wdrożeniu nowej wersji nikt nie
// zobaczy starej (to najczęstszy sposób, w jaki service worker psuje stronę).
//
// Gdy kiedyś trzeba będzie zmienić /offline.html, podnieś numer w CACHE_NAME.
// Awaryjne wyłączenie: zastąp zawartość tego pliku jedną linijką `self.registration.unregister()`
// (przeglądarki użytkowników same go wyrejestrują przy następnej wizycie).

const CACHE_NAME = "evently-offline-v1"
const OFFLINE_URL = "/offline.html"

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.add(new Request(OFFLINE_URL, { cache: "reload" })))
  )
  self.skipWaiting()
})

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  )
})

self.addEventListener("fetch", (event) => {
  const req = event.request
  // Obsługujemy tylko przejście na stronę (adres wpisany lub kliknięty link). Obrazy, skrypty,
  // zapytania do API i Supabase nie są ruszane.
  if (req.mode !== "navigate") return
  event.respondWith(
    fetch(req).catch(async () => (await caches.match(OFFLINE_URL)) || Response.error())
  )
})