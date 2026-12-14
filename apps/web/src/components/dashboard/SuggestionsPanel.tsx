'use client';

// Suggested edits for one calendar post: open suggestions shown as a diff
// (old text struck through, new text beside it), Accept / Reject for people
// allowed to resolve, and a "Suggest an edit" form. Accepting changes the
// post's page on the server; an open NexusEditor merges the change live via
// the node's Realtime channel.
//
// Selection: pass `selectedText` to prefill the form. Without it, the panel
// tracks the last non-empty text selection made inside any `.ProseMirror`
// editor on the page (document `selectionchange`), so it works next to
// NexusEditor with no editor wiring.

import { useCallback, useEffect, useRef, useState, useTransition } from 'react';
import { Check, Loader2, X } from 'lucide-react';
import { cn } from '@/lib/utils';
import {
  acceptSuggestion,
  createSuggestion,
  listSuggestions,
  rejectSuggestion,
  type SuggestionSummary,
} from '@/app/(dashboard)/w/[workspace_slug]/suggestion-actions';

interface SuggestionsPanelProps {
  entryId: string;
  /** Text currently selected in the post's editor, if the parent tracks it. */
  selectedText?: string;
  /** Called with the number of open suggestions whenever it changes. */
  onOpenCountChange?: (count: number) => void;
  /** Called with the open suggestions' ids and texts, for underlining in the editor. */
  onOpenSuggestionsChange?: (list: { id: string; text: string }[]) => void;
}

const STATUS_LABEL: Record<Exclude<SuggestionSummary['status'], 'open'>, string> = {
  accepted: 'Accepted',
  rejected: 'Rejected',
  stale: 'Out of date',
};

function fmt(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}

/** Last non-empty selection made inside a ProseMirror editor. */
function useEditorSelection(enabled: boolean): string {
  const [text, setText] = useState('');
  useEffect(() => {
    if (!enabled) return;
    const onChange = () => {
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed) return;
      const anchor = sel.anchorNode;
      const el = anchor instanceof Element ? anchor : anchor?.parentElement;
      if (!el?.closest('.ProseMirror')) return;
      const value = sel.toString().trim();
      if (value) setText(value);
    };
    document.addEventListener('selectionchange', onChange);
    return () => document.removeEventListener('selectionchange', onChange);
  }, [enabled]);
  return text;
}

