import { describe, expect, it } from 'vitest';
import { buildICalendar, escapeText, foldLine, nextICalDate, toICalDate, toICalDateTime } from './ical';

const NOW = new Date('2026-12-14T09:30:05.123Z');
const bytes = (s: string) => new TextEncoder().encode(s).length;

describe('escapeText', () => {
  it('escapes backslash, semicolon, comma and newlines', () => {
    expect(escapeText('a\\b;c,d\ne\r\nf')).toBe(String.raw`a\\b\;c\,d\ne\nf`);
  });
  it('drops other control characters but keeps tabs', () => {
    expect(escapeText('a\u0000b\u0007c\td')).toBe('abc\td');
  });
});

describe('foldLine', () => {
  it('leaves short lines alone', () => {
    expect(foldLine('SUMMARY:hi')).toBe('SUMMARY:hi');
  });
  it('folds at 75 octets with CRLF + space', () => {
    const line = `DESCRIPTION:${'x'.repeat(200)}`;
    const folded = foldLine(line);
    const parts = folded.split('\r\n');
    expect(parts.length).toBeGreaterThan(1);
    for (const p of parts) expect(bytes(p)).toBeLessThanOrEqual(75);
    parts.slice(1).forEach((p) => expect(p.startsWith(' ')).toBe(true));
    expect(parts[0] + parts.slice(1).map((p) => p.slice(1)).join('')).toBe(line);
  });
  it('never splits a multi-byte character', () => {
    const line = `SUMMARY:${'é🎉'.repeat(40)}`;
    const parts = foldLine(line).split('\r\n');
    for (const p of parts) {
      expect(bytes(p)).toBeLessThanOrEqual(75);
      expect(p).not.toMatch(/�/);
    }
    expect(parts[0] + parts.slice(1).map((p) => p.slice(1)).join('')).toBe(line);
  });
});

describe('dates', () => {
  it('formats all-day dates and the exclusive end', () => {
    expect(toICalDate('2026-12-31')).toBe('20261231');
    expect(nextICalDate('2026-12-31')).toBe('20270101');
    expect(nextICalDate('2028-02-28')).toBe('20280229');
    expect(() => toICalDate('2026/12/31')).toThrow();
  });
  it('formats UTC date-times', () => {
    expect(toICalDateTime(NOW)).toBe('20261214T093005Z');
  });
});

describe('buildICalendar', () => {
  const ics = buildICalendar({
    name: 'Acme, Inc; content',
    now: NOW,
    events: [
      { id: 'e1', title: 'Launch post, part 1; final', date: '2026-12-20', status: 'Scheduled', tags: ['LinkedIn', 'Blog'], url: 'https://app.example.com/w/acme/n/n1', confirmed: true },
      { id: 'e2', title: '', date: 'bad', status: 'Draft', tags: [], url: null },
      { id: 'e3', title: 'Ideas', date: '2026-12-21', status: 'In review', tags: [], url: null },
    ],
  });
  const lines = ics.split('\r\n');

  it('is CRLF-terminated with no bare LF', () => {
    expect(ics.endsWith('\r\n')).toBe(true);
    expect(ics.replace(/\r\n/g, '')).not.toMatch(/[\r\n]/);
  });
  it('has a calendar wrapper', () => {
    expect(lines[0]).toBe('BEGIN:VCALENDAR');
    expect(lines).toContain('VERSION:2.0');
    expect(lines).toContain('X-WR-CALNAME:Acme\\, Inc\\; content');
    expect(lines.at(-2)).toBe('END:VCALENDAR');
  });
  it('writes all-day events with stable UIDs and skips bad dates', () => {
    expect(lines.filter((l) => l === 'BEGIN:VEVENT')).toHaveLength(2);
    expect(lines).toContain('UID:e1@nexus');
    expect(lines).toContain('DTSTART;VALUE=DATE:20261220');
    expect(lines).toContain('DTEND;VALUE=DATE:20261221');
    expect(lines).toContain('DTSTAMP:20261214T093005Z');
    expect(lines).toContain('SUMMARY:Launch post\\, part 1\\; final');
    expect(lines).toContain('CATEGORIES:LinkedIn,Blog');
    expect(lines).toContain('URL:https://app.example.com/w/acme/n/n1');
    expect(lines).toContain('STATUS:CONFIRMED');
    expect(lines).toContain('STATUS:TENTATIVE');
    expect(ics).not.toContain('UID:e2@nexus');
  });
  it('puts status, tags and the link in an escaped DESCRIPTION', () => {
    const unfolded = ics.replace(/\r\n /g, '');
    expect(unfolded).toContain('DESCRIPTION:Status: Scheduled\\nTags: LinkedIn\\, Blog\\nOpen in Nexus: https://app.example.com/w/acme/n/n1');
  });
  it('keeps every physical line within 75 octets', () => {
    for (const l of lines) expect(bytes(l)).toBeLessThanOrEqual(75);
  });
});
