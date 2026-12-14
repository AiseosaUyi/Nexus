// RFC 5545 iCalendar builder for the content-calendar subscription feed.
// Pure (no I/O) and unit-tested (ical.test.ts).
//
// - Every post is an all-day VEVENT (DTSTART;VALUE=DATE, DTEND = next day).
// - UID is "<entry id>@nexus" so calendar apps update an event in place when
//   its date or title changes, instead of duplicating it.
// - TEXT values escape backslash, semicolon, comma and newlines (3.3.11).
// - Lines are folded at 75 octets (UTF-8 bytes, never mid-character) with
//   CRLF + one space (3.1), and every line ends in CRLF.

export interface ICalEvent {
  /** calendar_entries.id */
  id: string;
  title: string;
  /** 'YYYY-MM-DD' */
  date: string;
  /** Human status label, e.g. "Scheduled". */
  status: string;
  tags: string[];
  /** Link to the post in Nexus. */
  url: string | null;
  /** Confirmed for scheduled/published posts, tentative otherwise. */
  confirmed?: boolean;
}

export interface ICalCalendar {
  name: string;
  events: ICalEvent[];
  /** DTSTAMP for every event. Defaults to now. */
  now?: Date;
}

const CRLF = '\r\n';
const MAX_OCTETS = 75;

/** Escapes a TEXT value (RFC 5545 3.3.11). */
export function escapeText(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r\n|\r|\n/g, '\\n')
    // Other control characters are not allowed in TEXT.
    .replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, '');
}

const encoder = new TextEncoder();

/** Folds one content line to at most 75 octets per physical line. Splits only
 * between code points, so multi-byte UTF-8 characters stay whole. */
export function foldLine(line: string): string {
  if (encoder.encode(line).length <= MAX_OCTETS) return line;
  const out: string[] = [];
  let current = '';
  let currentBytes = 0;
  // Continuation lines begin with a space, which counts toward their 75.
  let limit = MAX_OCTETS;
  for (const ch of line) {
    const size = encoder.encode(ch).length;
    if (currentBytes + size > limit) {
      out.push(current);
      current = '';
      currentBytes = 0;
      limit = MAX_OCTETS - 1;
    }
    current += ch;
    currentBytes += size;
  }
  out.push(current);
  return out.join(`${CRLF} `);
}

/** 'YYYY-MM-DD' -> 'YYYYMMDD'. Throws on anything else. */
export function toICalDate(date: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error(`Bad date: ${date}`);
  return date.replace(/-/g, '');
}

/** The day after 'YYYY-MM-DD', as 'YYYYMMDD' (all-day DTEND is exclusive). */
export function nextICalDate(date: string): string {
  const [y, m, d] = date.split('-').map(Number);
  const next = new Date(Date.UTC(y, m - 1, d + 1));
  return `${next.getUTCFullYear()}${String(next.getUTCMonth() + 1).padStart(2, '0')}${String(next.getUTCDate()).padStart(2, '0')}`;
}

/** UTC date-time, e.g. 20261214T093000Z. */
export function toICalDateTime(d: Date): string {
  return d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
}

function eventLines(e: ICalEvent, stamp: string): string[] {
  const description = [
    `Status: ${e.status}`,
    e.tags.length ? `Tags: ${e.tags.join(', ')}` : null,
    e.url ? `Open in Nexus: ${e.url}` : null,
  ]
    .filter(Boolean)
    .join('\n');

  const lines = [
    'BEGIN:VEVENT',
    `UID:${escapeText(e.id)}@nexus`,
    `DTSTAMP:${stamp}`,
    `DTSTART;VALUE=DATE:${toICalDate(e.date)}`,
    `DTEND;VALUE=DATE:${nextICalDate(e.date)}`,
    `SUMMARY:${escapeText(e.title || 'Untitled')}`,
    `DESCRIPTION:${escapeText(description)}`,
  ];
  if (e.tags.length) lines.push(`CATEGORIES:${e.tags.map(escapeText).join(',')}`);
  // URI values are not TEXT-escaped; only allow plain http(s) URLs.
  if (e.url && /^https?:\/\/[^\s"<>\\]+$/.test(e.url)) lines.push(`URL:${e.url}`);
  lines.push(`STATUS:${e.confirmed ? 'CONFIRMED' : 'TENTATIVE'}`);
  lines.push('TRANSP:TRANSPARENT');
  lines.push('END:VEVENT');
  return lines;
}

/** Builds the whole VCALENDAR. Events with a malformed date are skipped. */
export function buildICalendar(cal: ICalCalendar): string {
  const stamp = toICalDateTime(cal.now ?? new Date());
  const lines: string[] = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Nexus//Content calendar//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${escapeText(cal.name)}`,
    'REFRESH-INTERVAL;VALUE=DURATION:PT1H',
    'X-PUBLISHED-TTL:PT1H',
  ];
  for (const e of cal.events) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(e.date)) continue;
    lines.push(...eventLines(e, stamp));
  }
  lines.push('END:VCALENDAR');
  return lines.map(foldLine).join(CRLF) + CRLF;
}
