'use client';

import { STATUS_CONFIG, STATUS_OPTIONS, isCalendarStatus, type CalendarStatus } from '@/lib/calendar/approval';
import React, { useState, useCallback, useEffect, useMemo, useRef, useTransition } from 'react';
import { usePathname, useSearchParams } from 'next/navigation';
import {
  ChevronLeft,
  ChevronRight,
  Plus,
  X,
  Share2,
  Copy,
  Inbox,
  Filter,
  CalendarDays,
  Columns3,
  LayoutGrid,
  BarChart3,
  BellRing,
  Loader2,
} from 'lucide-react';
import {
  DndContext,
  DragOverlay,
  PointerSensor,
  KeyboardSensor,
  useSensor,
  useSensors,
  useDraggable,
  useDroppable,
  type DragStartEvent,
  type DragEndEvent,
} from '@dnd-kit/core';
import { cn } from '@/lib/utils';
import {
  getCalendarEntriesRange,
  getUnscheduledEntries,
  getCalendarTeam,
  deleteCalendarEntry,
  updateCalendarEntry,
  duplicateCalendarEntry,
  getPendingScheduleChanges,
  notifyScheduleChanges,
} from '@/app/(dashboard)/w/[workspace_slug]/actions';
import {
  type CalendarView,
  type CalendarFilters,
  EMPTY_FILTERS,
  allTags,
  entryTags,
  isFiltering,
  matchesFilters,
  monthCells,
  parseDateStr,
  rangeFor,
  shiftAnchor,
  tagColor,
  toDateStr,
  viewStateFromParams,
  viewStateToParams,
  weekCells,
} from '@/lib/calendar/view';
import type { CalendarInbox as CalendarInboxData } from '@/lib/calendar/inbox';
import CalendarEntryModal from './CalendarEntryModal';
import CalendarApprovers from './CalendarApprovers';
import Link from 'next/link';
import CalendarInbox from './CalendarInbox';
import CalendarAgenda from './CalendarAgenda';
import * as Dialog from '@radix-ui/react-dialog';
import CalendarFeedsPanel from './CalendarFeedsPanel';
import TemplatePicker from './TemplatePicker';
import { useMediaQuery } from '@/lib/hooks/useMediaQuery';
import { prefetchPost } from '@/lib/calendar/post-editor-prefetch';
import { Teamspace } from '@nexus/api/schema';

// ─── Types ────────────────────────────────────────────────────────────────────

export interface CalendarEntryWithNode {
  id: string;
  node_id: string;
  business_id: string;
  publish_date: string | null; // 'YYYY-MM-DD'; null = unscheduled idea
  platform: string | null;
  status: CalendarStatus;
  notes: string | null;
  assigned_to?: string | null;
  approved_by?: string | null;
  approved_at?: string | null;
  properties: Record<string, any>;
  node: { id: string; title: string; icon: string | null; type: string } | null;
}

interface Props {
  businessId: string;
  workspaceSlug: string;
  teamspaces: Teamspace[];
  initialEntries: CalendarEntryWithNode[];
  initialYear: number;
  initialMonth: number; // 1-12
  currentUserId?: string | null;
  inbox?: CalendarInboxData | null;
}

type Member = { id: string; name: string };

// ─── Constants ────────────────────────────────────────────────────────────────

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];
const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const UNSCHEDULED = 'unscheduled';

function periodLabel(view: CalendarView, anchor: string): React.ReactNode {
  const d = parseDateStr(anchor);
  if (view !== 'week') {
    return (
      <>
        {MONTH_NAMES[d.getMonth()]} <span className="text-foreground/50 font-medium">{d.getFullYear()}</span>
      </>
    );
  }
  const cells = weekCells(anchor);
  const a = parseDateStr(cells[0]);
  const b = parseDateStr(cells[6]);
  const short = (x: Date) => `${MONTH_NAMES[x.getMonth()].slice(0, 3)} ${x.getDate()}`;
  return (
    <>
      {short(a)} – {short(b)} <span className="text-foreground/50 font-medium">{b.getFullYear()}</span>
    </>
  );
}

function shortDate(s: string | null): string {
  if (!s) return 'No date';
  const d = parseDateStr(s);
  return `${MONTH_NAMES[d.getMonth()].slice(0, 3)} ${d.getDate()}`;
}

// ─── Card ─────────────────────────────────────────────────────────────────────

