import { describe, it, expect, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  formatRelativeTime,
  mergeActivity,
  isMeaningfulEdit,
  displayName,
  nodeLabel,
  calendarStatusTitle,
  calendarRowsToActivity,
  getWorkspaceActivity,
  filterActivity,
  groupActivity,
  isActivityFilter,
  type ActivityItem,
} from './activity';

const NOW = new Date('2026-12-14T12:00:00.000Z');
const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString();

describe('formatRelativeTime', () => {
  it('formats recent times compactly', () => {
    expect(formatRelativeTime(ago(10_000), NOW)).toBe('just now');
    expect(formatRelativeTime(ago(2 * 60_000), NOW)).toBe('2m ago');
    expect(formatRelativeTime(ago(50_000), NOW)).toBe('1m ago');
    expect(formatRelativeTime(ago(3 * 3_600_000), NOW)).toBe('3h ago');
    expect(formatRelativeTime(ago(2 * 86_400_000), NOW)).toBe('2d ago');
  });

  it('falls back to a date after a week', () => {
    expect(formatRelativeTime('2026-11-01T12:00:00.000Z', NOW)).toBe('Nov 1');
    expect(formatRelativeTime('2025-11-01T12:00:00.000Z', NOW)).toBe('Nov 1, 2025');
  });

  it('treats future timestamps as just now and bad input as empty', () => {
    expect(formatRelativeTime(new Date(NOW.getTime() + 60_000).toISOString(), NOW)).toBe('just now');
    expect(formatRelativeTime('not a date', NOW)).toBe('');
  });
});

describe('mergeActivity', () => {
  it('merges sources newest first, dedupes ids and caps the result', () => {
    const a = [{ id: 'a1', at: ago(5_000) }, { id: 'a2', at: ago(50_000) }];
    const b = [{ id: 'b1', at: ago(1_000) }, { id: 'a1', at: ago(1) }, { id: 'bad', at: 'nope' }];
    expect(mergeActivity([a, b], 10).map((i) => i.id)).toEqual(['b1', 'a1', 'a2']);
    expect(mergeActivity([a, b], 2).map((i) => i.id)).toEqual(['b1', 'a1']);
    expect(mergeActivity([], 5)).toEqual([]);
  });
});

describe('small helpers', () => {
  it('isMeaningfulEdit needs more than a minute after creation', () => {
    expect(isMeaningfulEdit(ago(120_000), ago(30_000))).toBe(true);
    expect(isMeaningfulEdit(ago(60_000), ago(30_000))).toBe(false);
    expect(isMeaningfulEdit('x', ago(0))).toBe(false);
  });

  it('displayName falls back from full name to email to Someone', () => {
    expect(displayName({ full_name: ' Ada ', email: 'a@x.com' })).toBe('Ada');
    expect(displayName({ full_name: null, email: 'ada@x.com' })).toBe('ada');
    expect(displayName(undefined)).toBe('Someone');
  });

  it('nodeLabel prefers the sidebar name, then the title', () => {
    expect(nodeLabel({ name: 'Side', title: 'H1' })).toBe('Side');
    expect(nodeLabel({ name: null, title: 'H1' })).toBe('H1');
    expect(nodeLabel(null)).toBe('Untitled');
  });

  it('calendarStatusTitle maps known statuses and degrades for unknown ones', () => {
    expect(calendarStatusTitle('in_review')).toBe('Sent for review');
    expect(calendarStatusTitle('some_new')).toBe('Marked some new');
  });
});

describe('calendarRowsToActivity', () => {
  const base = {
    node_id: 'n1',
    nodes: { id: 'n1', title: 'Launch post', name: null, is_archived: false },
    approved_at: null,
    approved_by: null,
  };

  it('emits an approval and a later status change', () => {
    const items = calendarRowsToActivity(
      [{ ...base, id: 'c1', status: 'scheduled', created_at: ago(9e6), updated_at: ago(1e6), approved_at: ago(5e6), approved_by: 'u1' }],
      'acme',
    );
    expect(items.map((i) => [i.kind, i.title, i.actorId])).toEqual([
      ['calendar_approved', 'Approved', 'u1'],
      ['calendar_status', 'Scheduled', null],
    ]);
    expect(items[0].targetHref).toBe('/w/acme/n/n1');
    expect(items[0].targetTitle).toBe('Launch post');
    expect(items[0].category).toBe('calendar');
    expect(items[0].nodeId).toBe('n1');
    expect(items[1].calendar).toEqual({ entryId: 'c1', status: 'scheduled', publishDate: null });
  });

  it('carries the publish date for the calendar link', () => {
    const [item] = calendarRowsToActivity(
      [{ ...base, id: 'r', status: 'in_review', publish_date: '2026-12-20', created_at: ago(9e6), updated_at: ago(1e6) }],
      'acme',
    );
    expect(item.calendar).toEqual({ entryId: 'r', status: 'in_review', publishDate: '2026-12-20' });
  });

  it('skips fresh drafts, duplicate approvals and archived nodes', () => {
    const items = calendarRowsToActivity(
      [
        { ...base, id: 'd', status: 'draft', created_at: ago(1000), updated_at: ago(1000) },
        { ...base, id: 'a', status: 'approved', created_at: ago(9e6), updated_at: ago(5e6), approved_at: ago(5e6), approved_by: 'u1' },
        { ...base, id: 'x', status: 'published', created_at: ago(9e6), updated_at: ago(1e6), nodes: { ...base.nodes, is_archived: true } },
      ],
      'acme',
    );
    expect(items.map((i) => i.id)).toEqual(['calendar-approved:a']);
  });
});

