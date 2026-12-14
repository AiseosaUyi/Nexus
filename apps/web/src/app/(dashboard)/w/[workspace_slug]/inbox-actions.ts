'use server';

// "Waiting on you" for the workspace Home: the signed-in user's content-calendar
// to-dos, and batch approval. Approval rules come from lib/calendar/approval.ts;
// bucketing from lib/calendar/inbox.ts.

import { z } from 'zod';
import { createClient } from '@/lib/supabase/server';
import { getCurrentUser } from '@/lib/data/queries';
import { decideStatusChange, isApprover as isCalendarApprover, type CalendarStatus } from '@/lib/calendar/approval';
import { sendCalendarNotification } from '@/lib/calendar/notify';
import { addDays, bucketCalendarInbox, emptyInbox, DUE_SOON_DAYS, type CalendarInbox, type InboxEntry } from '@/lib/calendar/inbox';
import { lagosDate } from '@/lib/calendar/dates';
import { EVENT_HORIZON_DAYS, EVENT_LEAD_DAYS, GAP_WEEKS, emptyWeeks, eventsWithoutPosts, type PlanningGap, type UpcomingEvent } from '@/lib/calendar/coaching';
import { getGruveClientForBusiness } from '@/lib/integrations/gruve';

/** Most rows read for the inbox; buckets are capped at 20 each anyway. */
const INBOX_SCAN_LIMIT = 500;

const businessIdSchema = z.string().uuid();
const approveSchema = z.object({
  businessId: z.string().uuid(),
  entryIds: z.array(z.string().uuid()).min(1, 'Pick at least one post.').max(50, 'Approve at most 50 posts at a time.'),
});

async function approverIdsFor(businessId: string): Promise<string[]> {
  const svc = (await import('@/lib/supabase/service')).createServiceClient();
  const { data: biz } = await svc.from('businesses').select('calendar_approver_ids').eq('id', businessId).single();
  return (biz?.calendar_approver_ids as string[] | null) ?? [];
}

/**
 * The signed-in user's calendar inbox for one workspace. Returns empty buckets
 * (plus `error`) when the user is signed out, not a member, or a read fails, so
 * the Home page always renders.
 */
export async function getCalendarInbox(businessId: string): Promise<CalendarInbox & { error?: string }> {
  const today = lagosDate(0);
  if (!businessIdSchema.safeParse(businessId).success) return { ...emptyInbox(today), error: 'Invalid workspace' };

  const supabase = await createClient();
  // Everything below depends only on the workspace, so it is fetched at once;
  // membership is checked on the results (the entries read is RLS-scoped too).
  const [user, { data: rows, error: memErr }, approverIds, { data, error }] = await Promise.all([
    getCurrentUser(),
    supabase
      .from('business_members')
      .select('user_id, role, users:user_id(full_name, email)')
      .eq('business_id', businessId),
    approverIdsFor(businessId),
    // Open entries that can land in any bucket: needs review/changes (any date),
    // or dated on or before the end of the due-soon window (includes overdue).
    supabase
      .from('calendar_entries')
      .select('id, node_id, publish_date, status, assigned_to, node:nodes(title)')
      .eq('business_id', businessId)
      .not('status', 'in', '(published,cancelled)')
      .or(`status.in.(in_review,changes_requested),publish_date.lte.${addDays(today, DUE_SOON_DAYS)}`)
      .order('publish_date', { ascending: true, nullsFirst: false })
      .limit(INBOX_SCAN_LIMIT),
  ]);
  if (!user) return { ...emptyInbox(today), error: 'Not authenticated' };
  if (memErr) return { ...emptyInbox(today), error: 'Could not load your workspace' };
  const me = (rows ?? []).find((r) => r.user_id === user.id);
  if (!me) return { ...emptyInbox(today), error: 'Not a member of this workspace' };

  const names = new Map<string, string>();
  for (const r of rows ?? []) {
    const u = r.users as unknown as { full_name: string | null; email: string | null } | null;
    names.set(r.user_id as string, u?.full_name || u?.email?.split('@')[0] || 'Member');
  }

  const role = me.role as string | null;
  const canApprove = isCalendarApprover({ approverIds, userId: user.id, role });

  if (error) {
    console.error('[Inbox] Error loading calendar entries:', error);
    return { ...emptyInbox(today), canApprove, error: 'Could not load the calendar' };
  }

  const entries: InboxEntry[] = (data ?? []).map((e) => {
    const assignedTo = (e.assigned_to as string | null) ?? null;
    return {
      id: e.id as string,
      nodeId: e.node_id as string,
      title: ((e.node as unknown as { title: string | null } | null)?.title) || 'Untitled',
      publishDate: (e.publish_date as string | null) ?? null,
      status: e.status as CalendarStatus,
      assignedTo,
      assigneeName: assignedTo ? names.get(assignedTo) ?? null : null,
    };
  });

  const inbox = bucketCalendarInbox({ entries, userId: user.id, canApprove, isAdmin: role === 'ADMIN', today });
  // Planning nudges go to the people who plan: approvers and admins.
  if (canApprove || role === 'ADMIN') inbox.gaps = await planningGaps(supabase, businessId, today);
  return inbox;
}

