'use client';

// "Waiting on you": the signed-in user's content-calendar to-dos (approvals,
// changes requested, overdue, at risk, due soon). Data comes from
// getCalendarInbox (server); approving goes through approveCalendarEntries.
// `variant="compact"` renders a single "N waiting on you" pill that opens the
// same list in a popover, for the calendar header.

import { useEffect, useMemo, useRef, useState, useTransition, type ReactNode } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { AlertTriangle, ArrowRight, CalendarPlus, Check, CheckCircle2, ChevronDown, Clock, Inbox, PenLine, Ticket } from 'lucide-react';
import { STATUS_CONFIG } from '@/lib/calendar/approval';
import { addDays, inboxTotal, type CalendarInbox as CalendarInboxData, type InboxItem } from '@/lib/calendar/inbox';
import { approveCalendarEntries } from '@/app/(dashboard)/w/[workspace_slug]/inbox-actions';

type Tone = 'danger' | 'warning' | 'default';
type BucketKey = 'overdue' | 'atRisk' | 'toApprove' | 'changesRequested' | 'dueSoon';

const SECTIONS: { key: BucketKey; label: string; tone: Tone; icon: typeof Clock }[] = [
  { key: 'overdue', label: 'Overdue', tone: 'danger', icon: AlertTriangle },
  { key: 'atRisk', label: 'At risk of slipping', tone: 'warning', icon: AlertTriangle },
  { key: 'toApprove', label: 'To approve', tone: 'default', icon: CheckCircle2 },
  { key: 'changesRequested', label: 'Changes requested', tone: 'default', icon: PenLine },
  { key: 'dueSoon', label: 'Due this week', tone: 'default', icon: Clock },
];

const TONE: Record<Tone, { row: string; date: string; icon: string; count: string }> = {
  danger: {
    row: 'bg-red-500/[0.06] hover:bg-red-500/[0.1]',
    date: 'text-red-400',
    icon: 'text-red-400',
    count: 'bg-red-500/15 text-red-400',
  },
  warning: {
    row: 'bg-amber-500/[0.06] hover:bg-amber-500/[0.1]',
    date: 'text-amber-500',
    icon: 'text-amber-500',
    count: 'bg-amber-500/15 text-amber-500',
  },
  default: {
    row: 'hover:bg-foreground/[0.05]',
    date: 'text-foreground/40',
    icon: 'text-foreground/35',
    count: 'bg-foreground/[0.08] text-foreground/60',
  },
};

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "Today", "Tomorrow", "2d overdue", or "Dec 18" (relative to the server's Lagos today). */
function dateLabel(day: string | null, today: string): string {
  if (!day) return 'No date';
  if (day === today) return 'Today';
  if (day === addDays(today, 1)) return 'Tomorrow';
  if (day < today) {
    const days = Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${day}T00:00:00Z`)) / 86_400_000);
    return `${days}d overdue`;
  }
  const [, m, d] = day.split('-');
  return `${MONTHS[Number(m) - 1]} ${Number(d)}`;
}

function StatusPill({ status }: { status: string }) {
  const s = STATUS_CONFIG[status];
  if (!s) return null;
  return (
    <span className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10px] font-semibold ${s.bg} ${s.text}`}>
      <span className={`w-1.5 h-1.5 rounded-full ${s.dot}`} />
      {s.label}
    </span>
  );
}

interface Props {
  businessId: string;
  workspaceSlug: string;
  inbox: CalendarInboxData;
  variant?: 'full' | 'compact';
}

