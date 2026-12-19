-- 0009_sync_with_production.sql
-- 2026-12-19 (B3): ten plik ustawia bazę zbudowaną z migracji 0000-0008 dokładnie tak, jak wygląda
-- produkcja (Supabase, projekt Evently). Powód: część zmian robiono ręcznie w Supabase SQL Editor i nie
-- trafiły do repo, więc baza odtworzona z samych migracji (np. środowisko testowe) różniła się od produkcji,
-- m.in. NIE miała triggera protect_event_admin_columns, miała publiczny INSERT do Storage i limit 15 MB.
--
-- Zrzut produkcji z 2026-12-19 (zapytanie b3-inventory.sql) porównano z bazą zbudowaną z 0000-0009:
-- wynik porównania to zero różnic w tabelach, kolumnach, ograniczeniach, indeksach, funkcjach, uprawnieniach
-- funkcji i tabel, politykach RLS, triggerach, widokach i bucketcie.
--
-- NIE URUCHAMIAJ NA PRODUKCJI: produkcja już tak wygląda. Plik jest dla nowych baz (środowisko testowe, B10).
-- Jest napisany tak, żeby ponowne wykonanie niczego nie psuło (if not exists, drop if exists, create or replace),
-- ale nie ma po co go tam puszczać.
--
-- Poza zakresem (zarządza tym Supabase albo ustawia się w panelu): rozszerzenia (pg_cron, pgcrypto,
-- uuid-ossp, pg_graphql, supabase_vault), funkcja rls_auto_enable() i jej event trigger, schematy auth/storage.

begin;

-- 1. Kolumny events dodane ręcznie w produkcji (brak w 0000-0008)
alter table public.events add column if not exists gallery_urls text[] not null default '{}'::text[];
alter table public.events add column if not exists photos_url text;
alter table public.events add column if not exists price_currency text not null default 'PLN'::text;
alter table public.events add column if not exists price_note text;
alter table public.events add column if not exists reservation_phone text;

-- 2. Funkcje pomocnicze używane przez polityki, ograniczenia i triggery (brak w 0000-0008)
-- is_staff()
CREATE OR REPLACE FUNCTION public.is_staff()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select exists (
    select 1 from public.profiles p
    where p.id = auth.uid() and p.role in ('admin', 'moderator')
  )
$function$;

-- has_role_admin_mod()
CREATE OR REPLACE FUNCTION public.has_role_admin_mod()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select exists (
    select 1 from public.profiles
    where id = auth.uid() and role = any (array['admin', 'moderator'])
  );
$function$;

-- has_role_organizer()
CREATE OR REPLACE FUNCTION public.has_role_organizer()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select exists (
    select 1 from public.profiles
    where id = auth.uid() and role = 'organizer'
  );
$function$;

-- can_add_event_contact(p_event_id uuid)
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

-- can_add_event_dates(p_event_id uuid)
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

-- gallery_urls_ok(u text[])
CREATE OR REPLACE FUNCTION public.gallery_urls_ok(u text[])
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE PARALLEL SAFE
 SET search_path TO ''
AS $function$
  select coalesce(cardinality(u), 0) <= 6
     and not exists (
       select 1 from unnest(u) x
       where x is null
          or length(x) > 500
          or x !~ '^https://[a-z0-9-]+\.supabase\.co/storage/v1/object/public/event-images/[^/]+$'
     )
$function$;

-- Funkcje, których treść w produkcji różni się od migracji (wersje produkcyjne)
-- handle_new_user()
CREATE OR REPLACE FUNCTION public.handle_new_user()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  INSERT INTO public.profiles (id)
  VALUES (new.id)
  ON CONFLICT (id) DO NOTHING;
  RETURN new;
END;
$function$;

