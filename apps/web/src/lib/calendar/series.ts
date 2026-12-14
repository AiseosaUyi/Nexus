// Recurring posts: turns a calendar_series row into real calendar posts (a
// page + a calendar_entries row per date). Used by createSeries (the user's
// RLS-bound client) and by the daily cron (service role) through extendSeries.
//
// Posts are generated ahead of time. last_generated_through is the last date
// already generated, so a post someone deletes or moves is never recreated.
// The partial unique index calendar_entries (series_id, publish_date) from
// migration 40 stops two runs creating the same date twice.

import type { SupabaseClient } from '@supabase/supabase-js';
import { diffAppendIntoDoc, markdownToProseMirror } from '@/lib/docs/content';
import type { TiptapDoc } from '@/lib/docs/markdown';
import { lagosDate } from './dates';
import { addDaysUtc, occurrences, type RecurrenceRule } from './recurrence';

/** How far ahead posts exist: 8 weeks. */
export const DEFAULT_HORIZON_DAYS = 56;

export const SERIES_COLUMNS =
  'id, business_id, template_id, title, tags, body_markdown, properties, rule, starts_on, ends_on, assigned_to, created_by, last_generated_through, created_at';

const ENTRY_SELECT = '*, node:nodes(id, title, icon, type)';
const TREE_NODE_COLUMNS =
  'id, business_id, parent_id, teamspace_id, type, title, name, is_name_custom, icon, cover_url, position, is_archived, is_public, public_slug, created_by, created_at, updated_at';

export interface SeriesRow {
  id: string;
  business_id: string;
  template_id: string | null;
  title: string;
  tags: string | null;
  body_markdown: string;
  properties: Record<string, unknown> | null;
  rule: RecurrenceRule;
  starts_on: string;
  ends_on: string | null;
  assigned_to: string | null;
  created_by: string | null;
  last_generated_through: string | null;
  created_at?: string;
}

export interface GenerateResult {
  /** New calendar_entries rows (with node), in date order. */
  entries: Record<string, unknown>[];
  /** The new pages, for the sidebar's nexus:node-created event. */
  nodes: Record<string, unknown>[];
  /** Dates skipped because the series already has a post there. */
  skipped: number;
  errors: string[];
}

// Same mapping NexusEditor and lib/docs/content.ts use for the derived blocks copy.
const BLOCK_TYPE_MAP: Record<string, string> = {
  bulletList: 'list', orderedList: 'list', taskList: 'list',
  blockquote: 'quote', codeBlock: 'code', horizontalRule: 'divider',
};
const BLOCK_SKIP_TYPES = new Set(['listItem', 'taskItem', 'tableRow', 'tableCell', 'tableHeader']);

function blockRows(nodeId: string, doc: TiptapDoc) {
  return (doc.content ?? [])
    .filter((n) => !BLOCK_SKIP_TYPES.has(n.type))
    .map((n, i) => ({
      node_id: nodeId,
      type: BLOCK_TYPE_MAP[n.type] ?? n.type,
      content: { tiptapType: n.type, attrs: n.attrs ?? {}, content: n.content ?? [] },
      position: i,
    }));
}

function maxDate(...dates: (string | null | undefined)[]): string {
  return dates.filter((d): d is string => !!d).sort().at(-1)!;
}

/**
 * Creates the series' posts for dates in [from, to] that it doesn't have yet,
 * then moves last_generated_through forward. Pages are created by `createdBy`.
 * Every write goes through `db`, so with a user client RLS still applies.
 */
