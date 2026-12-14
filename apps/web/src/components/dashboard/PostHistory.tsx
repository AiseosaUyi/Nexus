'use client';

// Compact newest-first history for one calendar post: "Aise approved · Dec 14, 10:02".
// Loads on mount via getPostHistory (history-actions.ts). Meant to sit inside a
// collapsible <details> in CalendarEntryModal, so it only mounts when opened
// if the parent renders it conditionally.

import { useEffect, useState } from 'react';
import { CalendarClock, CheckCircle2, GitPullRequestArrow, Mail, MessageSquare, PenLine, Plus } from 'lucide-react';
import { formatHistoryTime, type HistoryEvent, type HistoryEventKind } from '@/lib/calendar/history';
import { getPostHistory } from '@/app/(dashboard)/w/[workspace_slug]/history-actions';

const ICON: Record<HistoryEventKind, typeof Plus> = {
  created: Plus,
  approved: CheckCircle2,
  moved: CalendarClock,
  notified: Mail,
  commented: MessageSquare,
  suggested: PenLine,
  suggestion_resolved: GitPullRequestArrow,
};

export default function PostHistory({ entryId }: { entryId: string }) {
  const [state, setState] = useState<{ entryId: string; events: HistoryEvent[] | null; error: string | null }>({
    entryId,
    events: null,
    error: null,
  });

  useEffect(() => {
    let cancelled = false;
    getPostHistory(entryId).then((res) => {
      if (cancelled) return;
      setState({ entryId, events: res.error ? [] : res.events, error: res.error ? 'Could not load history.' : null });
    });
    return () => {
      cancelled = true;
    };
  }, [entryId]);

  const events = state.entryId === entryId ? state.events : null;

  if (events === null) return <p className="text-[12px] text-foreground/40 py-1">Loading…</p>;
  if (state.error) return <p role="alert" className="text-[12px] text-red-400 py-1">{state.error}</p>;
  if (events.length === 0) return <p className="text-[12px] text-foreground/40 py-1">No history yet</p>;

  return (
    <ol className="space-y-1.5 py-1" aria-label="Post history">
      {events.map((e) => {
        const Icon = ICON[e.kind];
        return (
          <li key={e.id} className="flex items-start gap-2 text-[12px] leading-snug">
            <Icon className="w-3.5 h-3.5 mt-px shrink-0 text-foreground/35" strokeWidth={1.8} aria-hidden="true" />
            <span className="min-w-0 text-foreground/70">
              {e.actorName && <span className="font-medium text-foreground">{e.actorName} </span>}
              {e.actorName ? e.text : e.text.charAt(0).toUpperCase() + e.text.slice(1)}
              <span className="text-foreground/35 tabular-nums">
                {' · '}
                <time dateTime={e.at}>{formatHistoryTime(e.at)}</time>
              </span>
            </span>
          </li>
        );
      })}
    </ol>
  );
}
