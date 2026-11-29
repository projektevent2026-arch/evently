'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import Image from 'next/image'

interface EventHeroProps {
  src?: string | null
  alt?: string
}

type Measured = { src: string; portrait: boolean } | null

/**
 * Warstwy tła hero. Renderuje się WEWNĄTRZ istniejącego kontenera hero
 * (ten musi mieć position:relative i overflow:hidden).
 *
 * Pionowy obraz (plakat) -> rozmyte tło + plakat w całości na wierzchu.
 * Poziomy (zdjęcie)      -> wypełnia kadr.
 * Gradient mocny tylko przy dole, gdzie siedzi tekst.
 *
 * Obrazu nie pokazujemy, dopóki nie wiemy, czy jest pionowy, czy poziomy.
 * Dzięki temu plakat nie pojawia się najpierw przycięty, a potem "przeskakuje".
 * Do czasu załadowania widać spokojne ciemne tło, potem obraz wchodzi płynnie.
 */
export default function EventHero({ src, alt = '' }: EventHeroProps) {
  const [measured, setMeasured] = useState<Measured>(null)
  const imgRef = useRef<HTMLImageElement | null>(null)

  // Wynik pomiaru ważny tylko dla aktualnego src (zmiana src = reset bez efektu).
  const isPortrait = measured && measured.src === src ? measured.portrait : null
  const ready = isPortrait !== null

  const measure = useCallback(
    (img: HTMLImageElement) => {
      if (!src) return
      if (img.naturalWidth && img.naturalHeight) {
        setMeasured({ src, portrait: img.naturalHeight > img.naturalWidth * 1.05 })
      }
    },
    [src]
  )

  // Obraz z serwera potrafi załadować się PRZED hydracją; wtedy onLoad nie odpali.
  useEffect(() => {
    const img = imgRef.current
    if (img && img.complete && img.naturalWidth) measure(img)
  }, [src, measure])

  // Zabezpieczenie: jeśli po 3 s nie udało się zmierzyć obrazu, pokaż go jak poziomy.
  useEffect(() => {
    if (!src) return
    const t = setTimeout(() => {
      setMeasured((prev) => (prev && prev.src === src ? prev : { src, portrait: false }))
    }, 3000)
    return () => clearTimeout(t)
  }, [src])

  if (!src) {
    return (
      <>
        <div style={base} />
        <div style={overlay} />
      </>
    )
  }

  return (
    <>
      <div style={base} />

      <div
        style={{
          position: 'absolute',
          inset: 0,
          opacity: ready ? 1 : 0,
          transition: 'opacity 0.25s ease',
        }}
      >
        {isPortrait && (
          <Image
            src={src}
            alt=""
            aria-hidden="true"
            fill
            sizes="100vw"
            style={{
              objectFit: 'cover',
              filter: 'blur(24px) brightness(0.45)',
              transform: 'scale(1.15)',
            }}
          />
        )}

        <Image
          ref={imgRef}
          src={src}
          alt={alt}
          fill
          sizes="100vw"
          priority
          onLoad={(e) => measure(e.currentTarget)}
          onError={() => setMeasured({ src, portrait: false })}
          style={{
            objectFit: isPortrait ? 'contain' : 'cover',
            objectPosition: 'center',
          }}
        />
      </div>

      <div style={overlay} />
    </>
  )
}

// Spokojne tło widoczne, zanim obraz się załaduje.
const base: React.CSSProperties = {
  position: 'absolute',
  inset: 0,
  background: 'linear-gradient(135deg, #0f1f17 0%, #0a0a0a 100%)',
}

// Gradient: mocny tylko na dole (tam jest tytuł), góra prawie czysta.
const overlay: React.CSSProperties = {
  position: 'absolute',
  inset: 0,
  background:
    'linear-gradient(to top, rgba(0,0,0,0.92) 0%, rgba(0,0,0,0.55) 20%, rgba(0,0,0,0.12) 45%, rgba(0,0,0,0) 70%)',
  pointerEvents: 'none',
}