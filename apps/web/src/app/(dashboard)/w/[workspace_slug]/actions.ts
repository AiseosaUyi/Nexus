'use server';

import { revalidatePath } from 'next/cache';
import { after } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { Node, NodeType, CreateNodePayload, Block, BlockType, Teamspace } from '@nexus/api/schema';
import { extractMentions, stringifyTiptap } from '@/lib/extractMentions';
import { toUserError } from '@/lib/user-error';
import { safeFetchText, UnsafeUrlError } from '@/lib/net/safe-fetch';
import { decideStatusChange, isApprover as isCalendarApprover, isCalendarStatus, type CalendarStatus } from '@/lib/calendar/approval';
import { calendarApproverIds, sendCalendarNotification } from '@/lib/calendar/notify';
import {
  countPendingChanges,
  flushScheduleChanges,
  isWatchedMove,
  recordScheduleChange,
} from '@/lib/calendar/schedule-changes';
import { appendToNode, decodeSnapshot, proseMirrorToMarkdown } from '@/lib/docs/content';
import type { TiptapDoc } from '@/lib/docs/markdown';
import { getCurrentUser } from '@/lib/data/queries';
import { mergeSnapshots } from '@/lib/docs/merge-snapshot';
import { editorIdentity, hasYjsSnapshot, initialContentFromBlocks } from '@/lib/data/node-editor';

/**
 * Invalidates the workspace shell (sidebar tree) only — never the whole app.
 * Called only for structural changes (create/move/archive/delete); content
 * edits like title/icon/cover are applied optimistically on the client.
 */
function revalidateWorkspace() {
  revalidatePath('/w/[workspace_slug]', 'layout');
}

/** Fields a client may change through updateNode. Anything else is dropped. */
const UPDATABLE_NODE_FIELDS = [
  'title', 'name', 'is_name_custom', 'icon', 'cover_url', 'parent_id',
  'position', 'is_archived', 'teamspace_id', 'is_public', 'public_slug',
] as const;
type UpdatableNodeField = (typeof UPDATABLE_NODE_FIELDS)[number];
const STRUCTURAL_NODE_FIELDS = new Set<UpdatableNodeField>([
  'parent_id', 'position', 'is_archived', 'teamspace_id',
]);

/** Columns the sidebar/dashboard need. Excludes yjs_snapshot (document body). */
const TREE_NODE_COLUMNS =
  'id, business_id, parent_id, teamspace_id, type, title, name, is_name_custom, icon, cover_url, position, is_archived, is_public, public_slug, created_by, created_at, updated_at';

/**
 * Updates a node's Yjs binary snapshot for real-time synchronization.
 * Uses an RPC function with PostgreSQL decode() to bypass PostgREST bytea encoding issues.
 * The RPC raises (42501) when RLS blocks the write, so failures are never silent.
 */
export async function updateYjsSnapshot(nodeId: string, snapshot: number[]) {
  const supabase = await createClient();

  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { error: 'You’ve been signed out. Sign in again to keep saving.' };

  const hexString = Buffer.from(snapshot).toString('hex');

  const { error } = await supabase.rpc('save_yjs_snapshot', {
    p_node_id: nodeId,
    p_snapshot_hex: hexString,
  });

  if (error) {
    console.error(`[BACKEND] Error updating Yjs snapshot for node ${nodeId}:`, error);
    return { error: toUserError(error, 'Couldn’t save your latest changes.') };
  }

  return { success: true };
}

/**
 * Autosave from an open editor (NexusEditor, GuestEditor): merges the editor's full
 * Yjs state into the stored snapshot instead of replacing it, so a change the editor
 * never received live (an accepted suggestion, an MCP append) is not erased.
 * Imports that intend to REPLACE a page keep using updateYjsSnapshot.
 */
export async function mergeYjsSnapshot(nodeId: string, snapshot: number[]) {
  const supabase = await createClient();
  const [{ data: { user } }, { data: row }] = await Promise.all([
    supabase.auth.getUser(),
    supabase.from('nodes').select('yjs_snapshot').eq('id', nodeId).maybeSingle(),
  ]);
  if (!user) return { error: 'You’ve been signed out. Sign in again to keep saving.' };

  const merged = mergeSnapshots(
    decodeSnapshot((row?.yjs_snapshot ?? null) as string | null),
    Uint8Array.from(snapshot),
  );

  const { error } = await supabase.rpc('save_yjs_snapshot', {
    p_node_id: nodeId,
    p_snapshot_hex: Buffer.from(merged).toString('hex'),
  });
  if (error) {
    console.error(`[BACKEND] Error merging Yjs snapshot for node ${nodeId}:`, error);
    return { error: toUserError(error, 'Couldn’t save your latest changes.') };
  }
  return { success: true };
}

/**
 * Creates a new node (folder or document) within a business workspace.
 */
export async function createNode(payload: {
  business_id: string;
  type: NodeType;
  parent_id?: string | null;
  teamspace_id?: string | null;
  title?: string;
}) {
  const supabase = await createClient();

  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { error: 'Not authenticated' };

  // Get the current max position for siblings to place the new node at the bottom.
  // NULL needs .is(): .eq('parent_id', null) sends the string "null" and errors
  // (22P02), which left every new top-level page at position 0.
  const siblingsQuery = supabase
    .from('nodes')
    .select('position')
    .eq('business_id', payload.business_id);
  const { data: siblings, error: positionError } = await (
    payload.parent_id
      ? siblingsQuery.eq('parent_id', payload.parent_id)
      : siblingsQuery.is('parent_id', null)
  )
    .order('position', { ascending: false })
    .limit(1);

  if (positionError) {
    console.error('Error fetching sibling positions:', positionError);
  }

  const nextPosition = (siblings?.[0]?.position ?? -1) + 1;

  const { data, error } = await supabase
    .from('nodes')
    .insert([
      {
        business_id: payload.business_id,
        type: payload.type,
        parent_id: payload.parent_id || null,
        teamspace_id: payload.teamspace_id || null,
        title: payload.title || 'Untitled',
        name: payload.title || 'Untitled', // Sync name by default
        is_name_custom: false,
        position: nextPosition,
        created_by: user.id,
      },
    ])
    .select()
    .single();

  if (error) {
    console.error(`[BACKEND] Error creating node for user ${user.id}:`, error);
    if (error.message.includes("teamspace_id")) {
      return { 
        error: "Database column 'teamspace_id' missing. Please run: database/migrations/10_teamspaces.sql" 
      };
    }
    if (error.message.includes("is_name_custom")) {
      return { 
        error: "Database column 'is_name_custom' missing. Please run: database/migrations/12_add_custom_name_to_nodes.sql" 
      };
    }
    return { error: error.message };
  }

  // No revalidatePath here: every caller adds the node to the sidebar
  // optimistically (nexus:node-created / local state) and then router.push()es
  // to it. A revalidation in this action's response triggers a router refresh
  // that cancels that push — the "New page doesn't open" bug.
  return { data };
}

/**
 * Updates a node's properties (title, icon, parent_id, position).
 */
