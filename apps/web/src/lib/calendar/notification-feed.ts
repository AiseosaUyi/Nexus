// In-app notification feed: one short line and one link per calendar_notifications
// row. The rows don't store the email's headline, so the line is derived from
// kind + post title. Pure (no I/O); used by notification-actions.ts.

import type { CalendarEmailKind } from './notify';

export const NOTIFICATION_KINDS: readonly CalendarEmailKind[] = [
  'assigned',
  'review_requested',
  'approved',
  'changes_requested',
  'comment',
  'due_tomorrow',
  'overdue',
  'client_review',
  'schedule_changed',
];

const PREFIX: Record<CalendarEmailKind, string> = {
  assigned: 'Assigned to you',
  review_requested: 'Needs your approval',
  approved: 'Approved',
  changes_requested: 'Changes requested',
  comment: 'New comment',
  due_tomorrow: 'Due tomorrow',
  overdue: 'Overdue',
  client_review: 'Client feedback',
  schedule_changed: 'Rescheduled',
};

export function isNotificationKind(kind: string): kind is CalendarEmailKind {
  return (NOTIFICATION_KINDS as readonly string[]).includes(kind);
}

/** "Needs your approval: Launch post". A digest with no post reads "Posts were rescheduled". */
export function notificationLabel(kind: string, postTitle: string | null): string {
  const title = postTitle?.trim() || null;
  if (kind === 'schedule_changed' && !title) return 'Posts were rescheduled';
  const prefix = isNotificationKind(kind) ? PREFIX[kind] : 'Update';
  return `${prefix}: ${title || 'Untitled'}`;
}

/** Where clicking a notification goes: the calendar on the post's day, else the post, else the calendar. */
export function notificationHref(
  workspaceSlug: string,
  target: { publishDate: string | null; nodeId: string | null }
): string {
  const base = `/w/${workspaceSlug}`;
  if (target.publishDate && /^\d{4}-\d{2}-\d{2}$/.test(target.publishDate)) {
    return `${base}/calendar?date=${target.publishDate}`;
  }
  if (target.nodeId) return `${base}/n/${target.nodeId}`;
  return `${base}/calendar`;
}

/** "Unread notifications" / "Notifications, 3 unread" for the bell's aria-label. */
export function bellAriaLabel(unread: number): string {
  if (unread <= 0) return 'Notifications';
  return `Notifications, ${unread > 99 ? '99+' : unread} unread`;
}

/** Badge text: hidden at 0, "99+" past 99. */
export function badgeText(unread: number): string | null {
  if (unread <= 0) return null;
  return unread > 99 ? '99+' : String(unread);
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "Just now", "5m", "3h", "2d", else "Dec 14". */
export function relativeTime(iso: string, now: number = Date.now()): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return '';
  const mins = Math.floor((now - t) / 60_000);
  if (mins < 1) return 'Just now';
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d`;
  const d = new Date(t);
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`;
}
