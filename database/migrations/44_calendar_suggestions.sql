-- 44_calendar_suggestions.sql
-- Suggested edits on content-calendar posts. An approver proposes replacement
-- text for a span of the post's page; the writer accepts it in one click and
-- the page changes (app/(dashboard)/w/[workspace_slug]/suggestion-actions.ts).
--
-- status:  open -> accepted | rejected | stale
--          stale = the original text was no longer in the page (or appeared
--          more than once) when someone tried to accept it.
--
-- RLS:
--   select  workspace members
--   insert  workspace members, as themselves, status 'open', for an entry in
--           the same workspace
--   update  (resolve) ADMIN/EDITOR, the post's assignee, or the page's creator
--   delete  none — suggestions are resolved, never deleted
--
-- Every business_members correlation is qualified (see the RLS note in
-- CLAUDE.md: 11, 23, 32, 33). Run in the Supabase SQL editor. Idempotent.

begin;

create table if not exists public.calendar_suggestions (
  id            uuid primary key default gen_random_uuid(),
  business_id   uuid not null references public.businesses (id) on delete cascade,
  entry_id      uuid not null references public.calendar_entries (id) on delete cascade,
  node_id       uuid not null references public.nodes (id) on delete cascade,
  author_id     uuid references public.users (id) on delete set null,
  original_text text not null check (char_length(original_text) between 1 and 5000),
  proposed_text text not null check (char_length(proposed_text) <= 5000),
  note          text check (note is null or char_length(note) <= 2000),
  status        text not null default 'open' check (status in ('open', 'accepted', 'rejected', 'stale')),
  resolved_by   uuid references public.users (id) on delete set null,
  resolved_at   timestamp with time zone,
  created_at    timestamp with time zone default now() not null
);

create index if not exists idx_calendar_suggestions_entry
  on public.calendar_suggestions (entry_id, created_at desc);
create index if not exists idx_calendar_suggestions_open
  on public.calendar_suggestions (business_id) where status = 'open';

alter table public.calendar_suggestions enable row level security;

drop policy if exists "members read calendar_suggestions" on public.calendar_suggestions;
create policy "members read calendar_suggestions" on public.calendar_suggestions
  for select using (
    exists (
      select 1 from public.business_members bm
      where bm.business_id = calendar_suggestions.business_id
        and bm.user_id = (select auth.uid())
    )
  );

drop policy if exists "members suggest on calendar posts" on public.calendar_suggestions;
create policy "members suggest on calendar posts" on public.calendar_suggestions
  for insert with check (
    calendar_suggestions.author_id = (select auth.uid())
    and calendar_suggestions.status = 'open'
    and calendar_suggestions.resolved_by is null
    and calendar_suggestions.resolved_at is null
    and exists (
      select 1 from public.business_members bm
      where bm.business_id = calendar_suggestions.business_id
        and bm.user_id = (select auth.uid())
    )
    and exists (
      select 1 from public.calendar_entries ce
      where ce.id = calendar_suggestions.entry_id
        and ce.business_id = calendar_suggestions.business_id
        and ce.node_id = calendar_suggestions.node_id
    )
  );

drop policy if exists "writers resolve calendar_suggestions" on public.calendar_suggestions;
create policy "writers resolve calendar_suggestions" on public.calendar_suggestions
  for update using (
    exists (
      select 1 from public.business_members bm
      where bm.business_id = calendar_suggestions.business_id
        and bm.user_id = (select auth.uid())
        and bm.role in ('ADMIN', 'EDITOR')
    )
    or exists (
      select 1
      from public.calendar_entries ce
      join public.business_members bm on bm.business_id = ce.business_id
      where ce.id = calendar_suggestions.entry_id
        and ce.business_id = calendar_suggestions.business_id
        and bm.user_id = (select auth.uid())
        and ce.assigned_to = (select auth.uid())
    )
    or exists (
      select 1
      from public.nodes n
      join public.business_members bm on bm.business_id = n.business_id
      where n.id = calendar_suggestions.node_id
        and n.business_id = calendar_suggestions.business_id
        and bm.user_id = (select auth.uid())
        and n.created_by = (select auth.uid())
    )
  )
  with check (
    calendar_suggestions.status in ('accepted', 'rejected', 'stale')
    and calendar_suggestions.resolved_by = (select auth.uid())
  );

-- Resolving may only change status/resolved_by/resolved_at. RLS can't compare
-- old and new rows, so a trigger keeps the suggestion's content fixed.
create or replace function public.calendar_suggestions_guard()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.business_id   is distinct from old.business_id
  or new.entry_id      is distinct from old.entry_id
  or new.node_id       is distinct from old.node_id
  or new.author_id     is distinct from old.author_id
  or new.original_text is distinct from old.original_text
  or new.proposed_text is distinct from old.proposed_text
  or new.note          is distinct from old.note
  or new.created_at    is distinct from old.created_at then
    raise exception 'Only a suggestion''s status can change' using errcode = '42501';
  end if;
  if old.status <> 'open' and auth.uid() is not null then
    raise exception 'This suggestion is already resolved' using errcode = '42501';
  end if;
  return new;
end;
$$;

drop trigger if exists calendar_suggestions_guard on public.calendar_suggestions;
create trigger calendar_suggestions_guard
  before update on public.calendar_suggestions
  for each row execute function public.calendar_suggestions_guard();

grant select, insert, update on public.calendar_suggestions to authenticated;

commit;
