// Planning nudges for "Waiting on you": weeks ahead with nothing planned, and
// upcoming Gruve events with no posts leading up to them. Pure (no I/O) so the
// rules are unit-tested (coaching.test.ts). Days are YYYY-MM-DD (Lagos).

import { addDays } from './inbox';

/** How many weeks ahead to look for empty weeks (this week included). */
export const GAP_WEEKS = 3;
/** Events this many days ahead are checked for promotion. */
export const EVENT_HORIZON_DAYS = 30;
/** Posts dated this many days before an event (through the day itself) count as promoting it. */
export const EVENT_LEAD_DAYS = 10;

export type PlanningGap =
  | { kind: 'emptyWeek'; start: string; end: string }
  | { kind: 'eventNoPosts'; eventId: string; name: string; date: string; windowStart: string };

export interface PlannedPost {
  publishDate: string | null;
  title: string;
  tags: string | null;
  cancelled?: boolean;
}

export interface UpcomingEvent {
  id: string;
  name: string;
  date: string; // YYYY-MM-DD
}

/** Sunday of the week containing `day` (matches the calendar's Sun–Sat weeks). */
export function weekStart(day: string): string {
  const dow = new Date(`${day}T00:00:00Z`).getUTCDay();
  return addDays(day, -dow);
}

/**
 * Weeks (Sun–Sat) from this week through GAP_WEEKS that have no planned post
 * on or after today. This week only counts its remaining days.
 */
export function emptyWeeks(posts: PlannedPost[], today: string, weeks = GAP_WEEKS): PlanningGap[] {
  const dated = posts.filter((p) => p.publishDate && !p.cancelled && p.publishDate >= today).map((p) => p.publishDate as string);
  const out: PlanningGap[] = [];
  const first = weekStart(today);
  for (let w = 0; w < weeks; w++) {
    const start = addDays(first, w * 7);
    const end = addDays(start, 6);
    const from = start < today ? today : start;
    if (!dated.some((d) => d >= from && d <= end)) out.push({ kind: 'emptyWeek', start: from, end });
  }
  return out;
}

const STOP = new Set(['the', 'and', 'for', 'with', 'night', 'live', 'show', 'party', 'event', 'edition', 'presents']);

/** Distinctive words of an event name (4+ letters, not filler). */
export function eventKeywords(name: string): string[] {
  return [...new Set(
    name
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length >= 4 && !STOP.has(w)),
  )];
}

/** A post promotes an event when its title or tags mention a distinctive word of the event's name. */
export function mentionsEvent(post: PlannedPost, keywords: string[]): boolean {
  if (keywords.length === 0) return false;
  const hay = `${post.title} ${post.tags ?? ''}`.toLowerCase();
  return keywords.some((k) => hay.includes(k));
}

/**
 * Events within EVENT_HORIZON_DAYS that have no post mentioning them dated in
 * the EVENT_LEAD_DAYS before the event (through the event day).
 */
export function eventsWithoutPosts(events: UpcomingEvent[], posts: PlannedPost[], today: string): PlanningGap[] {
  const horizon = addDays(today, EVENT_HORIZON_DAYS);
  const live = posts.filter((p) => p.publishDate && !p.cancelled);
  return events
    .filter((e) => e.date >= today && e.date <= horizon)
    .sort((a, b) => a.date.localeCompare(b.date))
    .filter((e) => {
      const windowStart = addDays(e.date, -EVENT_LEAD_DAYS);
      const kw = eventKeywords(e.name);
      return !live.some((p) => (p.publishDate as string) >= windowStart && (p.publishDate as string) <= e.date && mentionsEvent(p, kw));
    })
    .map((e) => ({ kind: 'eventNoPosts' as const, eventId: e.id, name: e.name, date: e.date, windowStart: addDays(e.date, -EVENT_LEAD_DAYS) }));
}