function EntryCardBody({
  entry,
  showDate,
  assigneeName,
}: {
  entry: CalendarEntryWithNode;
  showDate?: boolean;
  assigneeName?: string | null;
}) {
  const s = STATUS_CONFIG[entry.status] ?? STATUS_CONFIG.draft;
  const title = entry.node?.title || 'New Page';
  return (
    <>
      <div className="flex items-center gap-1.5 mb-0.5 pr-5">
        {entry.node?.icon && <span className="text-[11px] leading-none">{entry.node.icon}</span>}
        <span className="text-[12px] font-medium text-foreground truncate">{title}</span>
      </div>
      {(entry.platform || showDate) && (
        <div className="text-[10px] text-muted mb-0.5 truncate">
          {showDate && <span>{shortDate(entry.publish_date)}</span>}
          {showDate && entry.platform && <span> · </span>}
          {entry.platform}
        </div>
      )}
      <div className="flex items-center gap-1.5 flex-wrap">
        <span className={cn('inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-medium', s.bg, s.text)}>
          <span className={cn('w-1.5 h-1.5 rounded-full', s.dot)} />
          {s.label}
        </span>
        {assigneeName && <span className="text-[10px] text-muted truncate">{assigneeName}</span>}
      </div>
      {entry.properties &&
        Object.entries(entry.properties)
          .filter(([, p]: [string, any]) => p?.type === 'checkbox')
          .slice(0, 2)
          .map(([key, prop]: [string, any]) => (
            <div key={key} className="flex items-center gap-1 mt-0.5">
              <span
                className={cn(
                  'w-3 h-3 rounded-sm border flex items-center justify-center text-[8px]',
                  prop.value ? 'bg-cta/20 border-cta/40 text-cta' : 'border-border'
                )}
              >
                {prop.value ? '✓' : ''}
              </span>
              <span className="text-[10px] text-muted">{prop.label}</span>
            </div>
          ))}
    </>
  );
}

/** A card you can click (or press Enter on) to open, or drag somewhere else. */
function DraggableEntryCard({
  entry,
  onOpen,
  onDuplicate,
  showDate,
  assigneeName,
}: {
  entry: CalendarEntryWithNode;
  onOpen: (entry: CalendarEntryWithNode) => void;
  onDuplicate: (entry: CalendarEntryWithNode) => void;
  showDate?: boolean;
  assigneeName?: string | null;
}) {
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({ id: entry.id, data: { entry } });
  const tag = entryTags(entry.platform)[0];
  // Hover intent (or keyboard focus) warms the editor and the post's page, so
  // the panel opens faster. A short delay skips cards the pointer only crosses.
  const intent = useRef<ReturnType<typeof setTimeout> | null>(null);
  const warm = () => {
    if (intent.current) return;
    intent.current = setTimeout(() => prefetchPost(entry.id), 180);
  };
  const cool = () => {
    if (intent.current) clearTimeout(intent.current);
    intent.current = null;
  };
  return (
    <div
      ref={setNodeRef}
      {...attributes}
      {...listeners}
      onPointerEnter={warm}
      onPointerLeave={cool}
      onFocus={warm}
      onBlur={cool}
      role="button"
      tabIndex={0}
      onClick={() => onOpen(entry)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') onOpen(entry);
        else listeners?.onKeyDown?.(e);
      }}
      aria-roledescription="Draggable post. Press space to pick up, arrow keys to move, space to drop."
      className={cn(
        'group/card relative w-full text-left px-2 py-1.5 rounded-md bg-foreground/[0.06] hover:bg-foreground/[0.1] border border-border/30 transition-colors touch-none cursor-grab active:cursor-grabbing outline-none focus-visible:ring-2 focus-visible:ring-cta/50',
        tag && cn('border-l-2', tagColor(tag)),
        isDragging && 'opacity-30'
      )}
    >
      <button
        type="button"
        title="Duplicate"
        aria-label={`Duplicate ${entry.node?.title || 'post'}`}
        onPointerDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation();
          onDuplicate(entry);
        }}
        className="absolute top-1 right-1 w-5 h-5 flex items-center justify-center rounded opacity-0 group-hover/card:opacity-100 focus-visible:opacity-100 hover:bg-hover text-muted hover:text-foreground transition-opacity cursor-pointer"
      >
        <Copy className="w-3 h-3" />
      </button>
      <EntryCardBody entry={entry} showDate={showDate} assigneeName={assigneeName} />
    </div>
  );
}

function DropZone({
  id,
  className,
  overClassName,
  children,
  disabled,
}: {
  id: string;
  className?: string;
  overClassName?: string;
  children: React.ReactNode;
  disabled?: boolean;
}) {
  const { setNodeRef, isOver } = useDroppable({ id, disabled });
  return (
    <div
      ref={disabled ? undefined : setNodeRef}
      className={cn(className, isOver && (overClassName ?? 'bg-cta/[0.06] ring-1 ring-inset ring-cta/30'))}
    >
      {children}
    </div>
  );
}

// ─── Component ────────────────────────────────────────────────────────────────

