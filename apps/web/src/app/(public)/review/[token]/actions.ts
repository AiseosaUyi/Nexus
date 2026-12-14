'use server';

// Public, unauthenticated reviewer submissions for a client review link.
// The caller is anonymous, so the token is re-checked on every call and all
// reads/writes use the service role — scoped explicitly to the link's own
// business/entry, never to anything the caller supplies besides the token.
// The decision is advisory: it is stored as a comment and emailed to the team,
// calendar_entries.status is never touched here.

import { headers } from 'next/headers';
import { createServiceClient } from '@/lib/supabase/service';
import { hashReviewToken, isWellFormedReviewToken, parseReviewSubmission, reviewLinkState } from '@/lib/calendar/review-token';
import { checkReviewIpRateLimit, checkReviewLinkRateLimit } from '@/lib/mcp/rate-limit';
import { sendCalendarNotification } from '@/lib/calendar/notify';
import type { CalendarReviewDecision } from '@nexus/api/schema';

/** Hard cap per link, on top of the in-memory rate limit (which resets per instance). */
const MAX_COMMENTS_PER_LINK = 300;

export type SubmittedReviewComment = {
  id: string;
  reviewerName: string;
  body: string;
  decision: CalendarReviewDecision | null;
  createdAt: string;
};

const UNAVAILABLE = 'This review link is no longer available. Ask the sender for a new one.';

async function clientIp(): Promise<string> {
  const h = await headers();
  const fwd = h.get('x-forwarded-for');
  if (fwd) return fwd.split(',')[0]!.trim();
  return h.get('x-real-ip') ?? 'unknown';
}

export async function submitReview(
  token: string,
  input: { name: string; body: string; decision?: CalendarReviewDecision | null }
): Promise<{ ok: true; comment: SubmittedReviewComment } | { ok: false; error: string }> {
  if (!isWellFormedReviewToken(token)) return { ok: false, error: UNAVAILABLE };

  const ipLimit = checkReviewIpRateLimit(await clientIp());
  if (!ipLimit.ok) return { ok: false, error: 'Too many submissions. Please wait a few minutes and try again.' };

  const parsed = parseReviewSubmission(input);
  if (!parsed.ok) return { ok: false, error: parsed.error };

  const tokenHash = hashReviewToken(token);
  const linkLimit = checkReviewLinkRateLimit(tokenHash);
  if (!linkLimit.ok) return { ok: false, error: 'Too many submissions. Please wait a few minutes and try again.' };

  try {
    const svc = createServiceClient();
    const { data: link } = await svc
      .from('calendar_review_links')
      .select('id, business_id, entry_id, created_by, expires_at, revoked_at')
      .eq('token_hash', tokenHash)
      .maybeSingle();
    if (!link || reviewLinkState(link) !== 'active') return { ok: false, error: UNAVAILABLE };

    const { data: entry } = await svc
      .from('calendar_entries')
      .select('id, node_id, business_id, assigned_to, publish_date, platform')
      .eq('id', link.entry_id)
      .eq('business_id', link.business_id)
      .maybeSingle();
    if (!entry) return { ok: false, error: UNAVAILABLE };

    const { data: node } = await svc
      .from('nodes')
      .select('id, title, created_by, is_archived')
      .eq('id', entry.node_id)
      .eq('business_id', link.business_id)
      .maybeSingle();
    if (!node || node.is_archived) return { ok: false, error: UNAVAILABLE };

    const { count } = await svc
      .from('calendar_review_comments')
      .select('id', { count: 'exact', head: true })
      .eq('link_id', link.id);
    if ((count ?? 0) >= MAX_COMMENTS_PER_LINK) {
      return { ok: false, error: 'This review has reached its comment limit. Ask the sender for a new link.' };
    }

    const { name, body, decision } = parsed.data;
    const { data: row, error } = await svc
      .from('calendar_review_comments')
      .insert({
        business_id: link.business_id,
        entry_id: link.entry_id,
        link_id: link.id,
        reviewer_name: name,
        body,
        decision,
      })
      .select('id, reviewer_name, body, decision, created_at')
      .single();
    if (error || !row) {
      console.error('[review] insert failed:', error);
      return { ok: false, error: 'Could not save your feedback. Please try again.' };
    }

    if (decision) {
      const postTitle = (node.title as string) || 'Untitled';
      const verdict = decision === 'approved' ? 'approved' : 'requested changes to';
      await sendCalendarNotification({
        kind: 'client_review',
        businessId: link.business_id as string,
        entryId: entry.id as string,
        nodeId: node.id as string,
        postTitle,
        recipientUserIds: [entry.assigned_to, node.created_by, link.created_by].filter(
          (id): id is string => typeof id === 'string' && id.length > 0
        ),
        headline: `${name} (client reviewer) ${verdict} this post.`,
        facts: [
          ...(entry.publish_date ? [`Publish date: ${entry.publish_date}`] : []),
          ...(entry.platform ? [`Platform: ${entry.platform}`] : []),
          'The post status was not changed. An approver still decides.',
        ],
        quote: decision === 'approved' && body === 'Approved.' ? null : body,
        dedupeKey: `review:${row.id}`,
      });
    }

    return {
      ok: true,
      comment: {
        id: row.id as string,
        reviewerName: row.reviewer_name as string,
        body: row.body as string,
        decision: (row.decision as CalendarReviewDecision | null) ?? null,
        createdAt: row.created_at as string,
      },
    };
  } catch (err) {
    console.error('[review] submit failed:', err);
    return { ok: false, error: 'Something went wrong. Please try again.' };
  }
}
