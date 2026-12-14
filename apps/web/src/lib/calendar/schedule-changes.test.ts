import { describe, expect, it } from 'vitest';
import { describeChanges, isWatchedMove, shortDay } from './schedule-changes';

describe('schedule changes', () => {
  it('watches moves of posts approvers have seen, not drafts', () => {
    expect(isWatchedMove('approved', '2026-12-15', '2026-12-18')).toBe(true);
    expect(isWatchedMove('scheduled', '2026-12-15', null)).toBe(true);
    expect(isWatchedMove('in_review', '2026-12-15', '2026-12-15')).toBe(false);
    expect(isWatchedMove('draft', '2026-12-15', '2026-12-18')).toBe(false);
    expect(isWatchedMove('published', '2026-12-15', '2026-12-18')).toBe(false);
  });
  it('formats days', () => {
    expect(shortDay('2026-12-05')).toBe('Dec 5');
    expect(shortDay(null)).toBe('no date');
  });
  it('lists one line per post, earliest new date first, unscheduled last', () => {
    expect(
      describeChanges([
        { title: 'B', from_date: '2026-12-10', to_date: null, status_at_move: 'approved' },
        { title: 'A', from_date: '2026-12-15', to_date: '2026-12-18', status_at_move: 'scheduled' },
      ]),
    ).toEqual(['A (scheduled): Dec 15 → Dec 18', 'B (approved): Dec 10 → no date']);
  });
});
