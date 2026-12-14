import React from 'react';
import type { Metadata } from 'next';
import { headers } from 'next/headers';
import { createServiceClient } from '@/lib/supabase/service';
import { parseFeedToken, parseMonthParam, shiftMonth } from '@/lib/calendar/feeds';
import { hashFeedToken } from '@/lib/calendar/feed-token';
import { resolveFeed, loadFeedPosts, touchFeed, type FeedPost } from '@/lib/calendar/feed-data';
import { STATUS_CONFIG } from '@/lib/calendar/approval';
import { lagosDate } from '@/lib/calendar/dates';
import { monthCells, monthRange } from '@/lib/calendar/view';
import { checkFeedIpRateLimit, checkFeedTokenRateLimit, feedClientIp } from '@/lib/calendar/feed-rate-limit';
import { cn } from '@/lib/utils';
import NexusMark from '@/components/NexusMark';

// Read-only share page for a workspace's content calendar. Anonymous: the
// token in the URL is the only credential, resolved with the service role.
// Shows titles, dates, statuses and tags only. No post bodies, assignees,
// comments, and no links into the app.

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Content calendar — Nexus',
  robots: { index: false, follow: false, nocache: true, googleBot: { index: false, follow: false } },
  // The token is in the path; never leak it via Referer.
  referrer: 'no-referrer',
};

interface SharePageProps {
  params: Promise<{ token: string }>;
  searchParams: Promise<{ month?: string | string[] }>;
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function monthLabel(month: string): string {
  const [y, m] = month.split('-').map(Number);
  return new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(Date.UTC(y, m - 1, 1)));
}

function dayLabel(date: string): string {
  const [y, m, d] = date.split('-').map(Number);
  return new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(Date.UTC(y, m - 1, d)));
}

function Shell({ children, workspaceName }: { children: React.ReactNode; workspaceName?: string | null }) {
  return (
    <div className="min-h-screen bg-background">
      <header className="border-b border-border/10 px-4 sm:px-6 py-3 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2 min-w-0">
          <NexusMark size={22} className="text-foreground shrink-0" />
          <span className="text-foreground/60 text-sm font-medium truncate">{workspaceName || 'Nexus'}</span>
        </div>
        <span className="text-xs text-muted bg-sidebar/50 border border-border/30 px-2 py-1 rounded-full shrink-0">
          Read only
        </span>
      </header>
      {children}
    </div>
  );
}

function Message({ title, body }: { title: string; body: string }) {
  return (
    <Shell>
      <main className="flex items-center justify-center min-h-[80vh] px-4">
        <div className="w-full max-w-md text-center">
          <h1 className="text-xl font-bold text-foreground mb-2">{title}</h1>
          <p className="text-[14px] text-muted leading-relaxed">{body}</p>
        </div>
      </main>
    </Shell>
  );
}

function StatusPill({ status }: { status: string }) {
  const cfg = STATUS_CONFIG[status];
  return (
    <span className={cn('inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-semibold whitespace-nowrap', cfg ? `${cfg.bg} ${cfg.text}` : 'bg-foreground/[0.08] text-foreground/60')}>
      {cfg?.label ?? status}
    </span>
  );
}

function Tags({ tags }: { tags: string[] }) {
  if (tags.length === 0) return null;
  return (
    <span className="flex flex-wrap gap-1">
      {tags.map((t) => (
        <span key={t} className="text-[10px] text-foreground/50 border border-border/40 rounded px-1">
          {t}
        </span>
      ))}
    </span>
  );
}

