import { describe, expect, it } from 'vitest';
import {
  cleanMetrics, combineEntryResults, engagement, engagementRate, formatRate, parseMetricInput,
  summarise, weekdayOf, type PostResult, type ResultEntry,
} from './results';

describe('engagement', () => {
  it('adds likes, comments, shares and saves, treating missing as 0', () => {
    expect(engagement({ likes: 10, comments: 2, shares: null, saves: 3, clicks: 99 })).toBe(15);
    expect(engagement({})).toBe(0);
  });
  it('rate divides by reach, falling back to impressions', () => {
    expect(engagementRate({ likes: 10, reach: 200, impressions: 1000 })).toBeCloseTo(0.05);
    expect(engagementRate({ likes: 10, reach: null, impressions: 1000 })).toBeCloseTo(0.01);
    expect(engagementRate({ likes: 10, reach: 0, impressions: 500 })).toBeCloseTo(0.02);
  });
  it('rate is null with nothing to divide by', () => {
    expect(engagementRate({ likes: 10 })).toBeNull();
    expect(engagementRate({ likes: 10, reach: 0, impressions: 0 })).toBeNull();
  });
  it('formats rates', () => {
    expect(formatRate(0.0423)).toBe('4.2%');
    expect(formatRate(0.25)).toBe('25%');
    expect(formatRate(null)).toBe('—');
  });
});

describe('input parsing', () => {
  it('parses typed numbers', () => {
    expect(parseMetricInput('')).toBeNull();
    expect(parseMetricInput(' 1,200 ')).toBe(1200);
    expect(parseMetricInput('1.2k')).toBe(1200);
    expect(parseMetricInput('3M')).toBe(3_000_000);
    expect(parseMetricInput('-4')).toBe('invalid');
    expect(parseMetricInput('abc')).toBe('invalid');
    expect(parseMetricInput('99999999999')).toBe('invalid');
  });
  it('cleanMetrics keeps only known whole non-negative numbers', () => {
    expect(cleanMetrics({ likes: 4, reach: null, shares: -1, saves: 1.5, foo: 3 } as Record<string, unknown>))
      .toEqual({ likes: 4, reach: null });
  });
});

describe('combineEntryResults', () => {
  it('uses the all-channels row when present, never double counting', () => {
    const rows: PostResult[] = [
      { entry_id: 'a', channel: null, likes: 50, reach: 1000 },
      { entry_id: 'a', channel: 'Instagram', likes: 30, reach: 600 },
    ];
    expect(combineEntryResults(rows).likes).toBe(50);
  });
  it('adds per-channel rows otherwise, keeping missing metrics null', () => {
    const rows: PostResult[] = [
      { entry_id: 'a', channel: 'Instagram', likes: 30, reach: 600 },
      { entry_id: 'a', channel: 'LinkedIn', likes: 5 },
    ];
    const m = combineEntryResults(rows);
    expect(m.likes).toBe(35);
    expect(m.reach).toBe(600);
    expect(m.clicks).toBeNull();
  });
});

describe('summarise', () => {
  const entries: ResultEntry[] = [
    { id: 'a', publish_date: '2026-11-02', platform: 'Instagram, Reels', title: 'Launch' }, // Monday
    { id: 'b', publish_date: '2026-11-03', platform: 'instagram', title: 'Tips' },          // Tuesday
    { id: 'c', publish_date: '2026-11-09', platform: 'LinkedIn', title: 'Hiring' },         // Monday
    { id: 'd', publish_date: '2026-11-10', platform: 'LinkedIn', title: 'No results' },
  ];
  const results: PostResult[] = [
    { entry_id: 'a', channel: null, likes: 100, comments: 20, reach: 1000 },
    { entry_id: 'b', channel: 'Instagram', likes: 10, reach: 500 },
    { entry_id: 'c', channel: 'LinkedIn', likes: 40, shares: 10, impressions: 2000 },
    { entry_id: 'zzz', channel: null, likes: 999 }, // not in entries: ignored
  ];
  const s = summarise(results, entries);

  it('only counts entries with results, best first', () => {
    expect(s.posts.map((p) => p.entryId)).toEqual(['a', 'c', 'b']);
    expect(s.best?.title).toBe('Launch');
    expect(s.worst?.title).toBe('Tips');
  });
  it('totals', () => {
    expect(s.totals.posts).toBe(3);
    expect(s.totals.likes).toBe(150);
    expect(s.totals.engagement).toBe(180);
    expect(s.totals.reach).toBe(1500);
    expect(s.totals.rate).toBeCloseTo(180 / 1500);
  });
  it('per tag, case-insensitive, first spelling wins', () => {
    const ig = s.byTag.find((t) => t.key === 'Instagram');
    expect(ig?.posts).toBe(2);
    expect(ig?.avgEngagement).toBe(65);
    expect(s.byTag.map((t) => t.key)).toEqual(['Reels', 'Instagram', 'LinkedIn']);
  });
  it('per weekday', () => {
    expect(s.byWeekday[0]).toMatchObject({ key: 'Monday', weekday: 1, posts: 2, avgEngagement: 85 });
    expect(s.byWeekday[1]).toMatchObject({ key: 'Tuesday', posts: 1 });
  });
  it('empty input', () => {
    const e = summarise([], entries);
    expect(e.posts).toEqual([]);
    expect(e.best).toBeNull();
    expect(e.worst).toBeNull();
    expect(e.totals.rate).toBeNull();
  });
  it('weekdayOf', () => {
    expect(weekdayOf('2026-12-14')).toBe(1);
    expect(weekdayOf('nope')).toBeNull();
  });
});
