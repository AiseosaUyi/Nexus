// Month maths and plan-vs-actual counts for the monthly content report
// (calendar/report/page.tsx). Pure, unit-tested in report.test.ts.

const MONTH_RE = /^(\d{4})-(0[1-9]|1[0-2])$/;

export interface MonthBounds {
  /** 'YYYY-MM' */
  month: string;
  start: string;
  end: string;
  /** 'December 2026' */
  label: string;
}

const pad = (v: number) => String(v).padStart(2, '0');

/** 'YYYY-MM' shifted by `delta` months. */
export function shiftMonth(month: string, delta: number): string {
  const m = MONTH_RE.exec(month);
  if (!m) throw new Error(`Bad month: ${month}`);
  const total = +m[1] * 12 + (+m[2] - 1) + delta;
  return `${Math.floor(total / 12)}-${pad((total % 12) + 1)}`;
}

/** The month before the one containing `today` ('YYYY-MM-DD'). */
export function previousMonth(today: string): string {
  return shiftMonth(today.slice(0, 7), -1);
}

/** Validates ?month=YYYY-MM, falling back to the month before `today`. */
export function resolveReportMonth(param: string | string[] | undefined, today: string): string {
  const v = Array.isArray(param) ? param[0] : param;
  return v && MONTH_RE.test(v) ? v : previousMonth(today);
}

export function monthBounds(month: string): MonthBounds {
  const m = MONTH_RE.exec(month);
  if (!m) throw new Error(`Bad month: ${month}`);
  const y = +m[1];
  const mo = +m[2];
  const last = new Date(Date.UTC(y, mo, 0)).getUTCDate();
  const label = new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(
    new Date(Date.UTC(y, mo - 1, 1)),
  );
  return { month, start: `${y}-${pad(mo)}-01`, end: `${y}-${pad(mo)}-${pad(last)}`, label };
}

export function median(values: number[]): number | null {
  const v = values.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return null;
  const mid = Math.floor(v.length / 2);
  return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
}

/** Median hours from created_at to approved_at, over entries that have both. */
export function medianApprovalHours(entries: { created_at?: string | null; approved_at?: string | null }[]): number | null {
  const hours: number[] = [];
  for (const e of entries) {
    if (!e.created_at || !e.approved_at) continue;
    const ms = Date.parse(e.approved_at) - Date.parse(e.created_at);
    if (Number.isFinite(ms) && ms >= 0) hours.push(ms / 3_600_000);
  }
  return median(hours);
}

/** "3 hours", "2.5 days" or "—". */
export function formatDuration(hours: number | null): string {
  if (hours === null) return '—';
  if (hours < 1) return `${Math.max(1, Math.round(hours * 60))} min`;
  if (hours < 48) {
    const h = Math.round(hours);
    return `${h} ${h === 1 ? 'hour' : 'hours'}`;
  }
  const d = Math.round((hours / 24) * 10) / 10;
  return `${d} days`;
}

export interface PlanCounts {
  /** Every entry dated in the month, whatever its status. */
  planned: number;
  published: number;
  cancelled: number;
  /** Planned but neither published nor cancelled. */
  open: number;
}

export function planCounts(entries: { status: string }[]): PlanCounts {
  let published = 0;
  let cancelled = 0;
  for (const e of entries) {
    if (e.status === 'published') published++;
    else if (e.status === 'cancelled') cancelled++;
  }
  return { planned: entries.length, published, cancelled, open: entries.length - published - cancelled };
}
