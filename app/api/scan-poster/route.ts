import { NextRequest, NextResponse } from 'next/server'
import { isAllowedOrigin } from '@/lib/verifyOrigin'
import { aiRateLimit, getClientIp } from '@/lib/rateLimit'
import { safeTel } from '@/lib/safeTel'

// ── Walidacja daty po skanie (pas bezpieczeństwa) ──────────────────────────
// Nawet z datą w promcie AI potrafi zwrócić rok z przeszłości, gdy plakat nie
// podaje roku. Jeśli start_date wyszedł przed dzisiaj, a plakat pewnie miał na
// myśli najbliższą przyszłość, podbijamy rok (o 1, w razie potrzeby o 2).
// Podbija rok CAŁEJ serii dat naraz, o tyle samo dla każdej — nie osobno dla
// każdej daty. Jeśli AI zwróciło serię, w której NAJPÓŹNIEJSZA data jest
// nadal w przeszłości, cała seria jest przesunięta (np. plakat bez roku,
// AI zgadło zeszłoroczny) — wtedy podbijamy rok wszystkim o tyle samo.
// Jeśli najpóźniejsza data jest w przyszłości, seria zostaje BEZ ZMIAN,
// nawet jeśli pojedyncze wcześniejsze daty już minęły (cykliczne wydarzenie
// w trakcie sezonu — to normalne, nie błąd).
function fixPastDateSeries(dateStrs: (string | null)[]): (string | null)[] {
  const today = new Date()
  today.setHours(0, 0, 0, 0)

  const parsed = dateStrs.map(d => {
    if (!d) return null
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d.trim())
    return m ? { year: parseInt(m[1], 10), monthDay: `${m[2]}-${m[3]}` } : null
  })

  const valid = parsed.filter((p): p is { year: number; monthDay: string } => p !== null)
  if (valid.length === 0) return dateStrs

  const latest = valid.reduce((max, p) => {
    const d = new Date(`${p.year}-${p.monthDay}T12:00:00`)
    const maxD = new Date(`${max.year}-${max.monthDay}T12:00:00`)
    return d > maxD ? p : max
  })
  const latestDate = new Date(`${latest.year}-${latest.monthDay}T12:00:00`)

  // Cała najpóźniejsza data serii jest w przeszłości -> cała seria przesunięta,
  // szukamy najmniejszego wspólnego podbicia roku.
  let yearOffset = 0
  if (!isNaN(latestDate.getTime()) && latestDate < today) {
    for (let i = 1; i <= 3; i++) {
      const candidate = new Date(`${latest.year + i}-${latest.monthDay}T12:00:00`)
      if (candidate >= today) { yearOffset = i; break }
      yearOffset = i
    }
  }

  return parsed.map(p => p ? `${p.year + yearOffset}-${p.monthDay}` : null)
}
// Wylicza start_date/end_date (dla reszty apki, która jeszcze ich używa)
// z tablicy dates zwróconej przez AI. Pierwszy/ostatni po posortowaniu.
function deriveStartEnd(dates: any[]): { start_date: string | null; start_time: string | null; end_date: string | null; end_time: string | null } {
  const valid = (dates || []).filter(d => d && d.date).sort((a, b) => String(a.date).localeCompare(String(b.date)))
  if (valid.length === 0) return { start_date: null, start_time: null, end_date: null, end_time: null }
  const first = valid[0]
  const last = valid[valid.length - 1]
  return {
    start_date: first.date,
    start_time: first.start_time || null,
    end_date: valid.length > 1 ? last.date : null,
    end_time: valid.length > 1 ? (last.end_time || null) : (first.end_time || null),
  }
}

// Odczyt JSON-a z odpowiedzi modelu. Model czasem (1) dopisuje zdanie przed lub po JSON-ie,
// (2) zamienia cudzysłów typograficzny z plakatu na prosty " wewnątrz wartości tekstowej,
// co psuje JSON (np. tytuł: „Zadbaj o zdrowie z Cardiovitą"). Wycinamy tekst od pierwszego "{"
// do ostatniego "}", a przy błędzie naprawiamy cudzysłowy WEWNĄTRZ wartości w liniach
// "klucz": "wartość" (model zwraca jedno pole w linii). Przy innym błędzie rzucamy wyjątek jak dotąd.

