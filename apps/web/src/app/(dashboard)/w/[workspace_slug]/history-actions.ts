'use server';

// Per-post history for the calendar entry modal, built from rows that already
// exist (nodes, calendar_entries, calendar_schedule_changes,
// calendar_notifications, comment_threads). All reads use the user's own
// client, so RLS applies; membership is also checked explicitly.

import { z } from 'zod';
import { createClient } from '@/lib/supabase/server';
import { buildPostHistory, type HistoryEvent } from '@/lib/calendar/history';

const entryIdSchema = z.string().uuid();

export async function getPostHistory(entryId: string): Promise<{ events: HistoryEvent[]; error?: string }> {
  if (!entryIdSchema.safeParse(entryId).success) return { events: [], error: 'Invalid post' };

  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { events: [], error: 'Not authenticated' };

  const { data: entry, error: entryErr } = await supabase
    .from('calendar_entries')
    .select('id, business_id, node_id, approved_by, approved_at, node:nodes(created_at, created_by)')
    .eq('id', entryId)
    .maybeSingle();
  if (entryErr) {
    console.error('[History] Error reading entry:', entryErr);
    return { events: [], error: 'Could not load history' };
  }
  if (!entry) return { events: [], error: 'Post not found' };

  const businessId = entry.business_id as string;
  const nodeId = entry.node_id as string;

  const [{ data: member }, movesRes, notesRes, threadsRes, suggestionsRes] = await Promise.all([
    supabase.from('business_members').select('user_id').eq('business_id', businessId).eq('user_id', user.id).maybeSingle(),
    supabase
      .from('calendar_schedule_changes')
      .select('id, moved_by, from_date, to_date, created_at, updated_at')
      .eq('entry_id', entryId)
      .order('created_at', { ascending: false })
      .limit(50),
    supabase
      .from('calendar_notifications')
      .select('kind, dedupe_key, created_at')
      .eq('business_id', businessId)
      .eq('entry_id', entryId)
      .order('created_at', { ascending: false })
      .limit(200),
    supabase
      .from('comment_threads')
      .select('id, created_at, comments(user_id, created_at)')
      .eq('node_id', nodeId)
      .order('created_at', { ascending: false })
      .limit(50),
    supabase
      .from('calendar_suggestions')
      .select('id, author_id, status, original_text, proposed_text, created_at, resolved_by, resolved_at')
      .eq('entry_id', entryId)
      .order('created_at', { ascending: false })
      .limit(50),
  ]);
  if (!member) return { events: [], error: 'Not a member of this workspace' };

  // Each source is optional: a missing table or a failed read drops that
  // source rather than the whole history.
  for (const [label, res] of [['moves', movesRes], ['notifications', notesRes], ['comments', threadsRes], ['suggestions', suggestionsRes]] as const) {
    if (res.error) console.error(`[History] Error reading ${label}:`, res.error);
  }

  const node = entry.node as unknown as { created_at: string | null; created_by: string | null } | null;
  const moves = (movesRes.data ?? []) as { id: number; moved_by: string; from_date: string | null; to_date: string | null; created_at: string; updated_at: string | null }[];
  const notifications = (notesRes.data ?? []) as { kind: string; dedupe_key: string; created_at: string }[];
  const threads = (threadsRes.data ?? []).map((t) => {
    const comments = ((t.comments as unknown as { user_id: string; created_at: string }[] | null) ?? [])
      .slice()
      .sort((a, b) => a.created_at.localeCompare(b.created_at));
    return { id: t.id as string, created_at: (comments[0]?.created_at ?? t.created_at) as string, user_id: comments[0]?.user_id ?? null };
  });

  const suggestions = (suggestionsRes.data ?? []) as NonNullable<Parameters<typeof buildPostHistory>[0]['suggestions']>;

  const userIds = new Set<string>();
  for (const s of suggestions) {
    if (s.author_id) userIds.add(s.author_id);
    if (s.resolved_by) userIds.add(s.resolved_by);
  }
  if (node?.created_by) userIds.add(node.created_by);
  if (entry.approved_by) userIds.add(entry.approved_by as string);
  for (const m of moves) userIds.add(m.moved_by);
  for (const t of threads) if (t.user_id) userIds.add(t.user_id);

  const names = new Map<string, string>();
  if (userIds.size > 0) {
    const { data: users } = await supabase.from('users').select('id, full_name, email').in('id', [...userIds]);
    for (const u of users ?? []) {
      const n = (u.full_name as string | null) || (u.email as string | null)?.split('@')[0];
      if (n) names.set(u.id as string, n);
    }
  }

  return {
    events: buildPostHistory({
      node,
      entry: { approved_at: (entry.approved_at as string | null) ?? null, approved_by: (entry.approved_by as string | null) ?? null },
      moves,
      notifications,
      threads,
      suggestions,
      names,
    }),
  };
}
