// Results for published posts (migration 42): engagement maths and the
// summary used by the calendar panel, the MCP tool and the monthly report.
// Pure (no React, no I/O) so it is unit-tested on its own (results.test.ts).

import { entryTags } from './view';

export const METRIC_KEYS = [
  'impressions',
  'reach',
  'likes',
  'comments',
  'shares',
  'saves',
  'clicks',
  'video_views',
] as const;

export type MetricKey = (typeof METRIC_KEYS)[number];

export const METRIC_LABELS: Record<MetricKey, string> = {
  impressions: 'Impressions',
  reach: 'Reach',
  likes: 'Likes',
  comments: 'Comments',
  shares: 'Shares',
  saves: 'Saves',
  clicks: 'Clicks',
  video_views: 'Video views',
};

export type Metrics = Partial<Record<MetricKey, number | null>>;

/** A calendar_post_results row, or the parts of one this module needs. */
export interface PostResult extends Metrics {
  id?: string;
  entry_id: string;
  /** null = all channels (one combined row for the post). */
  channel: string | null;
  url?: string | null;
  notes?: string | null;
  recorded_at?: string | null;
  source?: 'manual' | 'mcp' | 'import' | string;
}

/** The parts of a calendar entry the summary needs. */
export interface ResultEntry {
  id: string;
  publish_date: string | null;
  /** Comma-separated tags. */
  platform: string | null;
  title?: string | null;
  node_id?: string | null;
}

const n = (v: number | null | undefined) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

/** likes + comments + shares + saves (missing numbers count as 0). */
export function engagement(r: Metrics): number {
  return n(r.likes) + n(r.comments) + n(r.shares) + n(r.saves);
}

/**
 * engagement / reach, falling back to impressions when reach is missing.
 * null when there is nothing to divide by (no reach and no impressions, or 0).
 */
export function engagementRate(r: Metrics): number | null {
  const base = typeof r.reach === 'number' && r.reach > 0 ? r.reach : r.impressions;
  if (typeof base !== 'number' || !Number.isFinite(base) || base <= 0) return null;
  return engagement(r) / base;
}

/** "4.2%" or "—" for a rate from engagementRate. */
export function formatRate(rate: number | null): string {
  if (rate === null || !Number.isFinite(rate)) return '—';
  const pct = rate * 100;
  return `${pct >= 10 ? pct.toFixed(0) : pct.toFixed(1)}%`;
}

/** "12,400" style, or "—" for a missing number. */
export function formatCount(v: number | null | undefined): string {
  return typeof v === 'number' && Number.isFinite(v) ? Math.round(v).toLocaleString('en-US') : '—';
}

/**
 * Parses what a person typed into a metric field. '' -> null (clears it);
 * "1,200" and " 1200 " -> 1200; "1.2k" -> 1200; "3m" -> 3000000.
 * Negative, fractional-after-scaling-free nonsense -> 'invalid'.
 */
export function parseMetricInput(raw: string): number | null | 'invalid' {
  const s = raw.trim().toLowerCase().replace(/[,\s_]/g, '');
  if (!s) return null;
  const m = /^(\d+(?:\.\d+)?)([km])?$/.exec(s);
  if (!m) return 'invalid';
  const scale = m[2] === 'k' ? 1_000 : m[2] === 'm' ? 1_000_000 : 1;
  const value = Math.round(parseFloat(m[1]) * scale);
  if (!Number.isSafeInteger(value) || value > 2_147_483_647) return 'invalid';
  return value;
}

/** Keeps only known metric keys with whole, non-negative numbers (or null). */
export function cleanMetrics(input: Record<string, unknown>): Metrics {
  const out: Metrics = {};
  for (const k of METRIC_KEYS) {
    if (!(k in input)) continue;
    const v = input[k];
    if (v === null) out[k] = null;
    else if (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 2_147_483_647) out[k] = v;
  }
  return out;
}

/**
 * One post's numbers from its result rows. An "all channels" row (channel
 * null) is the post's total when there is one; otherwise the per-channel rows
 * are added up. Never both, so nothing is counted twice.
 */
export function combineEntryResults(rows: PostResult[]): Required<Record<MetricKey, number | null>> {
  const all = rows.find((r) => r.channel === null);
  const source = all ? [all] : rows;
  const out = Object.fromEntries(METRIC_KEYS.map((k) => [k, null])) as Required<Record<MetricKey, number | null>>;
  for (const r of source) {
    for (const k of METRIC_KEYS) {
      const v = r[k];
      if (typeof v === 'number' && Number.isFinite(v)) out[k] = (out[k] ?? 0) + v;
    }
  }
  return out;
}

export interface PostSummary {
  entryId: string;
  nodeId: string | null;
  title: string;
  publishDate: string | null;
  tags: string[];
  url: string | null;
  metrics: Required<Record<MetricKey, number | null>>;
  engagement: number;
  rate: number | null;
}

