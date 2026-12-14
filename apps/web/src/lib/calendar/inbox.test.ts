import { describe, it, expect } from 'vitest';
import { addDays, bucketCalendarInbox, inboxTotal, emptyInbox, type InboxEntry } from './inbox';
import type { CalendarStatus } from './approval';
import { lagosDate } from './dates';

const TODAY = '2026-12-14';
const ME = 'user-me';
const OTHER = 'user-other';

let n = 0;
function entry(status: CalendarStatus, publishDate: string | null, assignedTo: string | null = ME): InboxEntry {
  n += 1;
  return { id: `e${n}`, nodeId: `n${n}`, title: `Post ${n}`, publishDate, status, assignedTo };
}

function run(entries: InboxEntry[], opts: { canApprove?: boolean; isAdmin?: boolean } = {}) {
  return bucketCalendarInbox({
    entries,
    userId: ME,
    canApprove: opts.canApprove ?? false,
    isAdmin: opts.isAdmin ?? false,
    today: TODAY,
  });
}

describe('addDays', () => {
  it('crosses month and year boundaries', () => {
    expect(addDays('2026-12-30', 3)).toBe('2027-01-02');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
  });
});

describe('lagosDate', () => {
  it('is Lagos (UTC+1) time, not UTC', () => {
    // 23:30 UTC on Dec 14 is 00:30 on Dec 15 in Lagos.
    expect(lagosDate(0, Date.UTC(2026, 11, 14, 23, 30))).toBe('2026-12-15');
    expect(lagosDate(1, Date.UTC(2026, 11, 14, 12, 0))).toBe('2026-12-15');
  });
});

describe('bucketCalendarInbox', () => {
  it('shows in-review posts to approvers only', () => {
    const e = entry('in_review', '2026-12-20', OTHER);
    expect(run([e]).toApprove).toHaveLength(0);
    expect(run([e], { canApprove: true }).toApprove.map((i) => i.id)).toEqual([e.id]);
  });

  it('lists changes requested on my posts only', () => {
    const mine = entry('changes_requested', null);
    const theirs = entry('changes_requested', null, OTHER);
    expect(run([mine, theirs], { canApprove: true }).changesRequested.map((i) => i.id)).toEqual([mine.id]);
  });

  it('due soon: mine, within 7 days, not closed, not at risk', () => {
    const in5 = entry('draft', addDays(TODAY, 5));
    const in7 = entry('approved', addDays(TODAY, 7));
    const in8 = entry('draft', addDays(TODAY, 8));
    const published = entry('published', addDays(TODAY, 3));
    const cancelled = entry('cancelled', addDays(TODAY, 3));
    const theirs = entry('draft', addDays(TODAY, 3), OTHER);
    const res = run([in5, in7, in8, published, cancelled, theirs]);
    expect(res.dueSoon.map((i) => i.id)).toEqual([in5.id, in7.id]);
  });

  it('overdue: mine for members; anyone for approvers and admins; never closed', () => {
    const mine = entry('draft', addDays(TODAY, -1));
    const theirs = entry('scheduled', addDays(TODAY, -3), OTHER);
    const done = entry('published', addDays(TODAY, -2));
    expect(run([mine, theirs, done]).overdue.map((i) => i.id)).toEqual([mine.id]);
    expect(run([mine, theirs, done], { canApprove: true }).overdue.map((i) => i.id)).toEqual([theirs.id, mine.id]);
    expect(run([mine, theirs, done], { isAdmin: true }).overdue).toHaveLength(2);
  });

  it('today is not overdue', () => {
    const e = entry('draft', TODAY);
    const res = run([e]);
    expect(res.overdue).toHaveLength(0);
    expect(res.atRisk.map((i) => i.id)).toEqual([e.id]);
  });

  it('at risk: within 2 days and not approved/scheduled, for assignee and approvers', () => {
    const draft = entry('draft', addDays(TODAY, 2));
    const review = entry('in_review', addDays(TODAY, 1), OTHER);
    const approved = entry('approved', addDays(TODAY, 1));
    const scheduled = entry('scheduled', TODAY);
    const later = entry('draft', addDays(TODAY, 3));

    const member = run([draft, review, approved, scheduled, later]);
    expect(member.atRisk.map((i) => i.id)).toEqual([draft.id]);
    // Approved/scheduled near-term posts are still due soon, just not at risk.
    expect(member.dueSoon.map((i) => i.id)).toEqual([scheduled.id, approved.id, later.id]);

    const approver = run([draft, review, approved, scheduled, later], { canApprove: true });
    expect(approver.atRisk.map((i) => i.id)).toEqual([review.id, draft.id]);
  });

  it('does not list an at-risk post under due soon as well', () => {
    const e = entry('changes_requested', addDays(TODAY, 1));
    const res = run([e]);
    expect(res.atRisk).toHaveLength(1);
    expect(res.dueSoon).toHaveLength(0);
    expect(res.changesRequested).toHaveLength(1);
    expect(inboxTotal(res)).toBe(1);
  });

  it('ignores undated posts for date buckets', () => {
    const e = entry('draft', null);
    const res = run([e], { canApprove: true });
    expect(inboxTotal(res)).toBe(0);
  });

  it('sorts by date, undated last, and caps each bucket', () => {
    const many = Array.from({ length: 25 }, (_, i) => entry('in_review', addDays(TODAY, 30 - i), OTHER));
    const undated = entry('in_review', null, OTHER);
    const res = bucketCalendarInbox({
      entries: [undated, ...many], userId: ME, canApprove: true, isAdmin: false, today: TODAY, cap: 20,
    });
    expect(res.toApprove).toHaveLength(20);
    expect(res.toApprove[0].publishDate).toBe(addDays(TODAY, 6));
    expect(res.toApprove.some((i) => i.id === undated.id)).toBe(false);
  });

  it('falls back to Untitled and carries the assignee name', () => {
    const e = { ...entry('in_review', TODAY, OTHER), title: '', assigneeName: 'Ada' };
    const [item] = run([e], { canApprove: true }).toApprove;
    expect(item.title).toBe('Untitled');
    expect(item.assigneeName).toBe('Ada');
  });

  it('emptyInbox has nothing waiting', () => {
    expect(inboxTotal(emptyInbox(TODAY))).toBe(0);
  });
});
