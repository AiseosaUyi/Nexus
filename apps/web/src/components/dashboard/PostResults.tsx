'use client';

// Results for one published post: a compact form per channel (the post's tags,
// plus "All channels"), each field saved on blur. Mounted in the calendar
// entry panel's Results section. Data: results-actions.ts (migration 42).

import { useCallback, useEffect, useMemo, useState } from 'react';
import { Check, Loader2 } from 'lucide-react';
import { cn } from '@/lib/utils';
import { entryTags } from '@/lib/calendar/view';
import {
  METRIC_KEYS,
  METRIC_LABELS,
  combineEntryResults,
  engagement,
  engagementRate,
  formatCount,
  formatRate,
  parseMetricInput,
  type MetricKey,
} from '@/lib/calendar/results';
import { getResults, saveResult, type PostResultRow } from '@/app/(dashboard)/w/[workspace_slug]/results-actions';

type Field = MetricKey | 'url';
type FieldState = 'saving' | 'saved' | 'error';

const ALL = ''; // key for the "all channels" row (channel null)

interface Props {
  entryId: string;
  /** The entry's comma-separated tags (calendar_entries.platform). */
  platform: string | null;
  status: string;
  publishDate: string | null;
  /** Show even when the post isn't published or past. */
  force?: boolean;
  className?: string;
}

/** Published, or dated before today (local). */
export function shouldShowResults(status: string, publishDate: string | null, today = new Date()): boolean {
  if (status === 'published') return true;
  if (status === 'cancelled' || !publishDate) return false;
  const t = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
  return publishDate < t;
}

const keyOf = (channel: string | null) => (channel === null ? ALL : channel.toLowerCase());

function draftFrom(row: PostResultRow | undefined): Record<Field, string> {
  const d = { url: row?.url ?? '' } as Record<Field, string>;
  for (const k of METRIC_KEYS) d[k] = typeof row?.[k] === 'number' ? String(row[k]) : '';
  return d;
}