export async function updateNode(
  nodeId: string,
  updates: Partial<Pick<Node, 'title' | 'name' | 'is_name_custom' | 'icon' | 'cover_url' | 'parent_id' | 'position' | 'is_archived' | 'teamspace_id' | 'is_public' | 'public_slug'>>
) {
  const supabase = await createClient();

  // Server Action arguments are untrusted at runtime: the TS Pick<> above is
  // not enforced, so whitelist explicitly (blocks business_id/created_by etc.).
  const safeUpdates: Record<string, unknown> = {};
  for (const key of UPDATABLE_NODE_FIELDS) {
    if (updates && Object.prototype.hasOwnProperty.call(updates, key)) {
      safeUpdates[key] = (updates as Record<string, unknown>)[key];
    }
  }
  if (Object.keys(safeUpdates).length === 0) return { error: 'Nothing to update.' };

  if (typeof safeUpdates.cover_url === 'string' && safeUpdates.cover_url) {
    const cover = safeUpdates.cover_url;
    const allowed =
      /^https:\/\//i.test(cover) ||
      /^data:image\/(png|jpe?g|webp|gif);base64,/i.test(cover) ||
      (/^linear-gradient\([#0-9a-z%,.\s()-]+\)$/i.test(cover) && !/url\s*\(/i.test(cover));
    if (!allowed) return { error: 'That cover image isn’t supported.' };
  }

  const { data, error } = await supabase
    .from('nodes')
    .update(safeUpdates)
    .eq('id', nodeId)
    .select(TREE_NODE_COLUMNS)
    .single();

  if (error) {
    console.error(`[BACKEND] Error updating node ${nodeId}:`, error);
    return { error: toUserError(error, 'Couldn’t update this page.') };
  }

  if (Object.keys(safeUpdates).some((k) => STRUCTURAL_NODE_FIELDS.has(k as UpdatableNodeField))) {
    revalidateWorkspace();
  }
  return { data };
}

/**
 * Permanently deletes a node.
 * Note: RLS policies and foreign key constraints (CASCADE) handle child nodes.
 */
export async function deleteNode(nodeId: string) {
  const supabase = await createClient();

  const { error } = await supabase
    .from('nodes')
    .delete()
    .eq('id', nodeId);

  if (error) {
    console.error(`[BACKEND] Error deleting node ${nodeId}:`, error);
    return { error: error.message };
  }

  console.log(`[BACKEND] Node deleted successfully: ${nodeId}`);
  revalidateWorkspace();
  return { success: true };
}

/**
 * Duplicates a node.
 */
export async function duplicateNode(nodeId: string) {
  const supabase = await createClient();

  const { data: original, error: fetchError } = await supabase
    .from('nodes')
    .select('*')
    .eq('id', nodeId)
    .single();

  if (fetchError || !original) {
    console.error(`[BACKEND] Error fetching original node for duplication:`, fetchError);
    return { error: 'Node not found' };
  }

  const { data, error } = await supabase
    .from('nodes')
    .insert([
      {
        business_id: original.business_id,
        type: original.type,
        parent_id: original.parent_id,
        title: `${original.title} (Copy)`,
        icon: original.icon,
        position: original.position + 1, // Place it right after
        created_by: original.created_by,
      },
    ])
    .select()
    .single();

  if (error) {
    console.error(`[BACKEND] Error duplicating node:`, error);
    return { error: error.message };
  }

  console.log(`[BACKEND] Node duplicated successfully: ${data.id} from ${nodeId}`);
  revalidateWorkspace();
  return { data };
}

/**
 * Syncs a set of blocks for a specific node.
 */
export async function syncBlocks(nodeId: string, blocks: { id?: string; type: BlockType; content: any; position: number }[]) {
  const supabase = await createClient();

  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { error: 'Not authenticated' };

  if (!Array.isArray(blocks)) return { error: 'Invalid blocks.' };

  // Blocks are a derived search/fallback copy of the document. Replace the
  // node's set atomically — the old id-less upsert inserted a full duplicate
  // copy of the document on every sync.
  const rows = blocks.map((block, index) => ({
    type: block.type,
    content: block.content ?? {},
    position: Number.isFinite(block.position) ? block.position : index,
  }));

  const { data: count, error } = await supabase.rpc('replace_node_blocks', {
    p_node_id: nodeId,
    p_blocks: rows,
  });

  if (error) {
    // PGRST202 = RPC not found (migration 34 not applied yet). Fall back to a
    // non-atomic delete+insert so we never go back to duplicating rows.
    if (error.code === 'PGRST202') {
      const { error: delError } = await supabase.from('blocks').delete().eq('node_id', nodeId);
      const { error: insError } = delError || rows.length === 0
        ? { error: delError }
        : await supabase.from('blocks').insert(rows.map((r) => ({ ...r, node_id: nodeId })));
      if (!delError && !insError) return { data: { count: rows.length } };
      console.error('[BACKEND] Error syncing blocks (fallback):', delError ?? insError);
      return { error: toUserError(delError ?? insError, 'Couldn’t update search for this page.') };
    }
    console.error(`[BACKEND] Error syncing blocks:`, error);
    return { error: toUserError(error, 'Couldn’t update search for this page.') };
  }

  return { data: { count: count as number } };
}

/**
 * Fetches all blocks for a specific node.
 */
export async function getBlocks(nodeId: string) {
  const supabase = await createClient();

  const { data, error } = await supabase
    .from('blocks')
    .select('*')
    .eq('node_id', nodeId)
    .order('position', { ascending: true });

  if (error) {
    console.error(`[BACKEND] Error fetching blocks:`, error);
    return [];
  }

  return data as Block[];
}

/**
 * Fetches all non-archived nodes for a specific business.
 */
export async function getUserNodes(businessId: string) {
  const supabase = await createClient();

  const startTime = Date.now();
  const { data, error } = await supabase
    .from('nodes')
    .select(TREE_NODE_COLUMNS)
    .eq('business_id', businessId)
    .eq('is_archived', false)
    .order('position', { ascending: true });

  const duration = Date.now() - startTime;

  if (error) {
    console.error(`[BACKEND] Error fetching nodes:`, error);
    return [];
  }

  if (duration > 500) {
    console.warn(`[PERFORMANCE] getUserNodes slow query alert: ${duration}ms`);
  }

  return data as Node[];
}

/**
 * Creates a new teamspace within a business.
 */
export async function createTeamspace(payload: {
  business_id: string;
  name: string;
  icon?: string;
}) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { error: 'Not authenticated' };

  // Get next position
  const { data: siblings } = await supabase
    .from('teamspaces')
    .select('position')
    .eq('business_id', payload.business_id)
    .order('position', { ascending: false })
    .limit(1);
  
  const nextPosition = (siblings?.[0]?.position ?? -1) + 1;

  const { data, error } = await supabase
    .from('teamspaces')
    .insert([{
      business_id: payload.business_id,
      name: payload.name,
      icon: payload.icon || null,
      position: nextPosition,
      created_by: user.id
    }])
    .select()
    .single();

  if (error) return { error: error.message };
  revalidateWorkspace();
  return { data };
}

/**
 * Fetches all teamspaces for a business.
 */
export async function getTeamspaces(businessId: string) {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('teamspaces')
    .select('*')
    .eq('business_id', businessId)
    .order('position', { ascending: true });

  if (error) return [];
  return data as Teamspace[];
}

/**
 * Updates a teamspace.
 */
export async function updateTeamspace(id: string, updates: Partial<Teamspace>) {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('teamspaces')
    .update(updates)
    .eq('id', id)
    .select()
    .single();

  if (error) return { error: error.message };
  revalidateWorkspace();
  return { data };
}

/**
 * Deletes a teamspace.
 */
export async function deleteTeamspace(id: string) {
  const supabase = await createClient();
  const { error } = await supabase.from('teamspaces').delete().eq('id', id);
  if (error) return { error: error.message };
  revalidateWorkspace();
  return { success: true };
}

/**
 * Toggles public sharing for a node.
 * When enabling, sets is_public = true.
 * When disabling, sets is_public = false.
 */
export async function toggleNodePublic(nodeId: string, isPublic: boolean) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { error: 'Not authenticated' };

  // Generate a slug when publishing; clear it when unpublishing.
  const public_slug = isPublic ? nodeId : null;

  const { data, error } = await supabase
    .from('nodes')
    .update({ is_public: isPublic, public_slug })
    .eq('id', nodeId)
    .select('id, is_public, public_slug')
    .single();

  if (error) {
    console.error(`[BACKEND] Error toggling public for node ${nodeId}:`, error);
    return { error: error.message };
  }

  console.log(`[BACKEND] Node ${nodeId} is_public set to ${isPublic}`);
  revalidateWorkspace();
  return { data };
}

// ─── Share Actions ──────────────────────────────────────────────────────────

export async function getNodeShares(nodeId: string) {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('node_shares')
    .select('*')
    .eq('node_id', nodeId)
    .order('created_at', { ascending: true });

  if (error) return { data: [], error: error.message };
  if (!data?.length) return { data: [] };

  // Enrich each share with the recipient's identity (if they have a Nexus
  // account) and a flag for whether they belong to this node's workspace.
  // Lets the UI show a real name/avatar for members and a "Guest" badge
  // for external invites.
  const emails = data.map((s) => s.email);

  const { data: nodeRow } = await supabase
    .from('nodes')
    .select('business_id')
    .eq('id', nodeId)
    .single();

  const { data: users } = await supabase
    .from('users')
    .select('id, email, full_name, avatar_url')
    .in('email', emails);

  let memberIds = new Set<string>();
  if (nodeRow?.business_id && users?.length) {
    const { data: memberships } = await supabase
      .from('business_members')
      .select('user_id')
      .eq('business_id', nodeRow.business_id)
      .in('user_id', users.map((u) => u.id));
    memberIds = new Set((memberships || []).map((m: any) => m.user_id as string));
  }

  const usersByEmail = new Map(
    (users || []).map((u: any) => [String(u.email).toLowerCase(), u])
  );

  const enriched = data.map((s) => {
    const u = usersByEmail.get(s.email.toLowerCase());
    return {
      ...s,
      user_id: u?.id ?? null,
      full_name: u?.full_name ?? null,
      avatar_url: u?.avatar_url ?? null,
      is_member: u?.id ? memberIds.has(u.id) : false,
      is_registered: !!u?.id,
    };
  });

  return { data: enriched };
}

const SHARE_PERMISSIONS = new Set(['view', 'comment', 'edit', 'full']);
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export async function inviteToNode(nodeId: string, email: string, permission: string = 'view') {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { error: 'Not authenticated' };
  if (!SHARE_PERMISSIONS.has(permission)) return { error: 'Invalid permission level.' };
  if (typeof email !== 'string' || !EMAIL_RE.test(email.trim())) return { error: 'Enter a valid email address.' };

  const { data, error } = await supabase
    .from('node_shares')
    .upsert(
      { node_id: nodeId, email: email.toLowerCase().trim(), permission, invited_by: user.id },
      { onConflict: 'node_id,email' }
    )
    .select()
    .single();

  if (error) {
    console.error('[Share] Error inviting:', error);
    return { error: error.message };
  }

  // Send page share email via Resend
  try {
    const { sendPageShareEmail } = await import('@/lib/email');
    const { data: node } = await supabase.from('nodes').select('title').eq('id', nodeId).single();
    const inviterName = user.user_metadata?.full_name || user.email || 'Someone';
    const pageTitle = node?.title || 'Untitled';
    const pageUrl = `${process.env.NEXT_PUBLIC_APP_URL || 'http://localhost:3000'}/p/${nodeId}`;

    const result = await sendPageShareEmail({
      to: email.toLowerCase().trim(),
      inviterName,
      pageTitle,
      pageUrl,
    });
    if ('error' in result) {
      console.error('[Share] Email FAILED for', email, ':', result.error);
    } else {
      console.log('[Share] Email sent to', email, 'page:', pageTitle, 'id:', result.id);
    }
  } catch (emailErr) {
    console.error('[Share] Email send threw (share still created):', emailErr);
  }

  return { data };
}

export async function removeNodeShare(nodeId: string, email: string) {
  const supabase = await createClient();
  const { error } = await supabase
    .from('node_shares')
    .delete()
    .eq('node_id', nodeId)
    .eq('email', email);

  if (error) return { error: error.message };
  return { success: true };
}

export async function updateNodeSharePermission(nodeId: string, email: string, permission: string) {
  if (!SHARE_PERMISSIONS.has(permission)) return { error: 'Invalid permission level.' };
  const supabase = await createClient();
  const { error } = await supabase
    .from('node_shares')
    .update({ permission })
    .eq('node_id', nodeId)
    .eq('email', email);

  if (error) return { error: error.message };
  return { success: true };
}

export async function getAccessRequests(nodeId: string) {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('access_requests')
    .select('*')
    .eq('node_id', nodeId)
    .eq('status', 'pending')
    .order('created_at', { ascending: true });

  if (error) return { data: [], error: error.message };
  return { data: data ?? [] };
}

export async function resolveAccessRequest(requestId: string, approve: boolean) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { error: 'Not authenticated' };

  const status = approve ? 'approved' : 'denied';
  const { data, error } = await supabase
    .from('access_requests')
    .update({ status, resolved_by: user.id, resolved_at: new Date().toISOString() })
    .eq('id', requestId)
    .select('*, node_id')
    .single();

  if (error) return { error: error.message };

  // If approved, auto-create a share with view permission
  if (approve && data) {
    await supabase
      .from('node_shares')
      .upsert(
        { node_id: data.node_id, email: data.requester_email, permission: 'view', invited_by: user.id },
        { onConflict: 'node_id,email' }
      );
  }

  return { data };
}

