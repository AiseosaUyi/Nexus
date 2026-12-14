'use client';

import { useEffect, useState, useTransition } from 'react';
import { Check, MessageSquare, RotateCcw } from 'lucide-react';
import ReadOnlyEditor from '@/components/editor/ReadOnlyEditor';
import { cn } from '@/lib/utils';
import { submitReview } from './actions';

export type ReviewClientComment = {
  id: string;
  reviewerName: string;
  body: string;
  decision: 'approved' | 'changes_requested' | null;
  createdAt: string;
};

interface ReviewClientProps {
  token: string;
  workspaceName: string | null;
  post: {
    title: string;
    icon: string | null;
    publishDate: string | null;
    platform: string | null;
    statusLabel: string;
    statusClass: string;
    snapshot: string | null;
  };
  initialComments: ReviewClientComment[];
}

const NAME_KEY = 'nexus:reviewer-name';

function DecisionBadge({ decision }: { decision: ReviewClientComment['decision'] }) {
  if (!decision) return null;
  return decision === 'approved' ? (
    <span className="text-[11px] font-semibold text-green-500 bg-green-500/10 px-2 py-0.5 rounded-full">Approved</span>
  ) : (
    <span className="text-[11px] font-semibold text-orange-500 bg-orange-500/10 px-2 py-0.5 rounded-full">Requested changes</span>
  );
}

export default function ReviewClient({ token, workspaceName, post, initialComments }: ReviewClientProps) {
  const [comments, setComments] = useState(initialComments);
  const [name, setName] = useState('');
  const [body, setBody] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(NAME_KEY);
      // eslint-disable-next-line react-hooks/set-state-in-effect -- one-time hydrate from localStorage
      if (saved) setName(saved);
    } catch { /* storage blocked */ }
  }, []);

  const submit = (decision: 'approved' | 'changes_requested' | null) => {
    setError(null);
    setNotice(null);
    startTransition(async () => {
      const result = await submitReview(token, { name, body, decision });
      if (!result.ok) {
        setError(result.error);
        return;
      }
      try { window.localStorage.setItem(NAME_KEY, name.trim()); } catch { /* storage blocked */ }
      setComments((prev) => [...prev, result.comment]);
      setBody('');
      setNotice(
        decision === 'approved'
          ? 'Thanks. The team has been told you approved this post.'
          : decision === 'changes_requested'
            ? 'Thanks. The team has been told what to change.'
            : 'Comment posted.'
      );
    });
  };

  return (
    <main className="w-full max-w-3xl mx-auto px-6 md:px-12 py-10">
      {workspaceName && (
        <p className="text-[13px] text-muted mb-3">{workspaceName} would like your review of this post.</p>
      )}

      <div className="flex flex-wrap items-center gap-2 mb-4 text-[13px]">
        <span className={cn('px-2 py-0.5 rounded-full font-semibold', post.statusClass)}>{post.statusLabel}</span>
        {post.publishDate && (
          <span className="px-2 py-0.5 rounded-full bg-foreground/[0.06] text-foreground/70">Publishes {post.publishDate}</span>
        )}
        {post.platform && (
          <span className="px-2 py-0.5 rounded-full bg-foreground/[0.06] text-foreground/70 capitalize">{post.platform}</span>
        )}
      </div>

      <h1 className="text-4xl font-black font-display tracking-tight leading-tight text-foreground mb-8">
        {post.icon && <span className="mr-2">{post.icon}</span>}
        {post.title}
      </h1>

      <article className="mb-12">
        <ReadOnlyEditor snapshot={post.snapshot} />
      </article>

      <section aria-labelledby="feedback-heading" className="border-t border-border/20 pt-8">
        <h2 id="feedback-heading" className="text-lg font-bold text-foreground mb-4">Feedback</h2>

        {comments.length > 0 ? (
          <ul className="space-y-3 mb-8">
            {comments.map((c) => (
              <li key={c.id} className="rounded-xl border border-border/20 p-4">
                <div className="flex flex-wrap items-center gap-2 mb-1.5">
                  <span className="text-[13px] font-semibold text-foreground">{c.reviewerName}</span>
                  <DecisionBadge decision={c.decision} />
                  <time className="text-[12px] text-muted" dateTime={c.createdAt}>
                    {new Date(c.createdAt).toLocaleString()}
                  </time>
                </div>
                <p className="text-[14px] text-foreground/80 whitespace-pre-wrap break-words">{c.body}</p>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-[14px] text-muted mb-6">No feedback yet.</p>
        )}

        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            submit(null);
          }}
        >
          <label className="block">
            <span className="block text-[13px] font-medium text-foreground/80 mb-1">Your name</span>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={80}
              required
              autoComplete="name"
              className="w-full rounded-lg border border-border/30 bg-background px-3 py-2 text-[14px] text-foreground outline-none focus:border-foreground/40"
            />
          </label>
          <label className="block">
            <span className="block text-[13px] font-medium text-foreground/80 mb-1">Comment</span>
            <textarea
              value={body}
              onChange={(e) => setBody(e.target.value)}
              maxLength={4000}
              rows={4}
              placeholder="What works, what should change?"
              className="w-full rounded-lg border border-border/30 bg-background px-3 py-2 text-[14px] text-foreground outline-none focus:border-foreground/40 resize-y"
            />
          </label>

          {error && <p role="alert" className="text-[13px] text-red-500">{error}</p>}
          {notice && <p role="status" className="text-[13px] text-green-500">{notice}</p>}

          <div className="flex flex-wrap gap-2 pt-1">
            <button
              type="button"
              disabled={pending}
              onClick={() => submit('approved')}
              className="inline-flex items-center gap-1.5 rounded-lg bg-cta text-cta-foreground px-4 py-2 text-[14px] font-semibold disabled:opacity-50"
            >
              <Check className="w-4 h-4" /> Approve
            </button>
            <button
              type="button"
              disabled={pending}
              onClick={() => submit('changes_requested')}
              className="inline-flex items-center gap-1.5 rounded-lg border border-border/40 px-4 py-2 text-[14px] font-semibold text-foreground disabled:opacity-50"
            >
              <RotateCcw className="w-4 h-4" /> Request changes
            </button>
            <button
              type="submit"
              disabled={pending}
              className="inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-[14px] font-medium text-foreground/70 hover:text-foreground disabled:opacity-50"
            >
              <MessageSquare className="w-4 h-4" /> Post comment
            </button>
          </div>
          <p className="text-[12px] text-muted">
            Your name and comments are visible to the team and to anyone with this link.
          </p>
        </form>
      </section>
    </main>
  );
}
