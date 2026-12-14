'use client';

// Client review links for one calendar entry: create (copy once), revoke, and
// read what outside reviewers said. Not mounted anywhere yet — meant for the
// calendar side panel.

import { useCallback, useEffect, useState, useTransition } from 'react';
import { Check, Copy, Link2, Loader2 } from 'lucide-react';
import { cn } from '@/lib/utils';
import {
  createReviewLink,
  getReviewComments,
  listReviewLinks,
  revokeReviewLink,
  type ReviewCommentSummary,
  type ReviewLinkSummary,
} from '@/app/(dashboard)/w/[workspace_slug]/review-actions';

interface ReviewLinkPanelProps {
  entryId: string;
}

function fmt(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

const STATE_STYLE: Record<ReviewLinkSummary['state'], string> = {
  active: 'text-green-500 bg-green-500/10',
  expired: 'text-foreground/50 bg-foreground/[0.06]',
  revoked: 'text-red-400 bg-red-500/10',
};

export default function ReviewLinkPanel({ entryId }: ReviewLinkPanelProps) {
  const [links, setLinks] = useState<ReviewLinkSummary[]>([]);
  const [comments, setComments] = useState<ReviewCommentSummary[]>([]);
  const [canManage, setCanManage] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [newUrl, setNewUrl] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [pending, startTransition] = useTransition();

  const load = useCallback(async () => {
    const [l, c] = await Promise.all([listReviewLinks(entryId), getReviewComments(entryId)]);
    if (l.ok) {
      setLinks(l.links);
      setCanManage(l.canManage);
    } else {
      setError(l.error);
    }
    if (c.ok) setComments(c.comments);
    setLoading(false);
  }, [entryId]);

  useEffect(() => {
    let cancelled = false;
    Promise.all([listReviewLinks(entryId), getReviewComments(entryId)]).then(([l, c]) => {
      if (cancelled) return;
      if (l.ok) {
        setLinks(l.links);
        setCanManage(l.canManage);
      } else {
        setError(l.error);
      }
      if (c.ok) setComments(c.comments);
      setLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [entryId]);

  const copy = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      setError('Could not copy. Select the link and copy it by hand.');
    }
  };

  const create = () => {
    setError(null);
    startTransition(async () => {
      const r = await createReviewLink(entryId);
      if (!r.ok) {
        setError(r.error);
        return;
      }
      setNewUrl(r.url);
      setLinks((prev) => [r.link, ...prev]);
      await copy(r.url);
    });
  };

  const revoke = (id: string) => {
    setError(null);
    startTransition(async () => {
      const r = await revokeReviewLink(id);
      if (!r.ok) {
        setError(r.error);
        return;
      }
      await load();
    });
  };

  if (loading) {
    return (
      <div className="flex items-center gap-2 text-[13px] text-muted py-3">
        <Loader2 className="w-4 h-4 animate-spin" /> Loading review links…
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-[13px] font-semibold text-foreground">Client review</h3>
        {canManage && (
          <button
            type="button"
            onClick={create}
            disabled={pending}
            className="inline-flex items-center gap-1.5 rounded-md bg-cta text-cta-foreground px-2.5 py-1 text-[12px] font-semibold disabled:opacity-50"
          >
            <Link2 className="w-3.5 h-3.5" /> New review link
          </button>
        )}
      </div>

      {error && <p role="alert" className="text-[12px] text-red-500">{error}</p>}

      {newUrl && (
        <div className="rounded-lg border border-border/30 p-2.5 space-y-1.5">
          <div className="flex items-center gap-2">
            <input
              readOnly
              value={newUrl}
              onFocus={(e) => e.currentTarget.select()}
              className="flex-1 min-w-0 bg-transparent text-[12px] text-foreground/80 outline-none"
              aria-label="Review link"
            />
            <button
              type="button"
              onClick={() => copy(newUrl)}
              className="inline-flex items-center gap-1 text-[12px] text-foreground/70 hover:text-foreground"
            >
              {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
              {copied ? 'Copied' : 'Copy'}
            </button>
          </div>
          <p className="text-[11px] text-muted">
            Copy it now: for security the link can’t be shown again. Anyone with it can view this post and leave feedback for 30 days.
          </p>
        </div>
      )}

      {links.length > 0 ? (
        <ul className="space-y-1.5">
          {links.map((l) => (
            <li key={l.id} className="flex items-center justify-between gap-2 text-[12px]">
              <div className="flex items-center gap-2 min-w-0">
                <span className={cn('px-1.5 py-0.5 rounded font-semibold capitalize', STATE_STYLE[l.state])}>{l.state}</span>
                <span className="text-muted truncate">
                  Created {fmt(l.createdAt)}
                  {l.state === 'active' && ` · expires ${fmt(l.expiresAt)}`}
                </span>
              </div>
              {canManage && l.state === 'active' && (
                <button
                  type="button"
                  onClick={() => revoke(l.id)}
                  disabled={pending}
                  className="text-red-400 hover:text-red-500 disabled:opacity-50 shrink-0"
                >
                  Revoke
                </button>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-[12px] text-muted">
          No review links yet.{canManage ? ' Create one to get a client’s approval without an account.' : ''}
        </p>
      )}

      <div className="space-y-2">
        <h4 className="text-[12px] font-semibold text-foreground/80">Client feedback</h4>
        {comments.length === 0 ? (
          <p className="text-[12px] text-muted">No feedback yet.</p>
        ) : (
          <ul className="space-y-2">
            {comments.map((c) => (
              <li key={c.id} className="rounded-lg border border-border/20 p-2.5">
                <div className="flex flex-wrap items-center gap-1.5 mb-1">
                  <span className="text-[12px] font-semibold text-foreground">{c.reviewerName}</span>
                  {c.decision === 'approved' && (
                    <span className="text-[10px] font-semibold text-green-500 bg-green-500/10 px-1.5 py-0.5 rounded-full">Approved</span>
                  )}
                  {c.decision === 'changes_requested' && (
                    <span className="text-[10px] font-semibold text-orange-500 bg-orange-500/10 px-1.5 py-0.5 rounded-full">Requested changes</span>
                  )}
                  <span className="text-[11px] text-muted">{fmt(c.createdAt)}</span>
                </div>
                <p className="text-[12px] text-foreground/80 whitespace-pre-wrap break-words">{c.body}</p>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
