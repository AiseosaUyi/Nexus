// Client review links for content-calendar posts: token generation, hashing,
// link-state and submission validation. Pure apart from node:crypto, so the
// rules are unit-tested on their own (review-token.test.ts). Server-only.
//
// The token is 32 random bytes (256 bits) encoded base64url (43 chars). The
// database stores only its SHA-256 hex digest; the plain token exists in the
// URL handed to the reviewer and nowhere else.

import { createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';

export const REVIEW_TOKEN_BYTES = 32;
/** base64url of 32 bytes, no padding. */
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export function generateReviewToken(): string {
  return randomBytes(REVIEW_TOKEN_BYTES).toString('base64url');
}

/** Rejects anything that could not have come from generateReviewToken, so a
 * junk path never costs a database round trip. */
export function isWellFormedReviewToken(token: unknown): token is string {
  return typeof token === 'string' && TOKEN_PATTERN.test(token);
}

/** Lowercase hex SHA-256 of the token, as stored in calendar_review_links.token_hash. */
export function hashReviewToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

export type ReviewLinkState = 'active' | 'expired' | 'revoked';

export function reviewLinkState(
  link: { expires_at: string; revoked_at: string | null },
  now: Date = new Date()
): ReviewLinkState {
  if (link.revoked_at) return 'revoked';
  const expires = Date.parse(link.expires_at);
  if (!Number.isFinite(expires) || expires <= now.getTime()) return 'expired';
  return 'active';
}

// ─── Reviewer submissions ─────────────────────────────────────────────────────

export type ReviewDecision = 'approved' | 'changes_requested';

/** Strip control characters (keeps newlines and tabs in the body). */
function clean(value: string, keepNewlines: boolean): string {
  const re = keepNewlines ? /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g : /[\u0000-\u001F\u007F]/g;
  return value.replace(re, '').trim();
}

export const reviewSubmissionSchema = z
  .object({
    name: z.string().transform((v) => clean(v, false)).pipe(z.string().min(1, 'Add your name.').max(80, 'Name is too long.')),
    body: z.string().max(8000).transform((v) => clean(v, true)).pipe(z.string().max(4000, 'Comment is too long (4000 characters max).')),
    decision: z.enum(['approved', 'changes_requested']).nullish().transform((v) => v ?? null),
  })
  .superRefine((v, ctx) => {
    // An approval may stand on its own; a comment or a change request must
    // say something.
    if (v.decision !== 'approved' && v.body.length === 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['body'],
        message: v.decision === 'changes_requested' ? 'Say what should change.' : 'Write a comment.',
      });
    }
  })
  .transform((v) => ({
    ...v,
    body: v.body.length > 0 ? v.body : 'Approved.',
  }));

export type ReviewSubmission = z.output<typeof reviewSubmissionSchema>;

/** Parse untrusted reviewer input. Returns the cleaned submission or the first
 * user-facing error message. */
export function parseReviewSubmission(
  input: unknown
): { ok: true; data: ReviewSubmission } | { ok: false; error: string } {
  const parsed = reviewSubmissionSchema.safeParse(input);
  if (parsed.success) return { ok: true, data: parsed.data };
  return { ok: false, error: parsed.error.issues[0]?.message ?? 'Some of the details aren’t valid.' };
}
