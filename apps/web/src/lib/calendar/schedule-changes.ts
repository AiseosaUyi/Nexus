// Rescheduling posts approvers have already seen keeps their status but is
// recorded, then sent to approvers as one digest when the mover is done.
// See database/migrations/38_calendar_schedule_changes.sql. Server-only.

import type { SupabaseClient } from '@supabase/supabase-js';
import type { CalendarStatus } from './approval';
import { calendarApproverIds, sendCalendarNotification } from './notify';

/** Statuses whose date changes approvers hear about. Drafts are still the writer's. */
export const WATCHED_STATUSES: CalendarStatus[] = ['in_review', 'approved', 'scheduled'];

export function isWatchedMove(status: CalendarStatus, from: string | null, to: string | null): boolean {
  return WATCHED_STATUSES.includes(status) && (from ?? null) !== (to ?? null);
}

/** How long an unsent round of moves waits before the cron sends it anyway. */
export const STALE_AFTER_MINUTES = 30;

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function shortDay(d: string | null): string {
  if (!d) return 'no date';
  const [, m, day] = d.split('-').map(Number);
  return `${MONTHS[m - 1]} ${day}`;
}

export interface ChangeRow {
  title: string;
  from_date: string | null;
  to_date: string | null;
  status_at_move: string;
}

const STATUS_WORD: Record<string, string> = {
  in_review: 'in review',
  approved: 'approved',
  scheduled: 'scheduled',
};

/** One line per post for the digest email, earliest new date first. */
export function describeChanges(rows: ChangeRow[]): string[] {
  return [...rows]
    .sort((a, b) => (a.to_date ?? '9999').localeCompare(b.to_date ?? '9999'))
    .map(
      (r) =>
        `${r.title || 'Untitled'} (${STATUS_WORD[r.status_at_move] ?? r.status_at_move}): ${shortDay(r.from_date)} → ${shortDay(r.to_date)}`,
    );
}

/**
 * Records one move. Coalesces with the mover's open row for the post: the
 * original from_date is kept, and moving back to it removes the row.
 */
export async function recordScheduleChange(
  svc: SupabaseClient,
  c: { businessId: string; entryId: string; movedBy: string; from: string | null; to: string | null; status: CalendarStatus },
): Promise<void> {
  try {
    const { data: open } = await svc
      .from('calendar_schedule_changes')
      .select('id, from_date')
      .eq('entry_id', c.entryId)
      .eq('moved_by', c.movedBy)
      .is('notified_at', null)
      .maybeSingle();
    if (open) {
      if ((open.from_date ?? null) === (c.to ?? null)) {
        await svc.from('calendar_schedule_changes').delete().eq('id', open.id);
      } else {
        await svc
          .from('calendar_schedule_changes')
          .update({ to_date: c.to, updated_at: new Date().toISOString() })
          .eq('id', open.id);
      }
      return;
    }
    if ((c.from ?? null) === (c.to ?? null)) return;
    await svc.from('calendar_schedule_changes').insert({
      business_id: c.businessId,
      entry_id: c.entryId,
      moved_by: c.movedBy,
      from_date: c.from,
      to_date: c.to,
      status_at_move: c.status,
    });
  } catch (err) {
    // Never fail the move itself over the notification bookkeeping.
    console.error('[schedule changes] record failed:', err);
  }
}

export async function countPendingChanges(svc: SupabaseClient, businessId: string, movedBy: string): Promise<number> {
  const { count } = await svc
    .from('calendar_schedule_changes')
    .select('id', { count: 'exact', head: true })
    .eq('business_id', businessId)
    .eq('moved_by', movedBy)
    .is('notified_at', null);
  return count ?? 0;
}

/**
 * Sends the mover's open changes as one email to the approvers (not to the
 * mover) and marks them notified. Rows are claimed before sending, so the
 * button, the page-leave beacon and the cron can't send the same round twice.
 */