-- replace_event_dates(p_event_id uuid, p_dates jsonb)
CREATE OR REPLACE FUNCTION public.replace_event_dates(p_event_id uuid, p_dates jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_found boolean;
  v_created_by uuid;
  v_role text;
begin
  select true, created_by into v_found, v_created_by from events where id = p_event_id;
  if v_found is not true then
    raise exception 'Wydarzenie nie istnieje';
  end if;

  select role into v_role from profiles where id = auth.uid();

  -- Personel może edytować każde wydarzenie (także zgłoszone anonimowo, created_by = null).
  -- Pozostali tylko własne.
  if coalesce(v_role, '') not in ('admin', 'moderator')
     and (v_created_by is null or auth.uid() is distinct from v_created_by) then
    raise exception 'Brak uprawnień do edycji terminów tego wydarzenia';
  end if;

  delete from event_dates where event_id = p_event_id;

  insert into event_dates (event_id, date, start_time, end_time, starts_at)
  select
    p_event_id,
    r.date::date,
    nullif(r.start_time, '')::time,
    nullif(r.end_time, '')::time,
    r.starts_at::timestamp
  from jsonb_to_recordset(p_dates) as r(date text, start_time text, end_time text, starts_at text);
end;
$function$;

-- Uprawnienia do uruchamiania: replace_event_dates tylko dla zalogowanych (i service_role), nie dla anona
revoke all on function public.replace_event_dates(uuid, jsonb) from public, anon;
grant execute on function public.replace_event_dates(uuid, jsonb) to authenticated, service_role;

-- 3. Ograniczenia (CHECK) z produkcji, dodawane tylko gdy brakuje. NOT NULL pomijamy (to część definicji kolumn).
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'event_attendees_event_id_fkey' and conrelid = 'public.event_attendees'::regclass) then
    alter table public.event_attendees add constraint event_attendees_event_id_fkey FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE CASCADE;
  end if;
end $$;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'event_attendees_pkey' and conrelid = 'public.event_attendees'::regclass) then
    alter table public.event_attendees add constraint event_attendees_pkey PRIMARY KEY (id);
  end if;
end $$;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'event_attendees_user_id_event_id_key' and conrelid = 'public.event_attendees'::regclass) then
    alter table public.event_attendees add constraint event_attendees_user_id_event_id_key UNIQUE (user_id, event_id);
  end if;
end $$;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'event_attendees_user_id_fkey' and conrelid = 'public.event_attendees'::regclass) then
    alter table public.event_attendees add constraint event_attendees_user_id_fkey FOREIGN KEY (user_id) REFERENCES profiles(id) ON DELETE CASCADE;
  end if;
end $$;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'event_contacts_email_check' and conrelid = 'public.event_contacts'::regclass) then
    alter table public.event_contacts add constraint event_contacts_email_check CHECK (((char_length(email) <= 254) AND (email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'::text)));
  end if;
end $$;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'event_contacts_event_id_fkey' and conrelid = 'public.event_contacts'::regclass) then
    alter table public.event_contacts add constraint event_contacts_event_id_fkey FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE CASCADE;
  end if;
end $$;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'event_contacts_pkey' and conrelid = 'public.event_contacts'::regclass) then
    alter table public.event_contacts add constraint event_contacts_pkey PRIMARY KEY (event_id);
  end if;
end $$;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'event_dates_event_id_fkey' and conrelid = 'public.event_dates'::regclass) then
    alter table public.event_dates add constraint event_dates_event_id_fkey FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE CASCADE;
  end if;
end $$;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'event_dates_pkey' and conrelid = 'public.event_dates'::regclass) then
    alter table public.event_dates add constraint event_dates_pkey PRIMARY KEY (id);
  end if;
end $$;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'events_address_len' and conrelid = 'public.events'::regclass) then
    alter table public.events add constraint events_address_len CHECK ((char_length(address) <= 250));
  end if;
end $$;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'events_city_len' and conrelid = 'public.events'::regclass) then
    alter table public.events add constraint events_city_len CHECK ((char_length(city) <= 100));
  end if;
end $$;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'events_created_by_fkey' and conrelid = 'public.events'::regclass) then
    alter table public.events add constraint events_created_by_fkey FOREIGN KEY (created_by) REFERENCES auth.users(id);
  end if;
end $$;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'events_description_len' and conrelid = 'public.events'::regclass) then
    alter table public.events add constraint events_description_len CHECK ((char_length(description) <= 10000));
  end if;
end $$;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'events_gallery_urls_valid' and conrelid = 'public.events'::regclass) then
    alter table public.events add constraint events_gallery_urls_valid CHECK (gallery_urls_ok(gallery_urls));
  end if;
end $$;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'events_location_notes_len' and conrelid = 'public.events'::regclass) then
    alter table public.events add constraint events_location_notes_len CHECK ((char_length(location_notes) <= 500));
  end if;
end $$;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'events_no_angle_brackets' and conrelid = 'public.events'::regclass) then
    alter table public.events add constraint events_no_angle_brackets CHECK (((title !~ '[<>]'::text) AND (city !~ '[<>]'::text) AND ((address IS NULL) OR (address !~ '[<>]'::text)) AND ((venue_name IS NULL) OR (venue_name !~ '[<>]'::text))));
  end if;
