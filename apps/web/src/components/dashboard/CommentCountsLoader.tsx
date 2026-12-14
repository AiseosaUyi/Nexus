'use client';

// Wraps the dashboard layout in a CommentCountsProvider populated from
// `getUnresolvedCommentCounts` and kept in sync via a Postgres-Changes
// subscription on comment_threads. Hoisted above both the sidebar tree
// AND the main content area so PageHeader can read counts for the
// currently-open node, not just SidebarItem.
//
// This is the ONE comments subscription per workspace tab: it also re-emits
// every comment_threads/comments change as a `nexus:comments-changed` window
// event, which CommentSidebar listens to instead of opening its own channel
// (each Realtime join runs publication-lookup queries on the database).

import React, { useEffect, useState } from 'react';
import { CommentCountsProvider } from './CommentCountsContext';
import { createClient } from '@/lib/supabase/client';
import { getUnresolvedCommentCounts } from '@/app/(dashboard)/w/[workspace_slug]/actions';

export const COMMENTS_CHANGED_EVENT = 'nexus:comments-changed';
export interface CommentsChangedDetail {
  table: 'comment_threads' | 'comments';
  /** Set for thread changes; comments rows carry no node_id. */
  nodeId?: string;
}

interface CommentCountsLoaderProps {
  businessId: string | undefined;
  children: React.ReactNode;
}

export default function CommentCountsLoader({ businessId, children }: CommentCountsLoaderProps) {
  const [counts, setCounts] = useState<Record<string, number>>({});

  useEffect(() => {
    if (!businessId) return;
    let cancelled = false;
    const refresh = async () => {
      const next = await getUnresolvedCommentCounts(businessId);
      if (!cancelled) setCounts(next);
    };
    refresh();

    // Bursts of thread changes (e.g. resolving several) trigger ONE refetch.
    let timer: ReturnType<typeof setTimeout> | null = null;
    const scheduleRefresh = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(refresh, 500);
    };

    const emit = (table: 'comment_threads' | 'comments', payload: {
      new?: Record<string, unknown> | null;
      old?: Record<string, unknown> | null;
    }) => {
      const nodeId = (payload.new?.node_id ?? payload.old?.node_id) as string | undefined;
      const detail: CommentsChangedDetail = { table, nodeId };
      window.dispatchEvent(new CustomEvent(COMMENTS_CHANGED_EVENT, { detail }));
    };

    const supabase = createClient();
    const channel = supabase
      .channel(`workspace-comments:${businessId}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'comment_threads' },
        (payload) => {
          scheduleRefresh();
          emit('comment_threads', payload);
        }
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'comments' },
        (payload) => emit('comments', payload)
      )
      .subscribe();

    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      supabase.removeChannel(channel);
    };
  }, [businessId]);

  return <CommentCountsProvider value={counts}>{children}</CommentCountsProvider>;
}
