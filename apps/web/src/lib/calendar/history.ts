// Per-post history: merges what the database already records about one
// calendar post (node creation, approval, reschedules, notifications, comment
// threads) into one newest-first list. Pure (no I/O); history-actions.ts
// fetches the rows.

export type HistoryEventKind = 'created' | 'approved' | 'moved' | 'notified' | 'commented' | 'suggested' | 'suggestion_resolved';

export interface HistoryEvent {
  id: string;
  kind: HistoryEventKind;
  /** ISO timestamp. */
  at: string;
  /** Who did it; null for system events (emails, reminders). */
  actorName: string | null;
  /** The rest of the line after the actor, e.g. "moved Dec 15 → Dec 20". */
  text: string;
}

export interface HistoryInput {
  node: { created_at: string | null; created_by: string | null } | null;
  entry: { approved_at: string | null; approved_by: string | null };
  moves: { id: number | string; moved_by: string; from_date: string | null; to_date: string | null; created_at: string; updated_at: string | null }[];
  notifications: { kind: string; dedupe_key: string; created_at: string }[];
  /** One per comment thread: who opened it and when. */
  threads: { id: string; created_at: string; user_id: string | null }[];
  /** Suggested edits (migration 44); optional so older callers keep working. */
  suggestions?: {
    id: string;
    author_id: string | null;
    status: string;
    original_text: string;
    proposed_text: string;
    created_at: string;
    resolved_by: string | null;
    resolved_at: string | null;
  }[];
  names: Map<string, string>;
}

/** Shortened quote for a history line: first line, collapsed spaces, max `max` chars. */
export function quote(text: string, max = 40): string {
  const one = text.replace(/\s+/g, ' ').trim();
  if (!one) return '(empty)';
  return `“${one.length > max ? `${one.slice(0, max - 1).trimEnd()}…` : one}”`;
}

/** Most events returned. */
export const HISTORY_LIMIT = 50;

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function day(d: string | null): string {
  if (!d) return 'no date';
  const [, m, dd] = d.split('-').map(Number);
  if (!m || !dd) return d;
  return `${MONTHS[m - 1]} ${dd}`;
}

/** What each email kind says about the post, as a system line. */
const NOTIFIED: Record<string, string> = {
  assigned: 'Assignment email sent',
  review_requested: 'Sent for approval',
  approved: 'Approval email sent',
  changes_requested: 'Changes requested',
  comment: 'Comment email sent',
  due_tomorrow: 'Due tomorrow reminder sent',
  overdue: 'Overdue reminder sent',
  client_review: 'Client left feedback',
  schedule_changed: 'Reschedule email sent',
};

export function buildPostHistory(input: HistoryInput): HistoryEvent[] {
  const name = (id: string | null) => (id ? input.names.get(id) ?? 'Someone' : 'Someone');
  const events: HistoryEvent[] = [];

  if (input.node?.created_at) {
    events.push({
      id: 'created',
      kind: 'created',
      at: input.node.created_at,
      actorName: name(input.node.created_by),
      text: 'created this post',
    });
  }

  if (input.entry.approved_at) {
    events.push({
      id: 'approved',
      kind: 'approved',
      at: input.entry.approved_at,
      actorName: name(input.entry.approved_by),
      text: 'approved',
    });
  }

  for (const m of input.moves) {
    events.push({
      id: `moved:${m.id}`,
      kind: 'moved',
      at: m.updated_at ?? m.created_at,
      actorName: name(m.moved_by),
      text: `moved ${day(m.from_date)} → ${day(m.to_date)}`,
    });
  }

  // One email event goes to several people: one line per (kind, dedupe_key),
  // at the first send, with a recipient count.
  const groups = new Map<string, { kind: string; at: string; count: number }>();
  for (const n of input.notifications) {
    // The approval itself is already a first-class event above.
    if (n.kind === 'approved' && input.entry.approved_at) continue;
    const key = `${n.kind}\u0000${n.dedupe_key}`;
    const g = groups.get(key);
    if (!g) groups.set(key, { kind: n.kind, at: n.created_at, count: 1 });
    else {
      g.count += 1;
      if (n.created_at < g.at) g.at = n.created_at;
    }
  }
  for (const [key, g] of groups) {
    const what = NOTIFIED[g.kind] ?? 'Email sent';
    events.push({
      id: `notified:${key}`,
      kind: 'notified',
      at: g.at,
      actorName: null,
      text: g.count > 1 ? `${what} · ${g.count} people notified` : what,
    });
  }

  for (const t of input.threads) {
    events.push({
      id: `commented:${t.id}`,
      kind: 'commented',
      at: t.created_at,
      actorName: name(t.user_id),
      text: 'commented',
    });
  }

  for (const s of input.suggestions ?? []) {
    const change = s.proposed_text.trim()
      ? `${quote(s.original_text)} → ${quote(s.proposed_text)}`
      : `remove ${quote(s.original_text)}`;
    events.push({
      id: `suggested:${s.id}`,
      kind: 'suggested',
      at: s.created_at,
      actorName: name(s.author_id),
      text: `suggested ${change}`,
    });
    if (s.resolved_at && (s.status === 'accepted' || s.status === 'rejected')) {
      events.push({
        id: `suggestion_resolved:${s.id}`,
        kind: 'suggestion_resolved',
        at: s.resolved_at,
        actorName: name(s.resolved_by),
        text: `${s.status} the suggestion ${quote(s.original_text, 24)}`,
      });
    } else if (s.resolved_at && s.status === 'stale') {
      events.push({
        id: `suggestion_resolved:${s.id}`,
        kind: 'suggestion_resolved',
        at: s.resolved_at,
        actorName: null,
        text: `Suggestion ${quote(s.original_text, 24)} went out of date (the text changed)`,
      });
    }
  }

  return events
    .filter((e) => !Number.isNaN(Date.parse(e.at)))
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at) || a.id.localeCompare(b.id))
    .slice(0, HISTORY_LIMIT);
}

/** "Dec 14, 10:02" in the given time zone (calendar teams are on Lagos time). */
export function formatHistoryTime(iso: string, timeZone = 'Africa/Lagos'): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  return `${get('month')} ${get('day')}, ${get('hour')}:${get('minute')}`;
}