end $$;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'events_organizer_name_len' and conrelid = 'public.events'::regclass) then
    alter table public.events add constraint events_organizer_name_len CHECK ((char_length(organizer_name) <= 300));
  end if;
end $$;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'events_photos_url_format' and conrelid = 'public.events'::regclass) then
    alter table public.events add constraint events_photos_url_format CHECK (((photos_url IS NULL) OR ((photos_url ~* '^https?://'::text) AND (char_length(photos_url) <= 500))));
  end if;
end $$;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'events_pkey' and conrelid = 'public.events'::regclass) then
    alter table public.events add constraint events_pkey PRIMARY KEY (id);
  end if;
end $$;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'events_price_currency_check' and conrelid = 'public.events'::regclass) then
    alter table public.events add constraint events_price_currency_check CHECK ((price_currency = ANY (ARRAY['PLN'::text, 'EUR'::text])));
  end if;
end $$;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'events_price_note_length' and conrelid = 'public.events'::regclass) then
    alter table public.events add constraint events_price_note_length CHECK (((price_note IS NULL) OR (char_length(price_note) <= 80)));
  end if;
end $$;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'events_reservation_phone_format' and conrelid = 'public.events'::regclass) then
    alter table public.events add constraint events_reservation_phone_format CHECK (((reservation_phone IS NULL) OR (reservation_phone ~ '^[+(]?[0-9][0-9 ()-]{4,18}[0-9]$'::text)));
  end if;
end $$;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'events_schedule_size' and conrelid = 'public.events'::regclass) then
    alter table public.events add constraint events_schedule_size CHECK ((pg_column_size(schedule) <= 100000));
  end if;
end $$;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'events_schedule_type_check' and conrelid = 'public.events'::regclass) then
    alter table public.events add constraint events_schedule_type_check CHECK ((schedule_type = ANY (ARRAY['range'::text, 'per_day'::text, 'recurring'::text, 'needs_review'::text])));
  end if;
end $$;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'events_short_description_len' and conrelid = 'public.events'::regclass) then
    alter table public.events add constraint events_short_description_len CHECK ((char_length(short_description) <= 500));
  end if;
end $$;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'events_slug_key' and conrelid = 'public.events'::regclass) then
    alter table public.events add constraint events_slug_key UNIQUE (slug);
  end if;
end $$;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'events_status_check' and conrelid = 'public.events'::regclass) then
    alter table public.events add constraint events_status_check CHECK ((status = ANY (ARRAY['draft'::text, 'pending'::text, 'published'::text, 'archived'::text])));
  end if;
end $$;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'events_title_len' and conrelid = 'public.events'::regclass) then
    alter table public.events add constraint events_title_len CHECK ((char_length(title) <= 200));
  end if;
end $$;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'events_urls_check' and conrelid = 'public.events'::regclass) then
    alter table public.events add constraint events_urls_check CHECK ((((ticket_url IS NULL) OR ((ticket_url ~* '^https?://'::text) AND (char_length(ticket_url) <= 1000))) AND ((website_url IS NULL) OR ((website_url ~* '^https?://'::text) AND (char_length(website_url) <= 1000))) AND ((image_url IS NULL) OR ((image_url ~* '^https?://'::text) AND (char_length(image_url) <= 1000))) AND ((cover_image_url IS NULL) OR ((cover_image_url ~* '^https?://'::text) AND (char_length(cover_image_url) <= 1000)))));
  end if;
end $$;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'events_venue_name_len' and conrelid = 'public.events'::regclass) then
    alter table public.events add constraint events_venue_name_len CHECK ((char_length(venue_name) <= 200));
  end if;
end $$;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'profiles_bio_chk' and conrelid = 'public.profiles'::regclass) then
    alter table public.profiles add constraint profiles_bio_chk CHECK (((bio IS NULL) OR (char_length(bio) <= 2000)));
  end if;
end $$;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'profiles_bio_length_check' and conrelid = 'public.profiles'::regclass) then
    alter table public.profiles add constraint profiles_bio_length_check CHECK (((bio IS NULL) OR (char_length(bio) <= 500)));
  end if;
end $$;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'profiles_city_chk' and conrelid = 'public.profiles'::regclass) then
    alter table public.profiles add constraint profiles_city_chk CHECK (((city IS NULL) OR (char_length(city) <= 100)));
  end if;
