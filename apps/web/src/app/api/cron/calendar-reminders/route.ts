// Daily content-calendar reminders: "due tomorrow" and "overdue" emails to the
// person assigned to each post. Vercel Cron calls this with
// `Authorization: Bearer ${CRON_SECRET}`. Each reminder is sent once per post
// (calendar_notifications dedupe key), so a second run in a day sends nothing.

import { timingSafeEqual } from 'node:crypto';
import { createServiceClient } from '@/lib/supabase/service';
import { sendCalendarNotification } from '@/lib/calendar/notify';
import { flushStaleScheduleChanges } from '@/lib/calendar/schedule-changes';
import { extendSeries } from '@/lib/calendar/series';
import { reminderFor, type CalendarStatus } from '@/lib/calendar/approval';
import { lagosDate } from '@/lib/calendar/dates';

export const maxDuration = 120;

function authorized(request: Request): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const got = Buffer.from(request.headers.get('authorization') ?? '');
  const want = Buffer.from(`Bearer ${secret}`);
  return got.length === want.length && timingSafeEqual(got, want);
}

export async function GET(request: Request): Promise<Response> {
  if (!authorized(request)) return Response.json({ error: 'Unauthorized' }, { status: 401 });

  const svc = createServiceClient();
  const today = lagosDate(0);
  const tomorrow = lagosDate(1);
  const weekAgo = lagosDate(-7);

  const { data, error } = await svc
    .from('calendar_entries')
    .select('id, business_id, node_id, publish_date, status, assigned_to, platform, node:nodes(title)')
    .not('assigned_to', 'is', null)
    .gte('publish_date', weekAgo)
    .lte('publish_date', tomorrow)
    .not('status', 'in', '(published,cancelled)');
  if (error) return Response.json({ error: error.message }, { status: 500 });

  let dueTomorrow = 0;
  let overdue = 0;
  for (const e of data ?? []) {
    const kind = reminderFor({
      publishDate: e.publish_date as string | null,
      status: e.status as CalendarStatus,
      today,
      tomorrow,
    });
    if (!kind) continue;
    const sent = await sendCalendarNotification({
      kind,
      businessId: e.business_id as string,
      entryId: e.id as string,
      nodeId: e.node_id as string,
      postTitle: ((e.node as unknown as { title: string | null } | null)?.title) || 'Untitled',
      recipientUserIds: [e.assigned_to as string],
      headline:
        kind === 'due_tomorrow'
          ? 'This post goes out tomorrow and isn\'t scheduled yet.'
          : 'This post is past its publish date and isn\'t out yet. Publish it, or move the date and say why at the Friday review.',
      facts: [`Publish date: ${e.publish_date}`, ...(e.platform ? [`Platform: ${e.platform}`] : [])],
      dedupeKey: `${e.id}:${kind}:${e.publish_date}`,
    });
    if (kind === 'due_tomorrow') dueTomorrow += sent;
    else overdue += sent;
  }
  // Reschedules nobody announced (no button press, no page-leave beacon).
  const rescheduled = await flushStaleScheduleChanges(svc);
  // Repeating posts: keep each running series generated 8 weeks ahead.
  const series = await extendSeries(svc);
  return Response.json({ ok: true, dueTomorrow, overdue, rescheduled, series });
}
