'use client';

// Shows who approves posts on this calendar, and lets workspace admins change it.
// Approvers get an email when a post moves to In review; only they can approve
// a post or send it back, and (once any are set) posts must be approved before
// they can be scheduled or published.

import { useEffect, useRef, useState, useTransition } from 'react';
import { ShieldCheck } from 'lucide-react';
import { getCalendarTeam, setCalendarApprovers } from '@/app/(dashboard)/w/[workspace_slug]/actions';

export default function CalendarApprovers({ businessId }: { businessId: string }) {
  const [members, setMembers] = useState<{ id: string; name: string }[]>([]);
  const [approverIds, setApproverIds] = useState<string[]>([]);
  const [draft, setDraft] = useState<string[]>([]);
  const [isAdmin, setIsAdmin] = useState(false);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const boxRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let alive = true;
    getCalendarTeam(businessId).then((t) => {
      if (!alive) return;
      setMembers(t.members);
      setApproverIds(t.approverIds);
      setIsAdmin(t.isAdmin);
    });
    return () => { alive = false; };
  }, [businessId]);

  useEffect(() => {
    if (!open) return;
    const h = (e: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', h);
    return () => document.removeEventListener('mousedown', h);
  }, [open]);

  const names = approverIds
    .map((id) => members.find((m) => m.id === id)?.name)
    .filter(Boolean)
    .join(', ');

  const save = () => {
    setError(null);
    startTransition(async () => {
      const res = await setCalendarApprovers(businessId, draft);
      if ('error' in res && res.error) {
        setError(res.error);
        return;
      }
      setApproverIds(draft);
      setOpen(false);
    });
  };

  return (
    <div className="relative" ref={boxRef}>
      <button
        type="button"
        disabled={!isAdmin}
        onClick={() => {
          setDraft(approverIds);
          setOpen((v) => !v);
        }}
        className="flex items-center gap-1.5 px-2 py-1 rounded-md text-[12px] text-muted hover:text-foreground hover:bg-hover disabled:hover:bg-transparent disabled:cursor-default cursor-pointer transition-colors"
        title={isAdmin ? 'Choose who approves posts' : undefined}
      >
        <ShieldCheck className="w-3.5 h-3.5" />
        <span>
          Approvers: <span className="text-foreground">{names || 'workspace admins'}</span>
        </span>
      </button>

      {open && (
        <div className="absolute left-0 top-full mt-1 z-[110] w-64 bg-background border border-border rounded-xl shadow-popover p-2 space-y-1">
          <p className="px-1 pb-1 text-[12px] text-muted">
            Approvers get an email when a post is ready, and posts need their yes before they&apos;re scheduled.
          </p>
          {members.map((m) => {
            const on = draft.includes(m.id);
            return (
              <label key={m.id} className="flex items-center gap-2 px-1 py-1 rounded-md hover:bg-hover text-[13px] cursor-pointer">
                <input
                  type="checkbox"
                  checked={on}
                  onChange={() => setDraft(on ? draft.filter((x) => x !== m.id) : [...draft, m.id])}
                />
                {m.name}
              </label>
            );
          })}
          {error && <p className="px-1 text-[12px] text-red-500">{error}</p>}
          <button
            type="button"
            onClick={save}
            disabled={isPending}
            className="w-full mt-1 px-2 py-1.5 rounded-lg bg-foreground text-background text-[12px] font-medium cursor-pointer disabled:opacity-60"
          >
            Save approvers
          </button>
        </div>
      )}
    </div>
  );
}