export async function generateSeriesEntries(
  db: SupabaseClient,
  series: SeriesRow,
  opts: { from: string; to: string; createdBy: string | null },
): Promise<GenerateResult> {
  const result: GenerateResult = { entries: [], nodes: [], skipped: 0, errors: [] };
  const dates = occurrences(series.rule, series.starts_on, opts.from, opts.to, series.ends_on);

  if (dates.length) {
    const { data: existing, error } = await db
      .from('calendar_entries')
      .select('publish_date')
      .eq('series_id', series.id)
      .gte('publish_date', dates[0])
      .lte('publish_date', dates[dates.length - 1]);
    if (error) {
      result.errors.push(error.message);
      return result;
    }
    const taken = new Set((existing ?? []).map((r: { publish_date: string }) => r.publish_date));
    const todo = dates.filter((d) => !taken.has(d));
    result.skipped = dates.length - todo.length;

    // The body is the same for every post: build its snapshot once.
    const md = (series.body_markdown ?? '').trim();
    let doc: TiptapDoc | null = null;
    let hex: string | null = null;
    if (md) {
      try {
        doc = markdownToProseMirror(md);
        hex = Buffer.from(diffAppendIntoDoc(null, doc).snapshot).toString('hex');
      } catch (e) {
        console.error('[Series] Could not build the post body:', e);
      }
    }

    const createOne = async (date: string) => {
      const title = series.title || 'Untitled';
      const { data: node, error: nodeErr } = await db
        .from('nodes')
        .insert({
          business_id: series.business_id,
          type: 'document',
          title,
          name: title,
          is_name_custom: false,
          position: 0,
          created_by: opts.createdBy,
          teamspace_id: null,
        })
        .select(TREE_NODE_COLUMNS)
        .single();
      if (nodeErr || !node) throw new Error(nodeErr?.message ?? 'Could not create the page');

      const { data: entry, error: entryErr } = await db
        .from('calendar_entries')
        .insert({
          node_id: node.id,
          business_id: series.business_id,
          publish_date: date,
          status: 'draft',
          platform: series.tags,
          properties: series.properties ?? {},
          assigned_to: series.assigned_to,
          series_id: series.id,
        })
        .select(ENTRY_SELECT)
        .single();
      if (entryErr || !entry) {
        await db.from('nodes').delete().eq('id', node.id);
        if (entryErr?.code === '23505') return 'skipped' as const; // another run got there first
        throw new Error(entryErr?.message ?? 'Could not create the post');
      }

      if (hex && doc) {
        const { error: snapErr } = await db.rpc('save_yjs_snapshot', { p_node_id: node.id, p_snapshot_hex: hex });
        if (snapErr) {
          // Keep the text as notes; the side panel moves it into the page.
          console.error('[Series] Body not saved:', snapErr);
          await db.from('calendar_entries').update({ notes: md }).eq('id', entry.id);
        } else {
          const rows = blockRows(node.id as string, doc);
          if (rows.length) {
            const { error: blocksErr } = await db.from('blocks').insert(rows);
            if (blocksErr) console.error('[Series] Blocks not saved:', blocksErr);
          }
        }
      }
      result.nodes.push(node);
      result.entries.push(entry);
      return 'created' as const;
    };

    // Small batches: quick enough for 8 weeks of posts, gentle on the database.
    const failed: string[] = [];
    for (let i = 0; i < todo.length; i += 4) {
      const batch = todo.slice(i, i + 4);
      const settled = await Promise.allSettled(batch.map(createOne));
      settled.forEach((s, j) => {
        if (s.status === 'fulfilled') {
          if (s.value === 'skipped') result.skipped++;
        } else {
          result.errors.push(`${batch[j]}: ${(s.reason as Error)?.message ?? 'failed'}`);
          failed.push(batch[j]);
        }
      });
    }
    result.entries.sort((a, b) => String(a.publish_date).localeCompare(String(b.publish_date)));

    // Retry failed dates next run: only move up to the day before the first failure.
    const firstFailed = failed.sort()[0];
    const through = firstFailed ? addDaysUtc(firstFailed, -1) : opts.to;
    await markGenerated(db, series, through);
    return result;
  }

  await markGenerated(db, series, opts.to);
  return result;
}

async function markGenerated(db: SupabaseClient, series: SeriesRow, through: string) {
  if (series.last_generated_through && series.last_generated_through >= through) return;
  const { error } = await db.from('calendar_series').update({ last_generated_through: through }).eq('id', series.id);
  if (error) console.error('[Series] Could not record progress:', error);
}

/** The first date the next run should consider for this series. */
export function nextFrom(series: Pick<SeriesRow, 'starts_on' | 'last_generated_through'>, today: string): string {
  return maxDate(today, series.starts_on, series.last_generated_through ? addDaysUtc(series.last_generated_through, 1) : null);
}

/**
 * Daily top-up for the cron (pass the service-role client): every running
 * series gets posts up to `horizonDays` from today.
 */
export async function extendSeries(
  svc: SupabaseClient,
  horizonDays: number = DEFAULT_HORIZON_DAYS,
  today: string = lagosDate(0),
): Promise<{ series: number; created: number; errors: string[] }> {
  const horizonEnd = addDaysUtc(today, horizonDays);
  const { data, error } = await svc
    .from('calendar_series')
    .select(SERIES_COLUMNS)
    .or(`ends_on.is.null,ends_on.gte.${today}`)
    .or(`last_generated_through.is.null,last_generated_through.lt.${horizonEnd}`)
    .limit(500);
  if (error) return { series: 0, created: 0, errors: [error.message] };

  let created = 0;
  const errors: string[] = [];
  for (const row of (data ?? []) as unknown as SeriesRow[]) {
    const from = nextFrom(row, today);
    if (from > horizonEnd) continue;
    const r = await generateSeriesEntries(svc, row, { from, to: horizonEnd, createdBy: row.created_by });
    created += r.entries.length;
    errors.push(...r.errors.map((e) => `${row.id} ${e}`));
  }
  return { series: data?.length ?? 0, created, errors };
}
