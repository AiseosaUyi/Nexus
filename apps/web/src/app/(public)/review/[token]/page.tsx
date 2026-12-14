import React from 'react';
import type { Metadata } from 'next';
import { createServiceClient } from '@/lib/supabase/service';
import { hashReviewToken, isWellFormedReviewToken, reviewLinkState } from '@/lib/calendar/review-token';
import { STATUS_CONFIG } from '@/lib/calendar/approval';
import NexusMark from '@/components/NexusMark';
import ReviewClient, { type ReviewClientComment } from './ReviewClient';

// Client review page for one content-calendar post. Anonymous: the token in
// the URL is the only credential. It is resolved with the service role, and
// only the fields rendered below leave the server — no workspace navigation,
// no other posts, no member data, and only this link's own comments.

interface ReviewPageProps {
  params: Promise<{ token: string }>;
}

// Generic on purpose: link unfurlers (Slack, iMessage) must not learn the post.
export const metadata: Metadata = {
  title: 'Review a post — Nexus',
  robots: { index: false, follow: false, nocache: true, googleBot: { index: false, follow: false } },
  // The token is in the path; never send it to third-party hosts via Referer
  // (e.g. images embedded in the post).
  referrer: 'no-referrer',
};

function formatDate(date: string | null): string | null {
  if (!date) return null;
  const d = new Date(`${date}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return date;
  return new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(d);
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen bg-background">
      <header className="border-b border-border/10 px-6 py-3 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <NexusMark size={22} className="text-foreground" />
          <span className="text-foreground/60 text-sm font-medium">Nexus</span>
        </div>
        <span className="text-xs text-muted bg-sidebar/50 border border-border/30 px-2 py-1 rounded-full">
          Client review
        </span>
      </header>
      {children}
    </div>
  );
}

function Unavailable({ reason }: { reason: 'expired' | 'revoked' | 'missing' }) {
  const copy = {
    expired: { title: 'This review link has expired', body: 'Review links last 30 days. Ask the person who sent it for a new one.' },
    revoked: { title: 'This review link was turned off', body: 'The sender has revoked it. Ask them for a new link if you still need to review the post.' },
    missing: { title: 'Review link not found', body: 'Check that you copied the whole link, or ask the sender for a new one.' },
  }[reason];
  return (
    <Shell>
      <main className="flex items-center justify-center min-h-[80vh] px-4">
        <div className="w-full max-w-md text-center">
          <h1 className="text-xl font-bold text-foreground mb-2">{copy.title}</h1>
          <p className="text-[14px] text-muted leading-relaxed">{copy.body}</p>
        </div>
      </main>
    </Shell>
  );
}

export default async function ReviewPage({ params }: ReviewPageProps) {
  const { token } = await params;
  if (!isWellFormedReviewToken(token)) return <Unavailable reason="missing" />;

  const svc = createServiceClient();
  const { data: link } = await svc
    .from('calendar_review_links')
    .select('id, business_id, entry_id, expires_at, revoked_at')
    .eq('token_hash', hashReviewToken(token))
    .maybeSingle();
  if (!link) return <Unavailable reason="missing" />;
  const state = reviewLinkState(link);
  if (state !== 'active') return <Unavailable reason={state} />;

  const { data: entry } = await svc
    .from('calendar_entries')
    .select('id, node_id, publish_date, platform, status')
    .eq('id', link.entry_id)
    .eq('business_id', link.business_id)
    .maybeSingle();
  if (!entry) return <Unavailable reason="missing" />;

  const [{ data: node }, { data: biz }, { data: comments }] = await Promise.all([
    svc
      .from('nodes')
      .select('title, icon, is_archived, yjs_snapshot')
      .eq('id', entry.node_id)
      .eq('business_id', link.business_id)
      .maybeSingle(),
    svc.from('businesses').select('name').eq('id', link.business_id).maybeSingle(),
    svc
      .from('calendar_review_comments')
      .select('id, reviewer_name, body, decision, created_at')
      .eq('link_id', link.id)
      .order('created_at', { ascending: true })
      .limit(300),
  ]);
  if (!node || node.is_archived) return <Unavailable reason="missing" />;

  const status = STATUS_CONFIG[entry.status as string];
  const initialComments: ReviewClientComment[] = (comments ?? []).map((c) => ({
    id: c.id as string,
    reviewerName: c.reviewer_name as string,
    body: c.body as string,
    decision: (c.decision as ReviewClientComment['decision']) ?? null,
    createdAt: c.created_at as string,
  }));

  return (
    <Shell>
      <ReviewClient
        token={token}
        workspaceName={(biz?.name as string) || null}
        post={{
          title: (node.title as string) || 'Untitled',
          icon: (node.icon as string | null) ?? null,
          publishDate: formatDate(entry.publish_date as string | null),
          platform: (entry.platform as string | null) ?? null,
          statusLabel: status?.label ?? String(entry.status),
          statusClass: status ? `${status.bg} ${status.text}` : 'bg-foreground/[0.08] text-foreground/60',
          snapshot: (node.yjs_snapshot as string | null) ?? null,
        }}
        initialComments={initialComments}
      />
    </Shell>
  );
}
