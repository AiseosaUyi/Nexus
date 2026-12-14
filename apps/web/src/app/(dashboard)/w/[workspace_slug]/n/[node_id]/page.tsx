import React from 'react';
import { notFound, redirect } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';
import { getBlocks, getCalendarEntryByNodeId } from '../../actions';
import { getCurrentUser } from '@/lib/data/queries';
import NodePageClient from '@/components/dashboard/NodePageClient';
import { editorIdentity, hasYjsSnapshot, initialContentFromBlocks } from '@/lib/data/node-editor';

interface NodePageProps {
  params: Promise<{
    workspace_slug: string;
    node_id: string;
  }>;
}

export default async function NodePage({ params }: NodePageProps) {
  const { workspace_slug, node_id } = await params;
  const supabase = await createClient();

  // 1. Node (incl. yjs_snapshot), the user (cached — the layout already
  // fetched it) and the calendar link don't depend on each other: run together.
  const [{ data: node, error: nodeError }, user, calendarEntry] = await Promise.all([
    supabase.from('nodes').select('*').eq('id', node_id).single(),
    getCurrentUser(),
    getCalendarEntryByNodeId(node_id),
  ]);

  if (nodeError || !node) {
    redirect(`/w/${workspace_slug}/dashboard`);
  }

  // 2. User Profile for Presence
  // We hard-redirect unauthenticated users earlier in this file, so `user` is
  // guaranteed defined here. Falling back to email-username over an explicit
  // 'Anonymous' string — comments must always carry a real identity.
  const { userName, userColor } = editorIdentity(user ?? null);

  // 3. Teamspace (breadcrumb) and — only when there is no Yjs snapshot — the
  // blocks fallback. The editor ignores blocks when a snapshot exists, so
  // skip that query entirely in the common case.
  const hasSnapshot = hasYjsSnapshot(node.yjs_snapshot);

  let teamspace: { id: string; name: string } | null = null;
  const [teamspaceResult, blocks] = await Promise.all([
    node.teamspace_id
      ? supabase.from('teamspaces').select('id, name').eq('id', node.teamspace_id).single()
      : Promise.resolve({ data: null }),
    hasSnapshot ? Promise.resolve([]) : getBlocks(node_id),
  ]);

  if (teamspaceResult.data) teamspace = teamspaceResult.data;

  // 4. Prepare initial content (Snapshots take precedence over blocks in collaboration)
  const initialContent = initialContentFromBlocks(blocks);

  return <NodePageClient
    node={node}
    initialContent={initialContent}
    nodeId={node_id}
    userName={userName}
    userColor={userColor}
    teamspace={teamspace}
    workspaceSlug={workspace_slug}
    isCalendarEntry={!!calendarEntry}
  />;
}
