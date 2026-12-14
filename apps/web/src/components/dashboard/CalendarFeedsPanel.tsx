'use client';

// Share the content calendar outside Nexus: an iCal subscription URL (Google,
// Apple, Outlook) or a read-only web link. Create (URL shown once), list,
// revoke. Meant to sit in a small dialog opened from the calendar header.

import { useEffect, useState, useTransition } from 'react';
import { CalendarPlus, Check, Copy, Globe, Loader2 } from 'lucide-react';
import { cn } from '@/lib/utils';
import { STATUS_OPTIONS, type CalendarStatus } from '@/lib/calendar/approval';
import { describeFeedFilters, type FeedKind } from '@/lib/calendar/feeds';
import { createFeed, listFeeds, revokeFeed, type FeedSummary } from '@/app/(dashboard)/w/[workspace_slug]/feed-actions';

interface CalendarFeedsPanelProps {
  businessId: string;
}

const KIND_COPY: Record<FeedKind, { label: string; icon: typeof Globe }> = {
  ical: { label: 'Calendar feed', icon: CalendarPlus },
  share: { label: 'Web link', icon: Globe },
};

const FILTERABLE_STATUSES = STATUS_OPTIONS.filter((s) => s.value !== 'cancelled' && s.value !== 'draft');

function fmt(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

export default function CalendarFeedsPanel({ businessId }: CalendarFeedsPanelProps) {
  const [feeds, setFeeds] = useState<FeedSummary[]>([]);
  const [canManage, setCanManage] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  // Create form
  const [kind, setKind] = useState<FeedKind>('ical');
  const [label, setLabel] = useState('');
  const [statuses, setStatuses] = useState<CalendarStatus[]>([]);
  const [tags, setTags] = useState('');
  const [includeDrafts, setIncludeDrafts] = useState(false);

  // The one-time URL
  const [created, setCreated] = useState<{ url: string; kind: FeedKind } | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let cancelled = false;
    listFeeds(businessId).then((r) => {
      if (cancelled) return;
      if (r.ok) {
        setFeeds(r.feeds);
        setCanManage(r.canManage);
      } else {
        setError(r.error);
      }
      setLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [businessId]);

  const copy = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      setError('Could not copy. Select the link and copy it by hand.');
    }
  };

  const toggleStatus = (s: CalendarStatus) =>
    setStatuses((prev) => (prev.includes(s) ? prev.filter((x) => x !== s) : [...prev, s]));

  const create = () => {
    setError(null);
    startTransition(async () => {
      const r = await createFeed({
        businessId,
        kind,
        label: label.trim() || null,
        filters: { statuses, tags: tags.split(',').map((t) => t.trim()).filter(Boolean) },
        includeDrafts,
      });
      if (!r.ok) {
        setError(r.error);
        return;
      }
      setCreated({ url: r.url, kind });
      setFeeds((prev) => [r.feed, ...prev]);
      setLabel('');
      await copy(r.url);
    });
  };

  const revoke = (id: string) => {
    setError(null);
    startTransition(async () => {
      const r = await revokeFeed(id);
      if (!r.ok) {
        setError(r.error);
        return;
      }
      setFeeds((prev) => prev.map((f) => (f.id === id ? { ...f, revokedAt: new Date().toISOString() } : f)));
    });
  };

  if (loading) {
    return (
      <div className="flex items-center gap-2 text-[13px] text-muted py-3">
        <Loader2 className="w-4 h-4 animate-spin" /> Loading shared links…
      </div>
    );
  }

  const inputClass =
    'w-full bg-transparent border border-border rounded-lg px-2.5 py-1.5 text-[13px] text-foreground outline-none focus:border-foreground/40';

  return (
    <div className="space-y-5">
      {error && <p role="alert" className="text-[12px] text-red-500">{error}</p>}

      {created && (
        <div className="rounded-lg border border-border/30 p-3 space-y-2">
          <div className="flex items-center gap-2">
            <input
              readOnly
              value={created.url}
              onFocus={(e) => e.currentTarget.select()}
              className="flex-1 min-w-0 bg-transparent text-[12px] text-foreground/80 outline-none"
              aria-label="Shared link"
            />
            <button
              type="button"
              onClick={() => copy(created.url)}
              className="inline-flex items-center gap-1 text-[12px] text-foreground/70 hover:text-foreground shrink-0"
            >
              {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
              {copied ? 'Copied' : 'Copy'}
            </button>
          </div>
          <p className="text-[11px] text-muted">
            Copy it now: for security it can’t be shown again. Anyone with the link can see post titles, dates, statuses and tags.
          </p>
          {created.kind === 'ical' && (
            <p className="text-[11px] text-muted">
              Add to Google Calendar: Other calendars → From URL, then paste the link. Apple Calendar: File → New calendar subscription.
              Calendar apps refresh every few hours.
            </p>
          )}
        </div>
      )}

      {canManage && (
        <div className="space-y-3">
          <div className="flex gap-1 p-0.5 rounded-lg border border-border w-fit" role="radiogroup" aria-label="Link type">
            {(Object.keys(KIND_COPY) as FeedKind[]).map((k) => {
              const Icon = KIND_COPY[k].icon;
              return (
                <button
                  key={k}
                  type="button"
                  role="radio"
                  aria-checked={kind === k}
                  onClick={() => setKind(k)}
                  className={cn(
                    'inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[12px] font-medium transition-colors',
                    kind === k ? 'bg-foreground/10 text-foreground' : 'text-foreground/60 hover:text-foreground'
                  )}
                >
                  <Icon className="w-3.5 h-3.5" /> {KIND_COPY[k].label}
                </button>
              );
            })}
          </div>
          <p className="text-[12px] text-muted">
            {kind === 'ical'
              ? 'Subscribe from Google Calendar, Apple Calendar or Outlook. Posts show as all-day events.'
              : 'A read-only month view anyone with the link can open. No account needed.'}
          </p>

          <label className="block space-y-1">
            <span className="text-[12px] font-medium text-foreground/80">Name (optional)</span>
            <input value={label} onChange={(e) => setLabel(e.target.value)} maxLength={80} placeholder="e.g. For the client" className={inputClass} />
          </label>

          <fieldset className="space-y-1">
            <legend className="text-[12px] font-medium text-foreground/80">Statuses</legend>
            <div className="flex flex-wrap gap-1.5">
              {FILTERABLE_STATUSES.map((s) => (
                <button
                  key={s.value}
                  type="button"
                  aria-pressed={statuses.includes(s.value)}
                  onClick={() => toggleStatus(s.value)}
                  className={cn(
                    'px-2 py-0.5 rounded-full border text-[11px] font-medium transition-colors',
                    statuses.includes(s.value) ? `${s.bg} ${s.text} border-transparent` : 'border-border text-foreground/60 hover:text-foreground'
                  )}
                >
                  {s.label}
                </button>
              ))}
            </div>
            <p className="text-[11px] text-muted">None selected means all. Cancelled posts are never shared.</p>
          </fieldset>

          <label className="block space-y-1">
            <span className="text-[12px] font-medium text-foreground/80">Tags (optional)</span>
            <input value={tags} onChange={(e) => setTags(e.target.value)} placeholder="e.g. LinkedIn, Blog" className={inputClass} />
          </label>

          <label className="flex items-center gap-2 text-[12px] text-foreground/80">
            <input type="checkbox" checked={includeDrafts} onChange={(e) => setIncludeDrafts(e.target.checked)} />
            Include drafts
          </label>

          <button
            type="button"
            onClick={create}
            disabled={pending}
            className="inline-flex items-center gap-1.5 rounded-md bg-cta text-cta-foreground px-3 py-1.5 text-[12px] font-semibold disabled:opacity-50"
          >
            {pending && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            Create link
          </button>
        </div>
      )}

      <div className="space-y-2">
        <h4 className="text-[12px] font-semibold text-foreground/80">Shared links</h4>
        {feeds.length === 0 ? (
          <p className="text-[12px] text-muted">
            Nothing shared yet.{canManage ? '' : ' Editors and admins can share the calendar.'}
          </p>
        ) : (
          <ul className="space-y-1.5">
            {feeds.map((f) => {
              const active = !f.revokedAt;
              return (
                <li key={f.id} className="flex items-start justify-between gap-3 text-[12px]">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="font-medium text-foreground truncate">{f.label || KIND_COPY[f.kind].label}</span>
                      {f.label && <span className="text-muted shrink-0">· {KIND_COPY[f.kind].label}</span>}
                      {!active && <span className="px-1.5 rounded text-red-400 bg-red-500/10 font-semibold shrink-0">Off</span>}
                    </div>
                    <p className="text-muted truncate">
                      {describeFeedFilters(f.filters, f.includeDrafts)} · created {fmt(f.createdAt)}
                      {f.lastUsedAt && ` · last opened ${fmt(f.lastUsedAt)}`}
                    </p>
                  </div>
                  {canManage && active && (
                    <button
                      type="button"
                      onClick={() => revoke(f.id)}
                      disabled={pending}
                      className="text-red-400 hover:text-red-500 disabled:opacity-50 shrink-0"
                    >
                      Turn off
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
