-- =============================================================================
-- Rentroll — 0027 the rate unit is a noun, not a phrase
--
-- Every surface renders this column as `per {rate_unit}`, so the stored value
-- must be the bare noun. Rows carrying their own "per " — seed data, and
-- anything written through the free-text side of the vendor API — render as
-- "₦50,000 per per visit".
--
-- Normalised in the data as well as at the write path, because a value that is
-- wrong in the table will eventually be read by something that has not learned
-- to compensate for it. A CHECK keeps it that way.
-- =============================================================================

update public.vendors
   set rate_unit = nullif(btrim(regexp_replace(rate_unit, '^\s*per\s+', '', 'i')), '')
 where rate_unit is not null
   and rate_unit ~* '^\s*per\s+';

alter table public.vendors
  drop constraint if exists vendors_rate_unit_is_bare;

alter table public.vendors
  add constraint vendors_rate_unit_is_bare
    check (rate_unit is null or rate_unit !~* '^\s*per\s');

comment on column public.vendors.rate_unit is
  'The bare unit a rate is quoted in — "visit", "hour", "day", "job". Stored '
  'WITHOUT a leading "per": every read renders it as "per {rate_unit}", and a '
  'value that carries its own preposition prints "per per visit".';
