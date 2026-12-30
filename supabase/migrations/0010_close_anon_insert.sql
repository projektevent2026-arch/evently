-- 0010_close_anon_insert.sql
-- 2026-12-30 (B6): zamyka bezpośredni zapis zgłoszeń gościa do bazy przez klucz anon.
--
-- Do tej pory formularz gościa wstawiał wiersze do events, event_dates i event_contacts prosto z przeglądarki
-- jako anon (polityka RLS dopuszczała: created_by null, status pending, source public). Każdy, kto zna publiczny
-- klucz anon (jest w kodzie strony), mógł więc zasypywać kolejkę moderacji z pominięciem formularza, a więc
-- i z pominięciem Cloudflare Turnstile. Po tej migracji gość nie ma żadnego prawa zapisu: zgłoszenie przyjmuje
-- tylko /api/submit-event (Turnstile, limit na IP, walidacja), które zapisuje kluczem service_role.
-- Zalogowany organizator i personel dodają wydarzenia jak dotąd, przez RLS.
--
-- KOLEJNOŚĆ WDROŻENIA NA PRODUKCJI (ważna):
--   1) w Vercelu ustaw NEXT_PUBLIC_TURNSTILE_SITE_KEY i TURNSTILE_SECRET_KEY (Production), zrób redeploy,
--   2) wdróż kod z /api/submit-event i nowym formularzem,
--   3) sprawdź na produkcji, że zgłoszenie gościa przechodzi (trafia do kolejki "Oczekujące"),
--   4) dopiero wtedy uruchom ten plik w Supabase SQL Editor.
-- Uruchomiony za wcześnie, wyłączy zgłoszenia gości (stary formularz dostanie błąd uprawnień).
-- Wycofanie: supabase/rollback/0010_rollback.sql.
--
-- Plik jest idempotentny (drop policy if exists, create or replace, revoke).

begin;

-- 1) events: INSERT tylko dla personelu i organizatora (własne wydarzenie, od razu opublikowane)
drop policy if exists "Dodawanie wydarzeń" on public.events;
create policy "Dodawanie wydarzeń" on public.events as permissive for INSERT to public
  with check ((has_role_admin_mod() OR ((created_by = auth.uid()) AND (status = 'published'::text) AND (source = 'organizer'::text) AND has_role_organizer())));

-- 2) funkcje pomocnicze polityk: bez gałęzi "zgłoszenie bez konta"
CREATE OR REPLACE FUNCTION public.can_add_event_contact(p_event_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select exists (
    select 1 from public.events e
    where e.id = p_event_id
      and (public.is_staff() or e.created_by = auth.uid())
  )
$function$;

CREATE OR REPLACE FUNCTION public.can_add_event_dates(p_event_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select exists (
    select 1 from public.events e
    where e.id = p_event_id
      and (public.is_staff() or e.created_by = auth.uid())
  )
$function$;

-- 3) event_contacts: wstawianie tylko dla zalogowanych (anon wypada z polityki)
drop policy if exists "Dodawanie kontaktu" on public.event_contacts;
create policy "Dodawanie kontaktu" on public.event_contacts as permissive for INSERT to authenticated
  with check (can_add_event_contact(event_id));

-- 4) uprawnienia: anon traci INSERT także na poziomie tabel (druga warstwa obok RLS).
--    Osobno kolumna id w events, bo miał na niej uprawnienie kolumnowe.
revoke insert on public.events from anon;
revoke insert (id) on public.events from anon;
revoke insert on public.event_dates from anon;
revoke insert on public.event_contacts from anon;

commit;
