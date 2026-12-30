"use client"

import { forwardRef, useEffect, useImperativeHandle, useRef } from "react"

// 2026-12-30 (B6): widget Cloudflare Turnstile (ochrona formularza gościa przed botami).
// Ładuje skrypt Cloudflare raz na stronę i rysuje widget w trybie "interaction-only": zwykle jest
// niewidoczny, a pokazuje się tylko wtedy, gdy Cloudflare nie jest pewny, że to człowiek.
// Token jest jednorazowy i ważny ok. 5 minut. Widget sam odnawia wygasły token (wywołuje onToken
// ponownie), a po każdej próbie wysyłki formularz woła reset(), bo zużyty token nie zadziała drugi raz.

type TurnstileApi = {
  render: (el: HTMLElement, options: Record<string, unknown>) => string
  reset: (widgetId?: string) => void
  remove: (widgetId?: string) => void
}

declare global {
  interface Window {
    turnstile?: TurnstileApi
  }
}

const SCRIPT_SRC = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit"
let scriptPromise: Promise<void> | null = null

function loadScript(): Promise<void> {
  if (window.turnstile) return Promise.resolve()
  if (scriptPromise) return scriptPromise
  scriptPromise = new Promise<void>((resolve, reject) => {
    const s = document.createElement("script")
    s.src = SCRIPT_SRC
    s.async = true
    s.defer = true
    s.onload = () => resolve()
    s.onerror = () => {
      scriptPromise = null // pozwól spróbować jeszcze raz przy następnym wejściu
      reject(new Error("Nie udało się załadować skryptu Turnstile"))
    }
    document.head.appendChild(s)
  })
  return scriptPromise
}

export type TurnstileHandle = { reset: () => void }

type Props = {
  siteKey: string
  /** Token po rozwiązaniu; null, gdy wygasł, wystąpił błąd albo widget został usunięty. */
  onToken: (token: string | null) => void
  /** Wywołane, gdy widgetu nie da się uruchomić (brak klucza, zablokowany skrypt, błąd Cloudflare). */
  onUnavailable?: () => void
}

const TurnstileWidget = forwardRef<TurnstileHandle, Props>(function TurnstileWidget(
  { siteKey, onToken, onUnavailable },
  ref
) {
  const boxRef = useRef<HTMLDivElement>(null)
  const widgetIdRef = useRef<string | null>(null)
  // Najnowsze wersje callbacków bez ponownego rysowania widgetu przy każdym renderze rodzica.
  const onTokenRef = useRef(onToken)
  const onUnavailableRef = useRef(onUnavailable)
  onTokenRef.current = onToken
  onUnavailableRef.current = onUnavailable

  useImperativeHandle(ref, () => ({
    reset() {
      onTokenRef.current(null)
      if (widgetIdRef.current && window.turnstile) window.turnstile.reset(widgetIdRef.current)
    },
  }))

  useEffect(() => {
    if (!siteKey) {
      onUnavailableRef.current?.()
      return
    }

    let cancelled = false
    loadScript()
      .then(() => {
        if (cancelled || !boxRef.current || !window.turnstile) return
        widgetIdRef.current = window.turnstile.render(boxRef.current, {
          sitekey: siteKey,
          action: "submit-event",
          language: "pl",
          theme: "light",
          appearance: "interaction-only",
          callback: (token: string) => onTokenRef.current(token),
          "expired-callback": () => onTokenRef.current(null),
          "error-callback": () => {
            onTokenRef.current(null)
            onUnavailableRef.current?.()
          },
        })
      })
      .catch(() => {
        if (!cancelled) onUnavailableRef.current?.()
      })

    return () => {
      cancelled = true
      onTokenRef.current(null)
      if (widgetIdRef.current && window.turnstile) window.turnstile.remove(widgetIdRef.current)
      widgetIdRef.current = null
    }
  }, [siteKey])

  return <div ref={boxRef} />
})

export default TurnstileWidget
