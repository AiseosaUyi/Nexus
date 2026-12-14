'use server';

// In-app notification bell. The feed is calendar_notifications (every calendar
// email is claimed there whether or not it actually sends), filtered to rows
// addressed to the signed-in user's own email. Read state needs migration 39.

import { z } from 'zod';
import { createClient } from '@/lib/supabase/server';
import { notificationLabel } from '@/lib/calendar/notification-feed';

const businessIdSchema = z.string().uuid();
const idsSchema = z.union([z.literal('all'), z.array(z.number().int().positive()).min(1).max(200)]);

const LIST_LIMIT = 30;

export interface NotificationItem {
  id: number;
  kind: string;
  label: string;
  postTitle: string | null;
  entryId: string | null;
  nodeId: string | null;
  publishDate: string | null;
  createdAt: string;
  read: boolean;
}

/** The signed-in user, their lowercased email, and whether they belong to the workspace. */
async function me(businessId: string) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { supabase, error: 'Not authenticated' as const };
  const email = user.email?.trim().toLowerCase();
  if (!email) return { supabase, error: 'No email on this account' as const };
  const { data: member } = await supabase
    .from('business_members')
    .select('user_id')
    .eq('business_id', businessId)
    .eq('user_id', user.id)
    .maybeSingle();
  if (!member) return { supabase, error: 'Not a member of this workspace' as const };
  return { supabase, email };
}

export async function listNotifications(
  businessId: string,
  limit: number = LIST_LIMIT
): Promise<{ items: NotificationItem[]; unread: number; error?: string }> {
  if (!businessIdSchema.safeParse(businessId).success) return { items: [], unread: 0, error: 'Invalid workspace' };
  const take = Math.min(Math.max(1, Math.floor(limit) || LIST_LIMIT), 100);

  const ctx = await me(businessId);
  if ('error' in ctx) return { items: [], unread: 0, error: ctx.error };
  const { supabase, email } = ctx;

  const [{ data, error }, countRes] = await Promise.all([
    supabase
      .from('calendar_notifications')
      .select('id, kind, entry_id, created_at, read_at, entry:calendar_entries(node_id, publish_date, node:nodes(title))')
      .eq('business_id', businessId)
      .eq('recipient_email', email)
      .order('created_at', { ascending: false })
      .limit(take),
    countUnread(supabase, businessId, email),
  ]);
  if (error) {
    console.error('[Notifications] Error listing notifications:', error);
    return { items: [], unread: 0, error: 'Could not load notifications' };
  }

  const items: NotificationItem[] = (data ?? []).map((r) => {
    const entry = r.entry as unknown as { node_id: string | null; publish_date: string | null; node: { title: string | null } | null } | null;
    const postTitle = entry?.node?.title ?? null;
    return {
      id: r.id as number,
      kind: r.kind as string,
      label: notificationLabel(r.kind as string, entry ? postTitle || 'Untitled' : null),
      postTitle,
      entryId: (r.entry_id as string | null) ?? null,
      nodeId: entry?.node_id ?? null,
      publishDate: entry?.publish_date ?? null,
      createdAt: r.created_at as string,
      read: r.read_at != null,
    };
  });
  return { items, unread: countRes };
}

async function countUnread(
  supabase: Awaited<ReturnType<typeof createClient>>,
  businessId: string,
  email: string
): Promise<number> {
  const { count, error } = await supabase
    .from('calendar_notifications')
    .select('id', { count: 'exact', head: true })
    .eq('business_id', businessId)
    .eq('recipient_email', email)
    .is('read_at', null);
  if (error) {
    // Most likely migration 39 isn't applied yet (no read_at column).
    console.error('[Notifications] Error counting unread:', error);
    return 0;
  }
  return count ?? 0;
}

export async function unreadCount(businessId: string): Promise<{ count: number; error?: string }> {
  if (!businessIdSchema.safeParse(businessId).success) return { count: 0, error: 'Invalid workspace' };
  const ctx = await me(businessId);
  if ('error' in ctx) return { count: 0, error: ctx.error };
  return { count: await countUnread(ctx.supabase, businessId, ctx.email) };
}

/**
 * Marks the user's own notifications read (by id, or 'all' in this workspace).
 * Goes through the mark_calendar_notifications_read RPC (migration 39), which
 * only touches rows addressed to the caller's auth email.
 */
export async function markNotificationsRead(
  businessId: string,
  ids: number[] | 'all'
): Promise<{ updated: number; error?: string }> {
  if (!businessIdSchema.safeParse(businessId).success) return { updated: 0, error: 'Invalid workspace' };
  const parsed = idsSchema.safeParse(ids);
  if (!parsed.success) return { updated: 0, error: 'Invalid notifications' };

  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { updated: 0, error: 'Not authenticated' };

  const { data, error } = await supabase.rpc('mark_calendar_notifications_read', {
    p_business_id: businessId,
    p_ids: parsed.data === 'all' ? null : parsed.data,
  });
  if (error) {
    console.error('[Notifications] Error marking read:', error);
    return { updated: 0, error: 'Could not mark as read' };
  }
  return { updated: typeof data === 'number' ? data : 0 };
}
