// The calendar embed block in documents: attribute parsing and date ranges.
// Pure, shared by the Tiptap node, its NodeView and the server action, and
// unit-tested (embed.test.ts).

import { isCalendarStatus, type CalendarStatus } from './approval';
import { addDays, monthRange } from './view';

export type EmbedRange = 'this-month' | 'next-30-days' | 'all-upcoming';

export const EMBED_RANGES: { value: EmbedRange; label: string }[] = [
  { value: 'this-month', label: 'This month' },
  { value: 'next-30-days', label: 'Next 30 days' },
  { value: 'all-upcoming', label: 'All upcoming' },
];

export interface CalendarEmbedAttrs {
  /** '' = any tag. */
  tag: string;
  /** '' = any status except cancelled. */
  status: CalendarStatus | '';
  range: EmbedRange;
}

export const DEFAULT_EMBED_ATTRS: CalendarEmbedAttrs = { tag: '', status: '', range: 'this-month' };

/** Most posts one embed lists. */
export const EMBED_LIMIT = 50;

export function isEmbedRange(v: unknown): v is EmbedRange {
  return v === 'this-month' || v === 'next-30-days' || v === 'all-upcoming';
}

/** Normalises attrs from a document (untrusted: anyone who can edit the doc
 * or the snapshot can put anything there). Never throws. */
export function parseEmbedAttrs(input: unknown): CalendarEmbedAttrs {
  const raw = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const tag = typeof raw.tag === 'string' ? raw.tag.replace(/[\u0000-\u001F\u007F]/g, '').trim().slice(0, 40) : '';
  const status = isCalendarStatus(raw.status) ? raw.status : '';
  const range = isEmbedRange(raw.range) ? raw.range : 'this-month';
  return { tag, status, range };
}

/** Inclusive date window for a range, given today's 'YYYY-MM-DD'. end = null
 * means open-ended. "This month" is the whole calendar month, past days too. */
export function embedDateWindow(range: EmbedRange, today: string): { start: string; end: string | null } {
  switch (range) {
    case 'this-month':
      return monthRange(today);
    case 'next-30-days':
      return { start: today, end: addDays(today, 29) };
    case 'all-upcoming':
      return { start: today, end: null };
  }
}

/** One-line summary shown in the block header. */
export function describeEmbed(attrs: CalendarEmbedAttrs, statusLabel?: (s: CalendarStatus) => string): string {
  const parts = [EMBED_RANGES.find((r) => r.value === attrs.range)?.label ?? 'This month'];
  if (attrs.status) parts.push(statusLabel ? statusLabel(attrs.status) : attrs.status);
  if (attrs.tag) parts.push(`#${attrs.tag}`);
  return parts.join(' · ');
}
