// iCal subscription feed for a workspace's content calendar.
// GET /api/calendar/ical/<token>.ics  (the .ics suffix is optional)
//
// Anonymous: the token is the only credential. It is hashed and looked up
// with the service role (migration 43 gives anon no access), and only titles,
// dates, statuses and tags leave the server. Unknown, revoked and wrong-kind
// tokens all get the same 404 so a probe learns nothing.

import { createServiceClient } from '@/lib/supabase/service';
import { parseFeedToken } from '@/lib/calendar/feeds';
import { hashFeedToken } from '@/lib/calendar/feed-token';
import { resolveFeed, loadFeedPosts, touchFeed } from '@/lib/calendar/feed-data';
import { buildICalendar } from '@/lib/calendar/ical';
import { STATUS_CONFIG } from '@/lib/calendar/approval';
import { lagosDate } from '@/lib/calendar/dates';
import { checkFeedIpRateLimit, checkFeedTokenRateLimit, feedClientIp } from '@/lib/calendar/feed-rate-limit';

export const dynamic = 'force-dynamic';

/** How far back the feed reaches. Older posts drop out of subscribers' calendars. */
const LOOKBACK_DAYS = 180;

const BASE_HEADERS = {
  'X-Robots-Tag': 'noindex, nofollow',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
};

function notFound() {
  return new Response('Not found', { status: 404, headers: { ...BASE_HEADERS, 'Cache-Control': 'no-store' } });
}

function tooMany(retryAfter = 60) {
  return new Response('Too many requests', {
    status: 429,
    headers: { ...BASE_HEADERS, 'Retry-After': String(retryAfter), 'Cache-Control': 'no-store' },
  });
}

function appBaseUrl(req: Request): string {
  const fromEnv = process.env.NEXT_PUBLIC_APP_URL?.replace(/\/+$/, '');
  if (fromEnv) return fromEnv;
  return new URL(req.url).origin;
}

export async function GET(req: Request, { params }: { params: Promise<{ token: string }> }) {
  const ipLimit = checkFeedIpRateLimit(feedClientIp(req.headers));
  if (!ipLimit.ok) return tooMany(ipLimit.retryAfterSeconds);

  const { token: rawToken } = await params;
  const token = parseFeedToken(rawToken);
  if (!token) return notFound();

  const tokenLimit = checkFeedTokenRateLimit(hashFeedToken(token));
  if (!tokenLimit.ok) return tooMany(tokenLimit.retryAfterSeconds);

  const svc = createServiceClient();
  const feed = await resolveFeed(svc, token, 'ical');
  if (!feed) return notFound();

  const start = lagosDate(-LOOKBACK_DAYS);
  const [posts, { data: biz }] = await Promise.all([
    loadFeedPosts(svc, feed, { start, end: null }),
    svc.from('businesses').select('name, slug').eq('id', feed.businessId).maybeSingle(),
  ]);

  const base = appBaseUrl(req);
  const slug = (biz?.slug as string | undefined) ?? null;
  const workspaceName = (biz?.name as string | undefined) || 'Nexus';
  const body = buildICalendar({
    name: feed.label ? `${workspaceName}: ${feed.label}` : `${workspaceName} content calendar`,
    events: posts.map((p) => ({
      id: p.entryId,
      title: p.title,
      date: p.date,
      status: STATUS_CONFIG[p.status]?.label ?? p.status,
      tags: p.tags,
      url: slug ? `${base}/w/${encodeURIComponent(slug)}/n/${p.nodeId}` : null,
      confirmed: p.status === 'scheduled' || p.status === 'published',
    })),
  });

  await touchFeed(svc, feed);

  return new Response(body, {
    status: 200,
    headers: {
      ...BASE_HEADERS,
      'Content-Type': 'text/calendar; charset=utf-8',
      'Content-Disposition': 'inline; filename="nexus-calendar.ics"',
      // Short: a revoked feed should stop working within minutes.
      'Cache-Control': 'private, max-age=300',
    },
  });
}
