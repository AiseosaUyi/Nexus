import { describe, expect, it } from 'vitest';
import { decideStatusChange, isApprover, reminderFor } from './approval';

const base = { isApprover: false, approversConfigured: true };

describe('decideStatusChange', () => {
  it('does nothing when the status is unchanged', () => {
    expect(decideStatusChange({ ...base, from: 'draft', to: 'draft' })).toEqual({ ok: true, notify: null, approval: 'keep' });
  });

  it('emails approvers when a post goes to review', () => {
    expect(decideStatusChange({ ...base, from: 'draft', to: 'in_review' })).toEqual({ ok: true, notify: 'approvers', approval: 'clear' });
  });

  it('only lets approvers approve or send back', () => {
    expect(decideStatusChange({ ...base, from: 'in_review', to: 'approved' }).ok).toBe(false);
    expect(decideStatusChange({ ...base, from: 'in_review', to: 'changes_requested' }).ok).toBe(false);
    expect(decideStatusChange({ ...base, isApprover: true, from: 'in_review', to: 'approved' })).toEqual({ ok: true, notify: 'assignee', approval: 'set' });
    expect(decideStatusChange({ ...base, isApprover: true, from: 'in_review', to: 'changes_requested' })).toEqual({ ok: true, notify: 'assignee', approval: 'clear' });
  });

  it('blocks scheduling or publishing an unapproved post when approvers are set', () => {
    const r = decideStatusChange({ ...base, from: 'draft', to: 'scheduled' });
    expect(r.ok).toBe(false);
    expect(decideStatusChange({ ...base, from: 'in_review', to: 'published' }).ok).toBe(false);
  });

  it('allows scheduling and publishing once approved', () => {
    expect(decideStatusChange({ ...base, from: 'approved', to: 'scheduled' })).toEqual({ ok: true, notify: null, approval: 'keep' });
    expect(decideStatusChange({ ...base, from: 'scheduled', to: 'published' })).toEqual({ ok: true, notify: null, approval: 'keep' });
  });

  it('lets an approver schedule directly and records the approval', () => {
    expect(decideStatusChange({ ...base, isApprover: true, from: 'draft', to: 'scheduled' })).toEqual({ ok: true, notify: null, approval: 'set' });
  });

  it('does not gate anything when no approvers are set', () => {
    expect(decideStatusChange({ isApprover: false, approversConfigured: false, from: 'draft', to: 'published' }).ok).toBe(true);
  });

  it('clears the approval when a post goes back to draft', () => {
    expect(decideStatusChange({ ...base, from: 'approved', to: 'draft' })).toEqual({ ok: true, notify: null, approval: 'clear' });
  });
});

describe('isApprover', () => {
  it('falls back to ADMINs when no approvers are set', () => {
    expect(isApprover({ approverIds: [], userId: 'u', role: 'ADMIN' })).toBe(true);
    expect(isApprover({ approverIds: [], userId: 'u', role: 'EDITOR' })).toBe(false);
  });
  it('uses the list when set, whatever the role', () => {
    expect(isApprover({ approverIds: ['soso'], userId: 'soso', role: 'EDITOR' })).toBe(true);
    expect(isApprover({ approverIds: ['soso'], userId: 'admin', role: 'ADMIN' })).toBe(false);
  });
});

describe('reminderFor', () => {
  const days = { today: '2026-12-02', tomorrow: '2026-12-03' };
  it('reminds the day before if the post is not scheduled', () => {
    expect(reminderFor({ ...days, publishDate: '2026-12-03', status: 'draft' })).toBe('due_tomorrow');
    expect(reminderFor({ ...days, publishDate: '2026-12-03', status: 'scheduled' })).toBeNull();
  });
  it('flags overdue posts that are not out', () => {
    expect(reminderFor({ ...days, publishDate: '2026-12-01', status: 'in_review' })).toBe('overdue');
    expect(reminderFor({ ...days, publishDate: '2026-12-01', status: 'published' })).toBeNull();
    expect(reminderFor({ ...days, publishDate: '2026-12-01', status: 'cancelled' })).toBeNull();
  });
  it('ignores today and posts with no date', () => {
    expect(reminderFor({ ...days, publishDate: '2026-12-02', status: 'draft' })).toBeNull();
    expect(reminderFor({ ...days, publishDate: null, status: 'draft' })).toBeNull();
  });
});