export default function CalendarInbox({ businessId, workspaceSlug, inbox: initial, variant = 'full' }: Props) {
  const router = useRouter();
  const [inbox, setInbox] = useState(initial);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [pendingIds, setPendingIds] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  // New server data (after router.refresh) replaces the local copy.
  const [seen, setSeen] = useState(initial);
  if (seen !== initial) {
    setSeen(initial);
    setInbox(initial);
    setSelected(new Set());
  }

  const gaps = inbox.gaps ?? [];
  const total = useMemo(() => inboxTotal(inbox) + (inbox.gaps?.length ?? 0), [inbox]);
  const toApproveIds = inbox.toApprove.map((i) => i.id);
  const allSelected = toApproveIds.length > 0 && toApproveIds.every((id) => selected.has(id));

  function toggle(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function toggleAll() {
    setSelected(allSelected ? new Set() : new Set(toApproveIds));
  }

  function approve(ids: string[]) {
    if (ids.length === 0) return;
    setError(null);
    setPendingIds(new Set(ids));
    startTransition(async () => {
      const res = await approveCalendarEntries(businessId, ids);
      setPendingIds(new Set());
      if (res.approvedIds.length > 0) {
        const done = new Set(res.approvedIds);
        // Approved posts leave "to approve"; elsewhere they now show as approved.
        setInbox((prev) => {
          const mark = (items: InboxItem[]) =>
            items.map((i) => (done.has(i.id) ? { ...i, status: 'approved' as const } : i));
          return {
            ...prev,
            toApprove: prev.toApprove.filter((i) => !done.has(i.id)),
            atRisk: prev.atRisk.filter((i) => !done.has(i.id)),
            overdue: mark(prev.overdue),
            dueSoon: mark(prev.dueSoon),
            changesRequested: mark(prev.changesRequested),
          };
        });
        setSelected((prev) => new Set([...prev].filter((id) => !done.has(id))));
        router.refresh();
      }
      if (res.errors.length > 0) {
        setError(
          res.errors.length === 1
            ? res.errors[0].error
            : `${res.errors.length} posts couldn't be approved. ${res.errors[0].error}`
        );
      }
    });
  }

  const shortDay = (d: string) => `${MONTHS[Number(d.slice(5, 7)) - 1]} ${Number(d.slice(8))}`;
  const sections = (dense: boolean) => (
    <div className={dense ? 'space-y-4' : 'space-y-6'}>
      {gaps.length > 0 && (
        <section aria-label="Plan ahead">
          <div className="flex items-center gap-2 mb-2 px-1">
            <CalendarPlus className={`w-3.5 h-3.5 ${TONE.warning.icon}`} strokeWidth={1.8} />
            <span className="text-xs font-semibold text-foreground/70">Plan ahead</span>
            <span className={`px-1.5 py-px rounded-md text-[10px] font-bold tabular-nums ${TONE.warning.count}`}>{gaps.length}</span>
          </div>
          <ul className="space-y-0.5">
            {gaps.map((g) => {
              const date = g.kind === 'emptyWeek' ? g.start : g.windowStart < inbox.today ? inbox.today : g.windowStart;
              return (
                <li key={g.kind === 'emptyWeek' ? `w:${g.start}` : `e:${g.eventId}`}>
                  <Link
                    href={`/w/${workspaceSlug}/calendar?view=week&date=${date}`}
                    className={`flex items-center justify-between gap-3 px-3 py-2 rounded-lg transition-colors duration-150 ${TONE.warning.row}`}
                  >
                    <span className="flex items-center gap-2 min-w-0 text-sm text-foreground">
                      {g.kind === 'eventNoPosts' && <Ticket className="w-3.5 h-3.5 shrink-0 text-amber-500" strokeWidth={1.8} aria-hidden />}
                      <span className="truncate">
                        {g.kind === 'emptyWeek'
                          ? `Nothing planned ${shortDay(g.start)} – ${shortDay(g.end)}`
                          : `${g.name} is on ${shortDay(g.date)} and has no posts yet`}
                      </span>
                    </span>
                    <span className={`text-xs shrink-0 ${TONE.warning.date}`}>Plan posts</span>
                  </Link>
                </li>
              );
            })}
          </ul>
        </section>
      )}
      {SECTIONS.map(({ key, label, tone, icon: Icon }) => {
        const items = inbox[key];
        if (items.length === 0) return null;
        const t = TONE[tone];
        const approvable = key === 'toApprove' && inbox.canApprove;
        return (
          <section key={key} aria-label={label}>
            <div className="flex items-center justify-between gap-3 mb-2 px-1">
              <div className="flex items-center gap-2">
                {approvable && (
                  <input
                    type="checkbox"
                    checked={allSelected}
                    onChange={toggleAll}
                    aria-label="Select all posts to approve"
                    className="h-3.5 w-3.5 rounded accent-violet-500 cursor-pointer"
                  />
                )}
                <Icon className={`w-3.5 h-3.5 ${t.icon}`} strokeWidth={1.8} />
                <span className="text-xs font-semibold text-foreground/70">{label}</span>
                <span className={`px-1.5 py-px rounded-md text-[10px] font-bold tabular-nums ${t.count}`}>
                  {items.length}
                </span>
              </div>
              {approvable && selected.size > 0 && (
                <button
                  type="button"
                  onClick={() => approve(toApproveIds.filter((id) => selected.has(id)))}
                  disabled={isPending}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-semibold
                    bg-cta text-cta-foreground hover:opacity-90 disabled:opacity-50 transition-opacity cursor-pointer"
                >
                  <Check className="w-3 h-3" strokeWidth={2.2} />
                  Approve selected ({selected.size})
                </button>
              )}
            </div>
            <ul className="space-y-0.5">
              {items.map((item) => {
                const busy = pendingIds.has(item.id);
                return (
                  <li
                    key={`${key}:${item.id}`}
                    className={`flex items-center gap-2 px-3 py-2 rounded-lg transition-colors duration-150 group ${t.row} ${busy ? 'opacity-50' : ''}`}
                  >
                    {approvable && (
                      <input
                        type="checkbox"
                        checked={selected.has(item.id)}
                        onChange={() => toggle(item.id)}
                        aria-label={`Select ${item.title}`}
                        className="h-3.5 w-3.5 shrink-0 rounded accent-violet-500 cursor-pointer"
                      />
                    )}
                    <Link
                      href={`/w/${workspaceSlug}/n/${item.nodeId}`}
                      className="flex flex-1 items-center justify-between gap-3 min-w-0"
                    >
                      <div className="flex flex-col min-w-0">
                        <span className="text-sm font-medium text-foreground truncate">{item.title}</span>
                        {!dense && item.assigneeName && (
                          <span className="text-[11px] text-foreground/40 truncate">{item.assigneeName}</span>
                        )}
                      </div>
                      <div className="flex items-center gap-2.5 text-xs shrink-0">
                        <span className={`tabular-nums ${t.date}`}>{dateLabel(item.publishDate, inbox.today)}</span>
                        <StatusPill status={item.status} />
                        {!dense && (
                          <ArrowRight
                            className="w-3.5 h-3.5 text-foreground/35 opacity-0 group-hover:opacity-100 transition-opacity"
                            strokeWidth={1.5}
                          />
                        )}
                      </div>
                    </Link>
                    {approvable && (
                      <button
                        type="button"
                        onClick={() => approve([item.id])}
                        disabled={isPending}
                        aria-label={`Approve ${item.title}`}
                        className="shrink-0 inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-semibold
                          border border-border text-foreground/70 hover:text-foreground hover:bg-foreground/[0.06]
                          disabled:opacity-50 transition-colors cursor-pointer"
                      >
                        <Check className="w-3 h-3" strokeWidth={2.2} />
                        Approve
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        );
      })}
      {error && (
        <p role="alert" className="px-1 text-xs text-red-400">
          {error}
        </p>
      )}
    </div>
  );

  if (variant === 'compact') {
    return <CompactInbox total={total}>{sections(true)}</CompactInbox>;
  }

  if (total === 0) {
    return (
      <p className="flex items-center gap-2 text-xs text-foreground/40">
        <CheckCircle2 className="w-3.5 h-3.5" strokeWidth={1.8} />
        You&apos;re all caught up
      </p>
    );
  }

  return (
    <div>
      <p className="text-[10px] font-bold uppercase tracking-widest text-foreground/35 mb-4">
        Waiting on you · {total}
      </p>
      {sections(false)}
    </div>
  );
}

function CompactInbox({ total, children }: { total: number; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  if (total === 0) return null;

  return (
    <div ref={ref} className="relative inline-block">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-haspopup="dialog"
        className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold
          bg-amber-500/15 text-amber-500 hover:bg-amber-500/25 transition-colors cursor-pointer"
      >
        <Inbox className="w-3.5 h-3.5" strokeWidth={1.8} />
        {total} waiting on you
        <ChevronDown className={`w-3 h-3 transition-transform ${open ? 'rotate-180' : ''}`} strokeWidth={2} />
      </button>
      {open && (
        <div
          role="dialog"
          aria-label="Waiting on you"
          className="absolute right-0 top-full mt-2 z-50 w-[min(26rem,calc(100vw-2rem))] max-h-[70vh] overflow-y-auto
            custom-scrollbar rounded-xl border border-border bg-card shadow-popover p-3"
        >
          {children}
        </div>
      )}
    </div>
  );
}
