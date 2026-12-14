-- 38_calendar_schedule_changes.sql
--
-- Rescheduling posts that approvers have already seen (in review, approved,
-- scheduled) keeps their status, but approvers should hear about it, once per
-- round of rearranging, not once per drag.
--
-- Each move is recorded here, one open row per (post, person who moved it):
-- moving the same post again updates to_date and keeps the original
-- from_date; moving it back to where it started deletes the row. When the
-- person is done (the "Notify approvers" button, leaving the calendar, or the
-- daily cron for anything older than 30 minutes) their open rows go out as one
-- digest email and get notified_at.
--
-- Writes happen only in server code with the service role, after the user's
-- own RLS-checked update of calendar_entries succeeded. Members can read their
-- workspace's rows. Needs 36 (and 37 for the client_review kind). Idempotent.

begin;

create table if not exists public.calendar_schedule_changes (
  id            bigserial primary key,
  business_id   uuid not null references public.businesses (id) on delete cascade,
  entry_id      uuid not null references public.calendar_entries (id) on delete cascade,
  moved_by      uuid not null references public.users (id) on delete cascade,
  from_date     date,
  to_date       date,
  status_at_move text not null,
  created_at    timestamp with time zone default now() not null,
  updated_at    timestamp with time zone default now() not null,
  notified_at   timestamp with time zone
);

-- One open (not yet notified) row per post per mover.
create unique index if not exists calendar_schedule_changes_open
  on public.calendar_schedule_changes (entry_id, moved_by)
  where notified_at is null;

create index if not exists idx_calendar_schedule_changes_pending
  on public.calendar_schedule_changes (business_id, moved_by)
  where notified_at is null;

alter table public.calendar_schedule_changes enable row level security;

drop policy if exists "members read calendar_schedule_changes" on public.calendar_schedule_changes;
create policy "members read calendar_schedule_changes" on public.calendar_schedule_changes
  for select using (
    exists (
      select 1 from public.business_members bm
      where bm.business_id = calendar_schedule_changes.business_id
        and bm.user_id = (select auth.uid())
    )
  );

-- calendar_notifications.kind: add 'schedule_changed' (keeps 37's client_review).
alter table public.calendar_notifications
  drop constraint if exists calendar_notifications_kind_check;
alter table public.calendar_notifications
  add constraint calendar_notifications_kind_check check (kind in (
    'assigned','review_requested','approved','changes_requested','comment','due_tomorrow','overdue',
    'client_review','schedule_changed'
  ));

-- The digest isn't about one post, so entry_id may be empty for it.
alter table public.calendar_notifications alter column entry_id drop not null;

commit;
