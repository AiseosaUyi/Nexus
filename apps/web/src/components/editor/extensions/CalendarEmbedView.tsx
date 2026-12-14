'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { NodeViewWrapper, type NodeViewProps } from '@tiptap/react';
import { CalendarDays, Loader2, SlidersHorizontal } from 'lucide-react';
import { cn } from '@/lib/utils';
import { STATUS_CONFIG, STATUS_OPTIONS } from '@/lib/calendar/approval';
import { EMBED_RANGES, describeEmbed, parseEmbedAttrs, type CalendarEmbedAttrs } from '@/lib/calendar/embed';
import { getEmbedPosts, type EmbedPost } from '@/app/(dashboard)/w/[workspace_slug]/embed-actions';

type LoadResult =
  | { kind: 'error'; message: string }
  | { kind: 'ready'; posts: EmbedPost[]; slug: string; truncated: boolean };
type LoadState = { kind: 'loading' } | LoadResult;

function shortDate(date: string): string {
  const [y, m, d] = date.split('-').map(Number);
  return new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }).format(
    new Date(Date.UTC(y, m - 1, d))
  );
}

const controlClass =
  'bg-transparent border border-border rounded-md px-2 py-1 text-[12px] text-foreground/80 outline-none focus:border-foreground/40';

export default function CalendarEmbedView({ node, updateAttributes, editor, extension, selected }: NodeViewProps) {
  const attrs = parseEmbedAttrs(node.attrs);
  const businessId = (extension.options as { businessId?: string | null }).businessId ?? null;
  // Results are keyed by the query that produced them, so a filter change
  // shows "loading" until its own answer arrives.
  const queryKey = `${businessId}|${attrs.tag}|${attrs.status}|${attrs.range}`;
  const [result, setResult] = useState<{ key: string; value: LoadResult } | null>(null);
  const state: LoadState = result && result.key === queryKey ? result.value : { kind: 'loading' };
  const [editing, setEditing] = useState(false);
  const [tagDraft, setTagDraft] = useState(attrs.tag);
  const isEditable = editor.isEditable;

  // A collaborator may change the tag; keep the field in step.
  const [syncedTag, setSyncedTag] = useState(attrs.tag);
  if (syncedTag !== attrs.tag) {
    setSyncedTag(attrs.tag);
    setTagDraft(attrs.tag);
  }

  useEffect(() => {
    if (!businessId) return;
    let cancelled = false;
    const key = `${businessId}|${attrs.tag}|${attrs.status}|${attrs.range}`;
    getEmbedPosts(businessId, { tag: attrs.tag, status: attrs.status, range: attrs.range })
      .then((r) => {
        if (cancelled) return;
        setResult({
          key,
          value: r.ok ? { kind: 'ready', posts: r.posts, slug: r.workspaceSlug, truncated: r.truncated } : { kind: 'error', message: r.error },
        });
      })
      .catch(() => {
        if (!cancelled) setResult({ key, value: { kind: 'error', message: 'Could not load calendar posts.' } });
      });
    return () => {
      cancelled = true;
    };
  }, [businessId, attrs.tag, attrs.status, attrs.range]);

  const set = (patch: Partial<CalendarEmbedAttrs>) => updateAttributes(parseEmbedAttrs({ ...attrs, ...patch }));

  return (
    <NodeViewWrapper
      as="div"
      data-type="calendar-embed"
      contentEditable={false}
      className={cn(
        'my-3 rounded-xl border border-border/40 bg-background not-prose',
        selected && 'ring-2 ring-accent/40'
      )}
    >
      <div className="flex items-center justify-between gap-2 px-3 py-2 border-b border-border/20" data-drag-handle>
        <div className="flex items-center gap-2 min-w-0">
          <CalendarDays className="w-4 h-4 text-foreground/50 shrink-0" />
          <span className="text-[13px] font-semibold text-foreground">Content calendar</span>
          <span className="text-[12px] text-muted truncate">
            {describeEmbed(attrs, (s) => STATUS_CONFIG[s]?.label ?? s)}
          </span>
        </div>
        {isEditable && (
          <button
            type="button"
            onClick={() => setEditing((v) => !v)}
            aria-expanded={editing}
            className="inline-flex items-center gap-1 text-[12px] text-foreground/60 hover:text-foreground px-1.5 py-0.5 rounded hover:bg-hover"
          >
            <SlidersHorizontal className="w-3.5 h-3.5" /> Filter
          </button>
        )}
      </div>

      {isEditable && editing && (
        <div className="flex flex-wrap items-center gap-2 px-3 py-2 border-b border-border/20">
          <label className="flex items-center gap-1.5 text-[12px] text-muted">
            Range
            <select value={attrs.range} onChange={(e) => set({ range: e.target.value as CalendarEmbedAttrs['range'] })} className={controlClass}>
              {EMBED_RANGES.map((r) => (
                <option key={r.value} value={r.value}>
                  {r.label}
                </option>
              ))}
            </select>
          </label>
          <label className="flex items-center gap-1.5 text-[12px] text-muted">
            Status
            <select value={attrs.status} onChange={(e) => set({ status: e.target.value as CalendarEmbedAttrs['status'] })} className={controlClass}>
              <option value="">Any</option>
              {STATUS_OPTIONS.map((s) => (
                <option key={s.value} value={s.value}>
                  {s.label}
                </option>
              ))}
            </select>
          </label>
          <form
            className="flex items-center gap-1.5 text-[12px] text-muted"
            onSubmit={(e) => {
              e.preventDefault();
              set({ tag: tagDraft });
            }}
          >
            <label className="flex items-center gap-1.5">
              Tag
              <input
                value={tagDraft}
                onChange={(e) => setTagDraft(e.target.value)}
                onBlur={() => tagDraft !== attrs.tag && set({ tag: tagDraft })}
                placeholder="Any"
                maxLength={40}
                className={cn(controlClass, 'w-28')}
              />
            </label>
          </form>
        </div>
      )}

      <div className="px-1.5 py-1.5">
        {!businessId ? (
          <p className="px-1.5 py-2 text-[12px] text-muted">Open this page in its workspace to see calendar posts.</p>
        ) : state.kind === 'loading' ? (
          <p className="flex items-center gap-2 px-1.5 py-2 text-[12px] text-muted">
            <Loader2 className="w-3.5 h-3.5 animate-spin" /> Loading posts…
          </p>
        ) : state.kind === 'error' ? (
          <p role="alert" className="px-1.5 py-2 text-[12px] text-red-500">
            {state.message}
          </p>
        ) : state.posts.length === 0 ? (
          <p className="px-1.5 py-2 text-[12px] text-muted">No posts match.</p>
        ) : (
          <ul>
            {state.posts.map((p) => {
              const status = STATUS_CONFIG[p.status];
              return (
                <li key={p.entryId}>
                  <Link
                    href={`/w/${encodeURIComponent(state.slug)}/n/${p.nodeId}`}
                    className="flex items-center gap-3 px-1.5 py-1.5 rounded-md hover:bg-hover no-underline"
                  >
                    <span className="w-24 shrink-0 text-[12px] text-muted tabular-nums">{shortDate(p.date)}</span>
                    <span className="flex-1 min-w-0 truncate text-[13px] text-foreground">
                      {p.icon ? `${p.icon} ` : ''}
                      {p.title}
                    </span>
                    <span
                      className={cn(
                        'shrink-0 px-1.5 py-0.5 rounded text-[10px] font-semibold',
                        status ? `${status.bg} ${status.text}` : 'bg-foreground/[0.08] text-foreground/60'
                      )}
                    >
                      {status?.label ?? p.status}
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
        {state.kind === 'ready' && state.truncated && (
          <p className="px-1.5 pt-1 text-[11px] text-muted">Showing the first 50. Narrow the filter to see the rest.</p>
        )}
      </div>
    </NodeViewWrapper>
  );
}
