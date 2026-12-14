// Shared by the page route (n/[node_id]) and the calendar side panel, so both
// open a page's editor the same way: Yjs snapshot first, blocks as fallback.

/**
 * Reverse-maps normalized DB block types back to valid Tiptap node types.
 * The DB uses a simplified enum (list, quote, code, divider) while Tiptap
 * needs specific types (bulletList, orderedList, blockquote, codeBlock, etc.).
 */
export function dbTypeToTiptapType(dbType: string, content: any): string {
  // If the block content stores the original Tiptap type, use it directly
  if (content?.tiptapType) return content.tiptapType;

  switch (dbType) {
    case 'list': {
      if (content?.attrs?.start !== undefined) return 'orderedList';
      if (content?.content?.[0]?.type === 'taskItem') return 'taskList';
      return 'bulletList';
    }
    case 'quote':
      return 'blockquote';
    case 'code':
      return 'codeBlock';
    case 'divider':
      return 'horizontalRule';
    default:
      return dbType;
  }
}

/** True when the column holds a usable snapshot (not null, '' or a bare '\x'). */
export function hasYjsSnapshot(snapshot: unknown): boolean {
  return snapshot != null && !(typeof snapshot === 'string' && (snapshot === '' || snapshot === '\\x'));
}

/** Tiptap doc rebuilt from the blocks table; only used when there's no snapshot. */
export function initialContentFromBlocks(blocks: { type: string; content: any }[]) {
  return {
    type: 'doc',
    content:
      blocks.length > 0
        ? blocks.map((b) => ({
            type: dbTypeToTiptapType(b.type, b.content),
            attrs: b.content?.attrs || {},
            content: b.content?.content || [],
          }))
        : [{ type: 'paragraph' }],
  };
}

/** Presence identity for the collaborative editor. */
export function editorIdentity(user: { id?: string; email?: string | null; user_metadata?: Record<string, any> } | null) {
  const userName =
    user?.user_metadata?.full_name || user?.email?.split('@')[0] || user?.email || 'Workspace member';
  const userColor = `hsl(${parseInt((user?.id || '0').substring(0, 8), 16) % 360}, 70%, 50%)`;
  return { userName, userColor };
}
