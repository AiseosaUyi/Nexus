import type { SupabaseClient } from '@supabase/supabase-js';

/**
 * Workspace activity feed (the Updates page).
 *
 * Built from rows the signed-in user can already read under RLS — always pass
 * the user's server client, never the service client. Every source is bounded
 * by `limit`, runs in parallel, and is allowed to fail on its own: a broken
 * source is logged and skipped so the page still renders.
 *
 * Sources:
 *   - nodes            page created (created_at/created_by), page edited
 *                      (updated_at more than a minute after created_at; there
 *                      is no updated_by column, so edits carry no actor)
 *   - comments         joined through comment_threads -> nodes
 *   - calendar_entries approval (approved_at/approved_by) and the current
 *                      status as of updated_at (no actor column)
 *
 * Not used: mcp_audit_log has RLS on with no SELECT policy (service-only), and
 * calendar_notifications has one row per email recipient with no actor, which
 * would only duplicate the calendar status items.
 */

export type ActivityKind =
  | 'page_created'
  | 'page_edited'
  | 'comment'
  | 'calendar_approved'
  | 'calendar_status';

/** Filter tabs on the Updates page. */
export type ActivityCategory = 'calendar' | 'page' | 'comment';
export type ActivityFilter = 'all' | 'calendar' | 'pages' | 'comments';
export const ACTIVITY_FILTERS: ActivityFilter[] = ['all', 'calendar', 'pages', 'comments'];

/** Current state of the calendar post an item is about (rows are read live). */
export interface ActivityCalendarMeta {
  entryId: string;
  status: string;
  publishDate: string | null;
}

export interface ActivityItem {
  id: string;
  kind: ActivityKind;
  category: ActivityCategory;
  /** The page/post the item is about; consecutive items are grouped by it. */
  nodeId: string;
  /** null when the source has no actor column (edits, calendar status). */
  actorName: string | null;
  /** Verb phrase shown before the target, e.g. "Commented on". */
  title: string;
  targetTitle: string;
  targetHref: string;
  /** ISO timestamp. */
  at: string;
  /** Calendar items only. */
  calendar?: ActivityCalendarMeta;
  /** Comment items only. */
  threadId?: string;
}

/** An activity item before actor ids are resolved to names. */
export interface RawActivity extends Omit<ActivityItem, 'actorName'> {
  actorId: string | null;
}

interface ActivityUser {
  id: string;
  full_name: string | null;
  email: string | null;
}

const EDIT_GRACE_MS = 60_000;

// ── Pure helpers ────────────────────────────────────────────────────────────

