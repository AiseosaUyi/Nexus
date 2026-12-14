'use server';

// Data for the calendar embed block in documents. Runs on the caller's own
// RLS-bound client after an explicit membership check, so an embed only ever
// shows posts the reader could already see on the calendar. The attrs come
// from the document and are untrusted, so they're re-parsed here.

import { z } from 'zod';
import { createClient } from '@/lib/supabase/server';
import { toUserError } from '@/lib/user-error';
import { lagosDate } from '@/lib/calendar/dates';
import { entryTags } from '@/lib/calendar/view';
import { EMBED_LIMIT, embedDateWindow, parseEmbedAttrs } from '@/lib/calendar/embed';
import type { CalendarStatus } from '@/lib/calendar/approval';

const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);

export type EmbedPost = {
  entryId: string;
  nodeId: string;
  title: string;
  icon: string | null;
  date: string;
  status: CalendarStatus;
  tags: string[];
};

export async function getEmbedPosts(
  businessId: string,
  rawAttrs: unknown
): Promise<{ ok: true; posts: EmbedPost[]; workspaceSlug: string; truncated: boolean } | { ok: false; error: string }> {
  const parsed = uuid.safeParse(businessId);
  if (!parsed.success) return { ok: false, error: 'Workspace not found.' };
  const attrs = parseEmbedAttrs(rawAttrs);

  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { ok: false, error: 'Sign in to see calendar posts.' };

  const [{ data: member }, { data: biz }] = await Promise.all([
    supabase.from('business_members').select('role').eq('business_id', parsed.data).eq('user_id', user.id).maybeSingle(),
    supabase.from('businesses').select('slug').eq('id', parsed.data).maybeSingle(),
  ]);
  if (!member || !biz) return { ok: false, error: 'You don’t have access to this workspace’s calendar.' };

  const window = embedDateWindow(attrs.range, lagosDate());
  // Tags are matched in JS (comma-separated field), so over-fetch a little.
  const fetchLimit = attrs.tag ? EMBED_LIMIT * 4 : EMBED_LIMIT + 1;
  let q = supabase
    .from('calendar_entries')
    .select('id, node_id, publish_date, status, platform')
    .eq('business_id', parsed.data)
    .gte('publish_date', window.start)
    .order('publish_date', { ascending: true })
    .limit(fetchLimit);
  if (window.end) q = q.lte('publish_date', window.end);
  q = attrs.status ? q.eq('status', attrs.status) : q.neq('status', 'cancelled');
  if (attrs.tag) q = q.ilike('platform', `%${attrs.tag.replace(/[%_\\]/g, (c) => `\\${c}`)}%`);

  const { data: entries, error } = await q;
  if (error) {
    console.error('[calendar-embed] entries failed:', error);
    return { ok: false, error: toUserError(error, 'Could not load calendar posts.') };
  }

  const wanted = attrs.tag.toLowerCase();
  const matching = (entries ?? []).filter(
    (e) => !wanted || entryTags((e.platform as string | null) ?? null).some((t) => t.toLowerCase() === wanted)
  );
  const truncated = matching.length > EMBED_LIMIT;
  const page = matching.slice(0, EMBED_LIMIT);
  if (page.length === 0) return { ok: true, posts: [], workspaceSlug: biz.slug as string, truncated: false };

  const { data: nodes } = await supabase
    .from('nodes')
    .select('id, title, icon, is_archived')
    .eq('business_id', parsed.data)
    .in('id', [...new Set(page.map((e) => e.node_id as string))]);
  const byId = new Map((nodes ?? []).filter((n) => !n.is_archived).map((n) => [n.id as string, n]));

  const posts: EmbedPost[] = page
    .filter((e) => byId.has(e.node_id as string))
    .map((e) => {
      const n = byId.get(e.node_id as string)!;
      return {
        entryId: e.id as string,
        nodeId: e.node_id as string,
        title: (n.title as string) || 'Untitled',
        icon: (n.icon as string | null) ?? null,
        date: e.publish_date as string,
        status: e.status as CalendarStatus,
        tags: entryTags((e.platform as string | null) ?? null),
      };
    });

  return { ok: true, posts, workspaceSlug: biz.slug as string, truncated };
}
