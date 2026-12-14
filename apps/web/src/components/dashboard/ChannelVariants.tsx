'use client';

// Per-channel versions of a post: a tab per channel, a caption box with a live
// count against the channel's limit, "Start from post", and a generic preview
// card (no real brand marks) that clamps text the way that feed does.
// Saves are debounced; switching tabs flushes the pending save.

import { useEffect, useMemo, useRef, useState } from 'react';
import { useDebouncedCallback } from 'use-debounce';
import { Image as ImageIcon, Loader2, Plus, Wand2, X } from 'lucide-react';
import { cn } from '@/lib/utils';
import { CHANNEL_INFO, CHANNELS, checkVariant, type Channel } from '@/lib/calendar/channels';
import {
  deleteVariant,
  getPostText,
  listVariants,
  saveVariant,
} from '@/app/(dashboard)/w/[workspace_slug]/variant-actions';

interface ChannelVariantsProps {
  entryId: string;
  /** The post's text. When omitted, "Start from post" reads it from the page. */
  postText?: string;
  /** Shown on the preview cards. */
  workspaceName?: string;
}

type Draft = { text: string; mediaNote: string };

const MEDIA_ASPECT: Record<Channel, string | null> = {
  instagram: 'aspect-square',
  tiktok: 'aspect-[9/16] max-h-[320px]',
  x: 'aspect-video',
  threads: 'aspect-[4/5] max-h-[280px]',
  linkedin: 'aspect-video',
  facebook: 'aspect-video',
  blog: 'aspect-[2/1]',
  newsletter: null,
};

