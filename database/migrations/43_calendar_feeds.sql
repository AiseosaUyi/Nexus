-- 43_calendar_feeds.sql
-- Read-only calendar feeds: an iCal subscription URL and a public share page.
--
-- An EDITOR/ADMIN creates a feed for the workspace's content calendar:
--   kind = 'ical'  -> /api/calendar/ical/<token>.ics (Google/Apple/Outlook "subscribe from URL")
--   kind = 'share' -> /share/calendar/<token>        (read-only month view, no account needed)
-- Both expose only titles, dates, statuses and tags. Never post bodies,
-- comments, notes or member emails.
--
-- Same token model as 37_calendar_review_links.sql: the token is 32 random
-- bytes shown once at creation; only its SHA-256 hex digest is stored. Public
-- reads go through the service role in the route/page after hashing the token
-- and checking revoked_at, so there is no anon policy at all.
--
-- On top of 37, token_hash is hidden from signed-in clients with column
-- privileges: members can list feeds but can never select token_hash.
--
-- Run in the Supabase SQL editor. Idempotent.

begin;

create table if not exists public.calendar_feeds (
  id             uuid primary key default gen_random_uuid(),
  business_id    uuid not null references public.businesses (id) on delete cascade,
  -- hex SHA-256 of the 32-byte random token. Unique so a lookup is one row.
  token_hash     text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  kind           text not null check (kind in ('ical', 'share')),
  label          text check (label is null or char_length(label) between 1 and 80),
  -- { "statuses": ["scheduled", ...], "tags": ["linkedin", ...] } — empty = all.
  filters        jsonb not null default '{}'::jsonb check (jsonb_typeof(filters) = 'object'),
  include_drafts boolean not null default false,
  created_by     uuid references public.users (id) on delete set null,
  created_at     timestamp with time zone not null default now(),
  revoked_at     timestamp with time zone,
  last_used_at   timestamp with time zone
);

create index if not exists idx_calendar_feeds_business_id on public.calendar_feeds (business_id, created_at desc);

alter table public.calendar_feeds enable row level security;

-- Column privileges: anon gets nothing (public reads use the service role).
-- Signed-in users may read every column except token_hash, and may only ever
-- change label and revoked_at on an existing feed (a feed's token, workspace,
-- kind and filters are fixed; make a new feed instead). The policies below
-- decide which rows.
revoke all on table public.calendar_feeds from anon;
revoke all on table public.calendar_feeds from authenticated;
grant select (id, business_id, kind, label, filters, include_drafts, created_by, created_at, revoked_at, last_used_at)
  on table public.calendar_feeds to authenticated;
grant insert on table public.calendar_feeds to authenticated;
grant update (label, revoked_at) on table public.calendar_feeds to authenticated;

-- Every business_id correlation below is qualified with the outer table name on
-- purpose: an unqualified business_id binds to bm.business_id (the bug fixed
-- in 11, 23, 32 and 33 — see the RLS note in CLAUDE.md).

-- Read: any member of the workspace (the settings panel lists feeds).
drop policy if exists "members read calendar_feeds" on public.calendar_feeds;
create policy "members read calendar_feeds" on public.calendar_feeds
  for select using (
    exists (
      select 1 from public.business_members bm
      where bm.business_id = calendar_feeds.business_id
        and bm.user_id = auth.uid()
    )
  );

-- Create: EDITOR/ADMIN only, credited to the caller, never pre-revoked.
drop policy if exists "editors create calendar_feeds" on public.calendar_feeds;
create policy "editors create calendar_feeds" on public.calendar_feeds
  for insert with check (
    calendar_feeds.created_by = auth.uid()
    and calendar_feeds.revoked_at is null
    and exists (
      select 1 from public.business_members bm
      where bm.business_id = calendar_feeds.business_id
        and bm.user_id = auth.uid()
        and bm.role in ('ADMIN', 'EDITOR')
    )
  );

-- Update (revoke): EDITOR/ADMIN of the workspace, before and after.
drop policy if exists "editors update calendar_feeds" on public.calendar_feeds;
create policy "editors update calendar_feeds" on public.calendar_feeds
  for update using (
    exists (
      select 1 from public.business_members bm
      where bm.business_id = calendar_feeds.business_id
        and bm.user_id = auth.uid()
        and bm.role in ('ADMIN', 'EDITOR')
    )
  ) with check (
    exists (
      select 1 from public.business_members bm
      where bm.business_id = calendar_feeds.business_id
        and bm.user_id = auth.uid()
        and bm.role in ('ADMIN', 'EDITOR')
    )
  );

-- No DELETE policy: feeds are revoked, never deleted.

commit;
