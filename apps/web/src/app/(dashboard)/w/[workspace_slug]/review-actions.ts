'use server';

// Client review links for content-calendar posts — the workspace-member side.
// Everything runs on the caller's own RLS-bound Supabase client; the explicit
// role checks below give clean errors, and migration 37's policies enforce the
// same rules in the database. The public reviewer side lives in
// app/(public)/review/[token]/actions.ts.

import { headers } from 'next/headers';
import { z } from 'zod';
import { createClient } from '@/lib/supabase/server';
import { toUserError } from '@/lib/user-error';
import { generateReviewToken, hashReviewToken, reviewLinkState, type ReviewLinkState } from '@/lib/calendar/review-token';
import type { CalendarReviewDecision } from '@nexus/api/schema';

const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);

type Fail = { ok: false; error: string };

export type ReviewLinkSummary = {
  id: string;
  createdAt: string;
  expiresAt: string;
  revokedAt: string | null;
  createdBy: string | null;
  state: ReviewLinkState;
};

export type ReviewCommentSummary = {
  id: string;
  linkId: string;
  reviewerName: string;
  body: string;
  decision: CalendarReviewDecision | null;
  createdAt: string;
};

/** Same base the invite and share links use; falls back to the request's own
 * origin so a link made on a preview deployment points at that deployment. */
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

type Supabase = Awaited<ReturnType<typeof createClient>>;

/** Loads the entry (RLS hides other workspaces' entries) and the caller's role in its workspace. */
async function entryAccess(
  supabase: Supabase,
  userId: string,
  entryId: string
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

const canManage = (role: string) => role === 'ADMIN' || role === 'EDITOR';

function toSummary(row: {
  id: string;
  created_at: string;
  expires_at: string;
  revoked_at: string | null;
  created_by: string | null;
}): ReviewLinkSummary {
  return {
    id: row.id,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    revokedAt: row.revoked_at,
    createdBy: row.created_by,
    state: reviewLinkState(row),
  };
}

/**
 * Creates a review link for one calendar entry. EDITOR/ADMIN only. The URL is
 * returned once: only the token's hash is stored, so it cannot be shown again.
 */
export async function createReviewLink(
  entryId: string
): Promise<{ ok: true; url: string; link: ReviewLinkSummary } | Fail> {
  const parsed = uuid.safeParse(entryId);
  if (!parsed.success) return { ok: false, error: 'Post not found.' };

  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { ok: false, error: 'Sign in to share this post.' };

  const access = await entryAccess(supabase, user.id, parsed.data);
  if (!access) return { ok: false, error: 'Post not found, or you don’t have access.' };
  if (!canManage(access.role)) return { ok: false, error: 'Only editors and admins can create review links.' };

  const token = generateReviewToken();
  const { data, error } = await supabase
    .from('calendar_review_links')
    .insert({
      business_id: access.businessId,
      entry_id: parsed.data,
      token_hash: hashReviewToken(token),
      created_by: user.id,
    })
    .select('id, created_at, expires_at, revoked_at, created_by')
    .single();
  if (error || !data) {
    console.error('[review-links] create failed:', error);
    return { ok: false, error: toUserError(error, 'Could not create the link. Please try again.') };
  }

  return { ok: true, url: `${await appBaseUrl()}/review/${token}`, link: toSummary(data) };
}

/** Revokes a link. EDITOR/ADMIN of the link's workspace only. Idempotent. */
export async function revokeReviewLink(linkId: string): Promise<{ ok: true } | Fail> {
  const parsed = uuid.safeParse(linkId);
  if (!parsed.success) return { ok: false, error: 'Link not found.' };

  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { ok: false, error: 'Sign in first.' };

  const { data: link } = await supabase
    .from('calendar_review_links')
    .select('id, entry_id, revoked_at')
    .eq('id', parsed.data)
    .maybeSingle();
  if (!link) return { ok: false, error: 'Link not found.' };

  const access = await entryAccess(supabase, user.id, link.entry_id as string);
  if (!access) return { ok: false, error: 'Link not found.' };
  if (!canManage(access.role)) return { ok: false, error: 'Only editors and admins can revoke review links.' };
  if (link.revoked_at) return { ok: true };

  const { error } = await supabase
    .from('calendar_review_links')
    .update({ revoked_at: new Date().toISOString() })
    .eq('id', parsed.data)
    .is('revoked_at', null);
  if (error) {
    console.error('[review-links] revoke failed:', error);
    return { ok: false, error: toUserError(error, 'Could not revoke the link. Please try again.') };
  }
  return { ok: true };
}

/** Lists an entry's review links (never the token or its hash). Any member. */
export async function listReviewLinks(
  entryId: string
): Promise<{ ok: true; links: ReviewLinkSummary[]; canManage: boolean } | Fail> {
  const parsed = uuid.safeParse(entryId);
  if (!parsed.success) return { ok: false, error: 'Post not found.' };

  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { ok: false, error: 'Sign in first.' };

  const access = await entryAccess(supabase, user.id, parsed.data);
  if (!access) return { ok: false, error: 'Post not found, or you don’t have access.' };

  const { data, error } = await supabase
    .from('calendar_review_links')
    .select('id, created_at, expires_at, revoked_at, created_by')
    .eq('entry_id', parsed.data)
    .eq('business_id', access.businessId)
    .order('created_at', { ascending: false });
  if (error) {
    console.error('[review-links] list failed:', error);
    return { ok: false, error: toUserError(error, 'Could not load review links.') };
  }
  return { ok: true, links: (data ?? []).map(toSummary), canManage: canManage(access.role) };
}

/** Comments and decisions outside reviewers left on an entry, newest first. Any member. */
export async function getReviewComments(
  entryId: string
): Promise<{ ok: true; comments: ReviewCommentSummary[] } | Fail> {
  const parsed = uuid.safeParse(entryId);
  if (!parsed.success) return { ok: false, error: 'Post not found.' };

  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { ok: false, error: 'Sign in first.' };

  const access = await entryAccess(supabase, user.id, parsed.data);
  if (!access) return { ok: false, error: 'Post not found, or you don’t have access.' };

  const { data, error } = await supabase
    .from('calendar_review_comments')
    .select('id, link_id, reviewer_name, body, decision, created_at')
    .eq('entry_id', parsed.data)
    .eq('business_id', access.businessId)
    .order('created_at', { ascending: false })
    .limit(200);
  if (error) {
    console.error('[review-links] comments failed:', error);
    return { ok: false, error: toUserError(error, 'Could not load client feedback.') };
  }
  return {
    ok: true,
    comments: (data ?? []).map((c) => ({
      id: c.id as string,
      linkId: c.link_id as string,
      reviewerName: c.reviewer_name as string,
      body: c.body as string,
      decision: (c.decision as CalendarReviewDecision | null) ?? null,
      createdAt: c.created_at as string,
    })),
  };
}