// ─── Comment Actions ─────────────────────────────────────────────────────────

export async function createCommentThread(nodeId: string) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();

  if (!user) return { data: null, error: 'Unauthorized' };

  const { data, error } = await supabase
    .from('comment_threads')
    .insert({ node_id: nodeId, created_by: user.id })
    .select()
    .single();

  if (error) {
    console.error('[Comment] Error creating thread:', error);
    return { data: null, error: error.message };
  }

  return { data, error: null };
}

export async function addComment(threadId: string, content: unknown) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();

  if (!user) return { data: null, error: 'Unauthorized' };

  // Re-parse so the value is a plain object — Tiptap's getJSON() output can
  // arrive as a temporary client reference across the RSC boundary, and
  // dotting into it (e.g. attrs.id in extractMentions) throws.
  let safeContent: unknown = content;
  try {
    safeContent = JSON.parse(JSON.stringify(content));
  } catch {
    /* non-serializable content — fall through with original */
  }

  // Auto-unresolve if posting to a resolved thread (D1 mitigation: prevents
  // "buried reply" on threads someone else resolved mid-discussion).
  await supabase
    .from('comment_threads')
    .update({ is_resolved: false, resolved_by: null, resolved_at: null })
    .eq('id', threadId)
    .eq('is_resolved', true);

  const { data, error } = await supabase
    .from('comments')
    .insert({
      thread_id: threadId,
      user_id: user.id,
      content: safeContent,
    })
    .select()
    .single();

  if (error) {
    console.error('[Comment] Error adding comment:', error);
    return { data: null, error: error.message };
  }

  // Fire mention notifications without awaiting — comment save latency must
  // not depend on email delivery.
  notifyMentions({
    threadId,
    commentContent: safeContent,
    commenterId: user.id,
  }).catch(err => console.error('[Comment] notifyMentions failed:', err));

  // On a content-calendar post, the assignee hears about every comment
  // (mentions are emailed above, so a mentioned assignee isn't emailed twice).
  notifyCalendarAssignee({
    threadId,
    commentId: (data as { id: string }).id,
    commentContent: safeContent,
    commenterId: user.id,
  }).catch(err => console.error('[Comment] notifyCalendarAssignee failed:', err));

  return { data, error: null };
}

export async function editComment(commentId: string, content: unknown) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();

  if (!user) return { data: null, error: 'Unauthorized' };

  // See addComment — sanitize the RSC-passed content into plain JSON before
  // we either persist it or walk it for mentions.
  let safeContent: unknown = content;
  try {
    safeContent = JSON.parse(JSON.stringify(content));
  } catch {
    /* non-serializable content — fall through with original */
  }

  // Capture pre-edit content so we can diff mentions and only notify newly
  // added mentions, not re-notify everyone in the original comment.
  const { data: prev } = await supabase
    .from('comments')
    .select('content, thread_id, user_id')
    .eq('id', commentId)
    .single();

  if (!prev || prev.user_id !== user.id) {
    return { data: null, error: 'Forbidden' };
  }

  const { data, error } = await supabase
    .from('comments')
    .update({
      content: safeContent,
      is_edited: true,
      edited_at: new Date().toISOString(),
    })
    .eq('id', commentId)
    .select()
    .single();

  if (error) {
    console.error('[Comment] Error editing comment:', error);
    return { data: null, error: error.message };
  }

  // Notify only newly added mentions.
  notifyMentions({
    threadId: prev.thread_id,
    commentContent: safeContent,
    commenterId: user.id,
    excludeMentions: extractMentions(prev.content),
  }).catch(err => console.error('[Comment] notifyMentions (edit) failed:', err));

  return { data, error: null };
}

