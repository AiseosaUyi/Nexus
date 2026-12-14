// Calendar feeds (iCal subscription + public share link): token parsing,
// filter parsing and the "which posts does this feed show" rule. Pure, no
// node:crypto, so the settings panel can import it too (feeds.test.ts).
// Token generation and hashing live in feed-token.ts (server-only).
//
// Tokens use exactly the review-link scheme: 32 random bytes, base64url, only
// the SHA-256 hex digest is stored (migration 43).

import { isCalendarStatus, type CalendarStatus } from './approval';
import { entryTags } from './view';

export type FeedKind = 'ical' | 'share';

export interface FeedFilters {
  /** Empty = every status (cancelled is always left out, drafts unless include_drafts). */
  statuses: CalendarStatus[];
  /** Empty = every tag. A post matches when it has any of these tags. */
  tags: string[];
}

export const EMPTY_FEED_FILTERS: FeedFilters = { statuses: [], tags: [] };

export const MAX_FEED_TAGS = 10;
const MAX_TAG_LENGTH = 40;
const MAX_LABEL_LENGTH = 80;

/** base64url of 32 bytes, no padding (same as review links). */
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export function isFeedKind(v: unknown): v is FeedKind {
  return v === 'ical' || v === 'share';
}

/** The iCal URL ends in ".ics" so calendar apps recognise it; the stored
 * token never does. Returns null when what's left can't be a feed token. */
export function parseFeedToken(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  let token = raw;
  try {
    token = decodeURIComponent(raw);
  } catch {
    return null;
  }
  if (token.toLowerCase().endsWith('.ics')) token = token.slice(0, -4);
  return TOKEN_PATTERN.test(token) ? token : null;
}

/** Strips control characters and trims; caps length. */
function cleanText(value: string, max: number): string {
  return value.replace(/[\u0000-\u001F\u007F]/g, '').trim().slice(0, max);
}

export function cleanFeedLabel(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const v = cleanText(value, MAX_LABEL_LENGTH);
  return v.length > 0 ? v : null;
}

/** Normalises untrusted filters (from the client, or a jsonb column) into a
 * known shape: valid statuses only, de-duplicated tags, capped. Never throws. */
export function parseFeedFilters(input: unknown): FeedFilters {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { statuses: [], tags: [] };
  const raw = input as { statuses?: unknown; tags?: unknown };

  const statuses: CalendarStatus[] = [];
  if (Array.isArray(raw.statuses)) {
    for (const s of raw.statuses) {
      if (isCalendarStatus(s) && s !== 'cancelled' && !statuses.includes(s)) statuses.push(s);
    }
  }

  const tags: string[] = [];
  const seen = new Set<string>();
  const rawTags = Array.isArray(raw.tags)
    ? raw.tags
    : typeof raw.tags === 'string'
      ? raw.tags.split(',')
      : [];
  for (const t of rawTags) {
    if (typeof t !== 'string') continue;
    const tag = cleanText(t, MAX_TAG_LENGTH);
    if (!tag || seen.has(tag.toLowerCase())) continue;
    seen.add(tag.toLowerCase());
    tags.push(tag);
    if (tags.length >= MAX_FEED_TAGS) break;
  }

  return { statuses, tags };
}

export interface FeedRule {
  filters: FeedFilters;
  includeDrafts: boolean;
}

/** Statuses a feed may ever show, before its own filter: never cancelled,
 * drafts only when the feed opts in. */
export function visibleStatus(status: CalendarStatus, includeDrafts: boolean): boolean {
  if (status === 'cancelled') return false;
  if (status === 'draft' && !includeDrafts) return false;
  return true;
}

/** The whole rule for one entry. `platform` is the comma-separated Tags field. */
export function entryMatchesFeed(
  entry: { status: string; platform: string | null; publish_date: string | null },
  rule: FeedRule
): boolean {
  if (!entry.publish_date) return false;
  if (!isCalendarStatus(entry.status)) return false;
  if (!visibleStatus(entry.status, rule.includeDrafts)) return false;
  if (rule.filters.statuses.length && !rule.filters.statuses.includes(entry.status)) return false;
  if (rule.filters.tags.length) {
    const wanted = new Set(rule.filters.tags.map((t) => t.toLowerCase()));
    if (!entryTags(entry.platform).some((t) => wanted.has(t.toLowerCase()))) return false;
  }
  return true;
}

/** Short human summary of a feed's filters, for the settings list. */
export function describeFeedFilters(filters: FeedFilters, includeDrafts: boolean): string {
  const parts: string[] = [];
  parts.push(filters.statuses.length ? filters.statuses.map((s) => s.replace('_', ' ')).join(', ') : 'All statuses');
  if (filters.tags.length) parts.push(`tags: ${filters.tags.join(', ')}`);
  if (includeDrafts && (filters.statuses.length === 0 || filters.statuses.includes('draft'))) parts.push('with drafts');
  return parts.join(' · ');
}

/** 'YYYY-MM' from ?month=, or null if it isn't a sane month. */
export function parseMonthParam(value: unknown): string | null {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}$/.test(value)) return null;
  const [y, m] = value.split('-').map(Number);
  if (y < 2000 || y > 2100 || m < 1 || m > 12) return null;
  return value;
}

/** 'YYYY-MM' one month before/after. */
export function shiftMonth(month: string, dir: -1 | 1): string {
  const [y, m] = month.split('-').map(Number);
  const idx = y * 12 + (m - 1) + dir;
  return `${Math.floor(idx / 12)}-${String((idx % 12) + 1).padStart(2, '0')}`;
}