export interface GroupSummary {
  key: string;
  posts: number;
  avgEngagement: number;
  /** Average of the posts' rates that have one; null if none do. */
  avgRate: number | null;
}

export interface WeekdaySummary extends GroupSummary {
  /** 0 = Sunday ... 6 = Saturday. */
  weekday: number;
}

export interface ResultsSummary {
  /** Posts that have at least one result row, best first. */
  posts: PostSummary[];
  totals: Required<Record<MetricKey, number>> & { posts: number; engagement: number; rate: number | null };
  byTag: GroupSummary[];
  byWeekday: WeekdaySummary[];
  best: PostSummary | null;
  worst: PostSummary | null;
}

export const WEEKDAY_LABELS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** 0-6 for a 'YYYY-MM-DD' day (UTC maths, so the server's zone can't shift it). */
export function weekdayOf(date: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(date);
  if (!m) return null;
  return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])).getUTCDay();
}

/** Best first: higher engagement, then higher rate, then earlier date. */
function compareBest(a: PostSummary, b: PostSummary): number {
  if (b.engagement !== a.engagement) return b.engagement - a.engagement;
  const ra = a.rate ?? -1;
  const rb = b.rate ?? -1;
  if (rb !== ra) return rb - ra;
  return (a.publishDate ?? '').localeCompare(b.publishDate ?? '');
}

function group(posts: PostSummary[], keysOf: (p: PostSummary) => string[]): Map<string, PostSummary[]> {
  const map = new Map<string, PostSummary[]>();
  for (const p of posts) {
    for (const k of keysOf(p)) {
      const list = map.get(k) ?? [];
      list.push(p);
      map.set(k, list);
    }
  }
  return map;
}

function averages(key: string, list: PostSummary[]): GroupSummary {
  const rates = list.map((p) => p.rate).filter((r): r is number => r !== null);
  return {
    key,
    posts: list.length,
    avgEngagement: list.reduce((s, p) => s + p.engagement, 0) / list.length,
    avgRate: rates.length ? rates.reduce((s, r) => s + r, 0) / rates.length : null,
  };
}

const byAverage = (a: GroupSummary, b: GroupSummary) =>
  b.avgEngagement - a.avgEngagement || (b.avgRate ?? -1) - (a.avgRate ?? -1) || a.key.localeCompare(b.key);

/**
 * Totals, per-tag and per-weekday averages, and best and worst posts. Only
 * entries with at least one result row count; results for entries not in
 * `entries` are ignored. Tags compare case-insensitively (first spelling wins).
 */
export function summarise(results: PostResult[], entries: ResultEntry[]): ResultsSummary {
  const rowsByEntry = new Map<string, PostResult[]>();
  for (const r of results) {
    const list = rowsByEntry.get(r.entry_id) ?? [];
    list.push(r);
    rowsByEntry.set(r.entry_id, list);
  }

  const posts: PostSummary[] = [];
  for (const e of entries) {
    const rows = rowsByEntry.get(e.id);
    if (!rows?.length) continue;
    const metrics = combineEntryResults(rows);
    const url = rows.find((r) => r.channel === null && r.url)?.url ?? rows.find((r) => r.url)?.url ?? null;
    posts.push({
      entryId: e.id,
      nodeId: e.node_id ?? null,
      title: e.title?.trim() || 'Untitled',
      publishDate: e.publish_date,
      tags: entryTags(e.platform),
      url,
      metrics,
      engagement: engagement(metrics),
      rate: engagementRate(metrics),
    });
  }
  posts.sort(compareBest);

  const totals = Object.fromEntries(METRIC_KEYS.map((k) => [k, 0])) as Required<Record<MetricKey, number>>;
  for (const p of posts) for (const k of METRIC_KEYS) totals[k] += p.metrics[k] ?? 0;
  const totalEngagement = engagement(totals);

  const spelling = new Map<string, string>();
  const byTagMap = group(posts, (p) =>
    [...new Set(p.tags.map((t) => {
      const lower = t.toLowerCase();
      if (!spelling.has(lower)) spelling.set(lower, t);
      return lower;
    }))],
  );
  const byTag = [...byTagMap].map(([k, list]) => averages(spelling.get(k) ?? k, list)).sort(byAverage);

  const byWeekdayMap = group(posts, (p) => {
    const d = p.publishDate ? weekdayOf(p.publishDate) : null;
    return d === null ? [] : [String(d)];
  });
  const byWeekday: WeekdaySummary[] = [...byWeekdayMap]
    .map(([k, list]) => ({ ...averages(WEEKDAY_LABELS[+k], list), weekday: +k }))
    .sort(byAverage);

  return {
    posts,
    totals: {
      ...totals,
      posts: posts.length,
      engagement: totalEngagement,
      rate: engagementRate(totals),
    },
    byTag,
    byWeekday,
    best: posts[0] ?? null,
    worst: posts.length > 1 ? posts[posts.length - 1] : null,
  };
}
