'use server';

// Results for published calendar posts (migration 42), workspace-member side.
// Runs on the caller's own RLS-bound client: members read, ADMIN/EDITOR write.
// The explicit role check gives a clean error; the policies enforce the same.
// Agents record results over MCP instead (lib/mcp/tools/results.ts).

import { z } from 'zod';
import { createClient } from '@/lib/supabase/server';
import { toUserError } from '@/lib/user-error';
import { cleanMetrics, type Metrics, type PostResult } from '@/lib/calendar/results';
import { normaliseChannel, normaliseUrl, RESULT_COLUMNS, writePostResult } from '@/lib/calendar/results-store';

const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);

type Fail = { ok: false; error: string };
type Supabase = Awaited<ReturnType<typeof createClient>>;

export type PostResultRow = PostResult & { id: string; source: string; recorded_by: string | null };

export type ResultInput = Metrics & { url?: string | null; notes?: string | null };

async function entryAccess(
  supabase: Supabase,
  userId: string,
  entryId: string,
): Promise<{ businessId: string; role: string } | null> {
  const { data: entry } = await supabase
    .from('calendar_entries')
    .select('id, business_id')
    .eq('id', entryId)
    .maybeSingle();
  if (!entry) return null;
  const { data: member } = await supabase
    .from('business_members')
    .select('role')
    .eq('business_id', entry.business_id)
    .eq('user_id', userId)
    .maybeSingle();
  if (!member) return null;
  return { businessId: entry.business_id as string, role: member.role as string };
}

const canEdit = (role: string) => role === 'ADMIN' || role === 'EDITOR';

/** A post's result rows ("all channels" first, then by channel). Any member. */
export async function getResults(
  entryId: string,
): Promise<{ ok: true; results: PostResultRow[]; canEdit: boolean } | Fail> {
  const parsed = uuid.safeParse(entryId);
  if (!parsed.success) return { ok: false, error: 'Post not found.' };

  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { ok: false, error: 'Sign in first.' };

  const access = await entryAccess(supabase, user.id, parsed.data);
  if (!access) return { ok: false, error: 'Post not found, or you don’t have access.' };

  const { data, error } = await supabase
    .from('calendar_post_results')
    .select(RESULT_COLUMNS)
    .eq('entry_id', parsed.data)
    .eq('business_id', access.businessId)
    .order('channel', { ascending: true, nullsFirst: true });
  if (error) {
    console.error('[post-results] get failed:', error);
    return { ok: false, error: toUserError(error, 'Could not load results.') };
  }
  return { ok: true, results: (data ?? []) as unknown as PostResultRow[], canEdit: canEdit(access.role) };
}

/**
 * Creates or updates the result row for (post, channel). Only the fields
 * passed change, so a form can save one field at a time. channel null or ''
 * means all channels. EDITOR/ADMIN only.
 */
export async function saveResult(
  entryId: string,
  channel: string | null,
  input: ResultInput,
): Promise<{ ok: true; result: PostResultRow } | Fail> {
  const parsed = uuid.safeParse(entryId);
  if (!parsed.success) return { ok: false, error: 'Post not found.' };

  const metrics = cleanMetrics(input as Record<string, unknown>);
  const url = normaliseUrl(input.url);
  if (input.url !== undefined && url === undefined) return { ok: false, error: 'Enter a link that starts with https://' };
  const notes = input.notes === undefined ? undefined : (input.notes ?? '').trim().slice(0, 2000) || null;

  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { ok: false, error: 'Sign in first.' };

  const access = await entryAccess(supabase, user.id, parsed.data);
  if (!access) return { ok: false, error: 'Post not found, or you don’t have access.' };
  if (!canEdit(access.role)) return { ok: false, error: 'Only editors and admins can add results.' };

  const res = await writePostResult(supabase, {
    businessId: access.businessId,
    entryId: parsed.data,
    channel: normaliseChannel(channel),
    metrics,
    url,
    notes,
    source: 'manual',
    recordedBy: user.id,
  });
  if (!res.ok) {
    console.error('[post-results] save failed:', res.error);
    return { ok: false, error: toUserError(res.error, 'Could not save. Please try again.') };
  }
  return { ok: true, result: res.row as unknown as PostResultRow };
}

/** Deletes one result row. EDITOR/ADMIN only. Idempotent. */
export async function deleteResult(id: string): Promise<{ ok: true } | Fail> {
  const parsed = uuid.safeParse(id);
  if (!parsed.success) return { ok: false, error: 'Result not found.' };

  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { ok: false, error: 'Sign in first.' };

  const { data: row } = await supabase
    .from('calendar_post_results')
    .select('id, entry_id')
    .eq('id', parsed.data)
    .maybeSingle();
  if (!row) return { ok: true };

  const access = await entryAccess(supabase, user.id, row.entry_id as string);
  if (!access) return { ok: false, error: 'Result not found.' };
  if (!canEdit(access.role)) return { ok: false, error: 'Only editors and admins can remove results.' };

  const { error } = await supabase.from('calendar_post_results').delete().eq('id', parsed.data);
  if (error) {
    console.error('[post-results] delete failed:', error);
    return { ok: false, error: toUserError(error, 'Could not remove the result. Please try again.') };
  }
  return { ok: true };
}