export default function PostResults({ entryId, platform, status, publishDate, force, className }: Props) {
  const visible = force || shouldShowResults(status, publishDate);
  const tags = useMemo(() => entryTags(platform), [platform]);

  const [rows, setRows] = useState<Map<string, PostResultRow>>(new Map());
  const [canEdit, setCanEdit] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string>(tags.length ? tags[0].toLowerCase() : ALL);
  const [draft, setDraft] = useState<Record<Field, string>>(draftFrom(undefined));
  const [fieldState, setFieldState] = useState<Partial<Record<Field, FieldState>>>({});

  const channels = useMemo(() => {
    const list: { key: string; label: string; channel: string | null }[] = tags.map((t) => ({
      key: t.toLowerCase(),
      label: t,
      channel: t,
    }));
    // Channels an agent recorded that aren't tags (any more) still show.
    for (const r of rows.values()) {
      if (r.channel !== null && !list.some((c) => c.key === keyOf(r.channel))) {
        list.push({ key: keyOf(r.channel), label: r.channel, channel: r.channel });
      }
    }
    list.push({ key: ALL, label: 'All channels', channel: null });
    return list;
  }, [tags, rows]);

  const load = useCallback(async () => {
    const res = await getResults(entryId);
    setLoading(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setError(null);
    setCanEdit(res.canEdit);
    setRows(new Map(res.results.map((r) => [keyOf(r.channel), r])));
  }, [entryId]);

  useEffect(() => {
    if (visible) void load();
  }, [visible, load]);

  // Reset the form when switching channel or when a row first appears
  // (adjusting state during render, not in an effect).
  const current = rows.get(selected);
  const formKey = `${selected}:${current?.id ?? 'new'}`;
  const [shownKey, setShownKey] = useState(formKey);
  if (shownKey !== formKey) {
    setShownKey(formKey);
    setDraft(draftFrom(current));
    setFieldState({});
  }

  if (!visible) return null;

  const channel = channels.find((c) => c.key === selected) ?? channels[channels.length - 1];
  const combined = combineEntryResults([...rows.values()]);
  const hasAny = rows.size > 0;

  async function commit(field: Field) {
    const raw = draft[field];
    let value: number | string | null;
    if (field === 'url') {
      value = raw.trim() || null;
      if ((current?.url ?? null) === value) return;
    } else {
      const parsed = parseMetricInput(raw);
      if (parsed === 'invalid') {
        setFieldState((s) => ({ ...s, [field]: 'error' }));
        return;
      }
      value = parsed;
      if ((current?.[field] ?? null) === value) {
        setDraft((d) => ({ ...d, [field]: value === null ? '' : String(value) }));
        return;
      }
    }
    setFieldState((s) => ({ ...s, [field]: 'saving' }));
    const res = await saveResult(entryId, channel.channel, { [field]: value });
    if (!res.ok) {
      setError(res.error);
      setFieldState((s) => ({ ...s, [field]: 'error' }));
      return;
    }
    setError(null);
    setRows((prev) => new Map(prev).set(keyOf(res.result.channel), res.result));
    setFieldState((s) => ({ ...s, [field]: 'saved' }));
  }

  const liveMetrics = Object.fromEntries(
    METRIC_KEYS.map((k) => {
      const p = parseMetricInput(draft[k]);
      return [k, typeof p === 'number' ? p : null];
    }),
  );
  const channelRate = engagementRate(liveMetrics);

  return (
    <div className={cn('space-y-3', className)}>
      {loading ? (
        <div className="flex items-center gap-2 text-[13px] text-muted py-2">
          <Loader2 className="w-4 h-4 animate-spin" /> Loading results…
        </div>
      ) : (
        <>
          {hasAny && (
            <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1 text-[12px] text-muted">
              <span>
                <span className="text-foreground font-semibold">{formatCount(engagement(combined))}</span> engagements
              </span>
              <span>
                <span className="text-foreground font-semibold">{formatRate(engagementRate(combined))}</span> rate
              </span>
              {combined.reach !== null && (
                <span>
                  <span className="text-foreground font-semibold">{formatCount(combined.reach)}</span> reach
                </span>
              )}
            </div>
          )}

          <div role="tablist" aria-label="Channel" className="flex flex-wrap gap-1">
            {channels.map((c) => {
              const row = rows.get(c.key);
              return (
                <button
                  key={c.key || 'all'}
                  type="button"
                  role="tab"
                  aria-selected={c.key === selected}
                  onClick={() => setSelected(c.key)}
                  className={cn(
                    'inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-[12px] border transition-colors',
                    c.key === selected
                      ? 'border-foreground/30 bg-foreground/[0.06] text-foreground font-semibold'
                      : 'border-border/40 text-foreground/70 hover:bg-hover',
                  )}
                >
                  {c.label}
                  {row && <span className="text-[11px] text-muted font-normal">{formatRate(engagementRate(row))}</span>}
                </button>
              );
            })}
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            {METRIC_KEYS.map((k) => (
              <label key={k} className="block">
                <span className="flex items-center gap-1 text-[11px] text-muted mb-0.5">
                  {METRIC_LABELS[k]}
                  <FieldMark state={fieldState[k]} />
                </span>
                <input
                  inputMode="numeric"
                  value={draft[k]}
                  disabled={!canEdit}
                  placeholder="—"
                  onChange={(e) => {
                    const v = e.target.value;
                    setDraft((d) => ({ ...d, [k]: v }));
                    if (fieldState[k] === 'error') setFieldState((s) => ({ ...s, [k]: undefined }));
                  }}
                  onBlur={() => void commit(k)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                  }}
                  aria-invalid={fieldState[k] === 'error'}
                  className={cn(
                    'w-full rounded-md border bg-transparent px-2 py-1 text-[13px] tabular-nums text-foreground outline-none focus:border-foreground/40 disabled:opacity-60',
                    fieldState[k] === 'error' ? 'border-red-400' : 'border-border/40',
                  )}
                />
              </label>
            ))}
          </div>

          <label className="block">
            <span className="flex items-center gap-1 text-[11px] text-muted mb-0.5">
              Link to the post
              <FieldMark state={fieldState.url} />
            </span>
            <input
              type="url"
              value={draft.url}
              disabled={!canEdit}
              placeholder="https://"
              onChange={(e) => {
                const v = e.target.value;
                setDraft((d) => ({ ...d, url: v }));
              }}
              onBlur={() => void commit('url')}
              className="w-full rounded-md border border-border/40 bg-transparent px-2 py-1 text-[13px] text-foreground outline-none focus:border-foreground/40 disabled:opacity-60"
            />
          </label>

          <p className="text-[12px] text-muted">
            {channel.label}: engagement rate{' '}
            <span className="text-foreground font-semibold">{formatRate(channelRate)}</span>
            <span className="ml-1">(likes, comments, shares and saves over reach, or impressions)</span>
          </p>

          {channel.channel === null && tags.length > 0 && (
            <p className="text-[11px] text-muted">An all-channels total replaces the per-channel numbers in reports.</p>
          )}
          {!canEdit && <p className="text-[11px] text-muted">Only editors and admins can add results.</p>}
          {current?.source === 'mcp' && <p className="text-[11px] text-muted">Recorded by an agent.</p>}
          {error && (
            <p role="alert" className="text-[12px] text-red-500">
              {error}
            </p>
          )}
        </>
      )}
    </div>
  );
}

function FieldMark({ state }: { state?: FieldState }) {
  if (state === 'saving') return <Loader2 aria-label="Saving" className="w-3 h-3 animate-spin" />;
  if (state === 'saved') return <Check aria-label="Saved" className="w-3 h-3 text-green-500" />;
  if (state === 'error') return <span className="text-red-500">Check this number</span>;
  return null;
}
