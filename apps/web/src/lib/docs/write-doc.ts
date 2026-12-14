// Load and save a page's full document from a server action, through the
// same CRDT path content.ts uses for MCP writes (appendToNode et al.):
//   compose the FULL next doc -> diffAppendIntoDoc (prosemirrorToYXmlFragment
//   sync-to-target diff into the existing Y.Doc) -> save_yjs_snapshot ->
//   re-sync the derived blocks -> broadcast the delta on `node:<id>`.
//
// content.ts keeps its writeDoc/syncBlocksForNode/broadcastDelta/fetchNode
// private, so this file rebuilds those small steps on content.ts's exported
// pieces (decodeSnapshot, snapshotToProseMirrorJSON, diffAppendIntoDoc)
// without touching it. Differences from content.ts, on purpose:
// - blocks go through the atomic replace_node_blocks RPC (migration 34),
//   like actions.ts's syncBlocks, and a failure there is logged, not thrown
//   (blocks are a derived copy; the snapshot is already saved);
// - block types outside the block_type enum fall back to 'paragraph'.

import type { SupabaseClient } from '@supabase/supabase-js';
import { decodeSnapshot, diffAppendIntoDoc, snapshotToProseMirrorJSON } from './content';
import type { TiptapDoc, TiptapJSONNode } from './markdown';

const EMPTY_DOC: TiptapDoc = { type: 'doc', content: [{ type: 'paragraph' }] };

export interface LoadedDoc {
  /** The saved Yjs state, or null when the page has none yet. */
  bytes: Uint8Array | null;
  json: TiptapDoc;
}

export async function loadNodeDoc(db: SupabaseClient, businessId: string, nodeId: string): Promise<LoadedDoc> {
  const { data, error } = await db
    .from('nodes')
    .select('id, yjs_snapshot')
    .eq('id', nodeId)
    .eq('business_id', businessId)
    .maybeSingle();
  if (error) throw new Error(`loadNodeDoc: ${error.message}`);
  if (!data) throw new Error(`loadNodeDoc: node ${nodeId} not found`);

  const bytes = decodeSnapshot(data.yjs_snapshot as string | Uint8Array | number[] | null);
  if (bytes) return { bytes, json: snapshotToProseMirrorJSON(bytes) };

  // No snapshot yet: rebuild from the blocks fallback, like content.ts's readFromBlocks.
  const { data: blocks } = await db
    .from('blocks')
    .select('content')
    .eq('node_id', nodeId)
    .order('position', { ascending: true });
  if (!blocks?.length) return { bytes: null, json: EMPTY_DOC };
  return {
    bytes: null,
    json: {
      type: 'doc',
      content: blocks.map((b: { content: { tiptapType?: string; attrs?: Record<string, unknown>; content?: TiptapJSONNode[] } | null }) => {
        const node: TiptapJSONNode = { type: b.content?.tiptapType ?? 'paragraph' };
        if (b.content?.attrs && Object.keys(b.content.attrs).length) node.attrs = b.content.attrs;
        if (b.content?.content?.length) node.content = b.content.content;
        return node;
      }),
    },
  };
}

const BLOCK_TYPE_MAP: Record<string, string> = {
  bulletList: 'list',
  orderedList: 'list',
  taskList: 'list',
  blockquote: 'quote',
  codeBlock: 'code',
  horizontalRule: 'divider',
};
const BLOCK_ENUM = new Set([
  'paragraph', 'heading', 'list', 'image', 'video', 'file', 'embed', 'divider', 'code', 'quote', 'callout', 'table',
]);
const BLOCK_SKIP_TYPES = new Set(['listItem', 'taskItem', 'tableRow', 'tableCell', 'tableHeader']);

export function blockRowsFor(doc: TiptapDoc) {
  return (doc.content ?? [])
    .filter((node) => !BLOCK_SKIP_TYPES.has(node.type))
    .map((node, index) => {
      const mapped = BLOCK_TYPE_MAP[node.type] ?? node.type;
      return {
        type: BLOCK_ENUM.has(mapped) ? mapped : 'paragraph',
        content: { tiptapType: node.type, attrs: node.attrs ?? {}, content: node.content ?? [] },
        position: index,
      };
    });
}

/** Same channel/event/payload contract as SupabaseYjsProvider and
 * content.ts's broadcastDelta. Best-effort. */
async function broadcastDelta(db: SupabaseClient, nodeId: string, delta: Uint8Array): Promise<void> {
  try {
    const channel = db.channel(`node:${nodeId}`, {
      config: { broadcast: { ack: true }, private: process.env.NEXT_PUBLIC_REALTIME_PRIVATE === '1' },
    });
    let joined = 'TIMED_OUT';
    await new Promise<void>((resolve) => {
      channel.subscribe((status: string) => {
        joined = status;
        if (status === 'SUBSCRIBED') resolve();
      });
      setTimeout(resolve, 2000);
    });
    const sent = await channel.send({ type: 'broadcast', event: 'sync', payload: { update: Array.from(delta) } });
    if (joined !== 'SUBSCRIBED' || sent !== 'ok') {
      console.warn(`[write-doc] live update for node ${nodeId} not delivered (join: ${joined}, send: ${sent})`);
    }
    await db.removeChannel(channel);
  } catch (err) {
    console.warn(`[write-doc] live update for node ${nodeId} failed`, err);
    // An open editor just won't see it live; the snapshot is saved.
  }
}

/** Throws (with the PostgREST `code` attached) if the snapshot can't be saved. */
export async function saveNodeDoc(
  db: SupabaseClient,
  nodeId: string,
  existingBytes: Uint8Array | null,
  nextJSON: TiptapDoc,
): Promise<{ delta: Uint8Array }> {
  const { snapshot, delta } = diffAppendIntoDoc(existingBytes, nextJSON);

  const { error } = await db.rpc('save_yjs_snapshot', {
    p_node_id: nodeId,
    p_snapshot_hex: Buffer.from(snapshot).toString('hex'),
  });
  if (error) throw Object.assign(new Error(`saveNodeDoc: ${error.message}`), { code: error.code });

  const { error: blocksError } = await db.rpc('replace_node_blocks', {
    p_node_id: nodeId,
    p_blocks: blockRowsFor(nextJSON),
  });
  if (blocksError) console.error('[saveNodeDoc] blocks sync failed:', blocksError);

  await broadcastDelta(db, nodeId, delta);
  return { delta };
}
