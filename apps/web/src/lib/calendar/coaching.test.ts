import { describe, expect, it } from 'vitest';
import { emptyWeeks, eventKeywords, eventsWithoutPosts, weekStart } from './coaching';

const today = '2026-12-16'; // Wednesday; week is Sun 13 – Sat 19

describe('emptyWeeks', () => {
  it('finds weeks with nothing planned, counting only the rest of this week', () => {
    const gaps = emptyWeeks(
      [
        { publishDate: '2026-12-14', title: 'past', tags: null }, // before today: doesn't fill this week
        { publishDate: '2026-12-22', title: 'next week', tags: null },
        { publishDate: '2026-12-30', title: 'cancelled', tags: null, cancelled: true },
      ],
      today,
    );
    expect(gaps).toEqual([
      { kind: 'emptyWeek', start: '2026-12-16', end: '2026-12-19' },
      { kind: 'emptyWeek', start: '2026-12-27', end: '2027-01-02' },
    ]);
  });
  it('weekStart is the Sunday', () => {
    expect(weekStart('2026-12-16')).toBe('2026-12-13');
    expect(weekStart('2026-12-13')).toBe('2026-12-13');
  });
});

describe('eventsWithoutPosts', () => {
  const events = [
    { id: 'a', name: 'Lagos Jazz Night', date: '2026-12-28' },
    { id: 'b', name: 'Afrobeats Festival', date: '2026-12-20' },
    { id: 'c', name: 'Far Away Fest', date: '2027-03-01' },
    { id: 'd', name: 'Old Show', date: '2026-12-01' },
  ];
  it('flags events in the next 30 days with no post mentioning them in the 10 days before', () => {
    const gaps = eventsWithoutPosts(
      events,
      [
        { publishDate: '2026-12-18', title: 'Countdown to Afrobeats Fest', tags: null },
        { publishDate: '2026-12-10', title: 'Jazz teaser', tags: null }, // too early for the 28th
      ],
      today,
    );
    expect(gaps.map((g) => g.kind === 'eventNoPosts' && g.eventId)).toEqual(['a']);
  });
  it('matches on tags too', () => {
    const gaps = eventsWithoutPosts(events, [{ publishDate: '2026-12-25', title: 'Carousel', tags: 'Jazz, Events' }], today);
    expect(gaps.map((g) => g.kind === 'eventNoPosts' && g.eventId)).toEqual(['b']);
  });
  it('keywords skip filler words', () => {
    expect(eventKeywords('The Lagos Jazz Night')).toEqual(['lagos', 'jazz']);
  });
});
