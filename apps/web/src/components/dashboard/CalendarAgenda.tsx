'use client';

// Phone layout for the content calendar: a vertical agenda of the visible
// range instead of the 7-column grid. Days with posts (plus today) get a
// sticky header; each post opens on tap and has a small action sheet (no drag
// on phones). Unscheduled posts are listed as Ideas at the end.

import { useEffect, useMemo, useState } from 'react';
import { CalendarX2, Inbox, MoreHorizontal, Plus, X } from 'lucide-react';
import { cn } from '@/lib/utils';
import { STATUS_CONFIG, STATUS_OPTIONS, type CalendarStatus } from '@/lib/calendar/approval';
import { entryTags, tagColor } from '@/lib/calendar/view';
import { agendaDayLabel, buildAgenda } from '@/lib/calendar/agenda';
import type { CalendarEntryWithNode } from './ContentCalendar';

type Change = { publish_date?: string | null; status?: CalendarStatus };

interface Props {
  /** Already filtered (ContentCalendar's `visible`). */
  entries: CalendarEntryWithNode[];
  rangeStart: string;
  rangeEnd: string;
  todayStr: string;
  memberName: (id?: string | null) => string | null;
  onOpen: (entry: CalendarEntryWithNode) => void;
  onMove: (entry: CalendarEntryWithNode, change: Change) => void;
  onCreate: (dateStr: string) => void;
}

function StatusPill({ status }: { status: string }) {
  const s = STATUS_CONFIG[status] ?? STATUS_CONFIG.draft;
  return (
    <span className={cn('inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-medium shrink-0', s.bg, s.text)}>
      <span className={cn('w-1.5 h-1.5 rounded-full', s.dot)} />
      {s.label}
    </span>
  );
}

function AgendaRow({
  entry,
  assigneeName,
  onOpen,
  onMenu,
}: {
  entry: CalendarEntryWithNode;
  assigneeName: string | null;
  onOpen: () => void;
  onMenu: () => void;
}) {
  const title = entry.node?.title || 'Untitled';
  const tags = entryTags(entry.platform);
  return (
    <li className="flex items-stretch border-b border-border/60 last:border-b-0">
      <button
        type="button"
        onClick={onOpen}
        className={cn(
          'flex-1 min-w-0 text-left px-4 py-3 active:bg-foreground/[0.06] cursor-pointer outline-none focus-visible:bg-foreground/[0.05]',
          tags[0] && cn('border-l-2', tagColor(tags[0]))
        )}
      >
        <div className="flex items-center gap-1.5 min-w-0">
          {entry.node?.icon && <span className="text-[13px] leading-none">{entry.node.icon}</span>}
          <span className="text-[14px] font-medium text-foreground truncate">{title}</span>
        </div>
        <div className="flex items-center gap-1.5 flex-wrap mt-1">
          <StatusPill status={entry.status} />
          {tags.map((t) => (
            <span key={t} className="text-[11px] text-muted">#{t}</span>
          ))}
          {assigneeName && <span className="text-[11px] text-muted truncate">· {assigneeName}</span>}
        </div>
      </button>
      <button
        type="button"
        onClick={onMenu}
        aria-label={`Actions for ${title}`}
        className="w-11 shrink-0 flex items-center justify-center text-muted hover:text-foreground active:bg-foreground/[0.06] cursor-pointer"
      >
        <MoreHorizontal className="w-4 h-4" />
      </button>
    </li>
  );
}