export async function deleteComment(commentId: string) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();

  if (!user) return { error: 'Unauthorized' };

  // RLS already enforces auth.uid() = user_id, but double-checking here gives
  // a clear error message instead of "0 rows affected".
  const { data: existing } = await supabase
    .from('comments')
    .select('user_id')
    .eq('id', commentId)
    .single();

  if (!existing || existing.user_id !== user.id) {
    return { error: 'Forbidden' };
  }

  const { error } = await supabase.from('comments').delete().eq('id', commentId);

  if (error) {
    console.error('[Comment] Error deleting comment:', error);
    return { error: error.message };
  }

  return { error: null };
}

export async function resolveThread(threadId: string) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();

  if (!user) return { error: 'Unauthorized' };

  // RLS gates this to author or admin (migration 22). The update will simply
  // affect 0 rows for unauthorized users; surface that as Forbidden.
  const { data, error } = await supabase
    .from('comment_threads')
    .update({
      is_resolved: true,
      resolved_by: user.id,
      resolved_at: new Date().toISOString(),
    })
    .eq('id', threadId)
    .select()
    .single();

  if (error) {
    console.error('[Comment] Error resolving thread:', error);
    return { error: error.message };
  }
  if (!data) return { error: 'Forbidden' };

  return { error: null };
}

export async function unresolveThread(threadId: string) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();

  if (!user) return { error: 'Unauthorized' };

  const { data, error } = await supabase
    .from('comment_threads')
    .update({ is_resolved: false, resolved_by: null, resolved_at: null })
    .eq('id', threadId)
    .select()
    .single();

  if (error) {
    console.error('[Comment] Error unresolving thread:', error);
    return { error: error.message };
  }
  if (!data) return { error: 'Forbidden' };

  return { error: null };
}

