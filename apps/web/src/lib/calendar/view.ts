// Pure helpers for the content-calendar views (month, week, board), filters
// and tag colours. No React, no I/O, so they're unit-tested (view.test.ts).

import type { CalendarStatus } from './approval';

export type CalendarView = 'month' | 'week' | 'board';

/** 'YYYY-MM-DD' for a local date. */
export function toDateStr(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Parses 'YYYY-MM-DD' as a local date (never UTC, so it can't shift a day). */
export function parseDateStr(s: string): Date {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, m - 1, d);
}

export function addDays(s: string, n: number): string {
  const d = parseDateStr(s);
  d.setDate(d.getDate() + n);
  return toDateStr(d);
}

/** First and last day of the month containing the anchor date. */
export function monthRange(anchor: string): { start: string; end: string } {
  const d = parseDateStr(anchor);
  return {
    start: toDateStr(new Date(d.getFullYear(), d.getMonth(), 1)),
    end: toDateStr(new Date(d.getFullYear(), d.getMonth() + 1, 0)),
  };
}

/** Sunday to Saturday of the week containing the anchor date. */
export function weekRange(anchor: string): { start: string; end: string } {
  const d = parseDateStr(anchor);
  const start = addDays(anchor, -d.getDay());
  return { start, end: addDays(start, 6) };
}

export function rangeFor(view: CalendarView, anchor: string) {
  return view === 'week' ? weekRange(anchor) : monthRange(anchor);
}

/** Moves the anchor one period back or forward for the view. */
export function shiftAnchor(view: CalendarView, anchor: string, dir: -1 | 1): string {
  if (view === 'week') return addDays(anchor, 7 * dir);
  const d = parseDateStr(anchor);
  return toDateStr(new Date(d.getFullYear(), d.getMonth() + dir, 1));
}

/** Month grid cells: null padding before the 1st and after the last day. */
export function monthCells(anchor: string): (string | null)[] {
  const { start, end } = monthRange(anchor);
  const first = parseDateStr(start);
  const days = parseDateStr(end).getDate();
  const cells: (string | null)[] = Array(first.getDay()).fill(null);
  for (let i = 0; i < days; i++) cells.push(addDays(start, i));
  while (cells.length % 7 !== 0) cells.push(null);
  return cells;
}

export function weekCells(anchor: string): string[] {
  const { start } = weekRange(anchor);
  return Array.from({ length: 7 }, (_, i) => addDays(start, i));
}

export interface CalendarFilters {
  statuses: CalendarStatus[]; // empty = all
  assignee: 'all' | 'me' | 'none' | string; // a user id otherwise
  tag: string; // '' = all; matched against the Tags (platform) field
}

export const EMPTY_FILTERS: CalendarFilters = { statuses: [], assignee: 'all', tag: '' };

export function isFiltering(f: CalendarFilters): boolean {
  return f.statuses.length > 0 || f.assignee !== 'all' || f.tag !== '';
}

interface FilterableEntry {
  status: CalendarStatus;
  assigned_to?: string | null;
  platform: string | null;
}

/** The tags of an entry: its Tags field split on commas. */
export function entryTags(platform: string | null): string[] {
  return (platform ?? '')
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean);
}

export function matchesFilters(e: FilterableEntry, f: CalendarFilters, me: string | null): boolean {
  if (f.statuses.length && !f.statuses.includes(e.status)) return false;
  if (f.assignee === 'me' && (!me || e.assigned_to !== me)) return false;
  if (f.assignee === 'none' && e.assigned_to) return false;
  if (!['all', 'me', 'none'].includes(f.assignee) && e.assigned_to !== f.assignee) return false;
  if (f.tag && !entryTags(e.platform).some((t) => t.toLowerCase() === f.tag.toLowerCase())) return false;
  return true;
}

/** Every distinct tag across entries, sorted, case-insensitively unique. */
export function allTags(entries: { platform: string | null }[]): string[] {
  const seen = new Map<string, string>();
  for (const e of entries) for (const t of entryTags(e.platform)) if (!seen.has(t.toLowerCase())) seen.set(t.toLowerCase(), t);
  return [...seen.values()].sort((a, b) => a.localeCompare(b));
}

// Left-border colours for "colour by tag". Tailwind classes must appear whole
// in source so the compiler keeps them.
export const TAG_COLORS = [
  'border-l-sky-400',
  'border-l-violet-400',
  'border-l-emerald-400',
  'border-l-amber-400',
  'border-l-rose-400',
  'border-l-teal-400',
  'border-l-fuchsia-400',
  'border-l-lime-400',
] as const;

/** Stable colour for a tag: the same tag gets the same colour everywhere. */
export function tagColor(tag: string): string {
  let h = 0;
  for (const ch of tag.toLowerCase()) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return TAG_COLORS[h % TAG_COLORS.length];
}

/** Serialise filters + view to URL search params and back. */
export function viewStateToParams(view: CalendarView, anchor: string, f: CalendarFilters): URLSearchParams {
  const p = new URLSearchParams();
  if (view !== 'month') p.set('view', view);
  p.set('date', anchor);
  if (f.statuses.length) p.set('status', f.statuses.join(','));
  if (f.assignee !== 'all') p.set('assignee', f.assignee);
  if (f.tag) p.set('tag', f.tag);
  return p;
}

export function viewStateFromParams(
  p: { get(name: string): string | null },
  today: string,
  isStatus: (v: string) => v is CalendarStatus,
): { view: CalendarView; anchor: string; filters: CalendarFilters } {
  const v = p.get('view');
  const view: CalendarView = v === 'week' || v === 'board' ? v : 'month';
  const date = p.get('date');
  const anchor = date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : today;
  const statuses = (p.get('status') ?? '').split(',').filter(isStatus);
  const assignee = p.get('assignee') || 'all';
  const tag = (p.get('tag') ?? '').slice(0, 80);
  return { view, anchor, filters: { statuses, assignee, tag } };
}