/** Upcoming Gruve events, cached per workspace for 10 minutes; [] when not connected or slow. */
const eventCache = new Map<string, { at: number; events: UpcomingEvent[] }>();
async function upcomingGruveEvents(businessId: string, today: string): Promise<UpcomingEvent[]> {
  const hit = eventCache.get(businessId);
  if (hit && Date.now() - hit.at < 10 * 60_000) return hit.events;
  const load = async (): Promise<UpcomingEvent[]> => {
    const svc = (await import('@/lib/supabase/service')).createServiceClient();
    const conn = await getGruveClientForBusiness(svc, businessId);
    if (!conn.ok) return [];
    const page = await conn.client.listEvents(undefined, 100);
    const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Lagos' });
    return (page.data as Array<{ id?: string; name?: string; title?: string; startAt?: string }>)
      .filter((e) => e.startAt && (e.name || e.title))
      .map((e) => ({ id: String(e.id ?? e.startAt), name: String(e.name ?? e.title), date: day.format(new Date(e.startAt as string)) }))
      .filter((e) => e.date >= today);
  };
  try {
    const events = await Promise.race([
      load(),
      new Promise<UpcomingEvent[]>((_, reject) => setTimeout(() => reject(new Error('timeout')), 2500)),
    ]);
    eventCache.set(businessId, { at: Date.now(), events });
    return events;
  } catch {
    return hit?.events ?? [];
  }
}

async function planningGaps(
  supabase: Awaited<ReturnType<typeof createClient>>,
  businessId: string,
  today: string,
): Promise<PlanningGap[]> {
  const end = addDays(today, Math.max(GAP_WEEKS * 7, EVENT_HORIZON_DAYS));
  const [{ data }, events] = await Promise.all([
    supabase
      .from('calendar_entries')
      .select('publish_date, platform, status, node:nodes(title)')
      .eq('business_id', businessId)
      .gte('publish_date', addDays(today, -EVENT_LEAD_DAYS))
      .lte('publish_date', end)
      .limit(500),
    upcomingGruveEvents(businessId, today),
  ]);
  const posts = (data ?? []).map((e) => ({
    publishDate: (e.publish_date as string | null) ?? null,
    title: ((e.node as unknown as { title: string | null } | null)?.title) ?? '',
    tags: (e.platform as string | null) ?? null,
    cancelled: e.status === 'cancelled',
  }));
  return [...eventsWithoutPosts(events, posts, today), ...emptyWeeks(posts, today)];
}

export interface ApproveResult {
  approved: number;
  approvedIds: string[];
  errors: { id: string | null; error: string }[];
}

