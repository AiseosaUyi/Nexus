import { describe, expect, it } from 'vitest';
import {
  formatDuration, median, medianApprovalHours, monthBounds, planCounts, previousMonth, resolveReportMonth, shiftMonth,
} from './report';

describe('months', () => {
  it('shifts across years', () => {
    expect(shiftMonth('2026-01', -1)).toBe('2025-12');
    expect(shiftMonth('2026-12', 1)).toBe('2027-01');
    expect(previousMonth('2026-12-14')).toBe('2026-11');
  });
  it('resolves ?month, defaulting to last month', () => {
    expect(resolveReportMonth('2026-07', '2026-12-14')).toBe('2026-07');
    expect(resolveReportMonth('2026-13', '2026-12-14')).toBe('2026-11');
    expect(resolveReportMonth(undefined, '2026-01-03')).toBe('2025-12');
    expect(resolveReportMonth(['2026-02', 'x'], '2026-12-14')).toBe('2026-02');
  });
  it('bounds', () => {
    expect(monthBounds('2028-02')).toEqual({ month: '2028-02', start: '2028-02-01', end: '2028-02-29', label: 'February 2028' });
  });
});

describe('approval turnaround', () => {
  it('median', () => {
    expect(median([])).toBeNull();
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 2, 3])).toBe(2.5);
  });
  it('uses entries with both dates only', () => {
    expect(medianApprovalHours([
      { created_at: '2026-11-01T00:00:00Z', approved_at: '2026-11-01T02:00:00Z' },
      { created_at: '2026-11-01T00:00:00Z', approved_at: '2026-11-01T06:00:00Z' },
      { created_at: '2026-11-01T00:00:00Z', approved_at: null },
    ])).toBe(4);
  });
  it('formats', () => {
    expect(formatDuration(null)).toBe('—');
    expect(formatDuration(0.25)).toBe('15 min');
    expect(formatDuration(5)).toBe('5 hours');
    expect(formatDuration(60)).toBe('2.5 days');
  });
});

it('plan counts', () => {
  expect(planCounts([{ status: 'published' }, { status: 'cancelled' }, { status: 'draft' }, { status: 'published' }]))
    .toEqual({ planned: 4, published: 2, cancelled: 1, open: 1 });
});
