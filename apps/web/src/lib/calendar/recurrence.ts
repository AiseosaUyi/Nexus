// Recurring calendar posts: which dates a rule produces. Pure, timezone-free
// date math on 'YYYY-MM-DD' strings (computed in UTC so no local DST or offset
// can shift a day). Unit-tested in recurrence.test.ts.

export type RecurrenceFreq = 'weekly' | 'monthly';

export interface RecurrenceRule {
  freq: RecurrenceFreq;
  /** Every N weeks or months. 1 to 12. */
  interval: number;
  /** Weekly: days of the week, 0 = Sunday. Defaults to the start date's weekday. */
  weekdays?: number[];
  /** Monthly: day of the month, 1 to 31. Past the month's end = its last day. */
  monthDay?: number;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86_400_000;
/** Hard cap so a bad range can never produce a runaway list. */
export const MAX_OCCURRENCES = 500;

export function isDateStr(s: unknown): s is string {
  if (typeof s !== 'string' || !DATE_RE.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function toUtc(s: string): number {
  const [y, m, d] = s.split('-').map(Number);
  return Date.UTC(y, m - 1, d);
}

function fromUtc(ms: number): string {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
}

export function addDaysUtc(s: string, n: number): string {
  return fromUtc(toUtc(s) + n * DAY_MS);
}

export function weekdayOf(s: string): number {
  return new Date(toUtc(s)).getUTCDay();
}

function daysInMonth(y: number, m0: number): number {
  return new Date(Date.UTC(y, m0 + 1, 0)).getUTCDate();
}

/**
 * Checks and normalises a rule from the client. Returns the clean rule, or an
 * error message a person can read.
 */
export function normalizeRule(input: unknown, startsOn: string): { rule: RecurrenceRule } | { error: string } {
  if (!input || typeof input !== 'object') return { error: 'Choose how often it repeats.' };
  const r = input as Record<string, unknown>;
  if (r.freq !== 'weekly' && r.freq !== 'monthly') return { error: 'Choose weekly or monthly.' };
  const interval = r.interval === undefined ? 1 : Number(r.interval);
  if (!Number.isInteger(interval) || interval < 1 || interval > 12) return { error: 'Repeat every 1 to 12 weeks or months.' };
  if (r.freq === 'weekly') {
    const raw = Array.isArray(r.weekdays) && r.weekdays.length ? r.weekdays : [weekdayOf(startsOn)];
    const days = [...new Set(raw.map(Number))].sort((a, b) => a - b);
    if (days.some((d) => !Number.isInteger(d) || d < 0 || d > 6)) return { error: 'Pick days of the week.' };
    return { rule: { freq: 'weekly', interval, weekdays: days } };
  }
  const monthDay = r.monthDay === undefined ? Number(startsOn.slice(8, 10)) : Number(r.monthDay);
  if (!Number.isInteger(monthDay) || monthDay < 1 || monthDay > 31) return { error: 'Pick a day of the month from 1 to 31.' };
  return { rule: { freq: 'monthly', interval, monthDay } };
}

/**
 * Dates the rule produces between `from` and `to` (both inclusive), never
 * before `startsOn` and never after `endsOn` when given. Sorted ascending.
 *
 * Weekly: the weeks counted are Sunday-to-Saturday weeks, starting with the
 * week that contains `startsOn`, so "every 2 weeks on Mon and Thu" keeps the
 * same weeks however the range is sliced.
 * Monthly: months are counted from the month of `startsOn`; a day past the
 * month's end falls on its last day (31 → 30 April, 28 or 29 February).
 */
export function occurrences(
  rule: RecurrenceRule,
  startsOn: string,
  from: string,
  to: string,
  endsOn: string | null = null,
): string[] {
  if (!isDateStr(startsOn) || !isDateStr(from) || !isDateStr(to)) return [];
  const interval = Math.max(1, Math.floor(rule.interval || 1));
  const startMs = toUtc(startsOn);
  const lo = Math.max(toUtc(from), startMs);
  let hi = toUtc(to);
  if (endsOn && isDateStr(endsOn)) hi = Math.min(hi, toUtc(endsOn));
  if (lo > hi) return [];

  const out: string[] = [];

  if (rule.freq === 'weekly') {
    const days = new Set(rule.weekdays?.length ? rule.weekdays : [weekdayOf(startsOn)]);
    const firstWeek = startMs - new Date(startMs).getUTCDay() * DAY_MS;
    for (let t = lo; t <= hi && out.length < MAX_OCCURRENCES; t += DAY_MS) {
      const wd = new Date(t).getUTCDay();
      if (!days.has(wd)) continue;
      const weekStart = t - wd * DAY_MS;
      const weekIndex = Math.round((weekStart - firstWeek) / (7 * DAY_MS));
      if (weekIndex % interval === 0) out.push(fromUtc(t));
    }
    return out;
  }

  // Monthly
  const s = new Date(startMs);
  const sY = s.getUTCFullYear();
  const sM = s.getUTCMonth();
  const wantDay = rule.monthDay ?? s.getUTCDate();
  const loD = new Date(lo);
  let monthIndex = (loD.getUTCFullYear() - sY) * 12 + (loD.getUTCMonth() - sM);
  // Round up to the next month that is on the interval.
  if (monthIndex % interval !== 0) monthIndex += interval - (monthIndex % interval);
  for (; out.length < MAX_OCCURRENCES; monthIndex += interval) {
    const y = sY + Math.floor((sM + monthIndex) / 12);
    const m0 = (sM + monthIndex) % 12;
    const t = Date.UTC(y, m0, Math.min(wantDay, daysInMonth(y, m0)));
    if (t > hi) break;
    if (t >= lo) out.push(fromUtc(t));
  }
  return out;
}

const WEEKDAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function ordinal(n: number): string {
  const v = n % 100;
  if (v >= 11 && v <= 13) return `${n}th`;
  return `${n}${['th', 'st', 'nd', 'rd'][n % 10] ?? 'th'}`;
}

/** Short sentence-case summary, e.g. "Every 2 weeks on Mon, Thu". */
export function describeRule(rule: RecurrenceRule, endsOn: string | null = null): string {
  let base: string;
  if (rule.freq === 'weekly') {
    const days = (rule.weekdays ?? []).map((d) => WEEKDAY_NAMES[d]).join(', ');
    base = rule.interval === 1 ? `Weekly on ${days}` : `Every ${rule.interval} weeks on ${days}`;
  } else {
    const day = rule.monthDay ? `the ${ordinal(rule.monthDay)}` : 'the same day';
    base = rule.interval === 1 ? `Monthly on ${day}` : `Every ${rule.interval} months on ${day}`;
  }
  return endsOn ? `${base}, until ${endsOn}` : base;
}
