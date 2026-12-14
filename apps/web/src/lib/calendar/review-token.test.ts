import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import {
  generateReviewToken,
  hashReviewToken,
  isWellFormedReviewToken,
  parseReviewSubmission,
  reviewLinkState,
} from './review-token';

describe('generateReviewToken', () => {
  it('produces a 43-char base64url token carrying 32 bytes', () => {
    const t = generateReviewToken();
    expect(t).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(Buffer.from(t, 'base64url')).toHaveLength(32);
  });

  it('does not repeat', () => {
    const seen = new Set(Array.from({ length: 200 }, generateReviewToken));
    expect(seen.size).toBe(200);
  });
});

describe('isWellFormedReviewToken', () => {
  it('accepts generated tokens', () => {
    expect(isWellFormedReviewToken(generateReviewToken())).toBe(true);
  });

  it('rejects anything else', () => {
    expect(isWellFormedReviewToken('')).toBe(false);
    expect(isWellFormedReviewToken('short')).toBe(false);
    expect(isWellFormedReviewToken('a'.repeat(44))).toBe(false);
    expect(isWellFormedReviewToken('a'.repeat(42) + '=')).toBe(false);
    expect(isWellFormedReviewToken('a'.repeat(42) + '/')).toBe(false);
    expect(isWellFormedReviewToken(undefined)).toBe(false);
    expect(isWellFormedReviewToken(123)).toBe(false);
  });
});

describe('hashReviewToken', () => {
  it('is the lowercase hex SHA-256 of the token', () => {
    const t = generateReviewToken();
    const h = hashReviewToken(t);
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(h).toBe(createHash('sha256').update(t).digest('hex'));
  });

  it('is deterministic and distinct per token', () => {
    const a = generateReviewToken();
    const b = generateReviewToken();
    expect(hashReviewToken(a)).toBe(hashReviewToken(a));
    expect(hashReviewToken(a)).not.toBe(hashReviewToken(b));
  });

  it('never equals the token', () => {
    const t = generateReviewToken();
    expect(hashReviewToken(t)).not.toContain(t);
  });
});

describe('reviewLinkState', () => {
  const now = new Date('2026-12-14T12:00:00Z');

  it('is active before expiry', () => {
    expect(reviewLinkState({ expires_at: '2026-12-20T00:00:00Z', revoked_at: null }, now)).toBe('active');
  });

  it('is expired at or after expiry', () => {
    expect(reviewLinkState({ expires_at: '2026-12-14T12:00:00Z', revoked_at: null }, now)).toBe('expired');
    expect(reviewLinkState({ expires_at: '2026-12-01T00:00:00Z', revoked_at: null }, now)).toBe('expired');
  });

  it('treats an unparseable expiry as expired', () => {
    expect(reviewLinkState({ expires_at: 'nope', revoked_at: null }, now)).toBe('expired');
  });

  it('revoked wins over everything', () => {
    expect(reviewLinkState({ expires_at: '2027-01-01T00:00:00Z', revoked_at: '2026-12-10T00:00:00Z' }, now)).toBe('revoked');
  });
});

describe('parseReviewSubmission', () => {
  it('accepts a plain comment', () => {
    expect(parseReviewSubmission({ name: ' Ada ', body: ' Looks good ' })).toEqual({
      ok: true,
      data: { name: 'Ada', body: 'Looks good', decision: null },
    });
  });

  it('allows an approval with no comment and fills a body', () => {
    expect(parseReviewSubmission({ name: 'Ada', body: '', decision: 'approved' })).toEqual({
      ok: true,
      data: { name: 'Ada', body: 'Approved.', decision: 'approved' },
    });
  });

  it('requires a comment for a change request or a plain comment', () => {
    expect(parseReviewSubmission({ name: 'Ada', body: '  ', decision: 'changes_requested' }).ok).toBe(false);
    expect(parseReviewSubmission({ name: 'Ada', body: '' }).ok).toBe(false);
  });

  it('requires a name within 80 chars', () => {
    expect(parseReviewSubmission({ name: '', body: 'x' }).ok).toBe(false);
    expect(parseReviewSubmission({ name: 'a'.repeat(81), body: 'x' }).ok).toBe(false);
    expect(parseReviewSubmission({ name: 'a'.repeat(80), body: 'x' }).ok).toBe(true);
  });

  it('caps the body at 4000 chars', () => {
    expect(parseReviewSubmission({ name: 'Ada', body: 'x'.repeat(4001) }).ok).toBe(false);
    expect(parseReviewSubmission({ name: 'Ada', body: 'x'.repeat(4000) }).ok).toBe(true);
  });

  it('rejects unknown decisions', () => {
    expect(parseReviewSubmission({ name: 'Ada', body: 'x', decision: 'published' }).ok).toBe(false);
  });

  it('strips control characters but keeps newlines in the body', () => {
    const r = parseReviewSubmission({ name: 'A\u0000da\n', body: 'line 1\nline\u0007 2' });
    expect(r).toEqual({ ok: true, data: { name: 'Ada', body: 'line 1\nline 2', decision: null } });
  });
});
