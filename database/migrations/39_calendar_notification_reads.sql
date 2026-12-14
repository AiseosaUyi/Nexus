-- 39_calendar_notification_reads.sql
--
-- In-app notification bell. Every content-calendar email is claimed as a row in
-- calendar_notifications (36, kinds extended in 37/38) whether or not Brevo is
-- configured, so those rows are the in-app feed. This adds read state.
--
-- read_at lives on calendar_notifications itself: each row already belongs to
-- one recipient (recipient_email), so a per-user read table would just mirror it.
-- calendar_notifications has no UPDATE policy (writes are service-role only) and
-- this migration does not add one. Instead, mark_calendar_notifications_read()
-- is SECURITY DEFINER and can only set read_at, only on rows addressed to the
-- caller's own auth email, only in a workspace the caller belongs to.
--
-- The SELECT policy from 36 is unchanged (members read their workspace's log,
-- which per-post history needs). The bell's server action filters to the
-- caller's own recipient_email.
--
-- Needs 36 (and 38 for nullable entry_id). Idempotent.

begin;

alter table public.calendar_notifications
  add column if not exists read_at timestamp with time zone;

-- The bell: one person's newest notifications in one workspace.
create index if not exists idx_calendar_notifications_recipient
  on public.calendar_notifications (business_id, recipient_email, created_at desc);

-- Per-post history: every notification about one post.
create index if not exists idx_calendar_notifications_entry
  on public.calendar_notifications (entry_id)
  where entry_id is not null;

-- p_ids null = mark all of the caller's unread notifications in the workspace.
-- Returns how many rows changed.
create or replace function public.mark_calendar_notifications_read(
  p_business_id uuid,
  p_ids bigint[] default null
)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user_id uuid := auth.uid();
  v_email   text;
  v_count   integer;
begin
  if v_user_id is null then
    raise exception 'Not authenticated' using errcode = '42501';
  end if;

  if not exists (
    select 1 from public.business_members bm
    where bm.business_id = p_business_id
      and bm.user_id = v_user_id
  ) then
    raise exception 'Not a member of this workspace' using errcode = '42501';
  end if;

  select lower(trim(coalesce(u.email, ''))) into v_email from auth.users u where u.id = v_user_id;
  if v_email is null or v_email = '' then
    return 0;
  end if;

  update public.calendar_notifications cn
     set read_at = now()
   where cn.business_id = p_business_id
     and cn.recipient_email = v_email
     and cn.read_at is null
     and (p_ids is null or cn.id = any (p_ids));

  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

revoke all on function public.mark_calendar_notifications_read(uuid, bigint[]) from public, anon;
grant execute on function public.mark_calendar_notifications_read(uuid, bigint[]) to authenticated;

commit;