export async function getCommentsForNode(nodeId: string) {
  const supabase = await createClient();

  // Single round-trip: threads + nested comments + author join + resolver join.
  // Includes email so the sidebar can fall back when full_name is missing
  // (e.g. users created before the metadata-sync trigger landed).
  const { data: threads, error } = await supabase
    .from('comment_threads')
    .select(`
      *,
      resolver:resolved_by(id, full_name, avatar_url, email),
      creator:created_by(id, full_name, avatar_url, email),
      comments(*, author:user_id(id, full_name, avatar_url, email))
    `)
    .eq('node_id', nodeId)
    .order('created_at', { ascending: true });

  if (error) {
    console.error('[Comment] Error fetching threads:', error);
    return { data: [], error: error.message };
  }

  const data = (threads || []).map(t => ({
    ...t,
    comments: ((t.comments || []) as Array<{ created_at: string }>).slice().sort(
      (a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime()
    ),
  }));

  return { data, error: null };
}

/**
 * Fires comment-mention notification emails. Fire-and-forget — never await
 * from request-path actions. `excludeMentions` lets edit flows skip already-
 * notified users.
 */
async function notifyMentions(opts: {
  threadId: string;
  commentContent: unknown;
  commenterId: string;
  excludeMentions?: string[];
}): Promise<void> {
  const allMentions = extractMentions(opts.commentContent);
  const exclude = new Set([...(opts.excludeMentions || []), opts.commenterId]);
  const targets = allMentions.filter(id => !exclude.has(id));
  console.log('[notifyMentions] mentions extracted:', allMentions, 'targets after exclude:', targets);
  if (targets.length === 0) return;

  const supabase = await createClient();

  const { data: thread } = await supabase
    .from('comment_threads')
    .select('node_id, nodes:node_id(title, business_id, businesses:business_id(slug))')
    .eq('id', opts.threadId)
    .single();
  if (!thread) {
    console.warn('[notifyMentions] thread not found:', opts.threadId);
    return;
  }

  const node = (thread as any).nodes;
  const business = node?.businesses;
  if (!node || !business) {
    console.warn('[notifyMentions] thread missing node/business join:', { node, business });
    return;
  }

  const { data: commenter } = await supabase
    .from('users')
    .select('full_name, email')
    .eq('id', opts.commenterId)
    .single();
  const commenterName = commenter?.full_name || commenter?.email?.split('@')[0] || 'Someone';

  const { data: recipients } = await supabase
    .from('users')
    .select('id, email, full_name')
    .in('id', targets);
  if (!recipients || recipients.length === 0) {
    console.warn('[notifyMentions] no recipient users found for ids:', targets);
    return;
  }

  const baseUrl = process.env.NEXT_PUBLIC_APP_URL?.replace(/\/$/, '') || '';
  const commentUrl = `${baseUrl}/w/${business.slug}/n/${thread.node_id}?thread=${opts.threadId}`;
  const snippet = stringifyTiptap(opts.commentContent);

  console.log('[notifyMentions] sending', recipients.length, 'emails from', commenterName, 're:', node.title);

  // Send immediately — no throttle. Edit-flow dedup via excludeMentions
  // (diff against previous content) is the only filter, so a teammate only
  // gets re-notified when a new mention is added during an edit.
  const { sendCommentNotificationEmail } = await import('@/lib/email');

  await Promise.all(
    recipients.map(async r => {
      const result = await sendCommentNotificationEmail({
        to: r.email,
        toName: r.full_name || undefined,
        commenterName,
        documentName: node.title || 'Untitled',
        commentSnippet: snippet,
        commentUrl,
      });
      if ('error' in result) {
        console.error('[notifyMentions] email FAILED for', r.email, ':', result.error);
      } else {
        console.log('[notifyMentions] email sent to', r.email, 'id:', result.id);
      }
    })
  );
}


/**
 * Returns a map of nodeId → count of unresolved comment threads. Used by the
 * sidebar tree to render a small badge next to nodes that have open
 * discussions, so users know to click in.
 */
export async function getUnresolvedCommentCounts(businessId: string) {
  const supabase = await createClient();

  // Single round-trip: nodes in this business, joined to their unresolved
  // comment_threads. RLS already gates threads to workspace members.
  const { data, error } = await supabase
    .from('comment_threads')
    .select('node_id, nodes!inner(business_id)')
    .eq('is_resolved', false)
    .eq('nodes.business_id', businessId);

  if (error) {
    console.error('[Comment] count query failed:', error);
    return {} as Record<string, number>;
  }

  const counts: Record<string, number> = {};
  for (const row of data || []) {
    counts[row.node_id] = (counts[row.node_id] || 0) + 1;
  }
  return counts;
}

export async function getTeamMembers(businessId: string) {
  const supabase = await createClient();
  const { data: members, error } = await supabase
    .from('business_members')
    .select('user_id, role, users:user_id(id, full_name, email)')
    .eq('business_id', businessId);

  if (error) {
    console.error('[Comment] Error fetching members:', error);
    return { data: [], error: error.message };
  }

  return {
    data: members.map((m: any) => ({
      id: m.users.id,
      name: m.users.full_name || m.users.email?.split('@')[0] || 'Unknown',
      email: m.users.email
    })),
    error: null
  };
}

// ─── Calendar Actions ─────────────────────────────────────────────────────────

/**
 * Fetches all calendar entries for a business in a given month.
 * Returns entries joined with their linked node (title, icon).
 */
export async function getCalendarEntries(businessId: string, year: number, month: number) {
  const supabase = await createClient();

  const startDate = `${year}-${String(month).padStart(2, '0')}-01`;
  const lastDay = new Date(year, month, 0).getDate();
  const endDate = `${year}-${String(month).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;

  const { data, error } = await supabase
    .from('calendar_entries')
    .select('*, node:nodes(id, title, icon, type)')
    .eq('business_id', businessId)
    .gte('publish_date', startDate)
    .lte('publish_date', endDate)
    .order('publish_date', { ascending: true });

  if (error) {
    console.error('[Calendar] Error fetching entries:', error);
    return { data: [], error: error.message };
  }
  return { data: data ?? [], error: null };
}

const ENTRY_SELECT = '*, node:nodes(id, title, icon, type)';
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Entries dated between start and end (inclusive), for week or month views. */
export async function getCalendarEntriesRange(businessId: string, start: string, end: string) {
  if (!DATE_RE.test(start) || !DATE_RE.test(end)) return { data: [], error: 'Bad date range' };
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('calendar_entries')
    .select(ENTRY_SELECT)
    .eq('business_id', businessId)
    .gte('publish_date', start)
    .lte('publish_date', end)
    .order('publish_date', { ascending: true });
  if (error) return { data: [], error: error.message };
  return { data: data ?? [], error: null };
}

/** Ideas with no date yet (the unscheduled tray). */
export async function getUnscheduledEntries(businessId: string) {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('calendar_entries')
    .select(ENTRY_SELECT)
    .eq('business_id', businessId)
    .is('publish_date', null)
    .neq('status', 'cancelled')
    .order('created_at', { ascending: false })
    .limit(100);
  if (error) return { data: [], error: error.message };
  return { data: data ?? [], error: null };
}

/**
 * Copies a post: a new page with the same content and a new draft entry on
 * the same date, unassigned approval. Editors and admins only (RLS on insert).
 */
export async function duplicateCalendarEntry(id: string) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { error: 'Not authenticated' };

  const { data: entry, error: entryErr } = await supabase
    .from('calendar_entries')
    .select('business_id, node_id, publish_date, platform, properties, assigned_to, node:nodes(title, icon, teamspace_id, yjs_snapshot)')
    .eq('id', id)
    .single();
  if (entryErr || !entry) return { error: entryErr?.message ?? 'Post not found' };
  const src = entry.node as unknown as { title: string | null; icon: string | null; teamspace_id: string | null; yjs_snapshot: string | null } | null;

  const title = `${src?.title || 'Untitled'} (copy)`;
  const { data: node, error: nodeErr } = await supabase
    .from('nodes')
    .insert({
      business_id: entry.business_id,
      type: 'document',
      title,
      name: title,
      is_name_custom: false,
      icon: src?.icon ?? null,
      position: 0,
      created_by: user.id,
      teamspace_id: src?.teamspace_id ?? null,
    })
    .select(TREE_NODE_COLUMNS)
    .single();
  if (nodeErr || !node) return { error: nodeErr?.message ?? 'Could not copy the page' };

  // The page's content and the new entry are independent writes.
  const bytes = decodeSnapshot(src?.yjs_snapshot ?? null);
  const copySnapshot = async () => {
    if (!bytes) return;
    const { error: snapErr } = await supabase.rpc('save_yjs_snapshot', {
      p_node_id: node.id,
      p_snapshot_hex: Buffer.from(bytes).toString('hex'),
    });
    if (snapErr) console.error('[Calendar] Copy: snapshot not saved:', snapErr);
  };
  const [, { data: copy, error: copyErr }] = await Promise.all([copySnapshot(), supabase
    .from('calendar_entries')
    .insert({
      node_id: node.id,
      business_id: entry.business_id,
      publish_date: entry.publish_date,
      status: 'draft',
      platform: entry.platform,
      properties: entry.properties ?? {},
      assigned_to: entry.assigned_to,
    })
    .select(ENTRY_SELECT)
    .single()]);
  if (copyErr || !copy) {
    await supabase.from('nodes').delete().eq('id', node.id);
    return { error: copyErr?.message ?? 'Could not copy the post' };
  }
  return { data: copy, node: node as unknown as Node };
}

/**
 * Creates a new document node and links it to a calendar entry on the given date.
 */
export async function createCalendarEntry(payload: {
  business_id: string;
  title: string;
  publish_date: string | null; // 'YYYY-MM-DD', or null for an unscheduled idea
  teamspace_id?: string | null;
  status?: CalendarStatus;
  platform?: string | null;
  notes?: string | null;
  properties?: Record<string, unknown>;
  assigned_to?: string | null;
  /** Body typed while creating; written into the post's page (its one body). */
  body?: TiptapDoc | null;
}) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { error: 'Not authenticated' };

  // A new post starts as a draft as far as approval goes: creating it straight
  // into Approved, Scheduled or Published follows the same rules as moving it.
  if (payload.status && payload.status !== 'draft') {
    if (!isCalendarStatus(payload.status)) return { error: 'Unknown status' };
    const svc = (await import('@/lib/supabase/service')).createServiceClient();
    const [{ data: member }, { data: biz }] = await Promise.all([
      supabase.from('business_members').select('role').eq('business_id', payload.business_id).eq('user_id', user.id).maybeSingle(),
      svc.from('businesses').select('calendar_approver_ids').eq('id', payload.business_id).single(),
    ]);
    const approverIds = (biz?.calendar_approver_ids as string[] | null) ?? [];
    const decision = decideStatusChange({
      from: 'draft',
      to: payload.status,
      isApprover: isCalendarApprover({ approverIds, userId: user.id, role: member?.role as string | undefined }),
      approversConfigured: approverIds.length > 0,
    });
    if (!decision.ok) return { error: decision.error };
  }

  try {
    // Step 1 – create the backing document node
    const { data: node, error: nodeError } = await supabase
      .from('nodes')
      .insert({
        business_id: payload.business_id,
        type: 'document',
        title: payload.title || 'Untitled',
        name: payload.title || 'Untitled',
        is_name_custom: false,
        position: 0,
        created_by: user.id,
        teamspace_id: payload.teamspace_id ?? null,
      })
      .select(TREE_NODE_COLUMNS)
      .single();

    if (nodeError || !node) {
      console.error('[Calendar] Error creating node:', nodeError);
      return { error: nodeError?.message ?? 'Failed to create backing page node' };
    }

    // Step 2 – create the calendar entry linked to the new node
    const { data: entry, error: entryError } = await supabase
      .from('calendar_entries')
      .insert({
        node_id: node.id,
        business_id: payload.business_id,
        publish_date: payload.publish_date || null,
        status: payload.status ?? 'draft',
        platform: payload.platform ?? null,
        notes: payload.notes ?? null,
        properties: payload.properties ?? {},
        assigned_to: payload.assigned_to ?? null,
      })
      .select('*, node:nodes(id, title, icon, type)')
      .single();

    if (entryError || !entry) {
      console.error('[Calendar] Error creating calendar entry:', entryError);
      // Clean up the node if entry creation fails to prevent orphaned nodes
      await supabase.from('nodes').delete().eq('id', node.id);
      return { error: entryError?.message ?? 'Failed to create calendar entry' };
    }

    console.log(`[Calendar] Entry created: ${entry.id} → node ${node.id}`);
    if (payload.body?.content?.length) {
      const md = proseMirrorToMarkdown(payload.body).trim();
      if (md) {
        try {
          await appendToNode(supabase, payload.business_id, node.id, md);
        } catch (e) {
          // The post exists; only the body failed. Keep the text as notes so the
          // side panel moves it into the page the first time it opens.
          console.error('[Calendar] Could not write body into page:', e);
          await supabase.from('calendar_entries').update({ notes: md }).eq('id', entry.id);
        }
      }
    }
    const assignee = payload.assigned_to;
    if (assignee && assignee !== user.id) {
      after(() => sendCalendarNotification({
        kind: 'assigned',
        businessId: payload.business_id,
        entryId: entry.id,
        nodeId: node.id,
        postTitle: node.title as string,
        recipientUserIds: [assignee],
        headline: 'You were given this post on the content calendar.',
        facts: [`Publish date: ${payload.publish_date ?? 'not set'}`, ...(payload.platform ? [`Platform: ${payload.platform}`] : [])],
        dedupeKey: `${entry.id}:assigned:${payload.assigned_to}`,
      }));
    }
    // No layout revalidation: the calendar merges the entry and the sidebar adds
    // the page from the nexus:node-created event (both on the client).
    return { data: entry, node: node as unknown as Node };
  } catch (err: any) {
    console.error('[Calendar] Unexpected error during creation:', err);
    return { error: err.message || 'An unexpected error occurred' };
  }
}


/**
 * Updates fields of a calendar entry (status, platform, notes, publish_date,
 * properties, assignee). Status changes follow the approval rules in
 * lib/calendar/approval.ts, and send the emails those rules call for.
 */
export async function updateCalendarEntry(
  id: string,
  updates: {
    publish_date?: string | null;
    status?: CalendarStatus;
    platform?: string | null;
    notes?: string | null;
    properties?: Record<string, unknown>;
    assigned_to?: string | null;
    /** The post's title lives on its backing page (nodes.title). */
    title?: string;
  }
) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { error: 'Not authenticated' };

  const { data: current, error: curErr } = await supabase
    .from('calendar_entries')
    .select('id, business_id, node_id, status, assigned_to, publish_date, platform, notes, node:nodes(title, created_by)')
    .eq('id', id)
    .single();
  if (curErr || !current) return { error: curErr?.message ?? 'Calendar entry not found' };

  const patch: Record<string, unknown> = {};
  for (const k of ['publish_date', 'platform', 'notes', 'properties', 'assigned_to'] as const) {
    if (updates[k] !== undefined) patch[k] = updates[k];
  }
  if (patch.publish_date === '') patch.publish_date = null;

  let notify: 'approvers' | 'assignee' | null = null;
  const from = current.status as CalendarStatus;
  if (updates.status !== undefined && updates.status !== from) {
    if (!isCalendarStatus(updates.status)) return { error: 'Unknown status' };
    const svc = (await import('@/lib/supabase/service')).createServiceClient();
    const [{ data: member }, { data: biz }] = await Promise.all([
      supabase.from('business_members').select('role').eq('business_id', current.business_id).eq('user_id', user.id).maybeSingle(),
      svc.from('businesses').select('calendar_approver_ids').eq('id', current.business_id).single(),
    ]);
    const approverIds = (biz?.calendar_approver_ids as string[] | null) ?? [];
    const decision = decideStatusChange({
      from,
      to: updates.status,
      isApprover: isCalendarApprover({ approverIds, userId: user.id, role: member?.role as string | undefined }),
      approversConfigured: approverIds.length > 0,
    });
    if (!decision.ok) return { error: decision.error };
    patch.status = updates.status;
    if (decision.approval === 'set') {
      patch.approved_by = user.id;
      patch.approved_at = new Date().toISOString();
    } else if (decision.approval === 'clear') {
      patch.approved_by = null;
      patch.approved_at = null;
    }
    notify = decision.notify;
  }

  // The title lives on the page (nodes); the rest on the entry. Independent
  // rows, so both writes go out together. The entry is read after the title
  // write so the returned node title is current.
  const writeTitle = async () => {
    if (typeof updates.title !== 'string') return null;
    const title = updates.title.trim() || 'Untitled';
    // Keep the sidebar name in step unless someone named it separately.
    const { error: e1 } = await supabase.from('nodes').update({ title }).eq('id', current.node_id);
    if (e1) return e1.message;
    await supabase.from('nodes').update({ name: title }).eq('id', current.node_id).eq('is_name_custom', false);
    return null;
  };
  const SELECT = '*, node:nodes(id, title, icon, type)';
  let data: any = null;
  let error: { message: string } | null = null;
  if (typeof updates.title !== 'string') {
    // The common case (a drag, a status change): update and read back at once.
    ({ data, error } = Object.keys(patch).length > 0
      ? await supabase.from('calendar_entries').update(patch).eq('id', id).select(SELECT).single()
      : await supabase.from('calendar_entries').select(SELECT).eq('id', id).single());
  } else {
    const writeEntry = () =>
      Object.keys(patch).length > 0
        ? supabase.from('calendar_entries').update(patch).eq('id', id)
        : Promise.resolve({ error: null });
    const [titleErr, { error: patchErr }] = await Promise.all([writeTitle(), writeEntry()]);
    if (titleErr) return { error: titleErr };
    ({ data, error } = patchErr
      ? { data: null, error: patchErr }
      : await supabase.from('calendar_entries').select(SELECT).eq('id', id).single());
  }

  if (error) {
    console.error('[Calendar] Error updating entry:', error);
    return { error: error.message };
  }

  // Rescheduling a post approvers have seen: keep its status, record the move
  // for the mover's digest (sent when they're done), not an email per drag.
  let scheduleChanged = false;
  let pendingMoves: number | undefined;
  if (
    'publish_date' in patch &&
    isWatchedMove(from, (current.publish_date as string | null) ?? null, (patch.publish_date as string | null) ?? null)
  ) {
    const svc = (await import('@/lib/supabase/service')).createServiceClient();
    await recordScheduleChange(svc, {
      businessId: current.business_id as string,
      entryId: id,
      movedBy: user.id,
      from: (current.publish_date as string | null) ?? null,
      to: (patch.publish_date as string | null) ?? null,
      status: from,
    });
    scheduleChanged = true;
    // Saves the client a second round trip to refresh the "notify approvers" bar.
    pendingMoves = await countPendingChanges(svc, current.business_id as string, user.id);
  }

  // Emails go out after the response, so the person isn't kept waiting on them.
  const sendAssigned = Boolean(patch.assigned_to && patch.assigned_to !== current.assigned_to);
  if (sendAssigned || notify) {
    const userId = user.id;
    after(async () => {
      const node = current.node as unknown as { title: string | null; created_by: string | null } | null;
      const postTitle = node?.title || 'Untitled';
      const assignee = (patch.assigned_to as string | null | undefined) ?? (current.assigned_to as string | null);
      const svc = (await import('@/lib/supabase/service')).createServiceClient();
      const { data: me } = await svc.from('users').select('full_name, email').eq('id', userId).single();
      const who = me?.full_name || me?.email?.split('@')[0] || 'Someone';
      const facts = [`Publish date: ${data.publish_date ?? current.publish_date ?? 'not set'}`];
      const stamp = Date.now();

      if (sendAssigned) {
        await sendCalendarNotification({
          kind: 'assigned', businessId: current.business_id, entryId: id, nodeId: current.node_id, postTitle,
          recipientUserIds: [patch.assigned_to as string], excludeUserIds: [userId],
          headline: `${who} gave you this post on the content calendar.`, facts,
          dedupeKey: `${id}:assigned:${patch.assigned_to}:${stamp}`,
        });
      }
      if (notify === 'approvers') {
        await sendCalendarNotification({
          kind: 'review_requested', businessId: current.business_id, entryId: id, nodeId: current.node_id, postTitle,
          recipientUserIds: await calendarApproverIds(svc, current.business_id), excludeUserIds: [userId],
          headline: `${who} finished this post and it's waiting for your approval.`, facts,
          dedupeKey: `${id}:review:${stamp}`,
        });
      } else if (notify === 'assignee') {
        const approved = patch.status === 'approved';
        await sendCalendarNotification({
          kind: approved ? 'approved' : 'changes_requested', businessId: current.business_id, entryId: id, nodeId: current.node_id, postTitle,
          recipientUserIds: [assignee, node?.created_by].filter((x): x is string => Boolean(x)), excludeUserIds: [userId],
          headline: approved ? `${who} approved this post. It can be scheduled.` : `${who} asked for changes. The notes and comments say what.`,
          facts,
          quote: approved ? null : ((data.notes as string | null) ?? null),
          dedupeKey: `${id}:${approved ? 'approved' : 'changes'}:${stamp}`,
        });
      }
    });
  }
  return { data, scheduleChanged, pendingMoves };
}

