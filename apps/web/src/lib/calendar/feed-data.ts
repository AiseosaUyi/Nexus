// Server-only data access for the public calendar feeds (iCal route and share
// page). Callers pass a service-role client; this file is the only place that
// decides what an anonymous feed reader can see, so it selects explicit
// columns and never anything else: no notes, no bodies, no assignees.

import type { SupabaseClient } from '@supabase/supabase-js';
import { entryTags } from './view';
import { entryMatchesFeed, parseFeedFilters, type FeedFilters, type FeedKind } from './feeds';
import { hashFeedToken } from './feed-token';
import type { CalendarStatus } from './approval';

export interface ResolvedFeed {
  id: string;
  businessId: string;
  kind: FeedKind;
  label: string | null;
  filters: FeedFilters;
  includeDrafts: boolean;
  tokenHash: string;
  lastUsedAt: string | null;
}

/** Looks a token up by hash. Returns null when missing, revoked, or of the
 * other kind (an iCal token never opens the share page and vice versa). */
export async function resolveFeed(svc: SupabaseClient, token: string, kind: FeedKind): Promise<ResolvedFeed | null> {
  const tokenHash = hashFeedToken(token);
  const { data } = await svc
    .from('calendar_feeds')
    .select('id, business_id, kind, label, filters, include_drafts, revoked_at, last_used_at')
    .eq('token_hash', tokenHash)
    .maybeSingle();
  if (!data || data.revoked_at || data.kind !== kind) return null;
  return {
    id: data.id as string,
    businessId: data.business_id as string,
    kind: data.kind as FeedKind,
    label: (data.label as string | null) ?? null,
    filters: parseFeedFilters(data.filters),
    includeDrafts: !!data.include_drafts,
    tokenHash,
    lastUsedAt: (data.last_used_at as string | null) ?? null,
  };
}

/** Records use at most every 10 minutes per feed, so polling isn't a write
 * per request. Best effort; never throws. */
export async function touchFeed(svc: SupabaseClient, feed: ResolvedFeed, now = Date.now()): Promise<void> {
  if (feed.lastUsedAt && now - Date.parse(feed.lastUsedAt) < 10 * 60_000) return;
  try {
    await svc.from('calendar_feeds').update({ last_used_at: new Date(now).toISOString() }).eq('id', feed.id);
  } catch (e) {
    console.error('[calendar-feeds] touch failed:', e);
  }
}

export interface FeedPost {
  entryId: string;
  nodeId: string;
  title: string;
  date: string;
  status: CalendarStatus;
  tags: string[];
}

export const FEED_MAX_POSTS = 1000;

/** Posts a feed shows in [start, end] (inclusive 'YYYY-MM-DD'; end null = open). */
export async function loadFeedPosts(
  svc: SupabaseClient,
  feed: ResolvedFeed,
  window: { start: string; end: string | null }
): Promise<FeedPost[]> {
  let q = svc
    .from('calendar_entries')
    .select('id, node_id, publish_date, status, platform')
    .eq('business_id', feed.businessId)
    .not('publish_date', 'is', null)
    .neq('status', 'cancelled')
    .gte('publish_date', window.start)
    .order('publish_date', { ascending: true })
    .limit(FEED_MAX_POSTS);
  if (window.end) q = q.lte('publish_date', window.end);
  if (!feed.includeDrafts) q = q.neq('status', 'draft');
  if (feed.filters.statuses.length) q = q.in('status', feed.filters.statuses);

  const { data: entries, error } = await q;
  if (error) {
    console.error('[calendar-feeds] entries failed:', error);
    return [];
  }
  const rule = { filters: feed.filters, includeDrafts: feed.includeDrafts };
  const matching = (entries ?? []).filter((e) =>
    entryMatchesFeed(
      { status: e.status as string, platform: (e.platform as string | null) ?? null, publish_date: (e.publish_date as string | null) ?? null },
      rule
    )
  );
  if (matching.length === 0) return [];

  const nodeIds = [...new Set(matching.map((e) => e.node_id as string))];
  const titles = new Map<string, string>();
  // Chunked so a long feed doesn't build an over-long URL.
  for (let i = 0; i < nodeIds.length; i += 200) {
    const { data: nodes } = await svc
      .from('nodes')
      .select('id, title, is_archived')
      .eq('business_id', feed.businessId)
      .in('id', nodeIds.slice(i, i + 200));
    for (const n of nodes ?? []) if (!n.is_archived) titles.set(n.id as string, (n.title as string) || 'Untitled');
  }

  return matching
    .filter((e) => titles.has(e.node_id as string))
    .map((e) => ({
      entryId: e.id as string,
      nodeId: e.node_id as string,
      title: titles.get(e.node_id as string)!,
      date: e.publish_date as string,
      status: e.status as CalendarStatus,
      tags: entryTags((e.platform as string | null) ?? null),
    }));
}
