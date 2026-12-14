'use server';

// Recurring posts (migration 40). createSeries stores the rule and generates
// the next 8 weeks of posts; the daily cron tops up with extendSeries
// (lib/calendar/series.ts). Stopping a series sets ends_on and keeps its posts.
// Runs on the caller's RLS-bound client.

import { createClient } from '@/lib/supabase/server';
import { toUserError } from '@/lib/user-error';
import { isUuid, proseMirrorToMarkdown } from '@/lib/docs/content';
import type { TiptapDoc } from '@/lib/docs/markdown';
import { lagosDate } from '@/lib/calendar/dates';
import { addDaysUtc, isDateStr, normalizeRule, type RecurrenceRule } from '@/lib/calendar/recurrence';
import {
  DEFAULT_HORIZON_DAYS,
  SERIES_COLUMNS,
  generateSeriesEntries,
  nextFrom,
  type SeriesRow,
} from '@/lib/calendar/series';
import type { Node } from '@nexus/api/schema';

type Supabase = Awaited<ReturnType<typeof createClient>>;

async function roleIn(supabase: Supabase, businessId: string, userId: string): Promise<string | null> {
  const { data } = await supabase
    .from('business_members')
    .select('role')
    .eq('business_id', businessId)
    .eq('user_id', userId)
    .maybeSingle();
  return (data?.role as string | undefined) ?? null;
}

const canManage = (role: string | null) => role === 'ADMIN' || role === 'EDITOR';

/**
 * Creates a repeating post and its posts for the next 8 weeks (from the start
 * date, or today if that's later). Returns the new entries (same shape as
 * createCalendarEntry's `data`) and pages, or { error }.
 */
export async function createSeries(input: {
  business_id: string;
  title: string;
  tags?: string | null;
  /** Body typed in the create panel; stored as markdown on the series. */
  body?: TiptapDoc | null;
  /** Or markdown directly (e.g. from a template). Ignored when body is given. */
  body_markdown?: string;
  properties?: Record<string, unknown>;
  rule: RecurrenceRule;
  starts_on: string;
  ends_on?: string | null;
  assigned_to?: string | null;
  template_id?: string | null;
}) {
  if (!isUuid(input.business_id)) return { error: 'Unknown workspace' };
  if (!isDateStr(input.starts_on)) return { error: 'Pick a start date for the repeating post.' };
  const endsOn = input.ends_on || null;
  if (endsOn && (!isDateStr(endsOn) || endsOn < input.starts_on)) return { error: 'The end date must be on or after the start date.' };
  if (input.assigned_to && !isUuid(input.assigned_to)) return { error: 'Unknown assignee' };
  if (input.template_id && !isUuid(input.template_id)) return { error: 'Template not found' };
  const norm = normalizeRule(input.rule, input.starts_on);
  if ('error' in norm) return { error: norm.error };

  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { error: 'Not authenticated' };
  if (!canManage(await roleIn(supabase, input.business_id, user.id))) {
    return { error: 'Only editors and admins can create repeating posts.' };
  }

  let md = '';
  if (input.body?.content?.length) md = proseMirrorToMarkdown(input.body).trim();
  else if (input.body_markdown) md = input.body_markdown.trim();

  const { data: row, error } = await supabase
    .from('calendar_series')
    .insert({
      business_id: input.business_id,
      template_id: input.template_id ?? null,
      title: (input.title || '').trim().slice(0, 300) || 'Untitled',
      tags: input.tags?.trim() || null,
      body_markdown: md.slice(0, 50000),
      properties: input.properties ?? {},
      rule: norm.rule,
      starts_on: input.starts_on,
      ends_on: endsOn,
      assigned_to: input.assigned_to ?? null,
      created_by: user.id,
    })
    .select(SERIES_COLUMNS)
    .single();
  if (error || !row) {
    console.error('[Series] create:', error);
    return { error: toUserError(error, 'Could not create the repeating post.') };
  }
  const series = row as unknown as SeriesRow;

  const from = nextFrom(series, lagosDate(0));
  const gen = await generateSeriesEntries(supabase, series, {
    from,
    to: addDaysUtc(from, DEFAULT_HORIZON_DAYS - 1),
    createdBy: user.id,
  });
  if (gen.errors.length) console.error('[Series] Some posts were not created:', gen.errors);

  return {
    series,
    data: gen.entries,
    nodes: gen.nodes as unknown as Node[],
    /** Set when some dates failed; the cron retries them. */
    warning: gen.errors.length ? `${gen.errors.length} posts could not be created yet. They'll be retried tomorrow.` : null,
  };
}

/** Stops a series from today. Posts already created stay. */
export async function stopSeries(seriesId: string) {
  if (!isUuid(seriesId)) return { ok: false as const, error: 'Series not found' };
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { ok: false as const, error: 'Not authenticated' };

  const { data: s } = await supabase.from('calendar_series').select('business_id').eq('id', seriesId).maybeSingle();
  if (!s) return { ok: false as const, error: 'Series not found' };
  if (!canManage(await roleIn(supabase, s.business_id as string, user.id))) {
    return { ok: false as const, error: 'Only editors and admins can stop repeating posts.' };
  }
  const today = lagosDate(0);
  const { error } = await supabase
    .from('calendar_series')
    .update({ ends_on: today, updated_at: new Date().toISOString() })
    .eq('id', seriesId);
  if (error) {
    console.error('[Series] stop:', error);
    return { ok: false as const, error: toUserError(error, 'Could not stop the repeating post.') };
  }
  return { ok: true as const, endsOn: today };
}

/** One series (for "Repeats weekly on Mon · Stop repeating" in the post panel). */
export async function getSeries(seriesId: string) {
  if (!isUuid(seriesId)) return { ok: false as const, error: 'Series not found' };
  const supabase = await createClient();
  const { data, error } = await supabase.from('calendar_series').select(SERIES_COLUMNS).eq('id', seriesId).maybeSingle();
  if (error || !data) return { ok: false as const, error: 'Series not found' };
  return { ok: true as const, series: data as unknown as SeriesRow };
}