/** How many of my reschedules approvers haven't been told about yet. */
export async function getPendingScheduleChanges(businessId: string) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { count: 0 };
  const svc = (await import('@/lib/supabase/service')).createServiceClient();
  // Only my own moves are counted; the membership check runs alongside.
  const [{ data: member }, count] = await Promise.all([
    supabase.from('business_members').select('role').eq('business_id', businessId).eq('user_id', user.id).maybeSingle(),
    countPendingChanges(svc, businessId, user.id),
  ]);
  return { count: member ? count : 0 };
}

/** "Done rearranging": send my pending reschedules to the approvers as one email. */
export async function notifyScheduleChanges(businessId: string) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { error: 'Not authenticated' };
  const { data: member } = await supabase
    .from('business_members').select('role').eq('business_id', businessId).eq('user_id', user.id).maybeSingle();
  if (!member) return { error: 'Not a member of this workspace' };
  const svc = (await import('@/lib/supabase/service')).createServiceClient();
  // The moves are claimed now (so the bar clears and nothing sends twice);
  // the email itself goes out after the response.
  return { sent: await flushScheduleChanges(svc, businessId, user.id, { defer: after }) };
}

/**
 * Who approves posts in this workspace. Empty means ADMINs approve.
 * Only ADMINs can change it.
 */
