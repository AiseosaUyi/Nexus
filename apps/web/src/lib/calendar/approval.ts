// Content-calendar statuses and the approval rules. Pure (no I/O) so the rules
// are unit-tested on their own (approval.test.ts). Shared by the calendar grid,
// the entry modal, the side panel and the server action.

export type CalendarStatus =
  | 'draft'
  | 'in_review'
  | 'changes_requested'
  | 'approved'
  | 'scheduled'
  | 'published'
  | 'cancelled';

export const CALENDAR_STATUSES: CalendarStatus[] = [
  'draft',
  'in_review',
  'changes_requested',
  'approved',
  'scheduled',
  'published',
  'cancelled',
];

export const STATUS_OPTIONS: {
  value: CalendarStatus;
  label: string;
  dot: string;
  bg: string;
  text: string;
}[] = [
  { value: 'draft',             label: 'Draft',          dot: 'bg-foreground/30', bg: 'bg-foreground/[0.08]', text: 'text-foreground/60' },
  { value: 'in_review',         label: 'In review',      dot: 'bg-blue-400',      bg: 'bg-blue-500/15',       text: 'text-blue-500' },
  { value: 'changes_requested', label: 'Changes needed', dot: 'bg-orange-400',    bg: 'bg-orange-500/15',     text: 'text-orange-500' },
  { value: 'approved',          label: 'Approved',       dot: 'bg-violet-400',    bg: 'bg-violet-500/15',     text: 'text-violet-500' },
  { value: 'scheduled',         label: 'Scheduled',      dot: 'bg-amber-400',     bg: 'bg-amber-500/15',      text: 'text-amber-500' },
  { value: 'published',         label: 'Published',      dot: 'bg-green-400',     bg: 'bg-green-500/15',      text: 'text-green-400' },
  { value: 'cancelled',         label: 'Cancelled',      dot: 'bg-red-400',       bg: 'bg-red-500/15',        text: 'text-red-400' },
];

export const STATUS_CONFIG: Record<string, (typeof STATUS_OPTIONS)[number]> = Object.fromEntries(
  STATUS_OPTIONS.map((s) => [s.value, s])
);

export function isCalendarStatus(v: unknown): v is CalendarStatus {
  return typeof v === 'string' && (CALENDAR_STATUSES as string[]).includes(v);
}

export type StatusDecision =
  | { ok: false; error: string }
  | {
      ok: true;
      /** Who to email about this change. */
      notify: 'approvers' | 'assignee' | null;
      /** Set approved_by/approved_at (approved) or clear them (sent back / reopened). */
      approval: 'set' | 'clear' | 'keep';
    };

/**
 * Decides whether a status change is allowed and who hears about it.
 * - Only approvers may approve or send back for changes.
 * - With approvers set, a post must be approved before it is scheduled or
 *   published, unless an approver moves it themselves.
 * - With no approvers set, workspace admins are the approvers.
 */
export function decideStatusChange(params: {
  from: CalendarStatus;
  to: CalendarStatus;
  isApprover: boolean;
  approversConfigured: boolean;
}): StatusDecision {
  const { from, to, isApprover, approversConfigured } = params;
  if (from === to) return { ok: true, notify: null, approval: 'keep' };

  if ((to === 'approved' || to === 'changes_requested') && !isApprover) {
    return { ok: false, error: 'Only an approver can approve a post or send it back for changes.' };
  }

  const gated = to === 'scheduled' || to === 'published';
  const alreadyApproved = from === 'approved' || from === 'scheduled' || from === 'published';
  if (gated && approversConfigured && !alreadyApproved && !isApprover) {
    return { ok: false, error: 'This post needs approval first. Move it to In review.' };
  }

  if (to === 'in_review') return { ok: true, notify: 'approvers', approval: 'clear' };
  if (to === 'approved') return { ok: true, notify: 'assignee', approval: 'set' };
  if (to === 'changes_requested') return { ok: true, notify: 'assignee', approval: 'clear' };
  if (gated && !alreadyApproved && isApprover) return { ok: true, notify: null, approval: 'set' };
  if (to === 'draft') return { ok: true, notify: null, approval: 'clear' };
  return { ok: true, notify: null, approval: 'keep' };
}

export function isApprover(params: {
  approverIds: string[];
  userId: string;
  role: string | null | undefined;
}): boolean {
  if (params.approverIds.length === 0) return params.role === 'ADMIN';
  return params.approverIds.includes(params.userId);
}

/** Reminder kind for an entry on a given day, or null. */
export function reminderFor(params: {
  publishDate: string | null;
  status: CalendarStatus;
  today: string; // YYYY-MM-DD
  tomorrow: string; // YYYY-MM-DD
}): 'due_tomorrow' | 'overdue' | null {
  const { publishDate, status, today, tomorrow } = params;
  if (!publishDate) return null;
  if (status === 'published' || status === 'cancelled') return null;
  if (publishDate === tomorrow && status !== 'scheduled') return 'due_tomorrow';
  if (publishDate < today && status !== 'scheduled') return 'overdue';
  return null;
}
