-- 37_calendar_review_links.sql
-- Client review links for content-calendar posts (Planable/Postiz-style).
--
-- An EDITOR/ADMIN creates a link for one calendar entry and sends it to an
-- outside reviewer (a client) who has no Nexus account. The reviewer sees that
-- one post read-only, can comment, and can Approve or Request changes. The
-- decision is advisory: it is recorded as a comment and emailed to the team,
-- it never changes calendar_entries.status (internal approvers keep control).
--
-- 1. calendar_review_links: one row per link. Only a SHA-256 hash of the
--    token is stored, never the token itself, so a database read (or a leaked
--    backup) cannot be turned back into a working link. The full URL is shown
--    to the creator once, at creation time.
-- 2. calendar_review_comments: what reviewers wrote. Reviewers are anonymous,
--    so all writes go through the service role in a server action that has
--    already checked the token; there is no client write policy at all.
-- 3. calendar_notifications.kind gains 'client_review' (the email the team
--    gets when a reviewer approves or requests changes).
--
-- Run in the Supabase SQL editor. Idempotent.

begin;

create table if not exists public.calendar_review_links (
  id          uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses (id) on delete cascade,
  entry_id    uuid not null references public.calendar_entries (id) on delete cascade,
  -- hex SHA-256 of the 32-byte random token. Unique so a lookup is one row.
  token_hash  text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  created_by  uuid references public.users (id) on delete set null,
  created_at  timestamp with time zone not null default now(),
  expires_at  timestamp with time zone not null default (now() + interval '30 days'),
  revoked_at  timestamp with time zone
);

create index if not exists idx_calendar_review_links_entry_id on public.calendar_review_links (entry_id);
create index if not exists idx_calendar_review_links_business_id on public.calendar_review_links (business_id);

create table if not exists public.calendar_review_comments (
  id            uuid primary key default gen_random_uuid(),
  business_id   uuid not null references public.businesses (id) on delete cascade,
  entry_id      uuid not null references public.calendar_entries (id) on delete cascade,
  link_id       uuid not null references public.calendar_review_links (id) on delete cascade,
  reviewer_name text not null check (char_length(reviewer_name) between 1 and 80),
  body          text not null check (char_length(body) between 1 and 4000),
  decision      text check (decision in ('approved', 'changes_requested')),
  created_at    timestamp with time zone not null default now()
);

create index if not exists idx_calendar_review_comments_entry_id on public.calendar_review_comments (entry_id, created_at desc);
create index if not exists idx_calendar_review_comments_link_id on public.calendar_review_comments (link_id, created_at desc);

alter table public.calendar_review_links enable row level security;
alter table public.calendar_review_comments enable row level security;

-- Every business_id correlation below is qualified with the outer table name on
-- purpose: an unqualified business_id binds to bm.business_id (the bug fixed
-- in 11, 23, 32 and 33 — see the RLS note in CLAUDE.md).

-- Links: any workspace member can see them (the panel lists them). token_hash
-- is a one-way hash, so reading it does not reveal a usable link.
drop policy if exists "members read calendar_review_links" on public.calendar_review_links;
create policy "members read calendar_review_links" on public.calendar_review_links
  for select using (
    exists (
      select 1 from public.business_members bm
      where bm.business_id = calendar_review_links.business_id
        and bm.user_id = auth.uid()
    )
  );

-- Create: EDITOR/ADMIN only, the row must be credited to the caller, and the
-- entry must belong to the same workspace (stops pointing a link in your
-- workspace at another workspace's entry).
drop policy if exists "editors create calendar_review_links" on public.calendar_review_links;
create policy "editors create calendar_review_links" on public.calendar_review_links
  for insert with check (
    calendar_review_links.created_by = auth.uid()
    and exists (
      select 1 from public.business_members bm
      where bm.business_id = calendar_review_links.business_id
        and bm.user_id = auth.uid()
        and bm.role in ('ADMIN', 'EDITOR')
    )
    and exists (
      select 1 from public.calendar_entries ce
      where ce.id = calendar_review_links.entry_id
        and ce.business_id = calendar_review_links.business_id
    )
  );

-- Update (revoke): EDITOR/ADMIN only, before and after the change, and the
-- entry/workspace pairing must still hold afterwards.
drop policy if exists "editors update calendar_review_links" on public.calendar_review_links;
create policy "editors update calendar_review_links" on public.calendar_review_links
  for update using (
    exists (
      select 1 from public.business_members bm
      where bm.business_id = calendar_review_links.business_id
        and bm.user_id = auth.uid()
        and bm.role in ('ADMIN', 'EDITOR')
    )
  ) with check (
    exists (
      select 1 from public.business_members bm
      where bm.business_id = calendar_review_links.business_id
        and bm.user_id = auth.uid()
        and bm.role in ('ADMIN', 'EDITOR')
    )
    and exists (
      select 1 from public.calendar_entries ce
      where ce.id = calendar_review_links.entry_id
        and ce.business_id = calendar_review_links.business_id
    )
  );

-- No DELETE policy: links are revoked, never deleted (deleting would also
-- cascade away the reviewer's comments).

-- Comments: members read. No INSERT/UPDATE/DELETE policy — reviewer writes
-- come only from the service role after the token is checked server-side.
drop policy if exists "members read calendar_review_comments" on public.calendar_review_comments;
create policy "members read calendar_review_comments" on public.calendar_review_comments
  for select using (
    exists (
      select 1 from public.business_members bm
      where bm.business_id = calendar_review_comments.business_id
        and bm.user_id = auth.uid()
    )
  );

-- calendar_notifications.kind: add 'client_review'. The check was declared
-- inline in 36, so Postgres named it calendar_notifications_kind_check.
alter table public.calendar_notifications
  drop constraint if exists calendar_notifications_kind_check;
alter table public.calendar_notifications
  add constraint calendar_notifications_kind_check check (kind in (
    'assigned','review_requested','approved','changes_requested','comment','due_tomorrow','overdue',
    'client_review'
  ));

commit;
