import { describe, expect, it } from 'vitest';
import { buildPostHistory, formatHistoryTime, HISTORY_LIMIT, quote, type HistoryInput } from './history';

const names = new Map([
  ['u-aise', 'Aise'],
  ['u-tobi', 'Tobi'],
]);

function input(overrides: Partial<HistoryInput> = {}): HistoryInput {
  return {
    node: { created_at: '2026-12-10T09:00:00Z', created_by: 'u-tobi' },
    entry: { approved_at: null, approved_by: null },
    moves: [],
    notifications: [],
    threads: [],
    names,
    ...overrides,
  };
}

describe('buildPostHistory', () => {
  it('lists creation, approval, moves and comments newest first', () => {
    const events = buildPostHistory(
      input({
        entry: { approved_at: '2026-12-14T09:02:00Z', approved_by: 'u-aise' },
        moves: [{ id: 1, moved_by: 'u-tobi', from_date: '2026-12-15', to_date: '2026-12-20', created_at: '2026-12-12T08:00:00Z', updated_at: '2026-12-13T08:00:00Z' }],
        threads: [{ id: 't1', created_at: '2026-12-11T10:00:00Z', user_id: 'u-aise' }],
      })
    );
    expect(events.map((e) => [e.kind, e.actorName, e.text])).toEqual([
      ['approved', 'Aise', 'approved'],
      ['moved', 'Tobi', 'moved Dec 15 → Dec 20'],
      ['commented', 'Aise', 'commented'],
      ['created', 'Tobi', 'created this post'],
    ]);
  });

  it('uses the move created_at when updated_at is missing, and "no date" for empty dates', () => {
    const [e] = buildPostHistory(
      input({
        node: null,
        moves: [{ id: 2, moved_by: 'u-aise', from_date: null, to_date: '2026-01-03', created_at: '2026-12-12T08:00:00Z', updated_at: null }],
      })
    );
    expect(e.at).toBe('2026-12-12T08:00:00Z');
    expect(e.text).toBe('moved no date → Jan 3');
  });

  it('groups one email event sent to several people', () => {
    const events = buildPostHistory(
      input({
        node: null,
        notifications: [
          { kind: 'review_requested', dedupe_key: 'k1', created_at: '2026-12-12T10:00:01Z' },
          { kind: 'review_requested', dedupe_key: 'k1', created_at: '2026-12-12T10:00:00Z' },
          { kind: 'overdue', dedupe_key: 'k2', created_at: '2026-12-13T06:00:00Z' },
        ],
      })
    );
    expect(events.map((e) => [e.actorName, e.text, e.at])).toEqual([
      [null, 'Overdue reminder sent', '2026-12-13T06:00:00Z'],
      [null, 'Sent for approval · 2 people notified', '2026-12-12T10:00:00Z'],
    ]);
  });

  it('skips the approved email when the approval itself is known', () => {
    const events = buildPostHistory(
      input({
        node: null,
        entry: { approved_at: '2026-12-14T09:02:00Z', approved_by: 'u-aise' },
        notifications: [{ kind: 'approved', dedupe_key: 'a', created_at: '2026-12-14T09:02:01Z' }],
      })
    );
    expect(events).toHaveLength(1);
    expect(events[0].kind).toBe('approved');
  });

  it('keeps the approved email when no approval is recorded', () => {
    const events = buildPostHistory(
      input({ node: null, notifications: [{ kind: 'approved', dedupe_key: 'a', created_at: '2026-12-14T09:02:01Z' }] })
    );
    expect(events[0].text).toBe('Approval email sent');
  });

  it('names unknown users "Someone" and drops bad timestamps', () => {
    const events = buildPostHistory(
      input({
        node: { created_at: 'garbage', created_by: 'u-x' },
        threads: [{ id: 't', created_at: '2026-12-11T10:00:00Z', user_id: 'u-gone' }],
      })
    );
    expect(events).toHaveLength(1);
    expect(events[0].actorName).toBe('Someone');
  });

  it('caps the list', () => {
    const threads = Array.from({ length: HISTORY_LIMIT + 10 }, (_, i) => ({
      id: `t${i}`,
      created_at: new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString(),
      user_id: 'u-aise',
    }));
    expect(buildPostHistory(input({ threads }))).toHaveLength(HISTORY_LIMIT);
  });
});

describe('formatHistoryTime', () => {
  it('formats in Lagos time, 24h', () => {
    // 09:02 UTC = 10:02 WAT
    expect(formatHistoryTime('2026-12-14T09:02:00Z')).toBe('Dec 14, 10:02');
  });
  it('accepts another time zone', () => {
    expect(formatHistoryTime('2026-12-14T23:30:00Z', 'UTC')).toBe('Dec 14, 23:30');
  });
  it('returns empty for a bad date', () => {
    expect(formatHistoryTime('nope')).toBe('');
  });
});

describe('suggestions in history', () => {
  const base = {
    author_id: 'u-tobi',
    original_text: 'alpha',
    proposed_text: 'ALPHA',
    created_at: '2026-12-11T10:00:00Z',
  };

  it('shows who suggested what, and who accepted it', () => {
    const events = buildPostHistory(input({
      node: null,
      suggestions: [{ ...base, id: 's1', status: 'accepted', resolved_by: 'u-aise', resolved_at: '2026-12-11T11:00:00Z' }],
    }));
    expect(events.map((e) => [e.actorName, e.text])).toEqual([
      ['Aise', 'accepted the suggestion “alpha”'],
      ['Tobi', 'suggested “alpha” → “ALPHA”'],
    ]);
  });

  it('shows open, rejected, stale and removal suggestions', () => {
    const events = buildPostHistory(input({
      node: null,
      suggestions: [
        { ...base, id: 'open', status: 'open', resolved_by: null, resolved_at: null },
        { ...base, id: 'rej', status: 'rejected', resolved_by: 'u-aise', resolved_at: '2026-12-12T09:00:00Z' },
        { ...base, id: 'stale', status: 'stale', resolved_by: 'u-aise', resolved_at: '2026-12-13T09:00:00Z', proposed_text: '' },
      ],
    }));
    const texts = events.map((e) => `${e.actorName ?? '-'}: ${e.text}`);
    expect(texts).toContain('Aise: rejected the suggestion “alpha”');
    expect(texts).toContain('-: Suggestion “alpha” went out of date (the text changed)');
    expect(texts).toContain('Tobi: suggested remove “alpha”');
    expect(texts.filter((t) => t.startsWith('Tobi: suggested')).length).toBe(3);
  });

  it('shortens long quotes', () => {
    expect(quote('a'.repeat(60))).toBe(`“${'a'.repeat(39)}…”`);
    expect(quote('  two\n  lines ')).toBe('“two lines”');
  });
});