export default function SuggestionsPanel({ entryId, selectedText, onOpenCountChange, onOpenSuggestionsChange }: SuggestionsPanelProps) {
  const [suggestions, setSuggestions] = useState<SuggestionSummary[]>([]);
  const [canResolve, setCanResolve] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const [formOpen, setFormOpen] = useState(false);
  const [original, setOriginal] = useState('');
  const [proposed, setProposed] = useState('');
  const [note, setNote] = useState('');
  const [formError, setFormError] = useState<string | null>(null);

  const trackedSelection = useEditorSelection(selectedText === undefined);
  const selection = (selectedText ?? trackedSelection).trim();
  const proposedRef = useRef<HTMLTextAreaElement>(null);

  const apply = useCallback((list: SuggestionSummary[], resolve: boolean) => {
    setSuggestions(list);
    setCanResolve(resolve);
  }, []);

  const load = useCallback(async () => {
    const res = await listSuggestions(entryId);
    if (res.ok) {
      apply(res.suggestions, res.canResolve);
      setError(null);
    } else {
      setError(res.error);
    }
    setLoading(false);
  }, [entryId, apply]);

  useEffect(() => {
    let cancelled = false;
    listSuggestions(entryId).then((res) => {
      if (cancelled) return;
      if (res.ok) apply(res.suggestions, res.canResolve);
      else setError(res.error);
      setLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [entryId, apply]);

  const openSuggestions = suggestions.filter((s) => s.status === 'open');
  const resolved = suggestions.filter((s) => s.status !== 'open');

  useEffect(() => {
    onOpenCountChange?.(openSuggestions.length);
  }, [openSuggestions.length, onOpenCountChange]);

  const openKey = openSuggestions.map((s) => s.id).join(',');
  useEffect(() => {
    onOpenSuggestionsChange?.(openSuggestions.map((s) => ({ id: s.id, text: s.originalText })));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openKey, onOpenSuggestionsChange]);

  // Suggestions made from the editor's selection toolbar.
  useEffect(() => {
    const onCreated = (e: Event) => {
      const d = (e as CustomEvent<{ entryId: string; suggestion: SuggestionSummary }>).detail;
      if (d?.entryId !== entryId || !d.suggestion) return;
      setSuggestions((prev) => [d.suggestion, ...prev.filter((s) => s.id !== d.suggestion.id)]);
    };
    window.addEventListener('nexus:suggestion-created', onCreated);
    return () => window.removeEventListener('nexus:suggestion-created', onCreated);
  }, [entryId]);

  // Clicking an underlined suggestion in the editor: open this section and show it.
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onFocus = (e: Event) => {
      const id = (e as CustomEvent<{ id: string }>).detail?.id;
      const root = listRef.current;
      if (!id || !root) return;
      const details = root.closest('details');
      if (details && !details.open) details.open = true;
      requestAnimationFrame(() => {
        const item = root.querySelector<HTMLElement>(`[data-suggestion-id="${CSS.escape(id)}"]`);
        if (!item) return;
        item.scrollIntoView({ block: 'center', behavior: 'smooth' });
        item.classList.remove('nexus-comment-flash');
        void item.offsetWidth; // restart the animation
        item.classList.add('nexus-comment-flash');
      });
    };
    window.addEventListener('nexus:focus-suggestion', onFocus);
    return () => window.removeEventListener('nexus:focus-suggestion', onFocus);
  }, []);

  function openForm() {
    setOriginal(selection);
    setProposed(selection);
    setNote('');
    setFormError(null);
    setFormOpen(true);
    requestAnimationFrame(() => proposedRef.current?.focus());
  }

  function submit(e: React.FormEvent) {
    e.preventDefault();
    setFormError(null);
    startTransition(async () => {
      const res = await createSuggestion(entryId, original, proposed, note.trim() || null);
      if (!res.ok) {
        setFormError(res.error);
        return;
      }
      setSuggestions((prev) => [...prev.filter((s) => s.status === 'open'), res.suggestion, ...prev.filter((s) => s.status !== 'open')]);
      setFormOpen(false);
      setOriginal('');
      setProposed('');
      setNote('');
    });
  }

  function resolve(id: string, action: 'accept' | 'reject') {
    setBusyId(id);
    setNotice(null);
    startTransition(async () => {
      const res = action === 'accept' ? await acceptSuggestion(id) : await rejectSuggestion(id);
      setBusyId(null);
      if (!res.ok) setNotice(res.error);
      await load();
    });
  }

  if (loading) {
    return (
      <div className="flex items-center gap-2 text-[12px] text-muted py-1">
        <Loader2 className="w-3.5 h-3.5 animate-spin" /> Loading suggestions
      </div>
    );
  }

  return (
    <div ref={listRef} className="space-y-3">
      {error && <p className="text-[12px] text-red-500">{error}</p>}
      {notice && <p className="text-[12px] text-orange-500">{notice}</p>}

      {openSuggestions.length === 0 && !formOpen && (
        <p className="text-[12px] text-muted">No open suggestions.</p>
      )}

      {openSuggestions.length > 0 && (
        <ul className="space-y-2">
          {openSuggestions.map((s) => (
            <li key={s.id} data-suggestion-id={s.id} className="rounded-lg border border-border bg-foreground/[0.02] p-3">
              <div className="text-[13px] leading-relaxed whitespace-pre-wrap break-words">
                <del className="rounded px-1 text-red-500 bg-red-500/10 decoration-red-500/60">{s.originalText}</del>{' '}
                {s.proposedText ? (
                  <ins className="rounded px-1 no-underline text-green-600 bg-green-500/10 dark:text-green-400">
                    {s.proposedText}
                  </ins>
                ) : (
                  <span className="text-[12px] text-muted">(remove)</span>
                )}
              </div>
              {s.note && <p className="mt-1.5 text-[12px] text-foreground/70 whitespace-pre-wrap">{s.note}</p>}
              <div className="mt-2 flex items-center justify-between gap-2">
                <span className="text-[11px] text-muted">
                  {s.authorName} · {fmt(s.createdAt)}
                </span>
                {canResolve && (
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => resolve(s.id, 'reject')}
                      disabled={pending}
                      className="flex items-center gap-1 px-2 py-1 rounded-md text-[12px] text-muted hover:text-foreground hover:bg-hover transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      <X className="w-3 h-3" /> Reject
                    </button>
                    <button
                      type="button"
                      onClick={() => resolve(s.id, 'accept')}
                      disabled={pending}
                      className="flex items-center gap-1 px-2.5 py-1 rounded-md text-[12px] font-medium bg-cta text-cta-foreground hover:bg-cta/90 transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      {busyId === s.id ? <Loader2 className="w-3 h-3 animate-spin" /> : <Check className="w-3 h-3" />}
                      Accept
                    </button>
                  </div>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}

      {formOpen ? (
        <form onSubmit={submit} className="space-y-2 rounded-lg border border-border p-3">
          <label className="block">
            <span className="text-[11px] font-medium text-muted">Text to change</span>
            <textarea
              value={original}
              onChange={(e) => setOriginal(e.target.value)}
              rows={2}
              placeholder="Select text in the post, or paste it here"
              className="mt-1 w-full resize-y bg-sidebar/50 border border-border rounded-lg px-2.5 py-1.5 text-[13px] text-foreground placeholder:text-muted outline-none focus:border-cta/40 transition-colors"
            />
          </label>
          {selection && selection !== original && (
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => setOriginal(selection)}
              className="text-[11px] text-muted hover:text-foreground underline underline-offset-2 cursor-pointer"
            >
              Use selected text
            </button>
          )}
          <label className="block">
            <span className="text-[11px] font-medium text-muted">Change it to</span>
            <textarea
              ref={proposedRef}
              value={proposed}
              onChange={(e) => setProposed(e.target.value)}
              rows={2}
              className="mt-1 w-full resize-y bg-sidebar/50 border border-border rounded-lg px-2.5 py-1.5 text-[13px] text-foreground placeholder:text-muted outline-none focus:border-cta/40 transition-colors"
            />
          </label>
          <label className="block">
            <span className="text-[11px] font-medium text-muted">Note (optional)</span>
            <input
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Why this change"
              className="mt-1 w-full bg-sidebar/50 border border-border rounded-lg px-2.5 py-1.5 text-[13px] text-foreground placeholder:text-muted outline-none focus:border-cta/40 transition-colors"
            />
          </label>
          {formError && <p className="text-[12px] text-red-500">{formError}</p>}
          <div className="flex items-center justify-end gap-1.5 pt-1">
            <button
              type="button"
              onClick={() => setFormOpen(false)}
              className="px-2.5 py-1 rounded-md text-[12px] text-muted hover:text-foreground hover:bg-hover transition-colors cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={pending || !original.trim() || proposed === original}
              className={cn(
                'flex items-center gap-1 px-2.5 py-1 rounded-md text-[12px] font-medium bg-cta text-cta-foreground transition-colors',
                pending || !original.trim() || proposed === original
                  ? 'opacity-50 cursor-not-allowed'
                  : 'hover:bg-cta/90 cursor-pointer',
              )}
            >
              {pending && <Loader2 className="w-3 h-3 animate-spin" />}
              Suggest
            </button>
          </div>
        </form>
      ) : (
        <button
          type="button"
          // Keep the editor's selection alive while clicking.
          onMouseDown={(e) => e.preventDefault()}
          onClick={openForm}
          className="text-[12px] font-medium text-foreground/80 hover:text-foreground px-2 py-1 -mx-2 rounded-md hover:bg-hover transition-colors cursor-pointer"
        >
          {selection ? 'Suggest an edit to the selected text' : 'Suggest an edit'}
        </button>
      )}
      {!formOpen && openSuggestions.length === 0 && (
        <p className="text-[11px] text-muted/80">Tip: select text in the post and choose Suggest.</p>
      )}

      {resolved.length > 0 && (
        <details className="group/resolved">
          <summary className="text-[11px] text-muted hover:text-foreground cursor-pointer select-none">
            Resolved ({resolved.length})
          </summary>
          <ul className="mt-2 space-y-1.5">
            {resolved.map((s) => (
              <li key={s.id} className="text-[12px] text-foreground/60 flex items-start justify-between gap-2">
                <span className="min-w-0 break-words">
                  <span className="line-through">{s.originalText}</span> → {s.proposedText || '(removed)'}
                </span>
                <span
                  className={cn(
                    'shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium',
                    s.status === 'accepted' && 'text-green-500 bg-green-500/10',
                    s.status === 'rejected' && 'text-foreground/50 bg-foreground/[0.06]',
                    s.status === 'stale' && 'text-orange-500 bg-orange-500/10',
                  )}
                >
                  {STATUS_LABEL[s.status as Exclude<SuggestionSummary['status'], 'open'>]}
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