function parseModelJson(raw: string): any {
  const clean = raw.replace(/```json|```/g, '').trim()
  const start = clean.indexOf('{')
  const end = clean.lastIndexOf('}')
  const body = start >= 0 && end > start ? clean.slice(start, end + 1) : clean
  try {
    return JSON.parse(body)
  } catch {
    // Naprawa 1: linie "klucz": "wartość" (jedno pole w linii).
    const repaired = body
      .split('\n')
      .map(line => {
        const m = line.match(/^(\s*"[^"]+"\s*:\s*")(.*)("\s*,?\s*)$/)
        if (!m) return line
        const inner = m[2].replace(/(?<!\\)"/g, '”')
        return m[1] + inner + m[3]
      })
      .join('\n')
    try {
      return JSON.parse(repaired)
    } catch {
      // Naprawa 2: obiekty w jednej linii (punkty programu): „tekst" -> „tekst”
      return JSON.parse(repaired.replace(/„([^„”"\n]*)"/g, '„$1”'))
    }
  }
}


export async function POST(req: NextRequest) {
  if (!isAllowedOrigin(req)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const { success } = await aiRateLimit.limit(getClientIp(req))
  if (!success) {
    return NextResponse.json({ error: 'Zbyt wiele zapytań. Spróbuj za kilka minut.' }, { status: 429 })
  }

  const { imageBase64, mediaType } = await req.json()

  // Kompresja do 1568px w przeglądarce (compressImage()) to zabezpieczenie
  // TYLKO dla kogoś, kto faktycznie korzysta z formularza — ktoś wołający
  // ten endpoint bezpośrednio mógł ją całkowicie ominąć i wysłać dowolnie
  // wielki base64. Rate limiter (15/h) chroni przed liczbą zapytań, nie
  // przed jednym bardzo dużym. ~8MB base64 to ok. 6MB oryginalnego pliku —
  // z zapasem ponad to, co realistyczny, nieskompresowany plakat waży.
  const MAX_BASE64_LENGTH = 8_000_000
  if (typeof imageBase64 !== 'string' || imageBase64.length === 0) {
    return NextResponse.json({ error: 'Brak obrazka.' }, { status: 400 })
  }
  if (imageBase64.length > MAX_BASE64_LENGTH) {
    return NextResponse.json({ error: 'Obrazek jest za duży.' }, { status: 400 })
  }

  // mediaType leciał prosto z przeglądarki do API Anthropic bez sprawdzenia —
  // ktoś mógł wysłać dowolny string w tym polu. Anthropic i tak by to pewnie
  // odrzucił, ale odrzucamy to wcześniej, jawnie, zamiast liczyć na to.
  const ALLOWED_MEDIA_TYPES = ['image/jpeg', 'image/png', 'image/webp']
  if (!ALLOWED_MEDIA_TYPES.includes(mediaType)) {
    return NextResponse.json({ error: 'Nieobsługiwany typ obrazka.' }, { status: 400 })
  }

  // Dzisiejsza data wstrzykiwana do promptu, żeby AI nie zgadywało roku.
  const today = new Date()
  const todayISO = today.toISOString().slice(0, 10) // YYYY-MM-DD
  const currentYear = today.getFullYear()

  // Model z env (SCAN_MODEL w Vercelu) pozwala porównać modele bez zmiany kodu.
  // Domyślnie nadal dzisiejszy Haiku 4.5 — nowszy model dopiero po teście na plakatach (B26).
  const SCAN_MODEL = process.env.SCAN_MODEL || 'claude-haiku-4-5'
  const isLegacyModel = SCAN_MODEL.startsWith('claude-haiku-4')

  const response = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': process.env.ANTHROPIC_API_KEY!,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model: SCAN_MODEL,
      // 2026-10-27: modele 5.x mają adaptacyjne "myślenie", którego tokeny liczą się do
      // max_tokens, więc zapas jest większy niż dla Haiku 4.5.
      max_tokens: isLegacyModel ? 4096 : 8192,
      // 2026-10-24: bez temperature Haiku 4.5 używa domyślnego 1.0, czyli losowości, która
      // przy przepisywaniu tekstu daje literówki ("Zabiercze", "krzesetkę"). Zero =
      // najbardziej przewidywalny odczyt. Modele 5.x NIE przyjmują temperature/top_p/top_k
      // (400), tam sterujemy przez output_config.effort.
      ...(isLegacyModel ? { temperature: 0 } : { output_config: { effort: 'low' } }),
      messages: [
        {
          role: 'user',
          content: [
            {
              type: 'image',
              source: {
                type: 'base64',
                media_type: mediaType,
                data: imageBase64,
              },
            },
            {
              type: 'text',
              text: `Dzisiejsza data to ${todayISO} (rok ${currentYear}).

Przeanalizuj ten plakat wydarzenia i wyciągnij informacje. Odpowiedz TYLKO w formacie JSON bez żadnego tekstu przed ani po:
{
  "title": "nazwa wydarzenia",
  "city": "miasto, wieś lub gmina z plakatu, albo null gdy plakat nie podaje miejscowości",
  "venue_name": "nazwa konkretnego miejsca lub null",
  "address": "ulica z numerem (BEZ kodu pocztowego i miasta) lub null",
  "postal_code": "kod pocztowy z adresu na plakacie (np. 16-400 albo 66129) lub null",
  "country_code": "dwuliterowy kod kraju (PL, DE, FR, LT...) TYLKO gdy kraj wynika z plakatu (nazwa kraju, kod pocztowy z prefiksem, niemiecki lub francuski adres), inaczej null",
  "dates": [
    { "date": "YYYY-MM-DD", "start_time": "HH:MM lub null", "end_time": "HH:MM lub null" }
  ],
  "description": "opis wydarzenia",
  "organizer_name": "organizator lub null",
  "reservation_phone": "numer telefonu do rezerwacji lub null",
  "category": "jedna z: festyny, kultura, muzyka, sport, targi, jedzenie (jedzenie: kolacje degustacyjne, food trucki, festiwale kulinarne, targi żywności; targi: targi branżowe i biznesowe)",
  "is_free": true lub false,
  "price_from": liczba lub null,
  "price_currency": "EUR gdy cena jest podana w € / euro / EUR, w każdym innym przypadku PLN",
  "schedule": [
    { "time": "HH:MM lub null", "title": "nazwa punktu programu", "description": "opcjonalny opis", "day": 1 }
  ]
}

═══ CUDZYSŁOWY W TEKŚCIE ═══
- Wewnątrz wartości tekstowych NIGDY nie używaj prostego znaku " (psuje JSON). Cudzysłowy z plakatu zapisuj typograficznie: „ na początku i ” na końcu.
- Przykład: z plakatu „Zadbaj o zdrowie z Cardiovitą" zapisz jako „Zadbaj o zdrowie z Cardiovitą” (ostatni znak to ” a nie ").
- Jeśli nie możesz użyć znaków typograficznych, zamień cudzysłowy na apostrof '.

═══ MIASTO vs NAZWA MIEJSCA — częsty błąd ═══
To są DWA RÓŻNE pola, nie wpisuj tego samego w oba:
- "city" = nazwa miejscowości tak, jak jest na plakacie (w Polsce albo za granicą): Suwałki, Radziłów, Przerośl, Bübingen. Same nazwy miejscowości, bez kodu pocztowego i bez nazwy kraju.
- "venue_name" = nazwa konkretnego obiektu: "Zalew Arkadia", "Targowisko Wiejskie", "Park Konstytucji 3 Maja", "Dom Kultury", "Amfiteatr".
- "address" = TYLKO ulica z numerem, np. "Chłodna 2" albo "Rebenstraße". Bez kodu pocztowego i bez miasta (kod idzie do "postal_code"). Jeśli plakat nie podaje ulicy, wpisz null — NIE powtarzaj tam nazwy miejsca.
Przykład: plakat "Zalew Arkadia, Suwałki" -> city: "Suwałki", venue_name: "Zalew Arkadia", address: null.
Jeśli plakat podaje tylko nazwę obiektu bez miejscowości, ustal miejscowość z kontekstu tylko wtedy, gdy wynika ona wprost z plakatu (np. z herbu lub logotypu gminy w stopce).
NAZWA ORGANIZATORA, INSTYTUCJI ALBO AKCJI NIE JEST MIEJSCOWOŚCIĄ. "Lasy Państwowe", "Urząd Miasta", "Narodowe Centrum Krwi" itp. nigdy nie trafiają do "city". Jeśli plakat nie podaje miejscowości i nie da się jej ustalić wprost z plakatu (np. ogólnopolska kampania z odnośnikiem do strony internetowej), wpisz "city": null. Pusta wartość jest poprawna, nie zgaduj.

═══ KRAJ, KOD POCZTOWY, WALUTA ═══
- "postal_code": przepisz kod pocztowy z adresu na plakacie dokładnie (polski ma myślnik: 16-400; niemiecki i francuski to 5 cyfr). Jeśli go nie ma, null. Nigdy nie zgaduj cyfr.
- "country_code": ustaw TYLKO wtedy, gdy kraj wynika z samego plakatu: napisana nazwa kraju, adres w innym języku niż polski (np. "Rebenstraße", "rue"), kod pocztowy z prefiksem kraju. Sam polski język plakatu NIE oznacza, że wydarzenie jest w Polsce (polskie wydarzenia za granicą są normalne) — gdy kraju nie da się ustalić z adresu, zwróć null.
- "price_currency": "EUR" tylko gdy cena jest podana w €, euro albo EUR. Cena w zł, PLN albo bez waluty to "PLN".

═══ ORGANIZATOR — szukaj w STOPCE ═══
Organizator prawie nigdy nie jest napisany na środku plakatu. Jest NA DOLE, często jako:
- pasek z logotypami (herb gminy, logo domu kultury, logo sponsora),
- napis małą czcionką "Organizator:", "Zapraszają:", "Patronat:".
Przeczytaj DOKŁADNIE dolną część plakatu, także drobny druk.
Wpisz nazwę głównego organizatora, np. "Gmina Radziłów", "Suwalski Ośrodek Kultury".
Jeśli w stopce jest kilka podmiotów, wybierz ten najbardziej wyeksponowany (największy herb/logo).

═══ TELEFON DO REZERWACJI ═══
- Szukaj numeru telefonu przy słowach: "rezerwacje", "rezerwacja", "zapisy", "bilety", "kontakt", "tel.", "informacje i zapisy". Sprawdź też stopkę i drobny druk.
- Wpisz TYLKO numer podany na plakacie jako kontakt do rezerwacji, zapisów lub informacji o wydarzeniu, w zapisie z plakatu (cyfry, spacje, myślniki, ewentualnie z prefiksem +48).
- Jeśli jest kilka numerów, wybierz ten opisany jako rezerwacje lub zapisy. Jeśli żaden nie jest opisany, wybierz pierwszy numer telefonu widoczny na plakacie.
- NIE bierz: NIP, KRS, numeru konta, godzin, dat, cen, kodów pocztowych, numerów domów ani numerów porządkowych.
- Jeśli numeru nie ma albo nie jesteś pewien cyfr, zwróć null. Nigdy nie zgaduj ani nie dopisuj cyfr.

═══ PROGRAM — wypełnij CAŁY, punkty BEZ godzin też ═══
- Przepisz WSZYSTKIE punkty programu z plakatu, od pierwszego do ostatniego. Nie zatrzymuj się po kilku.
- Bardzo dużo festynów ma program BEZ godzin — samą listę atrakcji ("dmuchańce", "wata cukrowa", "malowanie twarzy", "pokaz baniek"). TAKIE PUNKTY TEŻ MUSZĄ TRAFIĆ DO "schedule", z "time": null.
- NIE POMIJAJ punktu tylko dlatego, że nie ma przy nim godziny. Ustaw "time": null i zachowaj punkt.
- Jeśli plakat ma sekcję typu "ATRAKCJE DLA KAŻDEGO" albo listę z ikonkami — każda pozycja z tej listy to osobny punkt programu z "time": null.
- Każdy punkt z godziną ma DOKŁADNIE JEDNĄ godzinę (zwykle napisaną przed nim).
- Jeśli tytuł punktu zawija się na dwie linie (np. "16:45 – Szkoła dziecięca\npod opieką Pani X"), to JEDEN punkt, nie dwa. Połącz w jeden "title".
- NIGDY nie zwracaj "00:00" jako zgadywanej godziny. "00:00" tylko jeśli plakat dosłownie pokazuje punkt o północy.

═══ TERMINY — znajdź WSZYSTKIE daty na plakacie ═══
- Pole "dates" to LISTA wszystkich terminów wydarzenia. Wpisz KAŻDĄ datę, którą widzisz na plakacie — jedną, dwie, albo osiem.
- Jeśli wydarzenie ma JEDEN dzień: "dates" ma jeden wpis.
- Jeśli plakat pokazuje KOLEJNE dni pod rząd — jako osobne nagłówki z datami (np. "25 LIPCA 2026" i niżej "26 LIPCA 2026") albo jako zakres w jednej linii (np. "18-20 XII 2026", "18-20.12.2026", "od 18 do 20 grudnia") — to wydarzenie WIELODNIOWE, ciągłe. Wpisz KAŻDY dzień zakresu jako osobny wpis w "dates": zakres 18-20.12 to TRZY wpisy (18, 19 i 20). Godzina podana raz dla całego zakresu (np. "18-20.12.2026, godz. 10.00-18.00") obowiązuje w każdym dniu zakresu. Program kolejnych dni bywa NIŻEJ na plakacie, pod osobnym nagłówkiem z datą — przewiń do samego dołu i przepisz TAKŻE ten program.
- Numer "day" w "schedule" to numer DNIA wydarzenia liczony od pierwszej daty w "dates": "day": 1 = pierwsza data, "day": 2 = druga, "day": 3 = trzecia. Punkt programu z własną datą (np. blok "18.12.2026, godz. 17.00") należy do dnia właśnie tej daty, także gdy stoi w osobnej kolumnie albo obok innych punktów. Taki blok NIE jest automatycznie "drugim dniem": porównaj jego datę z listą "dates" i nadaj "day" zgodnie z tą datą (blok z datą pierwszego dnia dostaje "day": 1).
- Punkt programu, który plakat opisuje jako trwający przez cały zakres dat (np. "18-20.12.2026, godz. 10.00-18.00 Świąteczne miasteczko handlowe"), wpisz do "schedule" osobno dla KAŻDEGO dnia zakresu: ten sam tytuł z "day": 1, z "day": 2 i z "day": 3.
- Każda data kalendarzowa występuje w "dates" tylko RAZ. Jeśli tego samego dnia jest kilka godzin (np. miasteczko 10.00-18.00 i blok programu o 17.00), to JEDEN wpis w "dates" z godzinami całego dnia, a godzinę bloku zapisz w "schedule", nie jako osobny termin.
- Jeśli plakat pokazuje ROZRZUCONE daty z przerwami (np. lista "5 LIPCA / 12 LIPCA / 19 LIPCA / 26 LIPCA" — cykliczne, np. cotygodniowe spotkania, warsztaty, targi) — to wydarzenie CYKLICZNE. Wpisz KAŻDĄ z tych dat jako osobny wpis w "dates". Program (schedule) zwykle jest ten sam dla każdego terminu — wpisz go RAZ, wszystkie punkty z "day": 1, nie próbuj dublować programu dla każdej daty. (To dotyczy TYLKO dat rozrzuconych z przerwami; dla ciągłego zakresu dni obowiązują reguły wyżej.)
- Nie kończ pracy po pierwszej dacie — sprawdź plakat od góry do dołu, licząc WSZYSTKIE wystąpienia dat, nie tylko pierwszą.
- Każdy wpis w "dates" może mieć inną godzinę "start_time"/"end_time", jeśli plakat tak podaje (np. sobota od 11:00, niedziela od 14:00). Jeśli plakat podaje jedną godzinę dla wszystkich dat, powtórz ją w każdym wpisie.

═══ OPIS — napisz od razu dobry, gotowy do publikacji ═══
- 2-4 pełne zdania, płynną polszczyzną, w trzeciej osobie.
- Napisz CO to za wydarzenie, DLA KOGO jest i CO konkretnie czeka na uczestników.
- Wymień najciekawsze atrakcje z plakatu (gwiazda wieczoru, konkursy, atrakcje dla dzieci, jedzenie).
- Jeśli jest gwiazda/główny wykonawca, wymień z nazwy — ludzie tego szukają.
- Nie pisz "wydarzenie odbędzie się dnia..." — data i miejsce są w osobnych polach, nie powtarzaj ich.
- Nie używaj marketingowego bełkotu ani wykrzykników.

═══ DOSŁOWNOŚĆ — nie dopisuj, nie zgaduj ═══
- Tytuł, punkty programu i opis opieraj WYŁĄCZNIE na tym, co jest napisane na plakacie. Przepisuj dosłownie, możesz tylko poprawić oczywiste literówki.
- Każdy punkt programu musi mieć odpowiednik w tekście plakatu. Nie dodawaj punktów, których na plakacie nie ma. Nie dopisuj szczegółów ani opisów ("z udziałem…", "dla całej rodziny", "wspólna przejażdżka"), jeśli plakat tego nie mówi.
- Nie łącz informacji z różnych części plakatu w jeden punkt. Nazwy firm i grup z logotypów (sponsorzy, zapraszający) nie są punktami programu.
- Jeśli fragmentu nie możesz odczytać pewnie (drobny druk, ozdobna czcionka), pomiń go zamiast zgadywać.

═══ POLSKA ORTOGRAFIA — czytaj uważnie ═══
Plakaty często mają ozdobne, stylizowane czcionki, w których łatwo pomylić litery. Zanim zwrócisz tekst, sprawdź, czy każde słowo jest poprawnym polskim wyrazem:
- "Kiermasz" (nie "Kiermaż"), "jadła" (nie "jadia"), "Sąsiedzi" (nie "Zasiedzi").
- Uważaj na pary: rz/ż, ch/h, u/ó, ą/a, ę/e, ł/l, ś/s, ź/ż.
- Jeśli odczytane słowo nie istnieje w języku polskim, to znaczy że źle odczytałeś literę — popraw na najbliższy sensowny wyraz.
- Zachowaj oryginalną pisownię nazw własnych i wielkich liter (np. "PRZEROŚLIAKI", "INESS").

═══ ROK WYDARZENIA ═══
- Wydarzenia z plakatów są ZAWSZE w przyszłości lub dziś, NIGDY w przeszłości.
- Jeśli plakat podaje rok, użyj go.
- Jeśli plakat NIE podaje roku (np. tylko "25 lipca"), wybierz NAJBLIŻSZĄ PRZYSZŁĄ datę względem ${todayISO}. Zwykle rok ${currentYear} lub ${currentYear + 1}.
- start_date NIGDY nie może być wcześniejsze niż ${todayISO}.

Jeśli na plakacie nie ma żadnego programu ani listy atrakcji, zwróć "schedule": [].

ZASADY FORMATU JSON (bardzo ważne):
- W wartościach tekstowych NIGDY nie używaj prostego cudzysłowu ". Nazwy w cudzysłowie z plakatu zapisuj jako „tak” (dolny „ i górny ”) albo pomiń cudzysłów. Prosty cudzysłów psuje JSON.
- Nie wstawiaj znaków nowej linii wewnątrz wartości tekstowych.`,
            },
          ],
        },
      ],
    }),
  })

  const data = await response.json()

  if (!response.ok) {
    console.error('Anthropic API error:', JSON.stringify(data))
    return NextResponse.json({ error: data.error?.message || 'API error' }, { status: 400 })
  }

  // Odpowiedź modeli 5.x może zaczynać się od bloku "thinking": odpowiedzią są bloki typu "text".
  const text =
    (Array.isArray(data.content)
      ? data.content.filter((b: any) => b?.type === 'text').map((b: any) => b.text).join('')
      : '') || '{}'
  if (data.stop_reason === 'max_tokens' || data.stop_reason === 'refusal') {
    console.error('Scan stop_reason:', data.stop_reason, 'model:', SCAN_MODEL)
  }

  try {
    const parsed = parseModelJson(text)

    // Pas bezpieczeństwa: podbij rok każdej daty, jeśli AI mimo wszystko
    // zwróciło przeszłość (może się zdarzyć osobno dla każdego wpisu).
    if (Array.isArray(parsed.dates)) {
      const validDates = parsed.dates.filter((d: any) => d && d.date)
      const fixedDateStrs = fixPastDateSeries(validDates.map((d: any) => d.date))
      parsed.dates = validDates.map((d: any, i: number) => ({ ...d, date: fixedDateStrs[i] }))
      // Ta sama data dwa razy (np. miasteczko 10-18 i blok programu o 17:00 tego samego dnia)
      // to jeden termin, nie dwa: luka 0 dni między wpisami klasyfikuje wydarzenie jako
      // "cykliczne" i daje zdublowany dzień na karcie. Łączymy: najwcześniejszy start,
      // najpóźniejszy koniec.
      const byDate = new Map<string, any>()
      for (const d of parsed.dates) {
        const prev = byDate.get(d.date)
        if (!prev) { byDate.set(d.date, { ...d }); continue }
        const starts = [prev.start_time, d.start_time].filter(Boolean).sort()
        const ends = [prev.end_time, d.end_time].filter(Boolean).sort()
        prev.start_time = starts[0] || null
        prev.end_time = ends.length ? ends[ends.length - 1] : null
      }
      parsed.dates = Array.from(byDate.values())
    } else {
      parsed.dates = []
    }
    // Wyliczamy start_date/end_date dla wstecznej zgodności — reszta
    // formularza (podgląd, itd.) może jeszcze na nie liczyć, dopóki
    // wszystkie miejsca nie przejdą w pełni na tablicę dates.
    // Numer telefonu: ta sama reguła formatu co w bazie (lib/safeTel.ts). Zły albo pusty -> null,
    // żeby formularz nigdy nie dostał śmieci z błędnego odczytu.
    parsed.reservation_phone = safeTel(typeof parsed.reservation_phone === 'string' ? parsed.reservation_phone : null)

    // Nowe pola: sprawdzamy format po stronie serwera, żeby formularz nie dostał śmieci.
    const cc = typeof parsed.country_code === 'string' ? parsed.country_code.trim().toUpperCase() : ''
    parsed.country_code = /^[A-Z]{2}$/.test(cc) ? cc : null
    const pc = typeof parsed.postal_code === 'string' ? parsed.postal_code.trim() : ''
    parsed.postal_code = pc && pc.length <= 12 && /\d/.test(pc) ? pc : null
    parsed.price_currency = parsed.price_currency === 'EUR' ? 'EUR' : 'PLN'

    const derived = deriveStartEnd(parsed.dates)
    parsed.start_date = derived.start_date
    parsed.start_time = derived.start_time
    parsed.end_date = derived.end_date
    parsed.end_time = derived.end_time

    return NextResponse.json(parsed)
  } catch (e) {
    console.error('Scan error:', e instanceof Error ? e.message : e, '| odpowiedz modelu:', text)
    return NextResponse.json({ error: 'Nie udało się przeanalizować plakatu' }, { status: 400 })
  }
}