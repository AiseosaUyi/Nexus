import { describe, expect, it } from 'vitest';
import { describeEmbed, embedDateWindow, parseEmbedAttrs } from './embed';

describe('parseEmbedAttrs', () => {
  it('falls back to defaults for junk', () => {
    expect(parseEmbedAttrs(null)).toEqual({ tag: '', status: '', range: 'this-month' });
    expect(parseEmbedAttrs({ tag: 5, status: 'nope', range: 'forever' })).toEqual({ tag: '', status: '', range: 'this-month' });
  });
  it('keeps valid values and trims tags', () => {
    expect(parseEmbedAttrs({ tag: '  Blog\u0000 ', status: 'approved', range: 'all-upcoming' })).toEqual({
      tag: 'Blog',
      status: 'approved',
      range: 'all-upcoming',
    });
    expect(parseEmbedAttrs({ tag: 'x'.repeat(100) }).tag).toHaveLength(40);
  });
});

describe('embedDateWindow', () => {
  it('this month is the whole calendar month', () => {
    expect(embedDateWindow('this-month', '2026-02-14')).toEqual({ start: '2026-02-01', end: '2026-02-28' });
  });
  it('next 30 days includes today', () => {
    expect(embedDateWindow('next-30-days', '2026-12-14')).toEqual({ start: '2026-12-14', end: '2027-01-12' });
  });
  it('all upcoming is open-ended', () => {
    expect(embedDateWindow('all-upcoming', '2026-12-14')).toEqual({ start: '2026-12-14', end: null });
  });
});

describe('describeEmbed', () => {
  it('summarises the filter', () => {
    expect(describeEmbed({ tag: '', status: '', range: 'this-month' })).toBe('This month');
    expect(describeEmbed({ tag: 'Blog', status: 'scheduled', range: 'next-30-days' }, () => 'Scheduled')).toBe('Next 30 days · Scheduled · #Blog');
  });
});
