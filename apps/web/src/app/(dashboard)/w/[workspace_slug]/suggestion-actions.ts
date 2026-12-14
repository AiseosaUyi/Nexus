'use server';

// Suggested edits on content-calendar posts. A member proposes replacement
// text for a span of the post's page; a writer accepts it and the page
// changes. Everything runs on the caller's own RLS-bound Supabase client;
// the role checks below give clean errors and migration 44's policies
// enforce the same rules in the database.
//
// Accepting writes the page through the same CRDT path the MCP's
// appendToNode uses (lib/docs/content.ts): compose the FULL next document,
// diff it into the existing Y.Doc with diffAppendIntoDoc
// (prosemirrorToYXmlFragment), save via save_yjs_snapshot, re-sync blocks,
// broadcast the delta on `node:<id>` so an open editor merges it live.
// content.ts's writeDoc/syncBlocksForNode/broadcastDelta are module-private,
// so the save/sync/broadcast steps live in lib/docs/write-doc.ts, built only
// on content.ts's exported helpers.

import { z } from 'zod';
import { createClient } from '@/lib/supabase/server';
import { toUserError } from '@/lib/user-error';
import { applySuggestion, locateSuggestion } from '@/lib/docs/suggest';
import { loadNodeDoc, saveNodeDoc } from '@/lib/docs/write-doc';

const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);

const createInput = z.object({
  entryId: uuid,
  original: z.string().trim().min(1, 'Pick the text you want to change.').max(5000, 'That selection is too long.'),
  proposed: z.string().max(5000, 'The new text is too long.'),
  note: z.string().trim().max(2000, 'The note is too long.').optional(),
});

type Fail = { ok: false; error: string };

export type SuggestionStatus = 'open' | 'accepted' | 'rejected' | 'stale';

export type SuggestionSummary = {
  id: string;
  originalText: string;
  proposedText: string;
  note: string | null;
  status: SuggestionStatus;
  authorId: string | null;
  authorName: string;
  createdAt: string;
  resolvedAt: string | null;
};

type Supabase = Awaited<ReturnType<typeof createClient>>;

type EntryAccess = {
  businessId: string;
  nodeId: string;
  role: string;
  canResolve: boolean;
};

/** Loads the entry (RLS hides other workspaces'), the caller's role, and
 * whether they may resolve suggestions: ADMIN/EDITOR, the post's assignee, or
 * the page's creator — the same rule as migration 44's update policy. */
async function entryAccess(supabase: Supabase, userId: string, entryId: string): Promise<EntryAccess | null> {
  const { data: entry } = await supabase
    .from('calendar_entries')
    .select('id, business_id, node_id, assigned_to')
    .eq('id', entryId)
    .maybeSingle();
  if (!entry || !entry.node_id) return null;

  const [{ data: member }, { data: node }] = await Promise.all([
    supabase
      .from('business_members')
      .select('role')
      .eq('business_id', entry.business_id)
      .eq('user_id', userId)
      .maybeSingle(),
    supabase.from('nodes').select('created_by').eq('id', entry.node_id).maybeSingle(),
  ]);
  if (!member) return null;

  const role = member.role as string;
  const canResolve =
    role === 'ADMIN' || role === 'EDITOR' || entry.assigned_to === userId || node?.created_by === userId;
  return { businessId: entry.business_id as string, nodeId: entry.node_id as string, role, canResolve };
}

const NOT_FOUND_MSG = 'That text isn’t in the post. Copy it exactly from the page.';
const AMBIGUOUS_MSG = 'That text appears more than once. Select a longer phrase.';

export async function createSuggestion(
  entryId: string,
  original: string,
  proposed: string,
  note?: string | null,
): Promise<{ ok: true; suggestion: SuggestionSummary } | Fail> {
  const parsed = createInput.safeParse({ entryId, original, proposed, note: note ?? undefined });
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? 'Some of the details aren’t valid.' };
  const input = parsed.data;
  if (input.proposed === input.original) return { ok: false, error: 'The new text is the same as the old text.' };

  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { ok: false, error: 'Not signed in.' };

  const access = await entryAccess(supabase, user.id, input.entryId);
  if (!access) return { ok: false, error: 'Post not found, or you don’t have access.' };

  // Check now so the author hears about a bad selection immediately, not the
  // writer later.
  let found: ReturnType<typeof locateSuggestion>;
  try {
    const { json } = await loadNodeDoc(supabase, access.businessId, access.nodeId);
    found = locateSuggestion(json, input.original);
  } catch (err) {
    console.error('[suggestions] load page failed:', err);
    return { ok: false, error: 'Couldn’t read the post. Please try again.' };
  }
  if (found === 'not_found') return { ok: false, error: NOT_FOUND_MSG };
  if (found === 'ambiguous') return { ok: false, error: AMBIGUOUS_MSG };

  const { data, error } = await supabase
    .from('calendar_suggestions')
    .insert({
      business_id: access.businessId,
      entry_id: input.entryId,
      node_id: access.nodeId,
      author_id: user.id,
      original_text: input.original,
      proposed_text: input.proposed,
      note: input.note || null,
    })
    .select('id, original_text, proposed_text, note, status, author_id, created_at, resolved_at')
    .single();
  if (error || !data) {
    console.error('[suggestions] insert failed:', error);
    return { ok: false, error: toUserError(error, 'Couldn’t save the suggestion.') };
  }

  const authorName = (user.user_metadata?.full_name as string | undefined) || user.email || 'You';
  return { ok: true, suggestion: toSummary(data, authorName) };
}

type Row = {
  id: string;
  original_text: string;
  proposed_text: string;
  note: string | null;
  status: string;
  author_id: string | null;
  created_at: string;
  resolved_at: string | null;
};

