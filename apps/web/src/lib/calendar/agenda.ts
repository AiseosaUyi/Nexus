// Pure grouping for the phone agenda view of the content calendar
// (CalendarAgenda.tsx). No React, no I/O, so it's unit-tested (agenda.test.ts).

import { addDays, parseDateStr } from './view';

export interface AgendaEntryLike {
  id: string;
  publish_date: string | null;
}

export interface AgendaDay<T> {
  date: string; // YYYY-MM-DD
  isToday: boolean;
  entries: T[];
}

export interface Agenda<T> {
  days: AgendaDay<T>[];
  /** Unscheduled posts (no publish date), in input order. */
  ideas: T[];
}

/**
 * Groups entries into days for the visible range. Only days that have posts
 * are listed, plus today (even when empty) if today falls inside the range.
 * Days are ascending; entries keep their input order within a day. Dated
 * entries outside the range are dropped; undated ones become ideas.
 */
export function buildAgenda<T extends AgendaEntryLike>(
  entries: T[],
  opts: { rangeStart: string; rangeEnd: string; todayStr: string },
): Agenda<T> {
  const { rangeStart, rangeEnd, todayStr } = opts;
  const byDate = new Map<string, T[]>();
  const ideas: T[] = [];
  for (const e of entries) {
    if (!e.publish_date) {
      ideas.push(e);
      continue;
    }
    if (e.publish_date < rangeStart || e.publish_date > rangeEnd) continue;
    const list = byDate.get(e.publish_date) ?? [];
    list.push(e);
    byDate.set(e.publish_date, list);
  }
  if (todayStr >= rangeStart && todayStr <= rangeEnd && !byDate.has(todayStr)) byDate.set(todayStr, []);
  const days = [...byDate.keys()]
    .sort()
    .map((date) => ({ date, isToday: date === todayStr, entries: byDate.get(date) ?? [] }));
  return { days, ideas };
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "Today", "Tomorrow", "Yesterday", else "Mon, Dec 15". */
export function agendaDayLabel(date: string, todayStr: string): string {
  if (date === todayStr) return 'Today';
  if (date === addDays(todayStr, 1)) return 'Tomorrow';
  if (date === addDays(todayStr, -1)) return 'Yesterday';
  const d = parseDateStr(date);
  return `${WEEKDAYS[d.getDay()]}, ${MONTHS[d.getMonth()]} ${d.getDate()}`;
}
