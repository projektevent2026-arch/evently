-- rollback/0010_rollback.sql
-- 2026-12-30 (B6): przywraca stan sprzed 0010 (goście mogą zapisywać zgłoszenia bezpośrednio przez anon).
-- Uruchom w Supabase SQL Editor tylko wtedy, gdy po wdrożeniu B6 zgłoszenia gości przestały działać
-- i nie da się tego szybko naprawić. Pamiętaj, że wtedy znów nie ma ochrony Turnstile dla zapisu do bazy.
-- Ten plik NIE jest migracją (leży poza supabase/migrations), nie uruchamia go żadne narzędzie samo.

begin;

drop policy if exists "Dodawanie wydarzeń" on public.events;
create policy "Dodawanie wydarzeń" on public.events as permissive for INSERT to public
  with check ((has_role_admin_mod() OR ((created_by = auth.uid()) AND (status = 'published'::text) AND (source = 'organizer'::text) AND has_role_organizer()) OR ((created_by IS NULL) AND (status = 'pending'::text) AND (source = 'public'::text))));

CREATE OR REPLACE FUNCTION public.can_add_event_contact(p_event_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select exists (
    select 1 from public.events e
    where e.id = p_event_id
      and (public.is_staff() or e.created_by = auth.uid()
           or (e.created_by is null and e.status = 'pending' and e.source = 'public'))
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
      and (public.is_staff() or e.created_by = auth.uid()
           or (e.created_by is null and e.status = 'pending'))
  )
$function$;

drop policy if exists "Dodawanie kontaktu" on public.event_contacts;
create policy "Dodawanie kontaktu" on public.event_contacts as permissive for INSERT to anon, authenticated
  with check (can_add_event_contact(event_id));

grant insert on public.events to anon;
grant insert (id) on public.events to anon;
grant insert on public.event_dates to anon;
grant insert on public.event_contacts to anon;

commit;
