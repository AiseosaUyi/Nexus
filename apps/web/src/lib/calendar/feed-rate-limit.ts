// Rate limits for the public calendar feeds (iCal + share page). Same naive
// in-memory fixed window as lib/mcp/rate-limit.ts, with the same caveat: per
// serverless instance, reset on cold start, so a soft floor, not a wall.
// Kept separate so the feed routes don't need edits to the MCP limiter.

const buckets = new Map<string, { count: number; resetAt: number }>();

export interface FeedRateLimitResult {
  ok: boolean;
  retryAfterSeconds?: number;
}

function check(key: string, windowMs: number, max: number, now = Date.now()): FeedRateLimitResult {
  const bucket = buckets.get(key);
  if (!bucket || bucket.resetAt <= now) {
    buckets.set(key, { count: 1, resetAt: now + windowMs });
    // Opportunistic sweep so the Map can't grow without bound.
    if (buckets.size > 5000) for (const [k, b] of buckets) if (b.resetAt <= now) buckets.delete(k);
    return { ok: true };
  }
  if (bucket.count >= max) return { ok: false, retryAfterSeconds: Math.ceil((bucket.resetAt - now) / 1000) };
  bucket.count += 1;
  return { ok: true };
}

/** Per IP, before the token lookup: 120 / minute. */
export function checkFeedIpRateLimit(ip: string): FeedRateLimitResult {
  return check(`feed-ip:${ip}`, 60_000, 120);
}

/** Per feed (keyed by token hash): 60 / minute. Calendar apps poll every
 * few minutes at most; a share page is one request per view. */
export function checkFeedTokenRateLimit(tokenHash: string): FeedRateLimitResult {
  return check(`feed-token:${tokenHash}`, 60_000, 60);
}

/** Best-effort client IP from proxy headers (rate limiting only). */
export function feedClientIp(h: { get(name: string): string | null }): string {
  const xff = h.get('x-forwarded-for');
  if (xff) return xff.split(',')[0]!.trim();
  return h.get('x-real-ip') ?? 'unknown';
}
