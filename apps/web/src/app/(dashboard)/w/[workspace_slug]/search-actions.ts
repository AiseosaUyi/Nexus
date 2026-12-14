'use server';

import { z } from 'zod';
import { createClient } from '@/lib/supabase/server';
import { buildSnippet } from '@/lib/search-snippet';

export type WorkspaceSearchResult = {
  nodeId: string;
  title: string;
  icon: string | null;
  /** null for title-only matches. */
  snippet: string | null;
  matchedIn: 'title' | 'content';
};

export type WorkspaceSearchResponse =
  | { ok: true; results: WorkspaceSearchResult[] }
  | { ok: false; error: string };

const RESULT_LIMIT = 20;

const inputSchema = z.object({
  businessId: z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i),
  query: z.string().trim().min(2).max(200),
});

/** Escape LIKE wildcards so a user's "%" or "_" is matched literally. */
function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (c) => `\\${c}`);
}

/**
 * Title + body search across one workspace.
 *
 * Tenant safety: everything runs on the caller's own (RLS-bound) Supabase
 * client. `search_blocks` is a plain `language sql` function (SECURITY INVOKER,
 * not DEFINER), so RLS on `blocks`/`nodes` still applies inside it, and it
 * filters by `n.business_id = p_business_id`. On top of that we check
 * membership explicitly before running any query.
 */
export async function searchWorkspace(businessId: string, query: string): Promise<WorkspaceSearchResponse> {
  const parsed = inputSchema.safeParse({ businessId, query });
  if (!parsed.success) return { ok: false, error: 'Search must be between 2 and 200 characters.' };
  const { businessId: bid, query: q } = parsed.data;

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { ok: false, error: 'You need to be signed in to search.' };

  const { data: membership, error: memberError } = await supabase
    .from('business_members')
    .select('role')
    .eq('business_id', bid)
    .eq('user_id', user.id)
    .maybeSingle();
  if (memberError || !membership) return { ok: false, error: 'You do not have access to this workspace.' };

  const [titleRes, contentRes] = await Promise.all([
    supabase
      .from('nodes')
      .select('id, title, icon')
      .eq('business_id', bid)
      .eq('is_archived', false)
      .ilike('title', `%${escapeLike(q)}%`)
      .order('updated_at', { ascending: false })
      .limit(RESULT_LIMIT),
    supabase.rpc('search_blocks', { p_business_id: bid, p_query: q, p_limit: RESULT_LIMIT }),
  ]);

  if (titleRes.error) console.error('[searchWorkspace] title search failed', titleRes.error.message);
  if (contentRes.error) console.error('[searchWorkspace] content search failed', contentRes.error.message);
  if (titleRes.error && contentRes.error) return { ok: false, error: 'Search is unavailable right now.' };

  const seen = new Set<string>();
  const results: WorkspaceSearchResult[] = [];

  for (const row of (titleRes.data ?? []) as Array<{ id: string; title: string | null; icon: string | null }>) {
    if (seen.has(row.id)) continue;
    seen.add(row.id);
    results.push({ nodeId: row.id, title: row.title || 'Untitled', icon: row.icon ?? null, snippet: null, matchedIn: 'title' });
  }

  const contentRows = ((contentRes.data ?? []) as Array<{ node_id: string; title: string | null; snippet: string | null }>).filter(
    (row) => !seen.has(row.node_id),
  );

  // search_blocks doesn't return icons; fetch them in one query (same RLS client).
  const icons = new Map<string, string | null>();
  if (contentRows.length > 0) {
    const { data: iconRows } = await supabase
      .from('nodes')
      .select('id, icon')
      .eq('business_id', bid)
      .in('id', contentRows.map((r) => r.node_id));
    for (const r of (iconRows ?? []) as Array<{ id: string; icon: string | null }>) icons.set(r.id, r.icon ?? null);
  }

  for (const row of contentRows) {
    if (seen.has(row.node_id)) continue;
    seen.add(row.node_id);
    results.push({
      nodeId: row.node_id,
      title: row.title || 'Untitled',
      icon: icons.get(row.node_id) ?? null,
      snippet: buildSnippet(row.snippet, q) || null,
      matchedIn: 'content',
    });
  }

  return { ok: true, results: results.slice(0, RESULT_LIMIT) };
}