export default function ContentCalendar({
  businessId,
  workspaceSlug,
  initialEntries,
  initialYear,
  initialMonth,
  currentUserId = null,
  inbox = null,
}: Props) {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const isPhone = useMediaQuery('(max-width: 639px)');

  const todayStr = toDateStr(new Date());
  const initialAnchor = `${initialYear}-${String(initialMonth).padStart(2, '0')}-01`;
  const fromUrl = viewStateFromParams(searchParams, todayStr, isCalendarStatus);

  const [view, setView] = useState<CalendarView>(fromUrl.view);
  const [anchor, setAnchor] = useState<string>(fromUrl.anchor);
  const [filters, setFilters] = useState<CalendarFilters>(fromUrl.filters);
  const [entries, setEntries] = useState<CalendarEntryWithNode[]>(initialEntries);
  const [loadedRange, setLoadedRange] = useState(rangeFor('month', initialAnchor));
  const [isLoading, startTransition] = useTransition();
  const [members, setMembers] = useState<Member[]>([]);
  const [showTray, setShowTray] = useState(true);
  const [shareOpen, setShareOpen] = useState(false);
  // Reschedules of posts approvers have seen, not yet announced to them.
  const [pendingMoves, setPendingMoves] = useState(0);
  const [notifying, setNotifying] = useState(false);
  const pendingMovesRef = useRef(0);
  const [showStatusMenu, setShowStatusMenu] = useState(false);
  const statusMenuRef = useRef<HTMLDivElement>(null);

  // Panel state — modalDate null means closed; '' means "no date" (an idea)
  const [modalDate, setModalDate] = useState<string | null>(null);
  const [modalEntry, setModalEntry] = useState<CalendarEntryWithNode | null>(null);
  const [activeEntry, setActiveEntry] = useState<CalendarEntryWithNode | null>(null);
  const [notice, setNotice] = useState<{ text: string; tone: 'info' | 'error'; undo?: () => void } | null>(null);
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor)
  );

  const showNotice = useCallback((n: { text: string; tone: 'info' | 'error'; undo?: () => void }) => {
    if (noticeTimer.current) clearTimeout(noticeTimer.current);
    setNotice(n);
    noticeTimer.current = setTimeout(() => setNotice(null), n.undo ? 7000 : 5000);
  }, []);
  useEffect(() => () => { if (noticeTimer.current) clearTimeout(noticeTimer.current); }, []);

  // ── Data ──
  const mergeEntries = useCallback((incoming: CalendarEntryWithNode[]) => {
    setEntries((prev) => {
      const byId = new Map(prev.map((e) => [e.id, e]));
      for (const e of incoming) byId.set(e.id, e);
      return [...byId.values()];
    });
  }, []);

  // Load the visible range whenever it isn't the one already loaded.
  const range = rangeFor(view, anchor);
  useEffect(() => {
    if (range.start >= loadedRange.start && range.end <= loadedRange.end) return;
    startTransition(async () => {
      const { data } = await getCalendarEntriesRange(businessId, range.start, range.end);
      mergeEntries((data ?? []) as CalendarEntryWithNode[]);
      setLoadedRange((r) => ({
        start: range.start < r.start ? range.start : r.start,
        end: range.end > r.end ? range.end : r.end,
      }));
    });
  }, [businessId, range.start, range.end, loadedRange.start, loadedRange.end, mergeEntries]);

  // Unscheduled ideas and team members, once.
  useEffect(() => {
    let alive = true;
    getUnscheduledEntries(businessId).then(({ data }) => {
      if (alive) mergeEntries((data ?? []) as CalendarEntryWithNode[]);
    });
    getCalendarTeam(businessId).then((t) => {
      if (alive) setMembers(t.members.map((m) => ({ id: m.id, name: m.name })));
    });
    return () => { alive = false; };
  }, [businessId, mergeEntries]);

  // ── Reschedule digest: count, "Done" button, and send-on-leave ──
  const refreshPendingMoves = useCallback(async () => {
    const { count } = await getPendingScheduleChanges(businessId);
    setPendingMoves(count);
  }, [businessId]);
  useEffect(() => { void refreshPendingMoves(); }, [refreshPendingMoves]);
  useEffect(() => { pendingMovesRef.current = pendingMoves; }, [pendingMoves]);

  // Leaving the calendar (tab closed, or another page) counts as "done".
  useEffect(() => {
    const flush = () => {
      if (pendingMovesRef.current > 0) {
        navigator.sendBeacon('/api/calendar/schedule-changes', JSON.stringify({ businessId }));
        pendingMovesRef.current = 0;
      }
    };
    window.addEventListener('pagehide', flush);
    return () => {
      window.removeEventListener('pagehide', flush);
      flush();
    };
  }, [businessId]);

  // Optimistic: the bar clears at once; it comes back if the server refuses.
  const notifyApprovers = async () => {
    const had = pendingMoves;
    setNotifying(true);
    setPendingMoves(0);
    showNotice({ text: 'Approvers notified', tone: 'info' });
    const r = await notifyScheduleChanges(businessId);
    setNotifying(false);
    if ('error' in r && r.error) {
      setPendingMoves(had);
      showNotice({ text: r.error, tone: 'error' });
    }
  };

  // Keep view, period and filters in the URL so a view can be shared or reloaded.
  // history.replaceState updates the URL without re-rendering the server page.
  useEffect(() => {
    const qs = viewStateToParams(view, anchor, filters).toString();
    if (qs !== window.location.search.replace(/^\?/, '')) {
      window.history.replaceState(null, '', `${pathname}?${qs}`);
    }
  }, [view, anchor, filters, pathname]);

  // Close the status filter menu on outside click.
  useEffect(() => {
    if (!showStatusMenu) return;
    const h = (e: MouseEvent) => {
      if (statusMenuRef.current && !statusMenuRef.current.contains(e.target as Node)) setShowStatusMenu(false);
    };
    document.addEventListener('mousedown', h);
    return () => document.removeEventListener('mousedown', h);
  }, [showStatusMenu]);

  const memberName = useMemo(() => {
    const m = new Map(members.map((x) => [x.id, x.name]));
    return (id?: string | null) => (id ? m.get(id) ?? null : null);
  }, [members]);

  const visible = useMemo(
    () => entries.filter((e) => matchesFilters(e, filters, currentUserId)),
    [entries, filters, currentUserId]
  );
  const byDate = useMemo(() => {
    const m = new Map<string, CalendarEntryWithNode[]>();
    for (const e of visible) {
      if (!e.publish_date) continue;
      const list = m.get(e.publish_date) ?? [];
      list.push(e);
      m.set(e.publish_date, list);
    }
    return m;
  }, [visible]);
  const unscheduled = useMemo(() => visible.filter((e) => !e.publish_date), [visible]);
  const tags = useMemo(() => allTags(entries), [entries]);
  const inRange = useMemo(
    () => visible.filter((e) => e.publish_date && e.publish_date >= range.start && e.publish_date <= range.end),
    [visible, range.start, range.end]
  );

  // ── Navigation ──
  const navigate = (dir: -1 | 1) => setAnchor((a) => shiftAnchor(view, a, dir));
  const goToToday = () => setAnchor(todayStr);

  // ── Panel helpers ──
  const openCreate = useCallback((dateStr: string) => {
    setModalDate(dateStr);
    setModalEntry(null);
  }, []);
  const openEdit = useCallback((entry: CalendarEntryWithNode) => {
    setModalDate(entry.publish_date ?? '');
    setModalEntry(entry);
  }, []);
  const closeModal = useCallback(() => {
    setModalDate(null);
    setModalEntry(null);
  }, []);
  const handleEntryCreated = useCallback((entry: CalendarEntryWithNode) => {
    setEntries((prev) => [...prev, entry]);
  }, []);
  const handleEntryUpdated = useCallback((updated: CalendarEntryWithNode, moves?: number) => {
    setEntries((prev) => prev.map((e) => (e.id === updated.id ? updated : e)));
    if (moves !== undefined) setPendingMoves(moves);
    setModalEntry(updated);
  }, []);
  // Optimistic: the card and panel go at once; the card comes back if the
  // server refuses.
  const handleDeleteEntry = useCallback(async (id: string): Promise<string | null> => {
    let removed: CalendarEntryWithNode | undefined;
    setEntries((prev) => {
      removed = prev.find((e) => e.id === id);
      return prev.filter((e) => e.id !== id);
    });
    closeModal();
    showNotice({ text: 'Post deleted', tone: 'info' });
    const result = await deleteCalendarEntry(id);
    if (result.error) {
      const back = removed;
      if (back) setEntries((prev) => (prev.some((e) => e.id === id) ? prev : [...prev, back]));
      showNotice({ text: `Could not delete: ${result.error}`, tone: 'error' });
      return result.error;
    }
    if (result.nodeId) window.dispatchEvent(new CustomEvent('nexus:node-deleted', { detail: { nodeId: result.nodeId } }));
    return null;
  }, [closeModal, showNotice]);

  const handleDuplicate = useCallback(async (entry: CalendarEntryWithNode) => {
    const result = await duplicateCalendarEntry(entry.id);
    if (result.data) {
      setEntries((prev) => [...prev, result.data as CalendarEntryWithNode]);
      if (result.node) window.dispatchEvent(new CustomEvent('nexus:node-created', { detail: { node: result.node } }));
      showNotice({ text: 'Post duplicated', tone: 'info' });
    } else {
      showNotice({ text: result.error ?? 'Could not duplicate the post.', tone: 'error' });
    }
  }, [showNotice]);

  // ── Moves (date or status), optimistic, with undo ──
  const applyMove = useCallback(
    async (
      entry: CalendarEntryWithNode,
      change: { publish_date?: string | null; status?: CalendarStatus },
      opts: { undoable: boolean }
    ) => {
      const before = { publish_date: entry.publish_date, status: entry.status };
      setEntries((prev) => prev.map((x) => (x.id === entry.id ? { ...x, ...change } : x)));
      const result = await updateCalendarEntry(entry.id, change);
      if (result.data) {
        const saved = result.data as CalendarEntryWithNode;
        setEntries((prev) => prev.map((x) => (x.id === saved.id ? saved : x)));
        if (result.pendingMoves !== undefined) setPendingMoves(result.pendingMoves);
        if (!opts.undoable) return;
        const what =
          change.status !== undefined
            ? `Moved to ${STATUS_CONFIG[change.status]?.label ?? change.status}`
            : change.publish_date
              ? `Moved to ${shortDate(change.publish_date)}`
              : 'Moved to unscheduled';
        const reverse: typeof change = {};
        if ('publish_date' in change) reverse.publish_date = before.publish_date;
        if ('status' in change) reverse.status = before.status;
        showNotice({
          text: what,
          tone: 'info',
          undo: () => {
            setNotice(null);
            void applyMove(saved, reverse, { undoable: false });
          },
        });
      } else {
        setEntries((prev) => prev.map((x) => (x.id === entry.id ? { ...x, ...before } : x)));
        showNotice({ text: result.error ?? 'Could not move the post.', tone: 'error' });
      }
    },
    [showNotice]
  );

  const handleDragStart = useCallback((e: DragStartEvent) => {
    setActiveEntry((e.active.data.current?.entry as CalendarEntryWithNode) ?? null);
  }, []);

  const handleDragEnd = useCallback(
    (e: DragEndEvent) => {
      setActiveEntry(null);
      const entry = e.active.data.current?.entry as CalendarEntryWithNode | undefined;
      const over = e.over?.id as string | undefined;
      if (!entry || !over) return;
      if (over === UNSCHEDULED) {
        if (entry.publish_date !== null) void applyMove(entry, { publish_date: null }, { undoable: true });
      } else if (over.startsWith('day:')) {
        const to = over.slice(4);
        if (to !== entry.publish_date) void applyMove(entry, { publish_date: to }, { undoable: true });
      } else if (over.startsWith('status:')) {
        const to = over.slice(7) as CalendarStatus;
        if (to !== entry.status) void applyMove(entry, { status: to }, { undoable: true });
      }
    },
    [applyMove]
  );

  const toggleStatusFilter = (s: CalendarStatus) =>
    setFilters((f) => ({ ...f, statuses: f.statuses.includes(s) ? f.statuses.filter((x) => x !== s) : [...f.statuses, s] }));

  // ── Render pieces ──
  const renderDay = (dateStr: string | null, idx: number, tall: boolean) => {
    const isToday = dateStr === todayStr;
    const dayEntries = dateStr ? byDate.get(dateStr) ?? [] : [];
    const day = dateStr ? parseDateStr(dateStr).getDate() : null;
    return (
      <DropZone
        key={dateStr ?? `pad-${idx}`}
        id={dateStr ? `day:${dateStr}` : `pad-${idx}`}
        disabled={!dateStr}
        className={cn(
          'border-r border-b border-border p-1.5 flex flex-col gap-1 transition-colors',
          tall ? 'min-h-[60vh]' : 'min-h-[130px]',
          !dateStr && 'bg-foreground/[0.01]',
          dateStr && 'hover:bg-foreground/[0.02] group/cell'
        )}
      >
        {dateStr && (
          <>
            <div className="flex items-center justify-between">
              <span
                className={cn(
                  'text-[13px] font-semibold w-6 h-6 flex items-center justify-center rounded-full transition-colors leading-none',
                  isToday ? 'bg-cta text-cta-foreground' : 'text-foreground/55 group-hover/cell:text-foreground'
                )}
              >
                {day}
              </span>
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  openCreate(dateStr);
                }}
                title="Add an item"
                aria-label={`Add a post on ${dateStr}`}
                className="opacity-0 group-hover/cell:opacity-100 focus-visible:opacity-100 w-6 h-6 flex items-center justify-center rounded-full bg-foreground/10 hover:bg-hover text-foreground/70 hover:text-foreground transition-all cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
            </div>
            <div className="flex flex-col gap-0.5 flex-1">
              {dayEntries.map((entry) => (
                <DraggableEntryCard
                  key={entry.id}
                  entry={entry}
                  onOpen={openEdit}
                  onDuplicate={handleDuplicate}
                  assigneeName={tall ? memberName(entry.assigned_to) : null}
                />
              ))}
            </div>
          </>
        )}
      </DropZone>
    );
  };

  const viewButton = (v: CalendarView, label: string, Icon: typeof CalendarDays) => (
    <button
      onClick={() => setView(v)}
      aria-pressed={view === v}
      className={cn(
        'flex items-center gap-1.5 px-2.5 py-1 text-[12px] font-medium rounded-md transition-colors cursor-pointer',
        view === v ? 'bg-foreground/10 text-foreground' : 'text-foreground/50 hover:text-foreground'
      )}
    >
      <Icon className="w-3.5 h-3.5" />
      {label}
    </button>
  );

  const selectClass =
    'bg-transparent border border-border rounded-lg px-2 py-1 text-[12px] text-foreground/70 hover:text-foreground outline-none cursor-pointer';

  // ── Render ──
  return (
    <div className="flex h-full w-full overflow-hidden">
      <DndContext
        id="content-calendar"
        sensors={sensors}
        onDragStart={handleDragStart}
        onDragEnd={handleDragEnd}
        onDragCancel={() => setActiveEntry(null)}
      >
        {/* ── Main area ── */}
        <div className="flex flex-col flex-1 min-w-0 overflow-hidden">
          {/* Header row 1: period, views, actions */}
          <div className="flex flex-wrap items-center justify-between gap-2 px-3 sm:px-6 pt-3 pb-2 shrink-0">
            <div className="flex items-center gap-3 min-w-0">
              <div className="flex items-center gap-0.5">
                <button
                  onClick={() => navigate(-1)}
                  aria-label="Previous"
                  className="w-7 h-7 flex items-center justify-center rounded hover:bg-hover text-muted hover:text-foreground transition-colors cursor-pointer"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>
                <button
                  onClick={() => navigate(1)}
                  aria-label="Next"
                  className="w-7 h-7 flex items-center justify-center rounded hover:bg-hover text-muted hover:text-foreground transition-colors cursor-pointer"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
              </div>
              <h1 className="text-base font-bold text-foreground whitespace-nowrap">{periodLabel(view, anchor)}</h1>
              {isLoading && <div className="w-4 h-4 border-2 border-cta/30 border-t-cta rounded-full animate-spin" />}
              <div className="hidden sm:block"><CalendarApprovers businessId={businessId} /></div>
              {inbox && <CalendarInbox businessId={businessId} workspaceSlug={workspaceSlug} inbox={inbox} variant="compact" />}
            </div>
            <div className="flex items-center gap-2">
              <div className="hidden sm:flex items-center gap-0.5 p-0.5 rounded-lg border border-border">
                {viewButton('month', 'Month', LayoutGrid)}
                {viewButton('week', 'Week', CalendarDays)}
                {viewButton('board', 'Board', Columns3)}
              </div>
              <Dialog.Root open={shareOpen} onOpenChange={setShareOpen}>
                <Dialog.Trigger asChild>
                  <button className="hidden sm:flex items-center gap-1.5 px-3 py-1.5 text-[13px] font-medium border border-border rounded-lg hover:bg-hover text-foreground/60 hover:text-foreground transition-colors cursor-pointer">
                    <Share2 className="w-3.5 h-3.5" /> Share
                  </button>
                </Dialog.Trigger>
                <Dialog.Portal>
                  <Dialog.Overlay className="fixed inset-0 bg-black/50 backdrop-blur-sm z-50" />
                  <Dialog.Content className="fixed top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[calc(100%-2rem)] max-w-lg max-h-[85vh] overflow-y-auto bg-background border border-border rounded-xl shadow-2xl z-50 p-5 focus:outline-none">
                    <div className="flex items-start justify-between mb-4">
                      <div>
                        <Dialog.Title className="text-base font-semibold text-foreground">Share calendar</Dialog.Title>
                        <Dialog.Description className="text-[13px] text-muted">Subscribe in a calendar app, or send a read-only link.</Dialog.Description>
                      </div>
                      <Dialog.Close aria-label="Close" className="text-muted hover:text-foreground"><X className="w-4 h-4" /></Dialog.Close>
                    </div>
                    {shareOpen && <CalendarFeedsPanel businessId={businessId} />}
                  </Dialog.Content>
                </Dialog.Portal>
              </Dialog.Root>
              <button
                onClick={goToToday}
                className="px-3 py-1.5 text-[13px] font-medium border border-border rounded-lg hover:bg-hover text-foreground/60 hover:text-foreground transition-colors cursor-pointer"
              >
                Today
              </button>
              <button
                onClick={() => setShowTray((v) => !v)}
                aria-pressed={showTray}
                title="Unscheduled ideas"
                className={cn(
                  'hidden sm:flex items-center gap-1.5 px-3 py-1.5 text-[13px] font-medium border border-border rounded-lg transition-colors cursor-pointer',
                  showTray ? 'bg-foreground/10 text-foreground' : 'text-foreground/60 hover:text-foreground hover:bg-hover'
                )}
              >
                <Inbox className="w-3.5 h-3.5" />
                Ideas
                {unscheduled.length > 0 && <span className="text-[11px] text-muted">{unscheduled.length}</span>}
              </button>
              <div className="hidden sm:block">
                <TemplatePicker businessId={businessId} defaultDate={todayStr} onCreated={handleEntryCreated} />
              </div>
              <Link
                href={`/w/${workspaceSlug}/calendar/report`}
                title="Monthly report"
                className="hidden sm:flex items-center gap-1.5 px-3 py-1.5 text-[13px] font-medium border border-border rounded-lg text-foreground/60 hover:text-foreground hover:bg-hover transition-colors"
              >
                <BarChart3 className="w-3.5 h-3.5" />
                Report
              </Link>
            </div>
          </div>

          {/* Header row 2: filters */}
          <div className="flex flex-wrap items-center gap-2 px-3 sm:px-6 pb-3 border-b border-border shrink-0">
            <Filter className="w-3.5 h-3.5 text-muted" aria-hidden />
            <div className="relative" ref={statusMenuRef}>
              <button
                onClick={() => setShowStatusMenu((v) => !v)}
                aria-expanded={showStatusMenu}
                className={cn(selectClass, filters.statuses.length > 0 && 'text-foreground border-cta/40')}
              >
                {filters.statuses.length === 0
                  ? 'All statuses'
                  : filters.statuses.length === 1
                    ? STATUS_CONFIG[filters.statuses[0]]?.label
                    : `${filters.statuses.length} statuses`}
              </button>
              {showStatusMenu && (
                <div className="absolute left-0 top-full mt-1 z-30 bg-background border border-border rounded-xl shadow-popover p-1 w-48 animate-in fade-in zoom-in-95 duration-100">
                  {STATUS_OPTIONS.map((s) => (
                    <label
                      key={s.value}
                      className="flex items-center gap-2 px-2 py-1.5 rounded-lg text-[13px] cursor-pointer hover:bg-hover"
                    >
                      <input
                        type="checkbox"
                        checked={filters.statuses.includes(s.value)}
                        onChange={() => toggleStatusFilter(s.value)}
                        className="accent-current"
                      />
                      <span className={cn('w-2 h-2 rounded-full', s.dot)} />
                      <span className={s.text}>{s.label}</span>
                    </label>
                  ))}
                </div>
              )}
            </div>
            <select
              aria-label="Filter by assignee"
              value={filters.assignee}
              onChange={(e) => setFilters((f) => ({ ...f, assignee: e.target.value }))}
              className={cn(selectClass, filters.assignee !== 'all' && 'text-foreground border-cta/40')}
            >
              <option value="all">Anyone</option>
              {currentUserId && <option value="me">Assigned to me</option>}
              <option value="none">Unassigned</option>
              {members.map((m) => (
                <option key={m.id} value={m.id}>{m.name}</option>
              ))}
            </select>
            <select
              aria-label="Filter by tag"
              value={filters.tag}
              onChange={(e) => setFilters((f) => ({ ...f, tag: e.target.value }))}
              className={cn(selectClass, filters.tag && 'text-foreground border-cta/40')}
            >
              <option value="">All tags</option>
              {tags.map((t) => (
                <option key={t} value={t}>{t}</option>
              ))}
            </select>
            {isFiltering(filters) && (
              <button
                onClick={() => setFilters(EMPTY_FILTERS)}
                className="flex items-center gap-1 px-2 py-1 text-[12px] text-muted hover:text-foreground rounded-md hover:bg-hover cursor-pointer"
              >
                <X className="w-3 h-3" /> Clear
              </button>
            )}
          </div>

          {pendingMoves > 0 && (
            <div className="flex flex-wrap items-center gap-3 px-3 sm:px-6 py-2 border-b border-border bg-amber-500/[0.06] shrink-0">
              <BellRing className="w-3.5 h-3.5 text-amber-500" aria-hidden />
              <p className="text-[12px] text-foreground/80">
                You moved {pendingMoves} post{pendingMoves === 1 ? '' : 's'} approvers had already seen.
                They get one email when you&apos;re done, or when you leave the calendar.
              </p>
              <button
                onClick={notifyApprovers}
                disabled={notifying}
                className="ml-auto flex items-center gap-1.5 px-3 py-1 rounded-lg text-[12px] font-semibold bg-cta text-cta-foreground hover:bg-cta/90 disabled:opacity-60 cursor-pointer"
              >
                {notifying && <Loader2 className="w-3 h-3 animate-spin" />}
                Done, notify approvers
              </button>
            </div>
          )}

          {/* Body */}
          <div className="flex-1 flex flex-col overflow-auto custom-scrollbar">
            {isPhone ? (
              <CalendarAgenda
                entries={visible}
                rangeStart={range.start}
                rangeEnd={range.end}
                todayStr={todayStr}
                memberName={memberName}
                onOpen={openEdit}
                onMove={(entry, change) => void applyMove(entry, change, { undoable: true })}
                onCreate={openCreate}
              />
            ) : view === 'board' ? (
              <div className="flex gap-3 p-4 min-h-full items-stretch">
                {STATUS_OPTIONS.map((s) => {
                  const col = inRange.filter((e) => e.status === s.value).sort((a, b) => (a.publish_date ?? '').localeCompare(b.publish_date ?? ''));
                  return (
                    <DropZone
                      key={s.value}
                      id={`status:${s.value}`}
                      className="w-60 shrink-0 flex flex-col rounded-xl bg-foreground/[0.02] border border-border p-2 transition-colors"
                    >
                      <div className="flex items-center gap-2 px-1 pb-2">
                        <span className={cn('w-2 h-2 rounded-full', s.dot)} />
                        <span className={cn('text-[12px] font-semibold', s.text)}>{s.label}</span>
                        <span className="text-[11px] text-muted">{col.length}</span>
                      </div>
                      <div className="flex flex-col gap-1.5 flex-1">
                        {col.map((entry) => (
                          <DraggableEntryCard
                            key={entry.id}
                            entry={entry}
                            onOpen={openEdit}
                            onDuplicate={handleDuplicate}
                            showDate
                            assigneeName={memberName(entry.assigned_to)}
                          />
                        ))}
                      </div>
                    </DropZone>
                  );
                })}
              </div>
            ) : (
              <>
                <div className="grid grid-cols-7 border-b border-border sticky top-0 bg-background z-10">
                  {(view === 'week' ? weekCells(anchor) : DAY_NAMES).map((d, i) => (
                    <div key={d} className="py-2 text-center text-[10px] font-bold uppercase tracking-widest text-foreground/30">
                      {view === 'week' ? `${DAY_NAMES[i]} ${parseDateStr(d).getDate()}` : d}
                    </div>
                  ))}
                </div>
                <div className="grid grid-cols-7 flex-1" style={{ gridAutoRows: '1fr' }}>
                  {(view === 'week' ? weekCells(anchor) : monthCells(anchor)).map((d, idx) => renderDay(d, idx, view === 'week'))}
                </div>
              </>
            )}
          </div>
        </div>

        {/* ── Unscheduled tray ── */}
        {showTray && !isPhone && (
          <DropZone
            id={UNSCHEDULED}
            className="w-64 shrink-0 border-l border-border flex flex-col overflow-hidden transition-colors"
          >
            <div className="flex items-center justify-between px-4 py-3 border-b border-border">
              <div>
                <p className="text-[13px] font-semibold text-foreground">Ideas</p>
                <p className="text-[11px] text-muted">No date yet. Drag onto a day.</p>
              </div>
              <button
                onClick={() => openCreate('')}
                title="New idea"
                aria-label="New idea"
                className="w-7 h-7 flex items-center justify-center rounded-full bg-foreground/10 hover:bg-hover text-foreground/70 hover:text-foreground cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto custom-scrollbar p-2 flex flex-col gap-1.5">
              {unscheduled.length === 0 ? (
                <p className="text-[12px] text-muted px-2 py-4 text-center">
                  Drop a post here to unschedule it, or add an idea with +.
                </p>
              ) : (
                unscheduled.map((entry) => (
                  <DraggableEntryCard
                    key={entry.id}
                    entry={entry}
                    onOpen={openEdit}
                    onDuplicate={handleDuplicate}
                    assigneeName={memberName(entry.assigned_to)}
                  />
                ))
              )}
            </div>
          </DropZone>
        )}

        <DragOverlay dropAnimation={null}>
          {activeEntry ? (
            <div className="w-[200px] text-left px-2 py-1.5 rounded-md bg-background border border-border shadow-xl rotate-1 cursor-grabbing">
              <EntryCardBody entry={activeEntry} />
            </div>
          ) : null}
        </DragOverlay>
      </DndContext>

      {/* ── Notice / undo toast ── */}
      {notice && (
        <div
          role={notice.tone === 'error' ? 'alert' : 'status'}
          className={cn(
            'fixed bottom-20 sm:bottom-5 left-1/2 -translate-x-1/2 z-[120] flex items-center gap-3 px-4 py-2.5 rounded-xl border shadow-xl text-[13px] animate-in fade-in slide-in-from-bottom-2',
            notice.tone === 'error'
              ? 'bg-background border-red-500/30 text-red-500'
              : 'bg-background border-border text-foreground'
          )}
        >
          {notice.text}
          {notice.undo && (
            <button onClick={notice.undo} className="font-semibold text-cta hover:underline cursor-pointer">
              Undo
            </button>
          )}
          <button onClick={() => setNotice(null)} aria-label="Dismiss" className="text-muted hover:text-foreground cursor-pointer">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* ── Creation / edit panel ── */}
      <CalendarEntryModal
        isOpen={modalDate !== null}
        date={modalDate ?? ''}
        entry={modalEntry}
        businessId={businessId}
        workspaceSlug={workspaceSlug}
        onClose={closeModal}
        onCreated={handleEntryCreated}
        onUpdated={handleEntryUpdated}
        onDelete={handleDeleteEntry}
      />
    </div>
  );
}
