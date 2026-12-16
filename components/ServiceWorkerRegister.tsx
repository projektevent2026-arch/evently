'use client'

import { useEffect } from 'react'

// 2026-12-16 (B1): rejestruje /sw.js (zapasowy ekran offline, patrz public/sw.js). Tylko na produkcji,
// żeby w `npm run dev` nie mieszał w odświeżaniu strony. Błąd rejestracji jest ignorowany: aplikacja
// działa tak samo bez service workera.
export default function ServiceWorkerRegister() {
  useEffect(() => {
    if (process.env.NODE_ENV !== 'production') return
    if (!('serviceWorker' in navigator)) return
    navigator.serviceWorker.register('/sw.js').catch(() => {})
  }, [])
  return null
}