export async function flushScheduleChanges(
  svc: SupabaseClient,
  businessId: string,
  movedBy: string,
  opts: {
    olderThanMinutes?: number;
    /** Run the email part later (e.g. next/server `after`) instead of awaiting it. */
    defer?: (task: () => Promise<unknown>) => void;
  } = {},
): Promise<number> {
  let q = svc
    .from('calendar_schedule_changes')
    .update({ notified_at: new Date().toISOString() })
    .eq('business_id', businessId)
    .eq('moved_by', movedBy)
    .is('notified_at', null);
  if (opts.olderThanMinutes) {
    q = q.lt('updated_at', new Date(Date.now() - opts.olderThanMinutes * 60_000).toISOString());
  }
  const { data: claimed, error } = await q.select('id, entry_id, from_date, to_date, status_at_move').returns<ClaimedChange[]>();
  if (error || !claimed || claimed.length === 0) return 0;

  const send = () => sendScheduleDigest(svc, businessId, movedBy, claimed);
  if (opts.defer) opts.defer(send);
  else await send();
  return claimed.length;
}

type ClaimedChange = { id: number; entry_id: string; from_date: string | null; to_date: string | null; status_at_move: string };

async function sendScheduleDigest(
  svc: SupabaseClient,
  businessId: string,
  movedBy: string,
  claimed: ClaimedChange[],
): Promise<void> {
  const entryIds = claimed.map((r) => r.entry_id as string);
  const [{ data: entries }, { data: mover }, approverIds] = await Promise.all([
    svc.from('calendar_entries').select('id, node_id, node:nodes(title)').in('id', entryIds),
    svc.from('users').select('full_name, email').eq('id', movedBy).maybeSingle(),
    calendarApproverIds(svc, businessId),
  ]);
  const titleOf = new Map(
    (entries ?? []).map((e) => [e.id as string, ((e.node as unknown as { title?: string } | null)?.title) ?? 'Untitled']),
  );
  const lines = describeChanges(
    claimed.map((r) => ({
      title: titleOf.get(r.entry_id as string) ?? 'Untitled',
      from_date: r.from_date as string | null,
      to_date: r.to_date as string | null,
      status_at_move: r.status_at_move as string,
    })),
  );
  const who = mover?.full_name || mover?.email?.split('@')[0] || 'Someone';
  const n = claimed.length;
  const firstDate = claimed.map((r) => r.to_date as string | null).filter(Boolean).sort()[0];

  await sendCalendarNotification({
    kind: 'schedule_changed',
    businessId,
    entryId: n === 1 ? (claimed[0].entry_id as string) : null,
    nodeId: (entries ?? [])[0]?.node_id as string,
    ctaPath: `/calendar${firstDate ? `?date=${firstDate}` : ''}`,
    postTitle: n === 1 ? titleOf.get(claimed[0].entry_id as string) ?? 'Untitled' : `${n} posts were rescheduled`,
    recipientUserIds: approverIds,
    excludeUserIds: [movedBy],
    headline: `${who} moved ${n === 1 ? 'a post' : `${n} posts`} you've already seen. Their status hasn't changed.`,
    facts: lines.slice(0, 25),
    dedupeKey: `schedule:${movedBy}:${claimed.map((r) => r.id).sort().join(',')}`,
  });
}

/** Cron fallback: send every round that has sat unsent for STALE_AFTER_MINUTES. */
export async function flushStaleScheduleChanges(svc: SupabaseClient): Promise<number> {
  const cutoff = new Date(Date.now() - STALE_AFTER_MINUTES * 60_000).toISOString();
  const { data } = await svc
    .from('calendar_schedule_changes')
    .select('business_id, moved_by')
    .is('notified_at', null)
    .lt('updated_at', cutoff)
    .limit(1000);
  const pairs = new Map<string, { businessId: string; movedBy: string }>();
  for (const r of data ?? []) pairs.set(`${r.business_id}:${r.moved_by}`, { businessId: r.business_id as string, movedBy: r.moved_by as string });
  let sent = 0;
  for (const p of pairs.values()) {
    sent += await flushScheduleChanges(svc, p.businessId, p.movedBy, { olderThanMinutes: STALE_AFTER_MINUTES });
  }
  return sent;
}