export default function ChannelVariants({ entryId, postText, workspaceName = 'Your workspace' }: ChannelVariantsProps) {
  const [drafts, setDrafts] = useState<Partial<Record<Channel, Draft>>>({});
  const [order, setOrder] = useState<Channel[]>([]);
  const [active, setActive] = useState<Channel | null>(null);
  const [canEdit, setCanEdit] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved'>('idle');
  const [showAdd, setShowAdd] = useState(false);
  const [filling, setFilling] = useState(false);
  const addRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    // Mount with key={entryId} so a different post starts from a fresh state.
    let cancelled = false;
    listVariants(entryId).then((r) => {
      if (cancelled) return;
      if (r.ok) {
        const next: Partial<Record<Channel, Draft>> = {};
        for (const v of r.variants) next[v.channel] = { text: v.text, mediaNote: v.media_note ?? '' };
        const chans = r.variants.map((v) => v.channel);
        setDrafts(next);
        setOrder(chans);
        setActive(chans[0] ?? null);
        setCanEdit(r.canEdit);
      } else {
        setError(r.error);
      }
      setLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [entryId]);

  useEffect(() => {
    if (!showAdd) return;
    const onDown = (e: MouseEvent) => {
      if (addRef.current && !addRef.current.contains(e.target as Node)) setShowAdd(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [showAdd]);

  const persist = async (channel: Channel, d: Draft) => {
    setSaveState('saving');
    const r = await saveVariant(entryId, channel, d.text, d.mediaNote);
    if (r.ok) {
      setSaveState('saved');
      setError(null);
    } else {
      setSaveState('idle');
      setError(r.error);
    }
  };
  const debouncedPersist = useDebouncedCallback(persist, 800);

  // Don't lose a pending save when the panel closes.
  useEffect(() => () => {
    debouncedPersist.flush();
  }, [debouncedPersist]);

  const edit = (channel: Channel, patch: Partial<Draft>) => {
    const next = { text: '', mediaNote: '', ...drafts[channel], ...patch };
    setDrafts((prev) => ({ ...prev, [channel]: next }));
    debouncedPersist(channel, next);
  };

  const switchTo = (c: Channel) => {
    debouncedPersist.flush();
    setActive(c);
  };

  const add = async (c: Channel) => {
    setShowAdd(false);
    debouncedPersist.flush();
    const d = { text: '', mediaNote: '' };
    setDrafts((prev) => ({ ...prev, [c]: d }));
    setOrder((prev) => [...prev, c]);
    setActive(c);
    await persist(c, d);
  };

  const remove = async (c: Channel) => {
    debouncedPersist.cancel();
    const r = await deleteVariant(entryId, c);
    if (!r.ok) return setError(r.error);
    const rest = order.filter((x) => x !== c);
    setOrder(rest);
    setDrafts((prev) => {
      const next = { ...prev };
      delete next[c];
      return next;
    });
    setActive(rest[0] ?? null);
  };

  const startFromPost = async () => {
    if (!active) return;
    let text = postText;
    if (text === undefined) {
      setFilling(true);
      const r = await getPostText(entryId);
      setFilling(false);
      if (!r.ok) return setError(r.error);
      text = r.text;
    }
    if (!text.trim()) return setError('The post has no text yet.');
    const cur = drafts[active]?.text ?? '';
    if (cur.trim() && !window.confirm('Replace this version with the post’s text?')) return;
    edit(active, { text });
  };

  const available = CHANNELS.filter((c) => !order.includes(c));
  const draft = active ? drafts[active] : undefined;
  const check = useMemo(() => (active && draft ? checkVariant(active, draft.text) : null), [active, draft]);

  if (loading) {
    return (
      <div className="flex items-center gap-2 py-2 text-[13px] text-muted">
        <Loader2 className="w-3.5 h-3.5 animate-spin" /> Loading
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {/* Tabs */}
      <div className="flex flex-wrap items-center gap-1" role="tablist" aria-label="Channels">
        {order.map((c) => (
          <button
            key={c}
            role="tab"
            aria-selected={active === c}
            onClick={() => switchTo(c)}
            className={cn(
              'px-2.5 py-1 rounded-lg text-[12px] font-medium transition-colors cursor-pointer',
              active === c ? 'bg-foreground/10 text-foreground' : 'text-foreground/60 hover:text-foreground hover:bg-hover'
            )}
          >
            {CHANNEL_INFO[c].label}
            {drafts[c] && checkVariant(c, drafts[c]!.text).over && <span className="ml-1 text-red-500" aria-label="over the limit">•</span>}
          </button>
        ))}
        {canEdit && available.length > 0 && (
          <div className="relative" ref={addRef}>
            <button
              onClick={() => setShowAdd((v) => !v)}
              aria-expanded={showAdd}
              className="flex items-center gap-1 px-2 py-1 rounded-lg text-[12px] text-muted hover:text-foreground hover:bg-hover transition-colors cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              {order.length === 0 ? 'Add a channel' : 'Add'}
            </button>
            {showAdd && (
              <div className="absolute left-0 top-full mt-1 z-[110] w-[180px] p-1.5 bg-background border border-border rounded-xl shadow-popover animate-in fade-in zoom-in-95 duration-100">
                {available.map((c) => (
                  <button
                    key={c}
                    onClick={() => add(c)}
                    className="w-full text-left px-2 py-1.5 rounded-lg text-[13px] text-foreground/80 hover:bg-hover cursor-pointer transition-colors"
                  >
                    {CHANNEL_INFO[c].label}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
        <span className="ml-auto text-[11px] text-muted" aria-live="polite">
          {saveState === 'saving' ? 'Saving' : saveState === 'saved' ? 'Saved' : ''}
        </span>
      </div>

      {order.length === 0 && (
        <p className="text-[13px] text-muted">
          {canEdit
            ? 'Write a version of this post for each channel, with its own length and hashtags.'
            : 'No channel versions yet.'}
        </p>
      )}

      {active && draft && check && (
        <div className="grid gap-4 md:grid-cols-2">
          {/* Editor */}
          <div className="space-y-2 min-w-0">
            <textarea
              value={draft.text}
              readOnly={!canEdit}
              onChange={(e) => edit(active, { text: e.target.value })}
              placeholder={`Write the ${CHANNEL_INFO[active].label} version`}
              rows={8}
              aria-label={`${CHANNEL_INFO[active].label} text`}
              className="w-full resize-y bg-sidebar/50 border border-border rounded-lg px-3 py-2 text-[13px] leading-relaxed text-foreground placeholder:text-muted outline-none focus:border-cta/40 transition-colors"
            />
            <div className="flex items-center justify-between gap-2">
              <span className={cn('text-[12px] tabular-nums', check.over ? 'text-red-500 font-medium' : 'text-muted')}>
                {check.limit !== null ? `${check.length.toLocaleString()} / ${check.limit.toLocaleString()}` : `${check.length.toLocaleString()} characters`}
              </span>
              {canEdit && (
                <div className="flex items-center gap-1">
                  <button
                    onClick={startFromPost}
                    disabled={filling}
                    className="flex items-center gap-1 px-2 py-1 rounded-lg text-[12px] text-muted hover:text-foreground hover:bg-hover transition-colors cursor-pointer disabled:cursor-wait"
                  >
                    {filling ? <Loader2 className="w-3 h-3 animate-spin" /> : <Wand2 className="w-3 h-3" />}
                    Start from post
                  </button>
                  <button
                    onClick={() => remove(active)}
                    aria-label={`Remove the ${CHANNEL_INFO[active].label} version`}
                    title="Remove this channel"
                    className="p-1 rounded-lg text-muted hover:text-red-500 hover:bg-hover transition-colors cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}
            </div>
            {check.warnings.length > 0 && (
              <ul className="space-y-0.5">
                {check.warnings.map((w) => (
                  <li key={w} className="text-[12px] text-amber-500">{w}</li>
                ))}
              </ul>
            )}
            <p className="text-[11px] text-muted">{CHANNEL_INFO[active].hashtagHint}</p>
            <input
              value={draft.mediaNote}
              readOnly={!canEdit}
              onChange={(e) => edit(active, { mediaNote: e.target.value })}
              maxLength={2000}
              placeholder="Media note, e.g. 3-photo carousel, vertical video"
              aria-label="Media note"
              className="w-full bg-transparent border border-border rounded-lg px-2.5 py-1.5 text-[12px] text-foreground placeholder:text-muted outline-none focus:border-cta/40 transition-colors"
            />
          </div>

          {/* Preview */}
          <PreviewCard channel={active} text={draft.text} mediaNote={draft.mediaNote} workspaceName={workspaceName} />
        </div>
      )}

      {error && <p className="text-[12px] text-red-500">{error}</p>}
    </div>
  );
}

function PreviewCard({
  channel,
  text,
  mediaNote,
  workspaceName,
}: {
  channel: Channel;
  text: string;
  mediaNote: string;
  workspaceName: string;
}) {
  const info = CHANNEL_INFO[channel];
  const lines = info.previewLines;
  const initial = workspaceName.trim().charAt(0).toUpperCase() || 'N';
  const aspect = MEDIA_ASPECT[channel];
  const mediaFirst = channel === 'instagram' || channel === 'tiktok' || channel === 'blog';
  const longish = lines > 0 && (text.split('\n').length > lines || text.length > lines * 60);

  const media = aspect ? (
    <div
      className={cn(
        'w-full rounded-lg bg-foreground/[0.06] border border-border/60 flex flex-col items-center justify-center gap-1 text-muted',
        aspect,
        channel === 'tiktok' && 'mx-auto w-auto'
      )}
    >
      <ImageIcon className="w-5 h-5 opacity-60" aria-hidden />
      <span className="px-3 text-center text-[11px] line-clamp-2">{mediaNote || 'Media'}</span>
    </div>
  ) : null;

  const body = (
    <div>
      <p
        className="text-[13px] leading-snug text-foreground/90 whitespace-pre-wrap break-words"
        style={lines > 0 ? { display: '-webkit-box', WebkitLineClamp: lines, WebkitBoxOrient: 'vertical', overflow: 'hidden' } : undefined}
      >
        {text || <span className="text-muted">Nothing written yet.</span>}
      </p>
      {longish && <span className="text-[12px] text-muted">… more</span>}
    </div>
  );

  return (
    <div className="min-w-0" aria-label={`${info.label} preview`}>
      <p className="mb-1.5 text-[10px] font-bold uppercase tracking-widest text-foreground/30">Preview · {info.label}</p>
      <div className="rounded-xl border border-border bg-background p-3 space-y-2.5">
        <div className="flex items-center gap-2">
          <div className="w-8 h-8 rounded-full bg-foreground/10 flex items-center justify-center text-[12px] font-bold text-foreground/70 shrink-0">
            {initial}
          </div>
          <div className="min-w-0">
            <p className="text-[13px] font-semibold text-foreground truncate">{workspaceName}</p>
            <p className="text-[11px] text-muted">{channel === 'newsletter' ? 'To: subscribers' : channel === 'blog' ? 'Blog post' : 'Just now'}</p>
          </div>
        </div>
        {mediaFirst ? (
          <>
            {media}
            {body}
          </>
        ) : (
          <>
            {body}
            {media}
          </>
        )}
      </div>
    </div>
  );
}
