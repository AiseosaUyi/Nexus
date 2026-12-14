import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import {
  cleanFeedLabel,
  describeFeedFilters,
  entryMatchesFeed,
  parseFeedFilters,
  parseFeedToken,
  parseMonthParam,
  shiftMonth,
} from './feeds';
import { generateFeedToken, hashFeedToken } from './feed-token';

describe('feed tokens', () => {
  it('generates 32-byte base64url tokens and stores only a SHA-256 hex', () => {
    const t = generateFeedToken();
    expect(t).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(hashFeedToken(t)).toBe(createHash('sha256').update(t).digest('hex'));
  });
  it('accepts a token with or without .ics, rejects junk', () => {
    const t = generateFeedToken();
    expect(parseFeedToken(t)).toBe(t);
    expect(parseFeedToken(`${t}.ics`)).toBe(t);
    expect(parseFeedToken(`${t}.ICS`)).toBe(t);
    expect(parseFeedToken('short')).toBeNull();
    expect(parseFeedToken(`${t}x`)).toBeNull();
    expect(parseFeedToken('%E0%A4%A')).toBeNull();
    expect(parseFeedToken(undefined)).toBeNull();
  });
});

describe('parseFeedFilters', () => {
  it('keeps valid statuses (never cancelled) and de-duplicated tags', () => {
    expect(
      parseFeedFilters({ statuses: ['scheduled', 'bogus', 'cancelled', 'scheduled', 'draft'], tags: [' LinkedIn ', 'linkedin', '', 3, 'Blog'] })
    ).toEqual({ statuses: ['scheduled', 'draft'], tags: ['LinkedIn', 'Blog'] });
  });
  it('accepts comma-separated tags and survives garbage', () => {
    expect(parseFeedFilters({ tags: 'a, b,,c' }).tags).toEqual(['a', 'b', 'c']);
    expect(parseFeedFilters(null)).toEqual({ statuses: [], tags: [] });
    expect(parseFeedFilters([1, 2])).toEqual({ statuses: [], tags: [] });
  });
  it('caps tag count and length', () => {
    const f = parseFeedFilters({ tags: Array.from({ length: 30 }, (_, i) => `tag${i}${'x'.repeat(60)}`) });
    expect(f.tags).toHaveLength(10);
    expect(f.tags[0].length).toBe(40);
  });
});

describe('entryMatchesFeed', () => {
  const base = { status: 'scheduled', platform: 'LinkedIn, Blog', publish_date: '2026-12-20' };
  const all = { filters: { statuses: [], tags: [] }, includeDrafts: false };

  it('never shows cancelled or undated posts', () => {
    expect(entryMatchesFeed({ ...base, status: 'cancelled' }, { ...all, includeDrafts: true })).toBe(false);
    expect(entryMatchesFeed({ ...base, publish_date: null }, all)).toBe(false);
    expect(entryMatchesFeed({ ...base, status: 'weird' }, all)).toBe(false);
  });
  it('shows drafts only when the feed opts in', () => {
    expect(entryMatchesFeed({ ...base, status: 'draft' }, all)).toBe(false);
    expect(entryMatchesFeed({ ...base, status: 'draft' }, { ...all, includeDrafts: true })).toBe(true);
  });
  it('applies status and tag filters', () => {
    expect(entryMatchesFeed(base, { ...all, filters: { statuses: ['published'], tags: [] } })).toBe(false);
    expect(entryMatchesFeed(base, { ...all, filters: { statuses: ['scheduled'], tags: ['blog'] } })).toBe(true);
    expect(entryMatchesFeed(base, { ...all, filters: { statuses: [], tags: ['Twitter'] } })).toBe(false);
    expect(entryMatchesFeed({ ...base, platform: 'LinkedInAds' }, { ...all, filters: { statuses: [], tags: ['LinkedIn'] } })).toBe(false);
  });
});

describe('helpers', () => {
  it('cleans labels', () => {
    expect(cleanFeedLabel('  For the client\u0000 ')).toBe('For the client');
    expect(cleanFeedLabel('   ')).toBeNull();
    expect(cleanFeedLabel(5)).toBeNull();
  });
  it('parses and shifts months', () => {
    expect(parseMonthParam('2026-12')).toBe('2026-12');
    expect(parseMonthParam('2026-13')).toBeNull();
    expect(parseMonthParam('2026-1')).toBeNull();
    expect(parseMonthParam(['2026-12'])).toBeNull();
    expect(shiftMonth('2026-12', 1)).toBe('2027-01');
    expect(shiftMonth('2026-01', -1)).toBe('2025-12');
  });
  it('describes filters', () => {
    expect(describeFeedFilters({ statuses: [], tags: [] }, false)).toBe('All statuses');
    expect(describeFeedFilters({ statuses: ['in_review'], tags: ['Blog'] }, false)).toBe('in review · tags: Blog');
    expect(describeFeedFilters({ statuses: [], tags: [] }, true)).toBe('All statuses · with drafts');
  });
});
