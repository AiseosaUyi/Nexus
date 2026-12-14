import { describe, expect, it } from 'vitest';
import {
  addDays, allTags, entryTags, matchesFilters, monthCells, monthRange, shiftAnchor,
  tagColor, viewStateFromParams, viewStateToParams, weekCells, weekRange, EMPTY_FILTERS,
} from './view';
import { isCalendarStatus } from './approval';

describe('date ranges', () => {
  it('month range covers the whole month', () => {
    expect(monthRange('2026-02-14')).toEqual({ start: '2026-02-01', end: '2026-02-28' });
    expect(monthRange('2028-02-03')).toEqual({ start: '2028-02-01', end: '2028-02-29' });
  });
  it('week runs Sunday to Saturday, across a month boundary', () => {
    expect(weekRange('2026-12-31')).toEqual({ start: '2026-12-27', end: '2027-01-02' });
    expect(weekCells('2026-12-14')).toEqual([
      '2026-12-13', '2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18', '2026-12-19',
    ]);
  });
  it('addDays crosses years', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
  });
  it('month cells pad to whole weeks', () => {
    const cells = monthCells('2026-12-05'); // Dec 2026 starts on a Tuesday
    expect(cells.length % 7).toBe(0);
    expect(cells.slice(0, 3)).toEqual([null, null, '2026-12-01']);
    expect(cells.filter(Boolean)).toHaveLength(31);
  });
  it('shiftAnchor moves by a week or a month', () => {
    expect(shiftAnchor('week', '2026-12-14', 1)).toBe('2026-12-21');
    expect(shiftAnchor('month', '2026-12-14', 1)).toBe('2027-01-01');
    expect(shiftAnchor('board', '2026-01-31', -1)).toBe('2025-12-01');
  });
});

describe('filters', () => {
  const e = { status: 'draft' as const, assigned_to: 'u1', platform: 'Carousel, Brand Awareness' };
  it('splits tags on commas', () => {
    expect(entryTags(' Carousel ,, Blog ')).toEqual(['Carousel', 'Blog']);
    expect(entryTags(null)).toEqual([]);
  });
  it('matches by status, assignee and tag', () => {
    expect(matchesFilters(e, EMPTY_FILTERS, 'u1')).toBe(true);
    expect(matchesFilters(e, { ...EMPTY_FILTERS, statuses: ['in_review'] }, 'u1')).toBe(false);
    expect(matchesFilters(e, { ...EMPTY_FILTERS, assignee: 'me' }, 'u1')).toBe(true);
    expect(matchesFilters(e, { ...EMPTY_FILTERS, assignee: 'me' }, 'u2')).toBe(false);
    expect(matchesFilters(e, { ...EMPTY_FILTERS, assignee: 'none' }, 'u1')).toBe(false);
    expect(matchesFilters(e, { ...EMPTY_FILTERS, assignee: 'u1' }, null)).toBe(true);
    expect(matchesFilters(e, { ...EMPTY_FILTERS, tag: 'brand awareness' }, null)).toBe(true);
    expect(matchesFilters(e, { ...EMPTY_FILTERS, tag: 'Blog' }, null)).toBe(false);
  });
  it('collects distinct tags case-insensitively', () => {
    expect(allTags([{ platform: 'Blog, carousel' }, { platform: 'Carousel' }, { platform: null }])).toEqual(['Blog', 'carousel']);
  });
  it('gives a tag the same colour every time', () => {
    expect(tagColor('Carousel')).toBe(tagColor('carousel'));
  });
});

describe('URL state', () => {
  it('round-trips view, date and filters', () => {
    const p = viewStateToParams('week', '2026-12-14', { statuses: ['draft', 'in_review'], assignee: 'me', tag: 'Blog' });
    expect(viewStateFromParams(p, '2026-01-01', isCalendarStatus)).toEqual({
      view: 'week', anchor: '2026-12-14', filters: { statuses: ['draft', 'in_review'], assignee: 'me', tag: 'Blog' },
    });
  });
  it('falls back to safe defaults on junk', () => {
    const p = new URLSearchParams('view=evil&date=yesterday&status=nope,draft');
    expect(viewStateFromParams(p, '2026-01-01', isCalendarStatus)).toEqual({
      view: 'month', anchor: '2026-01-01', filters: { statuses: ['draft'], assignee: 'all', tag: '' },
    });
  });
});