/** "just now", "2m ago", "3h ago", "5d ago", then a short date. */
export function formatRelativeTime(iso: string, now: Date = new Date()): string {
  const then = new Date(iso);
  const ms = then.getTime();
  if (Number.isNaN(ms)) return '';
  const diffSec = Math.max(0, Math.floor((now.getTime() - ms) / 1000));
  if (diffSec < 45) return 'just now';
  const min = Math.floor(diffSec / 60);
  if (min < 60) return `${Math.max(1, min)}m ago`;
  const hours = Math.floor(min / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d ago`;
  return then.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    ...(then.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}),
  });
}

/** Merge several sources, drop duplicate ids, newest first, capped at `limit`. */
export function mergeActivity<T extends { id: string; at: string }>(
  sources: T[][],
  limit: number,
): T[] {
  const seen = new Set<string>();
  const all: T[] = [];
  for (const source of sources) {
    for (const item of source) {
      if (seen.has(item.id) || Number.isNaN(new Date(item.at).getTime())) continue;
      seen.add(item.id);
      all.push(item);
    }
  }
  all.sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime());
  return all.slice(0, Math.max(0, limit));
}

/** True when a node was touched meaningfully after it was created. */
export function isMeaningfulEdit(createdAt: string, updatedAt: string): boolean {
  const created = new Date(createdAt).getTime();
  const updated = new Date(updatedAt).getTime();
  if (Number.isNaN(created) || Number.isNaN(updated)) return false;
  return updated - created > EDIT_GRACE_MS;
}

/** Display name: full name, else the email's local part, else "Someone". */
export function displayName(user: Pick<ActivityUser, 'full_name' | 'email'> | undefined): string {
  const full = user?.full_name?.trim();
  if (full) return full;
  const local = user?.email?.split('@')[0]?.trim();
  return local || 'Someone';
}

export function nodeLabel(node: { title?: string | null; name?: string | null } | null | undefined): string {
  return node?.name?.trim() || node?.title?.trim() || 'Untitled';
}

const CALENDAR_STATUS_TITLES: Record<string, string> = {
  draft: 'Saved as draft',
  in_review: 'Sent for review',
  approved: 'Approved',
  changes_requested: 'Requested changes on',
  scheduled: 'Scheduled',
  published: 'Published',
  cancelled: 'Cancelled',
};

export function calendarStatusTitle(status: string): string {
  return CALENDAR_STATUS_TITLES[status] ?? `Marked ${status.replace(/_/g, ' ')}`;
}

export function isActivityFilter(v: unknown): v is ActivityFilter {
  return typeof v === 'string' && (ACTIVITY_FILTERS as string[]).includes(v);
}

const FILTER_CATEGORY: Record<Exclude<ActivityFilter, 'all'>, ActivityCategory> = {
  calendar: 'calendar',
  pages: 'page',
  comments: 'comment',
};

export function filterActivity<T extends { category: ActivityCategory }>(items: T[], filter: ActivityFilter): T[] {
  if (filter === 'all') return items;
  const want = FILTER_CATEGORY[filter];
  return items.filter((i) => i.category === want);
}

export interface ActivityGroup<T extends ActivityItem = ActivityItem> {
  /** Id of the newest item. */
  id: string;
  nodeId: string;
  targetTitle: string;
  targetHref: string;
  /** Newest first, as in the feed. */
  items: T[];
  /** The post's current calendar state, if any item carries it. */
  calendar: ActivityCalendarMeta | null;
  /** Newest comment thread in the group, if any. */
  threadId: string | null;
}

/**
 * Folds runs of consecutive items about the same page/post into one group
 * ("3 updates to Launch post"). Non-consecutive items stay separate so the
 * feed keeps its order.
 */
export function groupActivity<T extends ActivityItem>(items: T[]): ActivityGroup<T>[] {
  const groups: ActivityGroup<T>[] = [];
  for (const item of items) {
    const last = groups[groups.length - 1];
    if (last && last.nodeId === item.nodeId) {
      last.items.push(item);
      if (!last.calendar && item.calendar) last.calendar = item.calendar;
      if (!last.threadId && item.threadId) last.threadId = item.threadId;
      continue;
    }
    groups.push({
      id: item.id,
      nodeId: item.nodeId,
      targetTitle: item.targetTitle,
      targetHref: item.targetHref,
      items: [item],
      calendar: item.calendar ?? null,
      threadId: item.threadId ?? null,
    });
  }
  return groups;
}

function createdTitle(type: string | null | undefined): string {
  if (type === 'folder') return 'Created a folder';
  if (type === 'calendar') return 'Added a calendar post';
  return 'Created a page';
}

/** Supabase returns a to-one embed as an object, but types it loosely; accept both. */
function one<T>(value: T | T[] | null | undefined): T | null {
  if (Array.isArray(value)) return value[0] ?? null;
  return value ?? null;
}

// ── Sources ─────────────────────────────────────────────────────────────────

interface NodeRow {
  id: string;
  title: string | null;
  name: string | null;
  type: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

interface ThreadEmbed {
  id?: string;
  node_id: string;
  nodes: NodeEmbed | NodeEmbed[] | null;
}

interface CommentRow {
  id: string;
  created_at: string;
  user_id: string | null;
  comment_threads: ThreadEmbed | ThreadEmbed[] | null;
}

interface NodeEmbed {
  id: string;
  title: string | null;
  name: string | null;
  is_archived: boolean | null;
}

interface CalendarRow {
  id: string;
  node_id: string;
  status: string;
  publish_date?: string | null;
  created_at: string;
  updated_at: string;
  approved_at: string | null;
  approved_by: string | null;
  nodes: NodeEmbed | NodeEmbed[] | null;
}

type Ctx = { supabase: SupabaseClient; businessId: string; slug: string; limit: number };

const nodeHref = (slug: string, nodeId: string) => `/w/${slug}/n/${nodeId}`;
const nodeCategory = (type: string | null): ActivityCategory => (type === 'calendar' ? 'calendar' : 'page');

async function pagesCreated({ supabase, businessId, slug, limit }: Ctx): Promise<RawActivity[]> {
  const { data, error } = await supabase
    .from('nodes')
    .select('id, title, name, type, created_by, created_at, updated_at')
    .eq('business_id', businessId)
    .eq('is_archived', false)
    .order('created_at', { ascending: false })
    .limit(limit);
  if (error) throw error;
  return ((data ?? []) as NodeRow[]).map((n) => ({
    id: `node-created:${n.id}`,
    kind: 'page_created' as const,
    category: nodeCategory(n.type),
    nodeId: n.id,
    actorId: n.created_by,
    title: createdTitle(n.type),
    targetTitle: nodeLabel(n),
    targetHref: nodeHref(slug, n.id),
    at: n.created_at,
  }));
}

async function pagesEdited({ supabase, businessId, slug, limit }: Ctx): Promise<RawActivity[]> {
  const { data, error } = await supabase
    .from('nodes')
    .select('id, title, name, type, created_by, created_at, updated_at')
    .eq('business_id', businessId)
    .eq('is_archived', false)
    .neq('type', 'folder')
    .order('updated_at', { ascending: false })
    .limit(limit);
  if (error) throw error;
  return ((data ?? []) as NodeRow[])
    .filter((n) => isMeaningfulEdit(n.created_at, n.updated_at))
    .map((n) => ({
      id: `node-edited:${n.id}`,
      kind: 'page_edited' as const,
      category: nodeCategory(n.type),
      nodeId: n.id,
      actorId: null,
      title: 'Edited',
      targetTitle: nodeLabel(n),
      targetHref: nodeHref(slug, n.id),
      at: n.updated_at,
    }));
}

async function comments({ supabase, businessId, slug, limit }: Ctx): Promise<RawActivity[]> {
  // !inner on both hops so the business filter on the nested node narrows
  // the comment rows themselves (a user may belong to several workspaces).
  const { data, error } = await supabase
    .from('comments')
    .select('id, created_at, user_id, comment_threads!inner(id, node_id, nodes!inner(id, title, name, business_id, is_archived))')
    .eq('comment_threads.nodes.business_id', businessId)
    .order('created_at', { ascending: false })
    .limit(limit);
  if (error) throw error;
  const items: RawActivity[] = [];
  for (const c of (data ?? []) as unknown as CommentRow[]) {
    const thread = one(c.comment_threads);
    const node = one(thread?.nodes);
    if (!thread || !node || node.is_archived) continue;
    items.push({
      id: `comment:${c.id}`,
      kind: 'comment',
      category: 'comment',
      nodeId: thread.node_id,
      actorId: c.user_id,
      title: 'Commented on',
      targetTitle: nodeLabel(node),
      targetHref: nodeHref(slug, thread.node_id),
      at: c.created_at,
      ...(thread.id ? { threadId: thread.id } : {}),
    });
  }
  return items;
}

async function calendar({ supabase, businessId, slug, limit }: Ctx): Promise<RawActivity[]> {
  const { data, error } = await supabase
    .from('calendar_entries')
    .select('id, node_id, status, publish_date, created_at, updated_at, approved_at, approved_by, nodes(id, title, name, is_archived)')
    .eq('business_id', businessId)
    .order('updated_at', { ascending: false })
    .limit(limit);
  if (error) throw error;
  return calendarRowsToActivity((data ?? []) as unknown as CalendarRow[], slug);
}

/** Exported for tests: approval + status items from calendar rows. */
export function calendarRowsToActivity(rows: CalendarRow[], slug: string): RawActivity[] {
  const items: RawActivity[] = [];
  for (const row of rows) {
    const node = one(row.nodes);
    if (node?.is_archived) continue;
    const targetTitle = nodeLabel(node);
    const targetHref = nodeHref(slug, row.node_id);
    const common = {
      category: 'calendar' as const,
      nodeId: row.node_id,
      targetTitle,
      targetHref,
      calendar: { entryId: row.id, status: row.status, publishDate: row.publish_date ?? null },
    };

    if (row.approved_at) {
      items.push({
        id: `calendar-approved:${row.id}`,
        kind: 'calendar_approved',
        ...common,
        actorId: row.approved_by,
        title: 'Approved',
        at: row.approved_at,
      });
    }

    // A fresh draft is already covered by "Added a calendar post"; an approved
    // row whose last change was the approval is covered by the item above.
    const freshDraft = row.status === 'draft' && !isMeaningfulEdit(row.created_at, row.updated_at);
    const sameAsApproval =
      row.status === 'approved' &&
      !!row.approved_at &&
      Math.abs(new Date(row.updated_at).getTime() - new Date(row.approved_at).getTime()) <= EDIT_GRACE_MS;
    if (freshDraft || sameAsApproval) continue;

    items.push({
      id: `calendar-status:${row.id}`,
      kind: 'calendar_status',
      ...common,
      actorId: null,
      title: calendarStatusTitle(row.status),
      at: row.updated_at,
    });
  }
  return items;
}

async function settle(name: string, run: Promise<RawActivity[]>): Promise<RawActivity[]> {
  try {
    return await run;
  } catch (err) {
    console.error(`[activity] source "${name}" failed:`, err);
    return [];
  }
}

/**
 * Newest-first activity for a workspace. `slug` builds item links.
 * Never throws: failing sources are logged and skipped.
 */
export async function getWorkspaceActivity(
  supabase: SupabaseClient,
  businessId: string,
  slug: string,
  limit = 50,
): Promise<ActivityItem[]> {
  const bounded = Math.min(Math.max(1, Math.floor(limit)), 200);
  const ctx: Ctx = { supabase, businessId, slug, limit: bounded };

  const sources = await Promise.all([
    settle('pages_created', pagesCreated(ctx)),
    settle('pages_edited', pagesEdited(ctx)),
    settle('comments', comments(ctx)),
    settle('calendar', calendar(ctx)),
  ]);
  const merged = mergeActivity(sources, bounded);

  const actorIds = [...new Set(merged.map((i) => i.actorId).filter((id): id is string => !!id))];
  const users = new Map<string, ActivityUser>();
  if (actorIds.length > 0) {
    try {
      const { data, error } = await supabase
        .from('users')
        .select('id, full_name, email')
        .in('id', actorIds);
      if (error) throw error;
      for (const u of (data ?? []) as ActivityUser[]) users.set(u.id, u);
    } catch (err) {
      console.error('[activity] resolving actor names failed:', err);
    }
  }

  return merged.map(({ actorId, ...item }) => ({
    ...item,
    actorName: actorId ? displayName(users.get(actorId)) : null,
  }));
}
