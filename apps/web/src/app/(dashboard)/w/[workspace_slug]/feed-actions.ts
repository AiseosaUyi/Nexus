'use server';

// Calendar feeds (iCal subscription + read-only share link), the workspace
// member side. Runs on the caller's own RLS-bound client; the role checks here
// give clean errors and migration 43 enforces the same rules (plus column
// privileges that keep token_hash out of every client read). The public side
// is app/api/calendar/ical/[token] and app/(public)/share/calendar/[token].

import { headers } from 'next/headers';
import { z } from 'zod';
import { createClient } from '@/lib/supabase/server';
import { toUserError } from '@/lib/user-error';
import { generateFeedToken, hashFeedToken } from '@/lib/calendar/feed-token';
import {
  cleanFeedLabel,
  isFeedKind,
  parseFeedFilters,
  type FeedFilters,
  type FeedKind,
} from '@/lib/calendar/feeds';

const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);

type Fail = { ok: false; error: string };

export type FeedSummary = {
  id: string;
  kind: FeedKind;
  label: string | null;
  filters: FeedFilters;
  includeDrafts: boolean;
  createdAt: string;
  createdBy: string | null;
  revokedAt: string | null;
  lastUsedAt: string | null;
};

/** Never token_hash: members can't select it (migration 43). */
const SUMMARY_COLUMNS = 'id, kind, label, filters, include_drafts, created_at, created_by, revoked_at, last_used_at';

function toSummary(row: Record<string, unknown>): FeedSummary {
  return {
    id: row.id as string,
    kind: row.kind as FeedKind,
    label: (row.label as string | null) ?? null,
    filters: parseFeedFilters(row.filters),
    includeDrafts: !!row.include_drafts,
    createdAt: row.created_at as string,
    createdBy: (row.created_by as string | null) ?? null,
    revokedAt: (row.revoked_at as string | null) ?? null,
    lastUsedAt: (row.last_used_at as string | null) ?? null,
  };
}

async function appBaseUrl(): Promise<string> {
  const fromEnv = process.env.NEXT_PUBLIC_APP_URL?.replace(/\/+$/, '');
  if (fromEnv) return fromEnv;
  const h = await headers();
  const host = h.get('x-forwarded-host') ?? h.get('host');
  if (host) {
    const proto = h.get('x-forwarded-proto') ?? (host.startsWith('localhost') ? 'http' : 'https');
    return `${proto}://${host}`;
  }
  return 'http://localhost:3000';
}

function feedUrl(base: string, kind: FeedKind, token: string): string {
  return kind === 'ical' ? `${base}/api/calendar/ical/${token}.ics` : `${base}/share/calendar/${token}`;
}

type Supabase = Awaited<ReturnType<typeof createClient>>;

async function memberRole(supabase: Supabase, userId: string, businessId: string): Promise<string | null> {
  const { data } = await supabase
    .from('business_members')
    .select('role')
    .eq('business_id', businessId)
    .eq('user_id', userId)
    .maybeSingle();
  return (data?.role as string | undefined) ?? null;
}

const canManage = (role: string | null) => role === 'ADMIN' || role === 'EDITOR';

export interface CreateFeedInput {
  businessId: string;
  kind: FeedKind;
  label?: string | null;
  filters?: Partial<FeedFilters>;
  includeDrafts?: boolean;
}

/**
 * Creates an iCal feed or a share link. EDITOR/ADMIN only. The URL is returned
 * once: only the token's hash is stored, so it can't be shown again.
 */
export async function createFeed(input: CreateFeedInput): Promise<{ ok: true; url: string; feed: FeedSummary } | Fail> {
  const businessId = uuid.safeParse(input?.businessId);
  if (!businessId.success) return { ok: false, error: 'Workspace not found.' };
  if (!isFeedKind(input.kind)) return { ok: false, error: 'Pick a feed type.' };

  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { ok: false, error: 'Sign in first.' };

  const role = await memberRole(supabase, user.id, businessId.data);
  if (!role) return { ok: false, error: 'Workspace not found, or you don’t have access.' };
  if (!canManage(role)) return { ok: false, error: 'Only editors and admins can share the calendar.' };

  const token = generateFeedToken();
  const { data, error } = await supabase
    .from('calendar_feeds')
    .insert({
      business_id: businessId.data,
      token_hash: hashFeedToken(token),
      kind: input.kind,
      label: cleanFeedLabel(input.label),
      filters: parseFeedFilters(input.filters ?? {}),
      include_drafts: input.includeDrafts === true,
      created_by: user.id,
    })
    .select(SUMMARY_COLUMNS)
    .single();
  if (error || !data) {
    console.error('[calendar-feeds] create failed:', error);
    return { ok: false, error: toUserError(error, 'Could not create the link. Please try again.') };
  }

  return { ok: true, url: feedUrl(await appBaseUrl(), input.kind, token), feed: toSummary(data) };
}

/** A workspace's feeds, newest first (never the token or its hash). Any member. */
export async function listFeeds(
  businessId: string
): Promise<{ ok: true; feeds: FeedSummary[]; canManage: boolean } | Fail> {
  const parsed = uuid.safeParse(businessId);
  if (!parsed.success) return { ok: false, error: 'Workspace not found.' };

  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { ok: false, error: 'Sign in first.' };

  const role = await memberRole(supabase, user.id, parsed.data);
  if (!role) return { ok: false, error: 'Workspace not found, or you don’t have access.' };

  const { data, error } = await supabase
    .from('calendar_feeds')
    .select(SUMMARY_COLUMNS)
    .eq('business_id', parsed.data)
    .order('created_at', { ascending: false })
    .limit(100);
  if (error) {
    console.error('[calendar-feeds] list failed:', error);
    return { ok: false, error: toUserError(error, 'Could not load shared links.') };
  }
  return { ok: true, feeds: (data ?? []).map(toSummary), canManage: canManage(role) };
}

/** Revokes a feed. EDITOR/ADMIN of its workspace only. Idempotent. */
export async function revokeFeed(feedId: string): Promise<{ ok: true } | Fail> {
  const parsed = uuid.safeParse(feedId);
  if (!parsed.success) return { ok: false, error: 'Link not found.' };

  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { ok: false, error: 'Sign in first.' };

  const { data: feed } = await supabase
    .from('calendar_feeds')
    .select('id, business_id, revoked_at')
    .eq('id', parsed.data)
    .maybeSingle();
  if (!feed) return { ok: false, error: 'Link not found.' };

  const role = await memberRole(supabase, user.id, feed.business_id as string);
  if (!canManage(role)) return { ok: false, error: 'Only editors and admins can turn off shared links.' };
  if (feed.revoked_at) return { ok: true };

  const { error } = await supabase
    .from('calendar_feeds')
    .update({ revoked_at: new Date().toISOString() })
    .eq('id', parsed.data)
    .is('revoked_at', null);
  if (error) {
    console.error('[calendar-feeds] revoke failed:', error);
    return { ok: false, error: toUserError(error, 'Could not turn off the link. Please try again.') };
  }
  return { ok: true };
}
