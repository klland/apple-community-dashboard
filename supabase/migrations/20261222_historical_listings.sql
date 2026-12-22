begin;
create table if not exists public.historical_listings (
  row_key text primary key, dedupe_key text not null, listed_on date,
  source text not null, category text not null, product_id text,
  model text not null, spec text, battery text, price_twd integer,
  currency text not null default 'TWD', listing_type text,
  included_in_asking_summary boolean not null default false,
  exclusion_reason text not null default '',
  imported_at timestamptz not null default now()
);
create index if not exists historical_listings_product_spec_idx
  on public.historical_listings (product_id, spec, listed_on desc)
  where included_in_asking_summary;
create index if not exists historical_listings_source_date_idx
  on public.historical_listings (source, listed_on desc);
create index if not exists historical_listings_dedupe_idx
  on public.historical_listings (dedupe_key);
alter table public.historical_listings enable row level security;
create or replace function public.get_historical_asking_summary(p_product_id text, p_spec text)
returns table (month text, sample_count bigint, p25 numeric, median numeric, p75 numeric, total_count bigint)
language sql stable security definer set search_path = public as $$
  with scoped as (
    select listed_on, price_twd from public.historical_listings
    where product_id = p_product_id and spec = p_spec
      and included_in_asking_summary and price_twd is not null)
  select to_char(date_trunc('month', listed_on), 'YYYY-MM'), count(*),
    percentile_cont(0.25) within group (order by price_twd),
    percentile_cont(0.5) within group (order by price_twd),
    percentile_cont(0.75) within group (order by price_twd),
    (select count(*) from scoped)
  from scoped group by date_trunc('month', listed_on)
  having count(*) >= 5 order by date_trunc('month', listed_on);
$$;
create or replace function public.get_historical_listings(p_product_id text, p_spec text, p_limit integer default 50, p_offset integer default 0)
returns table (listed_on date, source text, model text, spec text, battery text, price_twd integer, listing_type text)
language sql stable security definer set search_path = public as $$
  select listed_on, source, model, spec, battery, price_twd, listing_type
  from public.historical_listings
  where product_id = p_product_id and spec = p_spec and included_in_asking_summary
  order by listed_on desc limit greatest(1, least(p_limit, 200)) offset greatest(0, p_offset);
$$;
create or replace function public.get_historical_listings_count()
returns table (total_count bigint, included_count bigint)
language sql stable security definer set search_path = public as $$
  select count(*), count(*) filter (where included_in_asking_summary)
  from public.historical_listings;
$$;
revoke all on function public.get_historical_asking_summary(text, text) from public;
revoke all on function public.get_historical_listings(text, text, integer, integer) from public;
revoke all on function public.get_historical_listings_count() from public;
grant execute on function public.get_historical_asking_summary(text, text) to anon, authenticated;
grant execute on function public.get_historical_listings(text, text, integer, integer) to anon, authenticated;
grant execute on function public.get_historical_listings_count() to anon, authenticated;
commit;