/** Bottom sheet with Move to…, Unschedule, and status changes for one post. */
function ActionSheet({
  entry,
  onClose,
  onMove,
}: {
  entry: CalendarEntryWithNode;
  onClose: () => void;
  onMove: (entry: CalendarEntryWithNode, change: Change) => void;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  const act = (change: Change) => {
    onMove(entry, change);
    onClose();
  };

  return (
    <div className="fixed inset-0 z-[110] flex items-end" role="dialog" aria-modal="true" aria-label="Post actions">
      <button type="button" aria-label="Close" onClick={onClose} className="absolute inset-0 bg-black/40 cursor-default" />
      <div className="relative w-full bg-background border-t border-border rounded-t-2xl shadow-xl p-4 mobile-safe-bottom animate-in slide-in-from-bottom-4 duration-150 max-h-[80vh] overflow-y-auto">
        <div className="flex items-center justify-between gap-3 mb-3">
          <p className="text-[14px] font-semibold text-foreground truncate">{entry.node?.title || 'Untitled'}</p>
          <button type="button" onClick={onClose} aria-label="Close" className="w-8 h-8 flex items-center justify-center rounded-full hover:bg-hover text-muted cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>

        <label className="flex items-center justify-between gap-3 px-3 py-2.5 rounded-xl border border-border text-[13px] text-foreground">
          Move to…
          <input
            type="date"
            defaultValue={entry.publish_date ?? ''}
            onChange={(e) => {
              const v = e.target.value;
              if (v && v !== entry.publish_date) act({ publish_date: v });
            }}
            className="bg-transparent text-[13px] text-foreground/80 outline-none"
          />
        </label>

        {entry.publish_date && (
          <button
            type="button"
            onClick={() => act({ publish_date: null })}
            className="mt-2 w-full flex items-center gap-2 px-3 py-2.5 rounded-xl border border-border text-[13px] text-foreground hover:bg-hover cursor-pointer"
          >
            <CalendarX2 className="w-4 h-4 text-muted" />
            Unschedule
          </button>
        )}

        <p className="mt-4 mb-1.5 px-1 text-[11px] font-semibold uppercase tracking-wider text-muted">Status</p>
        <div className="flex flex-col">
          {STATUS_OPTIONS.filter((s) => s.value !== entry.status).map((s) => (
            <button
              key={s.value}
              type="button"
              onClick={() => act({ status: s.value })}
              className="flex items-center gap-2 px-3 py-2.5 rounded-lg text-[13px] hover:bg-hover active:bg-hover text-left cursor-pointer"
            >
              <span className={cn('w-2 h-2 rounded-full', s.dot)} />
              <span className={s.text}>{s.label}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

export default function CalendarAgenda({
  entries,
  rangeStart,
  rangeEnd,
  todayStr,
  memberName,
  onOpen,
  onMove,
  onCreate,
}: Props) {
  const agenda = useMemo(
    () => buildAgenda(entries, { rangeStart, rangeEnd, todayStr }),
    [entries, rangeStart, rangeEnd, todayStr]
  );
  const [menuId, setMenuId] = useState<string | null>(null);
  const menuEntry = menuId ? entries.find((e) => e.id === menuId) ?? null : null;
  const hasPosts = agenda.days.some((d) => d.entries.length > 0);

  return (
    <div className="flex flex-col pb-28">
      {agenda.days.map((day) => (
        <section key={day.date} aria-label={agendaDayLabel(day.date, todayStr)}>
          <h2
            className={cn(
              'sticky top-0 z-10 flex items-center justify-between px-4 py-2 border-b border-border bg-background text-[12px] font-semibold',
              day.isToday ? 'text-foreground' : 'text-foreground/60'
            )}
          >
            <span className="flex items-center gap-2">
              {day.isToday && <span className="w-1.5 h-1.5 rounded-full bg-cta" aria-hidden />}
              {agendaDayLabel(day.date, todayStr)}
            </span>
            <button
              type="button"
              onClick={() => onCreate(day.date)}
              aria-label={`Add a post on ${day.date}`}
              className="w-7 h-7 -mr-1.5 flex items-center justify-center rounded-full text-muted hover:text-foreground hover:bg-hover cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
          </h2>
          {day.entries.length === 0 ? (
            <p className="px-4 py-3 text-[12px] text-muted border-b border-border/60">Nothing planned today.</p>
          ) : (
            <ul>
              {day.entries.map((entry) => (
                <AgendaRow
                  key={entry.id}
                  entry={entry}
                  assigneeName={memberName(entry.assigned_to)}
                  onOpen={() => onOpen(entry)}
                  onMenu={() => setMenuId(entry.id)}
                />
              ))}
            </ul>
          )}
        </section>
      ))}

      {!hasPosts && (
        <p className="px-4 py-6 text-[13px] text-muted text-center">No posts in this period.</p>
      )}

      <section aria-label="Ideas" className="mt-4">
        <h2 className="sticky top-0 z-10 flex items-center gap-2 px-4 py-2 border-y border-border bg-background text-[12px] font-semibold text-foreground/60">
          <Inbox className="w-3.5 h-3.5" aria-hidden />
          Ideas
          {agenda.ideas.length > 0 && <span className="text-muted font-normal">{agenda.ideas.length}</span>}
        </h2>
        {agenda.ideas.length === 0 ? (
          <p className="px-4 py-3 text-[12px] text-muted">No ideas yet. Unschedule a post to park it here.</p>
        ) : (
          <ul>
            {agenda.ideas.map((entry) => (
              <AgendaRow
                key={entry.id}
                entry={entry}
                assigneeName={memberName(entry.assigned_to)}
                onOpen={() => onOpen(entry)}
                onMenu={() => setMenuId(entry.id)}
              />
            ))}
          </ul>
        )}
      </section>

      <button
        type="button"
        onClick={() => onCreate(todayStr)}
        className="fixed right-4 bottom-[calc(1.25rem+env(safe-area-inset-bottom))] z-[100] flex items-center gap-1.5 pl-3.5 pr-4 py-2.5 rounded-full bg-cta text-cta-foreground text-[13px] font-semibold shadow-xl hover:bg-cta/90 cursor-pointer"
      >
        <Plus className="w-4 h-4" />
        New post
      </button>

      {menuEntry && <ActionSheet entry={menuEntry} onClose={() => setMenuId(null)} onMove={onMove} />}
    </div>
  );
}
