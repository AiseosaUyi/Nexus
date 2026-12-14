-- 42_calendar_post_results.sql
--
-- Results for published posts: one row per (calendar entry, channel). A null
-- channel means "all channels" (one combined row for the post). Numbers are
-- typed in from the post's Results section in the calendar panel, or pushed in
-- by an agent over MCP (nexus_record_post_results, source 'mcp').
--
-- RLS: workspace members read; ADMIN/EDITOR write. MCP writes use the service
-- role after the token's workspace is checked (requireToolScope), so
-- recorded_by stays null for them. Column names are qualified on purpose (see
-- the RLS note in CLAUDE.md: 11, 23, 32, 33).
--
-- unique nulls not distinct needs Postgres 15+ (Supabase is). It makes the
-- "all channels" row unique per post too, not just the named channels.
-- Needs 36 (calendar_entries). Idempotent.

begin;

create table if not exists public.calendar_post_results (
  id           uuid primary key default gen_random_uuid(),
  business_id  uuid not null references public.businesses (id) on delete cascade,
  entry_id     uuid not null references public.calendar_entries (id) on delete cascade,
  channel      text,
  url          text,
  recorded_at  timestamp with time zone default now() not null,
  impressions  integer check (impressions is null or impressions >= 0),
  reach        integer check (reach is null or reach >= 0),
  likes        integer check (likes is null or likes >= 0),
  comments     integer check (comments is null or comments >= 0),
  shares       integer check (shares is null or shares >= 0),
  saves        integer check (saves is null or saves >= 0),
  clicks       integer check (clicks is null or clicks >= 0),
  video_views  integer check (video_views is null or video_views >= 0),
  notes        text,
  recorded_by  uuid references public.users (id) on delete set null,
  source       text not null default 'manual' check (source in ('manual', 'mcp', 'import')),
  created_at   timestamp with time zone default now() not null,
  updated_at   timestamp with time zone default now() not null,
  constraint calendar_post_results_entry_channel_key unique nulls not distinct (entry_id, channel)
);

create index if not exists idx_calendar_post_results_business
  on public.calendar_post_results (business_id);

-- The row's workspace must be its entry's workspace (a member of workspace A
-- can't attach a result to workspace B's post by passing A's business_id).
create or replace function public.calendar_post_results_check_business()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if not exists (
    select 1 from public.calendar_entries ce
    where ce.id = new.entry_id and ce.business_id = new.business_id
  ) then
    raise exception 'calendar_post_results: entry % is not in business %', new.entry_id, new.business_id
      using errcode = '23503';
  end if;
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists calendar_post_results_check_business on public.calendar_post_results;
create trigger calendar_post_results_check_business
  before insert or update on public.calendar_post_results
  for each row execute function public.calendar_post_results_check_business();

alter table public.calendar_post_results enable row level security;

drop policy if exists "members read calendar_post_results" on public.calendar_post_results;
create policy "members read calendar_post_results" on public.calendar_post_results
  for select using (
    exists (
      select 1 from public.business_members bm
      where bm.business_id = calendar_post_results.business_id
        and bm.user_id = (select auth.uid())
    )
  );

drop policy if exists "editors insert calendar_post_results" on public.calendar_post_results;
create policy "editors insert calendar_post_results" on public.calendar_post_results
  for insert with check (
    exists (
      select 1 from public.business_members bm
      where bm.business_id = calendar_post_results.business_id
        and bm.user_id = (select auth.uid())
        and bm.role in ('ADMIN', 'EDITOR')
    )
  );

drop policy if exists "editors update calendar_post_results" on public.calendar_post_results;
create policy "editors update calendar_post_results" on public.calendar_post_results
  for update using (
    exists (
      select 1 from public.business_members bm
      where bm.business_id = calendar_post_results.business_id
        and bm.user_id = (select auth.uid())
        and bm.role in ('ADMIN', 'EDITOR')
    )
  ) with check (
    exists (
      select 1 from public.business_members bm
      where bm.business_id = calendar_post_results.business_id
        and bm.user_id = (select auth.uid())
        and bm.role in ('ADMIN', 'EDITOR')
    )
  );

drop policy if exists "editors delete calendar_post_results" on public.calendar_post_results;
create policy "editors delete calendar_post_results" on public.calendar_post_results
  for delete using (
    exists (
      select 1 from public.business_members bm
      where bm.business_id = calendar_post_results.business_id
        and bm.user_id = (select auth.uid())
        and bm.role in ('ADMIN', 'EDITOR')
    )
  );

commit;
