-- 0008_no_angle_brackets.sql
-- 2026-12-06 (audyt, K1): obrona w głębi po poprawce XSS w popupie mapy.
-- Tytuł, miasto, adres i nazwa miejsca nie mogą zawierać znaków < ani >,
-- więc nawet przyszły błąd w kodzie (nowy dymek, nowy widok z innerHTML)
-- nie wykona kodu HTML wpisanego przez anonima przez bezpośrednie API.
-- Wykonano ręcznie w Supabase SQL Editor 2026-12-06.
-- Wycofanie: alter table public.events drop constraint events_no_angle_brackets;

alter table public.events add constraint events_no_angle_brackets check (
  title !~ '[<>]'
  and city !~ '[<>]'
  and (address is null or address !~ '[<>]')
  and (venue_name is null or venue_name !~ '[<>]')
);