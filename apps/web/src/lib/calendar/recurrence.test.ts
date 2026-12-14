import { describe, expect, it } from 'vitest';
import {
  addDaysUtc, describeRule, isDateStr, MAX_OCCURRENCES, normalizeRule, occurrences, weekdayOf,
} from './recurrence';

// 2026-12-13 is a Sunday, 2026-12-14 a Monday.

describe('weekly', () => {
  it('produces several days a week', () => {
    expect(occurrences({ freq: 'weekly', interval: 1, weekdays: [1, 4] }, '2026-12-14', '2026-12-14', '2026-12-31')).toEqual([
      '2026-12-14', '2026-12-17', '2026-12-21', '2026-12-24', '2026-12-28', '2026-12-31',
    ]);
  });

  it('every 2 weeks keeps the same weeks however the range is sliced', () => {
    const rule = { freq: 'weekly' as const, interval: 2, weekdays: [1, 4] };
    expect(occurrences(rule, '2026-12-14', '2026-12-01', '2027-01-16')).toEqual([
      '2026-12-14', '2026-12-17', '2026-12-28', '2026-12-31', '2027-01-11', '2027-01-14',
    ]);
    expect(occurrences(rule, '2026-12-14', '2026-12-29', '2027-01-16')).toEqual([
      '2026-12-31', '2027-01-11', '2027-01-14',
    ]);
  });

  it('never goes before the start date, even in the start week', () => {
    expect(occurrences({ freq: 'weekly', interval: 1, weekdays: [1, 4] }, '2026-12-16', '2026-12-13', '2026-12-22')).toEqual([
      '2026-12-17', '2026-12-21',
    ]);
  });

  it("defaults to the start date's weekday", () => {
    expect(occurrences({ freq: 'weekly', interval: 1 }, '2026-12-16', '2026-12-16', '2027-01-01')).toEqual([
      '2026-12-16', '2026-12-23', '2026-12-30',
    ]);
  });

  it('stops at the end date', () => {
    expect(occurrences({ freq: 'weekly', interval: 1, weekdays: [1, 4] }, '2026-12-14', '2026-12-14', '2027-03-01', '2026-12-24')).toEqual([
      '2026-12-14', '2026-12-17', '2026-12-21', '2026-12-24',
    ]);
  });

  it('crosses a year and a DST change without shifting a day', () => {
    // Sundays through late March (DST starts 2027-03-14 in the US, 03-28 in Europe).
    const out = occurrences({ freq: 'weekly', interval: 1, weekdays: [0] }, '2027-03-07', '2027-03-07', '2027-04-04');
    expect(out).toEqual(['2027-03-07', '2027-03-14', '2027-03-21', '2027-03-28', '2027-04-04']);
  });
});

describe('monthly', () => {
  it('day 31 falls on the last day of short months', () => {
    expect(occurrences({ freq: 'monthly', interval: 1, monthDay: 31 }, '2026-01-31', '2026-01-01', '2026-06-30')).toEqual([
      '2026-01-31', '2026-02-28', '2026-03-31', '2026-04-30', '2026-05-31', '2026-06-30',
    ]);
  });

  it('leap February gets the 29th', () => {
    expect(occurrences({ freq: 'monthly', interval: 1, monthDay: 30 }, '2028-01-30', '2028-02-01', '2028-03-31')).toEqual([
      '2028-02-29', '2028-03-30',
    ]);
  });

  it('every 3 months counts from the start month', () => {
    expect(occurrences({ freq: 'monthly', interval: 3, monthDay: 15 }, '2026-01-15', '2026-03-01', '2026-12-31')).toEqual([
      '2026-04-15', '2026-07-15', '2026-10-15',
    ]);
  });

  it('skips this month when the day already passed the start', () => {
    expect(occurrences({ freq: 'monthly', interval: 1, monthDay: 5 }, '2026-12-14', '2026-12-14', '2027-02-28')).toEqual([
      '2027-01-05', '2027-02-05',
    ]);
  });

  it('stops at the end date', () => {
    expect(occurrences({ freq: 'monthly', interval: 1, monthDay: 1 }, '2026-01-01', '2026-01-01', '2026-12-31', '2026-03-15')).toEqual([
      '2026-01-01', '2026-02-01', '2026-03-01',
    ]);
  });
});

describe('edges', () => {
  it('returns nothing for bad dates or an empty range', () => {
    expect(occurrences({ freq: 'weekly', interval: 1 }, '2026-13-01', '2026-01-01', '2026-02-01')).toEqual([]);
    expect(occurrences({ freq: 'weekly', interval: 1 }, '2026-01-01', '2026-02-01', '2026-01-01')).toEqual([]);
    expect(occurrences({ freq: 'weekly', interval: 1 }, '2026-01-01', '2026-01-01', '2026-02-01', '2025-12-01')).toEqual([]);
  });

  it('caps a runaway range', () => {
    const out = occurrences({ freq: 'weekly', interval: 1, weekdays: [0, 1, 2, 3, 4, 5, 6] }, '2020-01-01', '2020-01-01', '2030-01-01');
    expect(out).toHaveLength(MAX_OCCURRENCES);
  });

  it('date helpers', () => {
    expect(isDateStr('2026-02-29')).toBe(false);
    expect(isDateStr('2028-02-29')).toBe(true);
    expect(addDaysUtc('2026-12-31', 1)).toBe('2027-01-01');
    expect(weekdayOf('2026-12-14')).toBe(1);
  });
});

describe('normalizeRule', () => {
  it('fills defaults from the start date', () => {
    expect(normalizeRule({ freq: 'weekly' }, '2026-12-16')).toEqual({ rule: { freq: 'weekly', interval: 1, weekdays: [3] } });
    expect(normalizeRule({ freq: 'monthly', interval: 2 }, '2026-12-16')).toEqual({ rule: { freq: 'monthly', interval: 2, monthDay: 16 } });
  });
  it('dedupes and sorts weekdays', () => {
    expect(normalizeRule({ freq: 'weekly', interval: 1, weekdays: [4, 1, 4] }, '2026-12-14')).toEqual({
      rule: { freq: 'weekly', interval: 1, weekdays: [1, 4] },
    });
  });
  it('rejects bad input', () => {
    expect(normalizeRule(null, '2026-12-14')).toHaveProperty('error');
    expect(normalizeRule({ freq: 'daily' }, '2026-12-14')).toHaveProperty('error');
    expect(normalizeRule({ freq: 'weekly', interval: 0 }, '2026-12-14')).toHaveProperty('error');
    expect(normalizeRule({ freq: 'weekly', weekdays: [7] }, '2026-12-14')).toHaveProperty('error');
    expect(normalizeRule({ freq: 'monthly', monthDay: 32 }, '2026-12-14')).toHaveProperty('error');
  });
});

describe('describeRule', () => {
  it('reads plainly', () => {
    expect(describeRule({ freq: 'weekly', interval: 1, weekdays: [1, 4] })).toBe('Weekly on Mon, Thu');
    expect(describeRule({ freq: 'weekly', interval: 2, weekdays: [1] })).toBe('Every 2 weeks on Mon');
    expect(describeRule({ freq: 'monthly', interval: 1, monthDay: 31 }, '2027-06-30')).toBe('Monthly on the 31st, until 2027-06-30');
    expect(describeRule({ freq: 'monthly', interval: 1, monthDay: 12 })).toBe('Monthly on the 12th');
  });
});
