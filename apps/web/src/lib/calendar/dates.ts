// Calendar dates are plain YYYY-MM-DD days in Lagos time (the teams using the
// content calendar are on WAT). Shared by the reminder cron and the inbox.

/** YYYY-MM-DD in Lagos time, `offsetDays` from now. */
export function lagosDate(offsetDays = 0, now: number = Date.now()): string {
  const d = new Date(now + offsetDays * 86_400_000);
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Lagos' }).format(d);
}