export default async function ShareCalendarPage({ params, searchParams }: SharePageProps) {
  const unavailable = <Message title="Calendar link not found" body="This link may have been turned off. Ask the person who shared it for a new one." />;

  const ipLimit = checkFeedIpRateLimit(feedClientIp(await headers()));
  if (!ipLimit.ok) return <Message title="Too many requests" body="Wait a minute, then reload the page." />;

  const { token: rawToken } = await params;
  const token = parseFeedToken(rawToken);
  if (!token) return unavailable;
  if (!checkFeedTokenRateLimit(hashFeedToken(token)).ok) {
    return <Message title="Too many requests" body="Wait a minute, then reload the page." />;
  }

  const svc = createServiceClient();
  const feed = await resolveFeed(svc, token, 'share');
  if (!feed) return unavailable;

  const sp = await searchParams;
  const today = lagosDate();
  const month = parseMonthParam(Array.isArray(sp.month) ? sp.month[0] : sp.month) ?? today.slice(0, 7);
  const anchor = `${month}-01`;
  const window = monthRange(anchor);

  const [posts, { data: biz }] = await Promise.all([
    loadFeedPosts(svc, feed, window),
    svc.from('businesses').select('name').eq('id', feed.businessId).maybeSingle(),
  ]);
  await touchFeed(svc, feed);

  const byDay = new Map<string, FeedPost[]>();
  for (const p of posts) {
    const list = byDay.get(p.date) ?? [];
    list.push(p);
    byDay.set(p.date, list);
  }
  const cells = monthCells(anchor);
  const workspaceName = (biz?.name as string | undefined) ?? null;
  const navClass =
    'px-3 py-1.5 text-[13px] font-medium border border-border rounded-lg hover:bg-hover text-foreground/70 hover:text-foreground transition-colors';

  return (
    <Shell workspaceName={workspaceName}>
      <main className="max-w-6xl mx-auto px-4 sm:px-6 py-6">
        <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
          <div className="min-w-0">
            <h1 className="text-xl font-bold text-foreground">{monthLabel(month)}</h1>
            {feed.label && <p className="text-[13px] text-muted truncate">{feed.label}</p>}
          </div>
          <nav className="flex items-center gap-2" aria-label="Month">
            <a href={`?month=${shiftMonth(month, -1)}`} rel="nofollow" className={navClass} aria-label="Previous month">
              Previous
            </a>
            {month !== today.slice(0, 7) && (
              <a href="?" rel="nofollow" className={navClass}>
                This month
              </a>
            )}
            <a href={`?month=${shiftMonth(month, 1)}`} rel="nofollow" className={navClass} aria-label="Next month">
              Next
            </a>
          </nav>
        </div>

        {/* Month grid (tablet and up) */}
        <div className="hidden md:block border border-border/30 rounded-xl overflow-hidden">
          <div className="grid grid-cols-7 bg-sidebar/40 border-b border-border/30">
            {WEEKDAYS.map((d) => (
              <div key={d} className="px-2 py-1.5 text-[11px] font-semibold text-foreground/50 uppercase tracking-wide">
                {d}
              </div>
            ))}
          </div>
          <div className="grid grid-cols-7">
            {cells.map((date, i) => (
              <div
                key={date ?? `pad-${i}`}
                className={cn('min-h-[112px] border-b border-r border-border/20 p-1.5', i % 7 === 6 && 'border-r-0', !date && 'bg-sidebar/20')}
              >
                {date && (
                  <>
                    <div
                      className={cn(
                        'text-[11px] font-semibold mb-1 w-5 h-5 flex items-center justify-center rounded-full',
                        date === today ? 'bg-cta text-cta-foreground' : 'text-foreground/50'
                      )}
                    >
                      {Number(date.slice(8))}
                    </div>
                    <ul className="space-y-1">
                      {(byDay.get(date) ?? []).map((p) => (
                        <li key={p.entryId} className="rounded-md border border-border/30 bg-background px-1.5 py-1 space-y-0.5">
                          <p className="text-[12px] font-medium text-foreground leading-snug line-clamp-2 break-words">{p.title}</p>
                          <div className="flex flex-wrap items-center gap-1">
                            <StatusPill status={p.status} />
                            <Tags tags={p.tags} />
                          </div>
                        </li>
                      ))}
                    </ul>
                  </>
                )}
              </div>
            ))}
          </div>
        </div>

        {/* List (mobile) */}
        <div className="md:hidden">
          {posts.length === 0 ? null : (
            <ul className="space-y-4">
              {[...byDay.entries()].map(([date, list]) => (
                <li key={date}>
                  <h2 className={cn('text-[12px] font-semibold mb-1.5', date === today ? 'text-foreground' : 'text-foreground/50')}>
                    {dayLabel(date)}
                    {date === today && ' · Today'}
                  </h2>
                  <ul className="space-y-1.5">
                    {list.map((p) => (
                      <li key={p.entryId} className="rounded-lg border border-border/30 px-3 py-2 space-y-1">
                        <p className="text-[14px] font-medium text-foreground break-words">{p.title}</p>
                        <div className="flex flex-wrap items-center gap-1">
                          <StatusPill status={p.status} />
                          <Tags tags={p.tags} />
                        </div>
                      </li>
                    ))}
                  </ul>
                </li>
              ))}
            </ul>
          )}
        </div>

        {posts.length === 0 && <p className="text-[13px] text-muted mt-4">No posts this month.</p>}
      </main>
    </Shell>
  );
}
