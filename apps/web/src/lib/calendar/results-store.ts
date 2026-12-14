// Writes a calendar_post_results row (migration 42). Shared by the server
// actions (caller's RLS-bound client, source 'manual') and the MCP tool
// (service client scoped to the token's workspace, source 'mcp').
//
// Select-then-update/insert rather than .upsert(): a null channel ("all
// channels") needs .is('channel', null), and only the fields passed are
// changed so a per-field save never wipes the other numbers. The unique
// (entry_id, channel) constraint is the backstop if two saves race: the loser
// retries as an update.

import type { SupabaseClient } from '@supabase/supabase-js';
import { METRIC_KEYS, type Metrics } from './results';

export const RESULT_COLUMNS =
  'id, entry_id, channel, url, recorded_at, impressions, reach, likes, comments, shares, saves, clicks, video_views, notes, source, recorded_by';

export interface ResultWrite {
  businessId: string;
  entryId: string;
  channel: string | null;
  metrics: Metrics;
  url?: string | null;
  notes?: string | null;
  source: 'manual' | 'mcp' | 'import';
  recordedBy: string | null;
}

/** Trimmed; '' or 'all' (any case) means all channels -> null. */
export function normaliseChannel(channel: string | null | undefined): string | null {
  const c = (channel ?? '').trim().slice(0, 80);
  if (!c || c.toLowerCase() === 'all' || c.toLowerCase() === 'all channels') return null;
  return c;
}

/** http(s) URLs only; '' clears. Anything else -> undefined (rejected). */
export function normaliseUrl(url: string | null | undefined): string | null | undefined {
  if (url === undefined) return undefined;
  const u = (url ?? '').trim();
  if (!u) return null;
  try {
    const parsed = new URL(u);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.toString() : undefined;
  } catch {
    return undefined;
  }
}

function patchFrom(w: ResultWrite): Record<string, unknown> {
  const patch: Record<string, unknown> = { source: w.source, recorded_at: new Date().toISOString() };
  for (const k of METRIC_KEYS) if (k in w.metrics) patch[k] = w.metrics[k] ?? null;
  if (w.url !== undefined) patch.url = w.url;
  if (w.notes !== undefined) patch.notes = w.notes;
  if (w.recordedBy) patch.recorded_by = w.recordedBy;
  return patch;
}

export async function writePostResult(
  db: SupabaseClient,
  w: ResultWrite,
): Promise<{ ok: true; row: Record<string, unknown> } | { ok: false; error: { code?: string; message?: string } }> {
  const find = () => {
    let q = db.from('calendar_post_results').select('id').eq('entry_id', w.entryId).eq('business_id', w.businessId);
    q = w.channel === null ? q.is('channel', null) : q.eq('channel', w.channel);
    return q.maybeSingle();
  };
  const update = (id: string) =>
    db.from('calendar_post_results').update(patchFrom(w)).eq('id', id).select(RESULT_COLUMNS).single();

  const { data: existing, error: findError } = await find();
  if (findError) return { ok: false, error: findError };
  if (existing) {
    const { data, error } = await update(existing.id as string);
    return error || !data ? { ok: false, error: error ?? {} } : { ok: true, row: data };
  }

  const { data, error } = await db
    .from('calendar_post_results')
    .insert({ business_id: w.businessId, entry_id: w.entryId, channel: w.channel, ...patchFrom(w) })
    .select(RESULT_COLUMNS)
    .single();
  if (error?.code === '23505') {
    const { data: again } = await find();
    if (again) {
      const res = await update(again.id as string);
      return res.error || !res.data ? { ok: false, error: res.error ?? {} } : { ok: true, row: res.data };
    }
  }
  return error || !data ? { ok: false, error: error ?? {} } : { ok: true, row: data };
}
