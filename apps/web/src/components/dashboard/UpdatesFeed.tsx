'use client';

// Inline review buttons for an in-review calendar post on the Updates page.
// Approve goes through approveCalendarEntries (same rules + email as the
// inbox); Request changes through updateCalendarEntry. Optimistic: the result
// shows at once and rolls back with an error message if the server refuses.

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { Check, Loader2, PenLine } from 'lucide-react';
import { cn } from '@/lib/utils';
import { STATUS_CONFIG } from '@/lib/calendar/approval';
import { approveCalendarEntries } from '@/app/(dashboard)/w/[workspace_slug]/inbox-actions';
import { updateCalendarEntry } from '@/app/(dashboard)/w/[workspace_slug]/actions';

type Outcome = 'approved' | 'changes_requested';

export function CalendarReviewButtons({ businessId, entryId }: { businessId: string; entryId: string }) {
  const router = useRouter();
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [pending, setPending] = useState<Outcome | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [, startTransition] = useTransition();

  const run = async (next: Outcome) => {
    setError(null);
    setPending(next);
    setOutcome(next);
    let failure: string | null = null;
    try {
      if (next === 'approved') {
        const r = await approveCalendarEntries(businessId, [entryId]);
        if (r.approved !== 1) failure = r.errors[0]?.error ?? 'Could not approve this post.';
      } else {
        const r = await updateCalendarEntry(entryId, { status: 'changes_requested' });
        if ('error' in r && r.error) failure = r.error;
      }
    } catch {
      failure = 'Something went wrong. Try again.';
    }
    setPending(null);
    if (failure) {
      setOutcome(null);
      setError(failure);
      return;
    }
    startTransition(() => router.refresh());
  };

  // Optimistic: show the result straight away; rolled back above on failure.
  if (outcome) {
    const s = STATUS_CONFIG[outcome];
    return (
      <span role="status" className={cn('inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-semibold', s.bg, s.text)}>
        {pending ? <Loader2 className="w-3 h-3 animate-spin" /> : <span className={cn('w-1.5 h-1.5 rounded-full', s.dot)} />}
        {outcome === 'approved' ? 'Approved' : 'Changes requested'}
      </span>
    );
  }

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => run('approved')}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[12px] font-semibold bg-cta text-cta-foreground hover:bg-cta/90 disabled:opacity-60 cursor-pointer"
        >
          <Check className="w-3 h-3" />
          Approve
        </button>
        <button
          type="button"
          onClick={() => run('changes_requested')}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[12px] font-semibold border border-border text-foreground/70 hover:text-foreground hover:bg-hover disabled:opacity-60 cursor-pointer"
        >
          <PenLine className="w-3 h-3" />
          Request changes
        </button>
      </div>
      {error && (
        <p role="alert" className="text-[12px] text-red-500">
          {error}
        </p>
      )}
    </div>
  );
}

export default CalendarReviewButtons;