end $$;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'profiles_city_length_check' and conrelid = 'public.profiles'::regclass) then
    alter table public.profiles add constraint profiles_city_length_check CHECK (((city IS NULL) OR (char_length(city) <= 80)));
  end if;
end $$;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'profiles_cover_url_check' and conrelid = 'public.profiles'::regclass) then
    alter table public.profiles add constraint profiles_cover_url_check CHECK (((cover_url IS NULL) OR ((char_length(cover_url) <= 300) AND (cover_url ~* '^https://[^\s]+$'::text))));
  end if;
end $$;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'profiles_facebook_url_check' and conrelid = 'public.profiles'::regclass) then
    alter table public.profiles add constraint profiles_facebook_url_check CHECK (((facebook_url IS NULL) OR ((char_length(facebook_url) <= 200) AND (facebook_url ~* '^https://(www\.|m\.)?(facebook\.com|fb\.com)/[^\s]+$'::text))));
  end if;
end $$;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'profiles_id_fkey' and conrelid = 'public.profiles'::regclass) then
    alter table public.profiles add constraint profiles_id_fkey FOREIGN KEY (id) REFERENCES auth.users(id);
  end if;
end $$;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'profiles_instagram_url_check' and conrelid = 'public.profiles'::regclass) then
    alter table public.profiles add constraint profiles_instagram_url_check CHECK (((instagram_url IS NULL) OR ((char_length(instagram_url) <= 200) AND (instagram_url ~* '^https://(www\.)?instagram\.com/[^\s]+$'::text))));
  end if;
end $$;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'profiles_org_name_chk' and conrelid = 'public.profiles'::regclass) then
    alter table public.profiles add constraint profiles_org_name_chk CHECK (((organization_name IS NULL) OR (((char_length(organization_name) >= 1) AND (char_length(organization_name) <= 100)) AND (organization_name !~ '[\r\n\t]'::text))));
  end if;
end $$;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'profiles_phone_chk' and conrelid = 'public.profiles'::regclass) then
    alter table public.profiles add constraint profiles_phone_chk CHECK (((phone IS NULL) OR (char_length(phone) <= 40)));
  end if;
end $$;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'profiles_pkey' and conrelid = 'public.profiles'::regclass) then
    alter table public.profiles add constraint profiles_pkey PRIMARY KEY (id);
  end if;
end $$;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'profiles_urls_chk' and conrelid = 'public.profiles'::regclass) then
    alter table public.profiles add constraint profiles_urls_chk CHECK ((((website_url IS NULL) OR ((website_url ~* '^https?://'::text) AND (char_length(website_url) <= 500))) AND ((facebook_url IS NULL) OR ((facebook_url ~* '^https://'::text) AND (char_length(facebook_url) <= 500))) AND ((instagram_url IS NULL) OR ((instagram_url ~* '^https://'::text) AND (char_length(instagram_url) <= 500))) AND ((avatar_url IS NULL) OR ((avatar_url ~* '^https://'::text) AND (char_length(avatar_url) <= 1000))) AND ((cover_url IS NULL) OR ((cover_url ~* '^https://'::text) AND (char_length(cover_url) <= 1000)))));
  end if;
end $$;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'profiles_username_key' and conrelid = 'public.profiles'::regclass) then
    alter table public.profiles add constraint profiles_username_key UNIQUE (username);
  end if;
end $$;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'profiles_website_url_check' and conrelid = 'public.profiles'::regclass) then
    alter table public.profiles add constraint profiles_website_url_check CHECK (((website_url IS NULL) OR ((char_length(website_url) <= 200) AND (website_url ~* '^https://[^\s]+$'::text))));
  end if;
end $$;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'role_check' and conrelid = 'public.profiles'::regclass) then
    alter table public.profiles add constraint role_check CHECK ((role = ANY (ARRAY['admin'::text, 'moderator'::text, 'organizer'::text, 'user'::text])));
  end if;
end $$;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'saved_events_event_id_fkey' and conrelid = 'public.saved_events'::regclass) then
    alter table public.saved_events add constraint saved_events_event_id_fkey FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE CASCADE;
  end if;
end $$;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'saved_events_pkey' and conrelid = 'public.saved_events'::regclass) then
    alter table public.saved_events add constraint saved_events_pkey PRIMARY KEY (id);
  end if;
