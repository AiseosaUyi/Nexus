// "Waiting on you": sorts content-calendar entries into the buckets the
// workspace Home shows the signed-in user. Pure (no I/O) so the rules are
// unit-tested on their own (inbox.test.ts). Dates are YYYY-MM-DD days in Lagos
// time (see lib/calendar/dates.ts), compared as strings.

import type { CalendarStatus } from './approval';
import type { PlanningGap } from './coaching';

export const INBOX_BUCKET_CAP = 20;
/** "Due soon" looks this many days ahead (inclusive). */
export const DUE_SOON_DAYS = 7;
/** "At risk" looks this many days ahead (inclusive). */
export const AT_RISK_DAYS = 2;

export interface InboxEntry {
  id: string;
  nodeId: string;
  title: string;
  publishDate: string | null;
  status: CalendarStatus;
  assignedTo: string | null;
  assigneeName?: string | null;
}

export interface InboxItem {
  id: string;
  nodeId: string;
  title: string;
  publishDate: string | null;
  status: CalendarStatus;
  assigneeName?: string | null;
}

export type InboxBucket = 'overdue' | 'atRisk' | 'toApprove' | 'changesRequested' | 'dueSoon';

export interface CalendarInbox {
  toApprove: InboxItem[];
  changesRequested: InboxItem[];
  dueSoon: InboxItem[];
  overdue: InboxItem[];
  atRisk: InboxItem[];
  /** Whether the user can approve (drives the approve controls). */
  canApprove: boolean;
  /** Lagos "today" the buckets were computed against (for relative labels). */
  today: string;
  /** Planning nudges (empty weeks, unpromoted events) for people who plan. */
  gaps?: PlanningGap[];
}

export function emptyInbox(today: string): CalendarInbox {
  return { toApprove: [], changesRequested: [], dueSoon: [], overdue: [], atRisk: [], canApprove: false, today };
}

const CLOSED: ReadonlySet<CalendarStatus> = new Set(['published', 'cancelled']);
/** Statuses that mean a post is on track to go out. */
const ON_TRACK: ReadonlySet<CalendarStatus> = new Set(['approved', 'scheduled', 'published', 'cancelled']);

/** YYYY-MM-DD plus `days`, calendar arithmetic in UTC (no DST in play). */
export function addDays(day: string, days: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function byDate(a: InboxItem, b: InboxItem): number {
  if (a.publishDate === b.publishDate) return a.title.localeCompare(b.title);
  if (a.publishDate === null) return 1;
  if (b.publishDate === null) return -1;
  return a.publishDate < b.publishDate ? -1 : 1;
}

function toItem(e: InboxEntry): InboxItem {
  return {
    id: e.id,
    nodeId: e.nodeId,
    title: e.title || 'Untitled',
    publishDate: e.publishDate,
    status: e.status,
    ...(e.assigneeName ? { assigneeName: e.assigneeName } : {}),
  };
}

function finish(items: InboxItem[], cap: number): InboxItem[] {
  return items.sort(byDate).slice(0, cap);
}

/**
 * Buckets entries for one user.
 * - toApprove: in review, only for approvers.
 * - changesRequested: mine, sent back for changes.
 * - overdue: past its date and not out; mine, or anyone's for approvers/admins.
 * - atRisk: due within AT_RISK_DAYS and not yet approved/scheduled; for
 *   approvers and the assignee.
 * - dueSoon: mine, due within DUE_SOON_DAYS, not out. An entry already shown as
 *   at risk is left out of due soon so the same post isn't listed twice.
 */
export function bucketCalendarInbox(params: {
  entries: InboxEntry[];
  userId: string;
  canApprove: boolean;
  isAdmin: boolean;
  today: string;
  cap?: number;
}): CalendarInbox {
  const { entries, userId, canApprove, isAdmin, today } = params;
  const cap = params.cap ?? INBOX_BUCKET_CAP;
  const dueSoonEnd = addDays(today, DUE_SOON_DAYS);
  const atRiskEnd = addDays(today, AT_RISK_DAYS);

  const out: Record<InboxBucket, InboxItem[]> = {
    toApprove: [], changesRequested: [], dueSoon: [], overdue: [], atRisk: [],
  };

  for (const e of entries) {
    const mine = e.assignedTo === userId;
    const open = !CLOSED.has(e.status);
    const d = e.publishDate;
    const item = toItem(e);

    if (e.status === 'in_review' && canApprove) out.toApprove.push(item);
    if (mine && e.status === 'changes_requested') out.changesRequested.push(item);

    if (!open || !d) continue;

    if (d < today) {
      if (mine || canApprove || isAdmin) out.overdue.push(item);
      continue;
    }

    const atRisk = d <= atRiskEnd && !ON_TRACK.has(e.status) && (mine || canApprove);
    if (atRisk) out.atRisk.push(item);
    else if (mine && d <= dueSoonEnd) out.dueSoon.push(item);
  }

  return {
    toApprove: finish(out.toApprove, cap),
    changesRequested: finish(out.changesRequested, cap),
    dueSoon: finish(out.dueSoon, cap),
    overdue: finish(out.overdue, cap),
    atRisk: finish(out.atRisk, cap),
    canApprove,
    today,
  };
}

/** Distinct entries across every bucket (one post can sit in two). */
export function inboxTotal(inbox: CalendarInbox): number {
  const ids = new Set<string>();
  for (const k of ['toApprove', 'changesRequested', 'dueSoon', 'overdue', 'atRisk'] as const) {
    for (const i of inbox[k]) ids.add(i.id);
  }
  return ids.size;
}
