-- 41_calendar_entry_variants.sql
-- Per-channel versions of a calendar post: the caption for Instagram, X,
-- LinkedIn and so on, derived from the main post. Plain text on purpose (not
-- Yjs): one short caption per channel, saved with a debounce from the panel.
--
-- One row per (post, channel). Members read; EDITOR/ADMIN write. The entry must
-- belong to the same workspace as the row (stops pointing a variant in your
-- workspace at another workspace's post). Every business_id correlation is
-- qualified with the outer table (see the RLS note in CLAUDE.md).
--
-- Needs 07 (calendar_entries). Run in the Supabase SQL editor. Idempotent.

begin;

create table if not exists public.calendar_entry_variants (
  id          uuid primary key default gen_random_uuid(),
  entry_id    uuid not null references public.calendar_entries (id) on delete cascade,
  business_id uuid not null references public.businesses (id) on delete cascade,
  channel     text not null check (channel in (
                'instagram','x','linkedin','facebook','tiktok','threads','blog','newsletter'
              )),
  text        text not null default '' check (char_length(text) <= 70000),
  media_note  text check (media_note is null or char_length(media_note) <= 2000),
  updated_by  uuid references public.users (id) on delete set null,
  created_at  timestamp with time zone not null default now(),
  updated_at  timestamp with time zone not null default now(),
  constraint calendar_entry_variants_entry_channel unique (entry_id, channel)
);

create index if not exists idx_calendar_entry_variants_business_id
  on public.calendar_entry_variants (business_id);

alter table public.calendar_entry_variants enable row level security;

drop policy if exists "members read calendar_entry_variants" on public.calendar_entry_variants;
create policy "members read calendar_entry_variants" on public.calendar_entry_variants
  for select using (
    exists (
      select 1 from public.business_members bm
      where bm.business_id = calendar_entry_variants.business_id
        and bm.user_id = auth.uid()
    )
  );

drop policy if exists "editors create calendar_entry_variants" on public.calendar_entry_variants;
create policy "editors create calendar_entry_variants" on public.calendar_entry_variants
  for insert with check (
    exists (
      select 1 from public.business_members bm
      where bm.business_id = calendar_entry_variants.business_id
        and bm.user_id = auth.uid()
        and bm.role in ('ADMIN', 'EDITOR')
    )
    and exists (
      select 1 from public.calendar_entries ce
      where ce.id = calendar_entry_variants.entry_id
        and ce.business_id = calendar_entry_variants.business_id
    )
  );

drop policy if exists "editors update calendar_entry_variants" on public.calendar_entry_variants;
create policy "editors update calendar_entry_variants" on public.calendar_entry_variants
  for update using (
    exists (
      select 1 from public.business_members bm
      where bm.business_id = calendar_entry_variants.business_id
        and bm.user_id = auth.uid()
        and bm.role in ('ADMIN', 'EDITOR')
    )
  ) with check (
    exists (
      select 1 from public.business_members bm
      where bm.business_id = calendar_entry_variants.business_id
        and bm.user_id = auth.uid()
        and bm.role in ('ADMIN', 'EDITOR')
    )
    and exists (
      select 1 from public.calendar_entries ce
      where ce.id = calendar_entry_variants.entry_id
        and ce.business_id = calendar_entry_variants.business_id
    )
  );

drop policy if exists "editors delete calendar_entry_variants" on public.calendar_entry_variants;
create policy "editors delete calendar_entry_variants" on public.calendar_entry_variants
  for delete using (
    exists (
      select 1 from public.business_members bm
      where bm.business_id = calendar_entry_variants.business_id
        and bm.user_id = auth.uid()
        and bm.role in ('ADMIN', 'EDITOR')
    )
  );

commit;