export async function setCalendarApprovers(businessId: string, userIds: string[]) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { error: 'Not authenticated' };
  const { data: member } = await supabase
    .from('business_members').select('role').eq('business_id', businessId).eq('user_id', user.id).maybeSingle();
  if (member?.role !== 'ADMIN') return { error: 'Only workspace admins can choose approvers.' };

  const ids = [...new Set(userIds)];
  if (ids.length > 0) {
    const { data: members } = await supabase
      .from('business_members').select('user_id').eq('business_id', businessId).in('user_id', ids);
    if ((members ?? []).length !== ids.length) return { error: 'Approvers must be members of this workspace.' };
  }
  const svc = (await import('@/lib/supabase/service')).createServiceClient();
  const { error } = await svc.from('businesses').update({ calendar_approver_ids: ids }).eq('id', businessId);
  if (error) return { error: error.message };
  return { success: true };
}

/**
 * Members (for the assignee picker), the approver list, and whether the
 * signed-in user can approve and manage approvers.
 */
export async function getCalendarTeam(businessId: string) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { members: [], approverIds: [], canApprove: false, isAdmin: false };
  const { data: rows } = await supabase
    .from('business_members')
    .select('user_id, role, users:user_id(full_name, email)')
    .eq('business_id', businessId);
  const members = (rows ?? []).map((r) => {
    const u = r.users as unknown as { full_name: string | null; email: string | null } | null;
    return { id: r.user_id as string, role: r.role as string, name: u?.full_name || u?.email?.split('@')[0] || 'Member' };
  });
  const svc = (await import('@/lib/supabase/service')).createServiceClient();
  const { data: biz } = await svc.from('businesses').select('calendar_approver_ids').eq('id', businessId).single();
  const approverIds = (biz?.calendar_approver_ids as string[] | null) ?? [];
  const role = members.find((m) => m.id === user.id)?.role;
  return {
    members,
    approverIds,
    canApprove: isCalendarApprover({ approverIds, userId: user.id, role }),
    isAdmin: role === 'ADMIN',
  };
}

/**
 * Deletes a post: its backing page and, through the node_id ON DELETE CASCADE,
 * the calendar entry. calendar_entries has no DELETE policy, and only ADMINs
 * may delete nodes under RLS, so this checks membership here (EDITOR or ADMIN
 * of the entry's workspace) and then deletes with the service client.
 */
export async function deleteCalendarEntry(id: string) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { error: 'Not authenticated' };

  // Read through RLS: a user who can't see the entry can't delete it. My
  // memberships are fetched alongside rather than after.
  const [{ data: entry, error: readErr }, { data: memberships }] = await Promise.all([
    supabase.from('calendar_entries').select('id, business_id, node_id').eq('id', id).maybeSingle(),
    supabase.from('business_members').select('business_id, role').eq('user_id', user.id),
  ]);
  if (readErr) return { error: readErr.message };
  if (!entry) return { error: 'Post not found' };

  const member = (memberships ?? []).find((m) => m.business_id === entry.business_id);
  if (member?.role !== 'ADMIN' && member?.role !== 'EDITOR') {
    return { error: 'Only editors and admins can delete posts.' };
  }

  const svc = (await import('@/lib/supabase/service')).createServiceClient();
  const { data: deleted, error } = await svc
    .from('nodes')
    .delete()
    .eq('id', entry.node_id)
    .eq('business_id', entry.business_id)
    .select('id');

  if (error) {
    console.error('[Calendar] Error deleting entry:', error);
    return { error: error.message };
  }
  if (!deleted || deleted.length === 0) return { error: 'Post could not be deleted' };
  // No layout revalidation: the calendar removes the card and the sidebar drops
  // the page from the nexus:node-deleted event (both on the client).
  return { success: true, nodeId: entry.node_id as string };
}

/**
 * Fetches a calendar entry by its node ID to determine if it's a calendar-type page.
 */
export async function getCalendarEntryByNodeId(nodeId: string) {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('calendar_entries')
    .select('id, publish_date')
    .eq('node_id', nodeId)
    .maybeSingle();

  if (error) return null;
  return data;
}

/**
 * Everything the calendar side panel needs to open a post's page in the real
 * editor. Posts used to keep a separate plain-text body in
 * calendar_entries.notes; the first time such a post is opened, that text is
 * appended to the page and the column is cleared, so each post has one body.
 */
export async function getPostEditor(entryId: string) {
  const supabase = await createClient();
  const [user, { data: entry, error: entryErr }] = await Promise.all([
    getCurrentUser(),
    supabase
      .from('calendar_entries')
      .select('id, business_id, node_id, notes, node:nodes(id, business_id, yjs_snapshot)')
      .eq('id', entryId)
      .maybeSingle(),
  ]);
  if (!user) return { error: 'Not authenticated' };
  if (entryErr) return { error: entryErr.message };
  if (!entry) return { error: 'Post not found' };

  let notesMoved = false;
  const notes = (entry.notes as string | null)?.trim();
  if (notes) {
    try {
      await appendToNode(supabase, entry.business_id as string, entry.node_id as string, notes, {
        heading: 'Notes',
      });
      await supabase.from('calendar_entries').update({ notes: null }).eq('id', entry.id);
      notesMoved = true;
    } catch (e) {
      // Leave the notes where they are; the panel shows them read-only.
      console.error('[Calendar] Could not move notes into page:', e);
    }
  }

  // Moving notes changes the page, so only then is it read again.
  let node = entry.node as unknown as { id: string; business_id: string; yjs_snapshot: string | null } | null;
  if (notesMoved || !node) {
    const { data: fresh, error: nodeErr } = await supabase
      .from('nodes')
      .select('id, business_id, yjs_snapshot')
      .eq('id', entry.node_id)
      .single();
    if (nodeErr || !fresh) return { error: nodeErr?.message ?? 'Page not found' };
    node = fresh as typeof node;
  }
  if (!node) return { error: 'Page not found' };

  const blocks = hasYjsSnapshot(node.yjs_snapshot) ? [] : await getBlocks(node.id as string);
  const { userName, userColor } = editorIdentity(user);
  return {
    data: {
      nodeId: node.id as string,
      businessId: node.business_id as string,
      snapshot: (node.yjs_snapshot as string | null) ?? null,
      initialContent: initialContentFromBlocks(blocks as { type: string; content: any }[]),
      userName,
      userColor,
      leftoverNotes: notesMoved ? null : notes || null,
    },
  };
}

// ─── Import Actions ───────────────────────────────────────────────────────────

/**
 * Extracts a Notion page ID from a public Notion URL and fetches block data
 * via Notion's internal /api/v3/loadPageChunk endpoint.
 *
 * This is the CRITICAL path for Notion imports — modern Notion pages are
 * JS-rendered SPAs with no server-side content, so this API call is the only
 * way to get the actual page content. We retry up to 2 times on failure.
 */