function toSummary(row: Row, authorName: string): SuggestionSummary {
  return {
    id: row.id,
    originalText: row.original_text,
    proposedText: row.proposed_text,
    note: row.note,
    status: row.status as SuggestionStatus,
    authorId: row.author_id,
    authorName,
    createdAt: row.created_at,
    resolvedAt: row.resolved_at,
  };
}

/** Open suggestions first (oldest first), then the 20 most recently resolved. */
export async function listSuggestions(
  entryId: string,
): Promise<{ ok: true; suggestions: SuggestionSummary[]; canResolve: boolean } | Fail> {
  if (!uuid.safeParse(entryId).success) return { ok: false, error: 'Post not found.' };
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { ok: false, error: 'Not signed in.' };

  const access = await entryAccess(supabase, user.id, entryId);
  if (!access) return { ok: false, error: 'Post not found, or you don’t have access.' };

  const { data, error } = await supabase
    .from('calendar_suggestions')
    .select('id, original_text, proposed_text, note, status, author_id, created_at, resolved_at')
    .eq('entry_id', entryId)
    .order('created_at', { ascending: false })
    .limit(100);
  if (error) {
    console.error('[suggestions] list failed:', error);
    return { ok: false, error: toUserError(error, 'Couldn’t load suggestions.') };
  }
  const rows = (data ?? []) as Row[];

  const authorIds = [...new Set(rows.map((r) => r.author_id).filter((id): id is string => !!id))];
  const names = new Map<string, string>();
  if (authorIds.length) {
    const { data: users } = await supabase.from('users').select('id, full_name, email').in('id', authorIds);
    for (const u of users ?? []) names.set(u.id as string, (u.full_name as string | null) || (u.email as string) || 'Someone');
  }

  const open = rows.filter((r) => r.status === 'open').reverse();
  const resolved = rows.filter((r) => r.status !== 'open').slice(0, 20);
  const suggestions = [...open, ...resolved].map((r) =>
    toSummary(r, (r.author_id && names.get(r.author_id)) || 'Someone'),
  );
  return { ok: true, suggestions, canResolve: access.canResolve };
}

async function loadOpenSuggestion(supabase: Supabase, userId: string, id: string) {
  if (!uuid.safeParse(id).success) return { error: 'Suggestion not found.' } as const;
  const { data: row } = await supabase
    .from('calendar_suggestions')
    .select('id, entry_id, node_id, business_id, original_text, proposed_text, status')
    .eq('id', id)
    .maybeSingle();
  if (!row) return { error: 'Suggestion not found, or you don’t have access.' } as const;
  if (row.status !== 'open') return { error: 'This suggestion is already resolved.' } as const;
  const access = await entryAccess(supabase, userId, row.entry_id as string);
  if (!access) return { error: 'Post not found, or you don’t have access.' } as const;
  if (!access.canResolve) {
    return { error: 'Only an editor, the post’s assignee or the page’s creator can accept or reject suggestions.' } as const;
  }
  return { row, access } as const;
}

async function markResolved(supabase: Supabase, userId: string, id: string, status: Exclude<SuggestionStatus, 'open'>) {
  return supabase
    .from('calendar_suggestions')
    .update({ status, resolved_by: userId, resolved_at: new Date().toISOString() })
    .eq('id', id)
    .eq('status', 'open')
    .select('id')
    .maybeSingle();
}

export async function acceptSuggestion(
  id: string,
): Promise<{ ok: true } | { ok: false; error: string; stale?: boolean }> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { ok: false, error: 'Not signed in.' };

  const loaded = await loadOpenSuggestion(supabase, user.id, id);
  if ('error' in loaded) return { ok: false, error: loaded.error as string };
  const { row, access } = loaded;

  let doc;
  try {
    doc = await loadNodeDoc(supabase, access.businessId, access.nodeId);
  } catch (err) {
    console.error('[suggestions] load page failed:', err);
    return { ok: false, error: 'Couldn’t read the post. Please try again.' };
  }

  const result = applySuggestion(doc.json, row.original_text as string, row.proposed_text as string);
  if (!result.ok) {
    await markResolved(supabase, user.id, id, 'stale');
    return {
      ok: false,
      stale: true,
      error:
        result.reason === 'ambiguous'
          ? 'The page changed and that text now appears more than once, so this suggestion can’t be applied. It’s marked out of date.'
          : 'The page changed and that text is no longer there, so this suggestion can’t be applied. It’s marked out of date.',
    };
  }

  try {
    await saveNodeDoc(supabase, access.nodeId, doc.bytes, result.doc);
  } catch (err) {
    console.error('[suggestions] save page failed:', err);
    const code = (err as { code?: string }).code;
    return { ok: false, error: toUserError({ code }, 'Couldn’t update the post. Please try again.') };
  }

  const { data: updated, error } = await markResolved(supabase, user.id, id, 'accepted');
  if (error || !updated) {
    // The page already changed; only the suggestion's status didn't save.
    console.error('[suggestions] mark accepted failed:', error);
    return { ok: false, error: 'The post was updated, but the suggestion couldn’t be marked as accepted.' };
  }
  return { ok: true };
}

export async function rejectSuggestion(id: string): Promise<{ ok: true } | Fail> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { ok: false, error: 'Not signed in.' };

  const loaded = await loadOpenSuggestion(supabase, user.id, id);
  if ('error' in loaded) return { ok: false, error: loaded.error as string };

  const { data, error } = await markResolved(supabase, user.id, id, 'rejected');
  if (error || !data) {
    console.error('[suggestions] reject failed:', error);
    return { ok: false, error: toUserError(error, 'Couldn’t reject the suggestion.') };
  }
  return { ok: true };
}