/** Minimal chainable Supabase stub: each `from(table)` resolves to `results[table]`. */
function stubClient(results: Record<string, { data?: unknown; error?: unknown } | Error>) {
  const nodeCalls: string[] = [];
  const from = vi.fn((table: string) => {
    const builder: Record<string, unknown> = {};
    for (const m of ['select', 'eq', 'neq', 'in']) builder[m] = () => builder;
    builder.order = (col: string) => {
      if (table === 'nodes') nodeCalls.push(col);
      return builder;
    };
    const resolve = () => {
      const key = table === 'nodes' ? `nodes:${nodeCalls.shift()}` : table;
      const r = results[key] ?? { data: [] };
      return r instanceof Error ? Promise.reject(r) : Promise.resolve({ data: r.data ?? null, error: r.error ?? null });
    };
    builder.limit = () => resolve();
    builder.then = (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) => resolve().then(ok, bad);
    return builder;
  });
  return { from } as unknown as SupabaseClient;
}

describe('getWorkspaceActivity', () => {
  it('merges sources, resolves names, and survives a failing source', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const supabase = stubClient({
      'nodes:created_at': {
        data: [{ id: 'p1', title: 'Plan', name: null, type: 'document', created_by: 'u1', created_at: ago(3e6), updated_at: ago(3e6) }],
      },
      'nodes:updated_at': {
        data: [{ id: 'p2', title: 'Notes', name: null, type: 'document', created_by: 'u1', created_at: ago(9e6), updated_at: ago(1e6) }],
      },
      comments: {
        data: [{ id: 'c1', created_at: ago(2e6), user_id: 'u2', comment_threads: { node_id: 'p1', nodes: { id: 'p1', title: 'Plan', name: null, is_archived: false } } }],
      },
      calendar_entries: new Error('boom'),
      users: { data: [{ id: 'u1', full_name: 'Ada Lovelace', email: 'ada@x.com' }, { id: 'u2', full_name: null, email: 'bob@x.com' }] },
    });

    const items = await getWorkspaceActivity(supabase, 'biz', 'acme', 10);

    expect(items.map((i) => [i.kind, i.actorName, i.targetHref])).toEqual([
      ['page_edited', null, '/w/acme/n/p2'],
      ['comment', 'bob', '/w/acme/n/p1'],
      ['page_created', 'Ada Lovelace', '/w/acme/n/p1'],
    ]);
    expect(errSpy).toHaveBeenCalled();
    errSpy.mockRestore();
  });
});

const item = (id: string, nodeId: string, extra: Partial<ActivityItem> = {}): ActivityItem => ({
  id,
  kind: 'page_edited',
  category: 'page',
  nodeId,
  actorName: null,
  title: 'Edited',
  targetTitle: nodeId,
  targetHref: `/w/acme/n/${nodeId}`,
  at: ago(0),
  ...extra,
});

describe('filterActivity', () => {
  it('keeps everything for all, else one category', () => {
    const items = [
      item('a', 'n1'),
      item('b', 'n2', { kind: 'comment', category: 'comment' }),
      item('c', 'n3', { kind: 'calendar_status', category: 'calendar' }),
    ];
    expect(filterActivity(items, 'all').map((i) => i.id)).toEqual(['a', 'b', 'c']);
    expect(filterActivity(items, 'pages').map((i) => i.id)).toEqual(['a']);
    expect(filterActivity(items, 'comments').map((i) => i.id)).toEqual(['b']);
    expect(filterActivity(items, 'calendar').map((i) => i.id)).toEqual(['c']);
  });

  it('validates filter values from the URL', () => {
    expect(isActivityFilter('calendar')).toBe(true);
    expect(isActivityFilter('nope')).toBe(false);
    expect(isActivityFilter(undefined)).toBe(false);
  });
});

describe('groupActivity', () => {
  it('folds consecutive items about the same node, keeping feed order', () => {
    const cal = { entryId: 'e1', status: 'in_review', publishDate: '2026-12-20' };
    const groups = groupActivity([
      item('a', 'n1'),
      item('b', 'n1', { kind: 'calendar_status', category: 'calendar', calendar: cal }),
      item('c', 'n1', { kind: 'comment', category: 'comment', threadId: 't1' }),
      item('d', 'n2'),
      item('e', 'n1'),
    ]);
    expect(groups.map((g) => [g.id, g.nodeId, g.items.map((i) => i.id)])).toEqual([
      ['a', 'n1', ['a', 'b', 'c']],
      ['d', 'n2', ['d']],
      ['e', 'n1', ['e']],
    ]);
    expect(groups[0].calendar).toEqual(cal);
    expect(groups[0].threadId).toBe('t1');
    expect(groups[1].calendar).toBeNull();
    expect(groupActivity([])).toEqual([]);
  });
});
