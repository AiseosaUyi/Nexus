'use server';

// Per-channel versions of a calendar post (migration 41): plain-text captions,
// one per channel. Members read; editors and admins write. Runs on the
// caller's RLS-bound client.

import { createClient } from '@/lib/supabase/server';
import { toUserError } from '@/lib/user-error';
import { isUuid, readNode } from '@/lib/docs/content';
import { isChannel, markdownToPlainText, type Channel } from '@/lib/calendar/channels';

export type EntryVariant = {
  id: string;
  entry_id: string;
  channel: Channel;
  text: string;
  media_note: string | null;
  updated_at: string;
};

const VARIANT_COLUMNS = 'id, entry_id, channel, text, media_note, updated_at';

type Supabase = Awaited<ReturnType<typeof createClient>>;

/** The entry (RLS hides other workspaces') and the caller's role in its workspace. */
async function entryAccess(supabase: Supabase, entryId: string) {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return null;
  const { data: entry } = await supabase
    .from('calendar_entries')
    .select('id, business_id, node_id')
    .eq('id', entryId)
    .maybeSingle();
  if (!entry) return null;
  const { data: member } = await supabase
    .from('business_members')
    .select('role')
    .eq('business_id', entry.business_id)
    .eq('user_id', user.id)
    .maybeSingle();
  if (!member) return null;
  return {
    userId: user.id,
    businessId: entry.business_id as string,
    nodeId: entry.node_id as string,
    canEdit: member.role === 'ADMIN' || member.role === 'EDITOR',
  };
}

export async function listVariants(entryId: string) {
  if (!isUuid(entryId)) return { ok: false as const, error: 'Post not found' };
  const supabase = await createClient();
  const access = await entryAccess(supabase, entryId);
  if (!access) return { ok: false as const, error: 'Post not found' };
  const { data, error } = await supabase
    .from('calendar_entry_variants')
    .select(VARIANT_COLUMNS)
    .eq('entry_id', entryId)
    .order('created_at');
  if (error) {
    console.error('[Variants] list:', error);
    return { ok: false as const, error: toUserError(error, 'Could not load channel versions.') };
  }
  return { ok: true as const, variants: (data ?? []) as EntryVariant[], canEdit: access.canEdit };
}

/** Creates or updates one channel's version. Called debounced from the panel. */
export async function saveVariant(entryId: string, channel: string, text: string, mediaNote?: string | null) {
  if (!isUuid(entryId)) return { ok: false as const, error: 'Post not found' };
  if (!isChannel(channel)) return { ok: false as const, error: 'Unknown channel' };
  if (typeof text !== 'string' || text.length > 70000) return { ok: false as const, error: 'That text is too long.' };
  const supabase = await createClient();
  const access = await entryAccess(supabase, entryId);
  if (!access) return { ok: false as const, error: 'Post not found' };
  if (!access.canEdit) return { ok: false as const, error: 'Only editors and admins can edit channel versions.' };

  const row: Record<string, unknown> = {
    entry_id: entryId,
    business_id: access.businessId,
    channel,
    text,
    updated_by: access.userId,
    updated_at: new Date().toISOString(),
  };
  if (mediaNote !== undefined) row.media_note = mediaNote?.slice(0, 2000) || null;

  const { data, error } = await supabase
    .from('calendar_entry_variants')
    .upsert(row, { onConflict: 'entry_id,channel' })
    .select(VARIANT_COLUMNS)
    .single();
  if (error || !data) {
    console.error('[Variants] save:', error);
    return { ok: false as const, error: toUserError(error, 'Could not save.') };
  }
  return { ok: true as const, variant: data as EntryVariant };
}

export async function deleteVariant(entryId: string, channel: string) {
  if (!isUuid(entryId)) return { ok: false as const, error: 'Post not found' };
  if (!isChannel(channel)) return { ok: false as const, error: 'Unknown channel' };
  const supabase = await createClient();
  const access = await entryAccess(supabase, entryId);
  if (!access) return { ok: false as const, error: 'Post not found' };
  if (!access.canEdit) return { ok: false as const, error: 'Only editors and admins can remove channel versions.' };
  const { error } = await supabase.from('calendar_entry_variants').delete().eq('entry_id', entryId).eq('channel', channel);
  if (error) {
    console.error('[Variants] delete:', error);
    return { ok: false as const, error: toUserError(error, 'Could not remove it.') };
  }
  return { ok: true as const };
}

/** The post's page as plain caption text, for "Start from post". */
export async function getPostText(entryId: string) {
  if (!isUuid(entryId)) return { ok: false as const, error: 'Post not found' };
  const supabase = await createClient();
  const access = await entryAccess(supabase, entryId);
  if (!access) return { ok: false as const, error: 'Post not found' };
  try {
    const { markdown } = await readNode(supabase, access.businessId, access.nodeId);
    return { ok: true as const, text: markdownToPlainText(markdown) };
  } catch (e) {
    console.error('[Variants] read post:', e);
    return { ok: false as const, error: 'Could not read the post.' };
  }
}