/**
 * Approves several in-review posts at once. Each one goes through the same
 * rule as the single path (decideStatusChange, in_review -> approved), gets
 * approved_by/approved_at, and sends the same "approved" email.
 */
export async function approveCalendarEntries(businessId: string, entryIds: string[]): Promise<ApproveResult> {
  const parsed = approveSchema.safeParse({ businessId, entryIds });
  if (!parsed.success) {
    return { approved: 0, approvedIds: [], errors: [{ id: null, error: parsed.error.issues[0]?.message ?? 'Invalid input' }] };
  }
  const ids = [...new Set(parsed.data.entryIds)];
  const fail = (error: string): ApproveResult => ({ approved: 0, approvedIds: [], errors: [{ id: null, error }] });

  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return fail('Not authenticated');

  const [{ data: member }, approverIds] = await Promise.all([
    supabase.from('business_members').select('role').eq('business_id', parsed.data.businessId).eq('user_id', user.id).maybeSingle(),
    approverIdsFor(parsed.data.businessId),
  ]);
  if (!member) return fail('Not a member of this workspace');
  const canApprove = isCalendarApprover({ approverIds, userId: user.id, role: member.role as string | undefined });

  // Read through RLS, scoped to this workspace.
  const { data: rows, error: readErr } = await supabase
    .from('calendar_entries')
    .select('id, business_id, node_id, status, assigned_to, publish_date, node:nodes(title, created_by)')
    .eq('business_id', parsed.data.businessId)
    .in('id', ids);
  if (readErr) {
    console.error('[Inbox] Error reading entries to approve:', readErr);
    return fail('Could not load those posts');
  }
  const byId = new Map((rows ?? []).map((r) => [r.id as string, r]));

  const { data: me } = await supabase.from('users').select('full_name, email').eq('id', user.id).single();
  const who = me?.full_name || me?.email?.split('@')[0] || 'Someone';
  const stamp = Date.now();

  const results = await Promise.all(ids.map(async (id): Promise<{ id: string; error?: string }> => {
    const current = byId.get(id);
    if (!current) return { id, error: 'Post not found' };
    const from = current.status as CalendarStatus;
    if (from !== 'in_review') return { id, error: 'This post is not waiting for approval.' };

    const decision = decideStatusChange({ from, to: 'approved', isApprover: canApprove, approversConfigured: approverIds.length > 0 });
    if (!decision.ok) return { id, error: decision.error };

    // Only move it if it's still in review (someone may have acted meanwhile).
    const { data: updated, error } = await supabase
      .from('calendar_entries')
      .update({ status: 'approved', approved_by: user.id, approved_at: new Date().toISOString() })
      .eq('id', id)
      .eq('status', 'in_review')
      .select('id, publish_date')
      .maybeSingle();
    if (error) {
      console.error('[Inbox] Error approving entry:', id, error);
      return { id, error: 'Could not approve this post' };
    }
    if (!updated) return { id, error: 'This post changed before it could be approved.' };

    if (decision.notify === 'assignee') {
      const node = current.node as unknown as { title: string | null; created_by: string | null } | null;
      await sendCalendarNotification({
        kind: 'approved',
        businessId: current.business_id as string,
        entryId: id,
        nodeId: current.node_id as string,
        postTitle: node?.title || 'Untitled',
        recipientUserIds: [current.assigned_to as string | null, node?.created_by].filter((x): x is string => Boolean(x)),
        excludeUserIds: [user.id],
        headline: `${who} approved this post. It can be scheduled.`,
        facts: [`Publish date: ${updated.publish_date ?? current.publish_date ?? 'not set'}`],
        quote: null,
        dedupeKey: `${id}:approved:${stamp}`,
      });
    }
    return { id };
  }));

  const approvedIds = results.filter((r) => !r.error).map((r) => r.id);
  return {
    approved: approvedIds.length,
    approvedIds,
    errors: results.filter((r) => r.error).map((r) => ({ id: r.id, error: r.error as string })),
  };
}
