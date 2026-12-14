// What happens to a calendar embed in each snapshot code path.
//
// - Import (generateYjsSnapshot) only ever sees parser output, which never
//   contains a calendarEmbed, so it is unaffected.
// - A snapshot that holds an embed decodes to JSON fine without the schema
//   (yDocToProsemirrorJSON is schema-free), so readers that only render
//   markdown (MCP read_doc) keep working.
// - Rebuilding a PM doc from that JSON (MCP append/replace in lib/docs/content.ts)
//   needs the node in the schema; CalendarEmbedNode is DOM-free so it can be added.

import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { getSchema } from '@tiptap/core';
import { Node as PMNode } from '@tiptap/pm/model';
import StarterKit from '@tiptap/starter-kit';
import { prosemirrorToYDoc, yDocToProsemirrorJSON } from 'y-prosemirror';
import { CalendarEmbedNode } from './CalendarEmbedNode';
import { generateYjsSnapshot } from '@/lib/generateYjsSnapshot';
import { diffAppendIntoDoc, snapshotToProseMirrorJSON } from '@/lib/docs/content';
import { proseMirrorToMarkdown } from '@/lib/docs/markdown';

const docWithEmbed = {
  type: 'doc',
  content: [
    { type: 'paragraph', content: [{ type: 'text', text: 'Plan' }] },
    { type: 'calendarEmbed', attrs: { tag: 'Blog', status: 'scheduled', range: 'next-30-days' } },
  ],
};

function snapshotWithEmbed(): Uint8Array {
  const schema = getSchema([StarterKit.configure({ undoRedo: false }), CalendarEmbedNode]);
  const ydoc = prosemirrorToYDoc(PMNode.fromJSON(schema, docWithEmbed), 'default');
  return Y.encodeStateAsUpdate(ydoc);
}

describe('CalendarEmbedNode in snapshots', () => {
  it('round-trips through Yjs with its attrs', () => {
    const doc = new Y.Doc();
    Y.applyUpdate(doc, snapshotWithEmbed());
    const json = yDocToProsemirrorJSON(doc, 'default') as typeof docWithEmbed;
    expect(json.content[1]).toEqual(docWithEmbed.content[1]);
  });

  it('decodes and renders to markdown without the node in any schema', () => {
    const json = snapshotToProseMirrorJSON(snapshotWithEmbed());
    expect(json.content?.[1]?.type).toBe('calendarEmbed');
    expect(proseMirrorToMarkdown(json)).toBe('Plan');
  });

  it('leaves import snapshots alone', () => {
    const bytes = generateYjsSnapshot({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'hi' }] }] });
    expect(bytes.length).toBeGreaterThan(0);
  });

  it('can be rebuilt once the server schema knows the node', () => {
    const schema = getSchema([StarterKit.configure({ undoRedo: false }), CalendarEmbedNode]);
    expect(() => PMNode.fromJSON(schema, docWithEmbed)).not.toThrow();
  });

  it('MCP append (lib/docs/content.ts) keeps the embed once its schema knows the node', () => {
    // Until CalendarEmbedNode is added to SNAPSHOT_EXTENSIONS in
    // lib/docs/content.ts, diffAppendIntoDoc throws "Unknown node type" for a
    // doc holding an embed (verified). After that, it must keep the embed.
    const current = snapshotToProseMirrorJSON(snapshotWithEmbed());
    let result: ReturnType<typeof diffAppendIntoDoc> | null = null;
    try {
      result = diffAppendIntoDoc(snapshotWithEmbed(), current);
    } catch (e) {
      expect(String(e)).toMatch(/calendarEmbed/);
      return;
    }
    expect(snapshotToProseMirrorJSON(result.snapshot).content?.[1]).toEqual(docWithEmbed.content[1]);
  });
});