end $$;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'saved_events_user_id_event_id_key' and conrelid = 'public.saved_events'::regclass) then
    alter table public.saved_events add constraint saved_events_user_id_event_id_key UNIQUE (user_id, event_id);
  end if;
end $$;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'saved_events_user_id_fkey' and conrelid = 'public.saved_events'::regclass) then
    alter table public.saved_events add constraint saved_events_user_id_fkey FOREIGN KEY (user_id) REFERENCES profiles(id) ON DELETE CASCADE;
  end if;
end $$;

-- Produkcja nie ma klucza obcego events.deleted_by (kolumna istniała przed migracją 0007, a "references" w
-- "add column if not exists" nie działa dla istniejącej kolumny). Zrównujemy bazę z produkcją.
alter table public.events drop constraint if exists events_deleted_by_fkey;

-- 4. Trigger chroniący kolumny administracyjne (funkcja jest w 0007, trigger nie był tworzony w żadnej migracji)
drop trigger if exists protect_event_admin_columns on public.events;
create trigger protect_event_admin_columns before insert or update on public.events
  for each row execute function public.protect_event_admin_columns();

-- 5. Polityki RLS: stare z baseline usuwamy, w ich miejsce wersje produkcyjne
drop policy if exists "Publiczny odczyt wydarzeń" on public.events;
drop policy if exists "Publiczny odczyt terminów" on public.event_dates;
drop policy if exists "Anyone can view attendance" on public.event_attendees;
drop policy if exists "Allow authenticated uploads 1o4y39n_0" on storage.objects;
drop policy if exists "Allow public read 1o4y39n_0" on storage.objects;

drop policy if exists "Odczyt wydarzeń" on public.events;
create policy "Odczyt wydarzeń" on public.events as permissive for SELECT to public
  using ((((deleted_at IS NULL) AND (status = ANY (ARRAY['published'::text, 'archived'::text]))) OR is_staff() OR (created_by = auth.uid())));

drop policy if exists "Dodawanie wydarzeń" on public.events;
create policy "Dodawanie wydarzeń" on public.events as permissive for INSERT to public
  with check ((has_role_admin_mod() OR ((created_by = auth.uid()) AND (status = 'published'::text) AND (source = 'organizer'::text) AND has_role_organizer()) OR ((created_by IS NULL) AND (status = 'pending'::text) AND (source = 'public'::text))));

drop policy if exists "Edytowanie wydarzen" on public.events;
create policy "Edytowanie wydarzen" on public.events as permissive for UPDATE to public
  using ((has_role_admin_mod() OR ((created_by = auth.uid()) AND has_role_organizer() AND (status = ANY (ARRAY['published'::text, 'draft'::text, 'archived'::text])))))
  with check ((has_role_admin_mod() OR ((created_by = auth.uid()) AND has_role_organizer() AND (status = ANY (ARRAY['published'::text, 'draft'::text, 'archived'::text])))));

drop policy if exists "Odczyt terminów" on public.event_dates;
create policy "Odczyt terminów" on public.event_dates as permissive for SELECT to public
  using ((EXISTS ( SELECT 1
   FROM events e
  WHERE (e.id = event_dates.event_id))));

drop policy if exists "Dodawanie terminów" on public.event_dates;
create policy "Dodawanie terminów" on public.event_dates as permissive for INSERT to public
  with check (can_add_event_dates(event_id));

drop policy if exists "Dodawanie kontaktu" on public.event_contacts;
create policy "Dodawanie kontaktu" on public.event_contacts as permissive for INSERT to anon, authenticated
  with check (can_add_event_contact(event_id));

drop policy if exists "Users can view own attendance" on public.event_attendees;
create policy "Users can view own attendance" on public.event_attendees as permissive for SELECT to authenticated
  using ((auth.uid() = user_id));

-- 6. Widoki: wersje produkcyjne (z kolumnami dodanymi ręcznie), z jawnymi uprawnieniami tylko do odczytu
drop view if exists public.public_events;
create view public.public_events with (security_invoker = true) as
SELECT id,
    created_at,
    updated_at,
    title,
    slug,
    description,
    short_description,
    start_date,
    end_date,
    city,
    address,
    venue_name,
    latitude,
    longitude,
    country_code,
    category,
    tags,
    cover_image_url,
    is_free,
    price_from,
    ticket_url,
    organizer_name,
    website_url,
    status,
    is_featured,
    view_count,
    save_count,
    image_url,
    schedule,
    schedule_type,
    location_notes,
    deleted_at,
    source,
    created_by,
    reservation_phone,
    price_currency,
    price_note,
    photos_url,
    gallery_urls
   FROM events;
