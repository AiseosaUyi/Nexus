-- 40_calendar_templates_and_series.sql
-- Post templates and recurring posts for the content calendar.
--
-- 1. calendar_templates: a reusable post (title, tags, body as markdown,
--    properties). "New from template" creates a normal post from it. Templates
--    are configuration, not content, so EDITOR/ADMIN may delete them.
-- 2. calendar_series: a repeating post. The rule is jsonb:
--      { "freq": "weekly"|"monthly", "interval": 1..12,
--        "weekdays": [0..6]   (weekly; 0 = Sunday),
--        "monthDay": 1..31    (monthly; past the month's end = last day) }
--    Posts are generated ahead of time (8 weeks on create, topped up by the
--    daily cron). last_generated_through is the last date already generated,
--    so a post someone deletes is not regenerated. Series are stopped
--    (ends_on = today), never deleted, and stopping keeps existing posts.
-- 3. calendar_entries.series_id: the series a post came from. A partial unique
--    index stops two runs (create + cron) generating the same date twice.
--
-- Every business_id correlation is qualified with the outer table (see the RLS
-- note in CLAUDE.md). Run in the Supabase SQL editor. Idempotent.

begin;

-- 1 ── templates ──────────────────────────────────────────────────────────────
create table if not exists public.calendar_templates (
  id            uuid primary key default gen_random_uuid(),
  business_id   uuid not null references public.businesses (id) on delete cascade,
  name          text not null check (char_length(name) between 1 and 80),
  title         text not null default '' check (char_length(title) <= 300),
  tags          text,
  body_markdown text not null default '' check (char_length(body_markdown) <= 50000),
  properties    jsonb not null default '{}'::jsonb,
  created_by    uuid references public.users (id) on delete set null,
  created_at    timestamp with time zone not null default now(),
  updated_at    timestamp with time zone not null default now()
);

create index if not exists idx_calendar_templates_business_id
  on public.calendar_templates (business_id, name);

alter table public.calendar_templates enable row level security;

drop policy if exists "members read calendar_templates" on public.calendar_templates;
create policy "members read calendar_templates" on public.calendar_templates
  for select using (
    exists (
      select 1 from public.business_members bm
      where bm.business_id = calendar_templates.business_id
        and bm.user_id = auth.uid()
    )
  );

drop policy if exists "editors create calendar_templates" on public.calendar_templates;
create policy "editors create calendar_templates" on public.calendar_templates
  for insert with check (
    calendar_templates.created_by = auth.uid()
    and exists (
      select 1 from public.business_members bm
      where bm.business_id = calendar_templates.business_id
        and bm.user_id = auth.uid()
        and bm.role in ('ADMIN', 'EDITOR')
    )
  );

drop policy if exists "editors update calendar_templates" on public.calendar_templates;
create policy "editors update calendar_templates" on public.calendar_templates
  for update using (
    exists (
      select 1 from public.business_members bm
      where bm.business_id = calendar_templates.business_id
        and bm.user_id = auth.uid()
        and bm.role in ('ADMIN', 'EDITOR')
    )
  ) with check (
    exists (
      select 1 from public.business_members bm
      where bm.business_id = calendar_templates.business_id
        and bm.user_id = auth.uid()
        and bm.role in ('ADMIN', 'EDITOR')
    )
  );

drop policy if exists "editors delete calendar_templates" on public.calendar_templates;
create policy "editors delete calendar_templates" on public.calendar_templates
  for delete using (
    exists (
      select 1 from public.business_members bm
      where bm.business_id = calendar_templates.business_id
        and bm.user_id = auth.uid()
        and bm.role in ('ADMIN', 'EDITOR')
    )
  );

-- 2 ── series ─────────────────────────────────────────────────────────────────
create table if not exists public.calendar_series (
  id                     uuid primary key default gen_random_uuid(),
  business_id            uuid not null references public.businesses (id) on delete cascade,
  template_id            uuid references public.calendar_templates (id) on delete set null,
  title                  text not null check (char_length(title) between 1 and 300),
  tags                   text,
  body_markdown          text not null default '' check (char_length(body_markdown) <= 50000),
  properties             jsonb not null default '{}'::jsonb,
  rule                   jsonb not null check (
                           jsonb_typeof(rule) = 'object'
                           and rule ->> 'freq' in ('weekly', 'monthly')
                         ),
  starts_on              date not null,
  ends_on                date,
  assigned_to            uuid references public.users (id) on delete set null,
  created_by             uuid references public.users (id) on delete set null,
  last_generated_through date,
  created_at             timestamp with time zone not null default now(),
  -- ends_on may be before starts_on: stopping a series that hasn't started yet.
  updated_at             timestamp with time zone not null default now()
);

create index if not exists idx_calendar_series_business_id on public.calendar_series (business_id);
-- The cron's scan: series still running.
create index if not exists idx_calendar_series_active on public.calendar_series (ends_on, last_generated_through);

alter table public.calendar_series enable row level security;

drop policy if exists "members read calendar_series" on public.calendar_series;
create policy "members read calendar_series" on public.calendar_series
  for select using (
    exists (
      select 1 from public.business_members bm
      where bm.business_id = calendar_series.business_id
        and bm.user_id = auth.uid()
    )
  );

drop policy if exists "editors create calendar_series" on public.calendar_series;
create policy "editors create calendar_series" on public.calendar_series
  for insert with check (
    calendar_series.created_by = auth.uid()
    and exists (
      select 1 from public.business_members bm
      where bm.business_id = calendar_series.business_id
        and bm.user_id = auth.uid()
        and bm.role in ('ADMIN', 'EDITOR')
    )
    and (
      calendar_series.template_id is null
      or exists (
        select 1 from public.calendar_templates t
        where t.id = calendar_series.template_id
          and t.business_id = calendar_series.business_id
      )
    )
  );

drop policy if exists "editors update calendar_series" on public.calendar_series;
create policy "editors update calendar_series" on public.calendar_series
  for update using (
    exists (
      select 1 from public.business_members bm
      where bm.business_id = calendar_series.business_id
        and bm.user_id = auth.uid()
        and bm.role in ('ADMIN', 'EDITOR')
    )
  ) with check (
    exists (
      select 1 from public.business_members bm
      where bm.business_id = calendar_series.business_id
        and bm.user_id = auth.uid()
        and bm.role in ('ADMIN', 'EDITOR')
    )
  );

-- No DELETE policy: a series is stopped (ends_on), never deleted.

-- 3 ── calendar_entries.series_id ─────────────────────────────────────────────
alter table public.calendar_entries
  add column if not exists series_id uuid references public.calendar_series (id) on delete set null;

create unique index if not exists calendar_entries_series_date
  on public.calendar_entries (series_id, publish_date)
  where series_id is not null;

-- A foreign key check ignores RLS, so without this a post could point at
-- another workspace's series (and, through the unique index above, block its
-- dates). The series must be in the post's own workspace.
create or replace function public.calendar_entries_series_same_business()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.series_id is not null and not exists (
    select 1 from public.calendar_series s
    where s.id = new.series_id and s.business_id = new.business_id
  ) then
    raise exception 'That series belongs to another workspace' using errcode = '42501';
  end if;
  return new;
end;
$$;

drop trigger if exists calendar_entries_series_same_business on public.calendar_entries;
create trigger calendar_entries_series_same_business
  before insert or update of series_id, business_id on public.calendar_entries
  for each row execute function public.calendar_entries_series_same_business();

commit;