async function fetchNotionViaApi(
  url: string,
  convertRecordMapToHtml: (recordMap: any) => { title: string; html: string }
): Promise<{ title: string; html: string } | null> {
  // Extract the 32-char hex page ID from the URL (last segment after the final dash)
  const idMatch = url.match(/([a-f0-9]{32})\s*$/i)
    || url.match(/([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})/i);
  if (!idMatch) return null;

  const rawId = idMatch[1].replace(/-/g, '');
  const pageId = `${rawId.slice(0, 8)}-${rawId.slice(8, 12)}-${rawId.slice(12, 16)}-${rawId.slice(16, 20)}-${rawId.slice(20)}`;

  // Derive the API base from the URL (works for both notion.site and notion.so)
  const urlObj = new URL(url);
  const apiUrl = `${urlObj.origin}/api/v3/loadPageChunk`;

  const MAX_RETRIES = 2;

  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    try {
      const controller = new AbortController();
      // Use a generous timeout (15s) — Notion's API can be slow from some regions
      const timeoutId = setTimeout(() => controller.abort(), 15_000);

      const response = await fetch(apiUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          page: { id: pageId },
          limit: 100,
          cursor: { stack: [] },
          chunkNumber: 0,
          verticalColumns: false,
        }),
        signal: controller.signal,
      });
      clearTimeout(timeoutId);

      if (!response.ok) {
        console.warn(`[Import] Notion API returned ${response.status} (attempt ${attempt + 1}/${MAX_RETRIES + 1})`);
        if (attempt < MAX_RETRIES) continue;
        return null;
      }

      const data = await response.json();
      const recordMap = data?.recordMap;
      if (!recordMap?.block) {
        console.warn(`[Import] Notion API returned no blocks (attempt ${attempt + 1}/${MAX_RETRIES + 1})`);
        if (attempt < MAX_RETRIES) continue;
        return null;
      }

      const result = convertRecordMapToHtml(recordMap);
      if (result.title && result.title !== 'Imported Page') return result;
      if (result.html && result.html.length > 50) return result;

      return null;
    } catch (e) {
      console.error(`[Import] Notion API attempt ${attempt + 1}/${MAX_RETRIES + 1} failed:`, e);
      if (attempt < MAX_RETRIES) continue;
      return null;
    }
  }

  return null;
}

/**
 * Fetches a web page server-side (avoids CORS) and returns the cleaned HTML
 * along with the page title. The client parses the HTML into Tiptap JSON.
 */
export async function importFromURL(url: string): Promise<{
  title: string;
  html: string;
  error?: string;
}> {
  // Signed-in users only — this makes the server fetch an arbitrary URL.
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { title: '', html: '', error: 'Sign in to import pages.' };

  try {
    // SSRF-safe: blocks private/loopback/metadata addresses (re-checked on
    // every redirect hop), http(s) only, 5 MB body cap, 10s timeout.
    const { response, text: raw, finalUrl } = await safeFetchText(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; Nexus/1.0; +https://nexus.so)',
        Accept: 'text/html,application/xhtml+xml',
      },
      timeoutMs: 10_000,
    });

    if (!response.ok) {
      return { title: '', html: '', error: `That page returned an error (HTTP ${response.status}).` };
    }

    // Initial title extraction from HTML (fallback)
    const titleMatch = raw.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    let title = titleMatch
      ? titleMatch[1].replace(/<[^>]*>/g, '').trim().slice(0, 200)
      : 'Imported Page';

    // Special handling for Notion links — matched on the parsed hostname, so
    // "evil.com/?notion.so" can't steer the follow-up API request.
    let html = '';
    const host = finalUrl.hostname.toLowerCase();
    const isNotion =
      host === 'notion.so' || host === 'www.notion.so' ||
      host === 'notion.site' || host.endsWith('.notion.site');
    url = finalUrl.toString();

    if (isNotion) {
      const { parseNotionPage, convertRecordMapToHtml } = await import('@/lib/notion-parser');
      const result = parseNotionPage(raw);
      const hasBodyContent = result.html.replace(/<h1>[\s\S]*?<\/h1>/, '').trim().length > 20;
      const parsedSuccessfully = result.title && result.title !== 'Imported Page' && hasBodyContent;
      console.log('[Import] parseNotionPage result:', { title: result.title, htmlLen: result.html.length, hasBodyContent, parsedSuccessfully });
      if (parsedSuccessfully) {
        // Parser found the Notion data structure with actual content — trust its output.
        title = result.title;
        html = result.html;
      } else {
        // SSR data not found or insufficient (modern Notion pages are JS-only).
        // Try Notion's internal API to fetch the block data directly.
        console.log('[Import] Falling through to fetchNotionViaApi for URL:', url);
        const apiResult = await fetchNotionViaApi(url, convertRecordMapToHtml);
        console.log('[Import] fetchNotionViaApi result:', apiResult ? { title: apiResult.title, htmlLen: apiResult.html.length, hasOl: apiResult.html.includes('<ol>'), hasUl: apiResult.html.includes('<ul>') } : 'null');
        if (apiResult) {
          title = apiResult.title;
          html = apiResult.html;
        } else {
          // All Notion strategies failed. Modern Notion pages are JS-rendered
          // SPAs — the raw HTML contains NO visible content (just an empty
          // React shell). Stripping scripts from this produces garbage with no
          // headings, lists, or paragraphs. Return an explicit error so the
          // user can use the Paste or File import instead.
          console.error('[Import] All Notion import strategies failed for URL:', url);
          return {
            title: '',
            html: '',
            error:
              'Could not extract content from this Notion page. ' +
              'Notion pages are JavaScript-rendered and may not be accessible from all servers. ' +
              'Try exporting the page as Markdown from Notion and uploading the file instead.',
          };
        }
      }
    } else {
      // Strip heavyweight noise before sending to client for generic pages
      html = raw
        .replace(/<script[\s\S]*?<\/script>/gi, '')
        .replace(/<style[\s\S]*?<\/style>/gi, '')
        .replace(/<!--[\s\S]*?-->/g, '')
        .replace(/&nbsp;/g, ' ')
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>');
    }

    return { title, html, error: undefined };
  } catch (err: unknown) {
    if (err instanceof UnsafeUrlError) {
      return { title: '', html: '', error: err.message };
    }
    const message = err instanceof Error ? err.message : String(err);
    console.error('[Import] importFromURL error:', message);
    const timedOut = err instanceof Error && err.name === 'AbortError';
    return {
      title: '',
      html: '',
      error: timedOut ? 'That page took too long to respond.' : 'Couldn’t fetch that page.',
    };
  }
}


async function notifyCalendarAssignee(opts: {
  threadId: string;
  commentId: string;
  commentContent: unknown;
  commenterId: string;
}): Promise<void> {
  const supabase = await createClient();
  const { data: thread } = await supabase.from('comment_threads').select('node_id').eq('id', opts.threadId).single();
  if (!thread) return;
  const { data: entry } = await supabase
    .from('calendar_entries')
    .select('id, business_id, node_id, assigned_to, node:nodes(title)')
    .eq('node_id', thread.node_id)
    .maybeSingle();
  if (!entry?.assigned_to || entry.assigned_to === opts.commenterId) return;
  if (extractMentions(opts.commentContent).includes(entry.assigned_to as string)) return;
  const { data: commenter } = await supabase.from('users').select('full_name, email').eq('id', opts.commenterId).single();
  const who = commenter?.full_name || commenter?.email?.split('@')[0] || 'Someone';
  await sendCalendarNotification({
    kind: 'comment',
    businessId: entry.business_id as string,
    entryId: entry.id as string,
    nodeId: entry.node_id as string,
    postTitle: ((entry.node as unknown as { title: string | null } | null)?.title) || 'Untitled',
    recipientUserIds: [entry.assigned_to as string],
    excludeUserIds: [opts.commenterId],
    headline: `${who} commented on your post.`,
    quote: stringifyTiptap(opts.commentContent),
    dedupeKey: `${opts.commentId}:comment`,
  });
}