revoke all on public.public_events from anon, authenticated;
grant select on public.public_events to anon, authenticated;

drop view if exists public.public_organizer_profiles;
create view public.public_organizer_profiles with (security_invoker = false) as
SELECT id,
    organization_name,
    avatar_url,
    bio,
    city,
    website_url,
    facebook_url,
    instagram_url,
    cover_url
   FROM profiles
  WHERE (role = ANY (ARRAY['organizer'::text, 'admin'::text])) AND (COALESCE(organization_name, ''::text) <> ''::text OR COALESCE(avatar_url, ''::text) <> ''::text);
revoke all on public.public_organizer_profiles from anon, authenticated;
grant select on public.public_organizer_profiles to anon, authenticated;

drop view if exists public.published_events_with_next_date;
create view public.published_events_with_next_date with (security_invoker = true) as
SELECT e.id,
    e.created_at,
    e.updated_at,
    e.title,
    e.slug,
    e.description,
    e.short_description,
    e.start_date,
    e.end_date,
    e.city,
    e.address,
    e.venue_name,
    e.latitude,
    e.longitude,
    e.country_code,
    e.category,
    e.tags,
    e.cover_image_url,
    e.is_free,
    e.price_from,
    e.ticket_url,
    e.organizer_name,
    e.website_url,
    e.status,
    e.is_featured,
    e.view_count,
    e.save_count,
    e.image_url,
    e.schedule,
    e.schedule_type,
    d.date AS next_date,
    d.start_time AS next_start_time,
    d.end_time AS next_end_time,
    d.starts_at AS next_starts_at,
    e.created_by,
    e.reservation_phone,
    e.price_currency,
    e.price_note,
    e.photos_url,
    e.gallery_urls
   FROM events e
     JOIN LATERAL ( SELECT ed.date,
            ed.start_time,
            ed.end_time,
            ed.starts_at
           FROM event_dates ed
          WHERE ed.event_id = e.id AND COALESCE(((ed.date + ed.end_time) AT TIME ZONE 'Europe/Warsaw'::text), ((ed.date + '23:59:59'::time without time zone) AT TIME ZONE 'Europe/Warsaw'::text)) >= now()
          ORDER BY ed.starts_at
         LIMIT 1) d ON true
  WHERE e.status = 'published'::text AND e.deleted_at IS NULL;
revoke all on public.published_events_with_next_date from anon, authenticated;
grant select on public.published_events_with_next_date to anon, authenticated;

-- 7. Uprawnienia tabel (stan produkcji; REFERENCES, TRIGGER i TRUNCATE dla anona to domyślne uprawnienia Supabase,
--    przez API PostgREST nieosiągalne, do ewentualnego zaostrzenia osobno)
revoke all on public.event_attendees from anon;
revoke all on public.profiles from anon;
revoke all on public.saved_events from anon, authenticated;
revoke update, delete on public.events from anon;
revoke update, delete on public.event_dates from anon;
-- Kolumny events dodane ręcznie są odczytywalne dla anona (potrzebne widokom z security_invoker)
grant select (gallery_urls, photos_url, price_currency, price_note, reservation_phone) on public.events to anon;
-- Uprawnienia kolumnowe obecne w produkcji (dublują uprawnienia tabelowe, zostawione dla zgodności 1:1)
grant select (gallery_urls) on public.events to authenticated;
grant insert (id) on public.events to anon, authenticated;

-- 8. Storage: bucket event-images ma limit 5 MB (zgodnie z formularzem), nie 15 MB
update storage.buckets set file_size_limit = 5242880 where id = 'event-images';

-- 9. Harmonogram pg_cron (jeśli rozszerzenie jest włączone): archiwizacja o 02:00 UTC i czyszczenie kosza o 03:00 UTC
do $$ begin
  if to_regprocedure('cron.schedule(text,text,text)') is not null then
    if not exists (select 1 from cron.job where jobname = 'archive-past-events') then
      perform cron.schedule('archive-past-events', '0 2 * * *', 'SELECT archive_past_events()');
    end if;
    if not exists (select 1 from cron.job where jobname = 'purge-trash') then
      perform cron.schedule('purge-trash', '0 3 * * *', 'select public.purge_trash();');
    end if;
  end if;
end $$;

commit;
