-- 36_calendar_approvals_and_emails.sql
-- Content-calendar approval flow and email notifications.
--
-- 1. calendar_status gains in_review, approved and changes_requested.
--    Flow: draft -> in_review -> approved -> scheduled -> published
--          (an approver can send in_review back as changes_requested).
-- 2. calendar_entries.approved_by / approved_at record who approved and when.
-- 3. businesses.calendar_approver_ids: the users who approve posts in this
--    workspace. Empty means workspace ADMINs approve.
-- 4. calendar_notifications logs every email sent; the unique key stops the
--    daily reminder cron from sending the same reminder twice.
--
-- Run in the Supabase SQL editor. ALTER TYPE ... ADD VALUE cannot be used in the
-- same transaction that adds it, so run the three ALTER TYPE lines first if your
-- editor wraps everything in one transaction. Idempotent.

alter type public.calendar_status add value if not exists 'in_review';
alter type public.calendar_status add value if not exists 'approved';
alter type public.calendar_status add value if not exists 'changes_requested';

alter table public.calendar_entries
  add column if not exists approved_by uuid references public.users (id) on delete set null,
  add column if not exists approved_at timestamp with time zone;

create index if not exists idx_calendar_entries_assigned_to on public.calendar_entries (assigned_to);

alter table public.businesses
  add column if not exists calendar_approver_ids uuid[] not null default '{}';

create table if not exists public.calendar_notifications (
  id              bigserial primary key,
  business_id     uuid not null references public.businesses (id) on delete cascade,
  entry_id        uuid references public.calendar_entries (id) on delete cascade,
  recipient_email text not null,
  kind            text not null check (kind in (
    'assigned','review_requested','approved','changes_requested','comment','due_tomorrow','overdue'
  )),
  dedupe_key      text not null,
  sent_at         timestamp with time zone,
  error           text,
  created_at      timestamp with time zone default now() not null,
  unique (business_id, recipient_email, kind, dedupe_key)
);

alter table public.calendar_notifications enable row level security;

-- Members can read their workspace's log. Writes use the service role only.
-- Column qualified on purpose (see the RLS note in CLAUDE.md: 11, 23, 32, 33).
drop policy if exists "members read calendar_notifications" on public.calendar_notifications;
create policy "members read calendar_notifications" on public.calendar_notifications
  for select using (
    exists (
      select 1 from public.business_members bm
      where bm.business_id = calendar_notifications.business_id
        and bm.user_id = auth.uid()
    )
  );
