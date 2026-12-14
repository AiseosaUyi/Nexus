import { describe, it, expect } from 'vitest';
import { buildAgenda, agendaDayLabel } from './agenda';

const e = (id: string, publish_date: string | null) => ({ id, publish_date });
const range = { rangeStart: '2026-12-01', rangeEnd: '2026-12-31', todayStr: '2026-12-14' };

describe('buildAgenda', () => {
  it('groups by day ascending, keeps input order within a day, and adds an empty today', () => {
    const a = buildAgenda([e('b', '2026-12-20'), e('a', '2026-12-03'), e('c', '2026-12-20')], range);
    expect(a.days.map((d) => [d.date, d.isToday, d.entries.map((x) => x.id)])).toEqual([
      ['2026-12-03', false, ['a']],
      ['2026-12-14', true, []],
      ['2026-12-20', false, ['b', 'c']],
    ]);
    expect(a.ideas).toEqual([]);
  });

  it('does not duplicate today when it has posts', () => {
    const a = buildAgenda([e('t', '2026-12-14')], range);
    expect(a.days).toEqual([{ date: '2026-12-14', isToday: true, entries: [e('t', '2026-12-14')] }]);
  });

  it('drops dated posts outside the range and collects ideas', () => {
    const a = buildAgenda([e('x', '2026-11-30'), e('y', '2027-01-01'), e('i', null), e('j', null)], range);
    expect(a.days.map((d) => d.date)).toEqual(['2026-12-14']);
    expect(a.ideas.map((x) => x.id)).toEqual(['i', 'j']);
  });

  it('leaves today out when it is outside the range', () => {
    const a = buildAgenda([], { ...range, todayStr: '2027-02-01' });
    expect(a.days).toEqual([]);
  });
});

describe('agendaDayLabel', () => {
  it('uses relative names near today, then a short date', () => {
    expect(agendaDayLabel('2026-12-14', '2026-12-14')).toBe('Today');
    expect(agendaDayLabel('2026-12-15', '2026-12-14')).toBe('Tomorrow');
    expect(agendaDayLabel('2026-12-13', '2026-12-14')).toBe('Yesterday');
    expect(agendaDayLabel('2026-12-18', '2026-12-14')).toBe('Fri, Dec 18');
    expect(agendaDayLabel('2027-01-01', '2026-12-31')).toBe('Tomorrow');
  });
});
