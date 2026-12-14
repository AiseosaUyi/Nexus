import { describe, it, expect, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { blockRowsFor, loadNodeDoc, saveNodeDoc } from './write-doc';
import { diffAppendIntoDoc, snapshotToProseMirrorJSON } from './content';
import type { TiptapDoc } from './markdown';

const sample: TiptapDoc = {
  type: 'doc',
  content: [
    { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Title' }] },
    { type: 'bulletList', content: [{ type: 'listItem', content: [{ type: 'paragraph' }] }] },
    { type: 'details', content: [] },
  ],
};

function fakeDb(opts: { snapshotHex?: string | null; rpcError?: { code: string; message: string } | null } = {}) {
  const rpc = vi.fn(async (name: string) => (name === 'save_yjs_snapshot' && opts.rpcError ? { error: opts.rpcError } : { error: null, data: 1 }));
  const channel = {
    subscribe: (cb: (s: string) => void) => {
      cb('SUBSCRIBED');
      return channel;
    },
    send: vi.fn(async () => 'ok'),
  };
  const query = {
    select: () => query,
    eq: () => query,
    order: () => Promise.resolve({ data: [] }),
    maybeSingle: () => Promise.resolve({ data: { id: 'n', yjs_snapshot: opts.snapshotHex ?? null }, error: null }),
  };
  const db = {
    rpc,
    from: () => query,
    channel: vi.fn(() => channel),
    removeChannel: vi.fn(async () => 'ok'),
  };
  return { db: db as unknown as SupabaseClient, rpc, channel };
}

describe('blockRowsFor', () => {
  it('maps tiptap types onto the block_type enum', () => {
    expect(blockRowsFor(sample).map((r) => r.type)).toEqual(['heading', 'list', 'paragraph']);
  });
});

describe('loadNodeDoc / saveNodeDoc', () => {
  it('reads a hex snapshot, then saves, syncs blocks and broadcasts the delta', async () => {
    const start: TiptapDoc = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Old' }] }] };
    const existing = diffAppendIntoDoc(null, start).snapshot;
    const { db, rpc, channel } = fakeDb({ snapshotHex: '\\x' + Buffer.from(existing).toString('hex') });

    const loaded = await loadNodeDoc(db, 'b', 'n');
    expect(JSON.stringify(loaded.json)).toContain('Old');

    const next: TiptapDoc = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'New' }] }] };
    await saveNodeDoc(db, 'n', loaded.bytes, next);

    const saveCall = rpc.mock.calls.find((c) => c[0] === 'save_yjs_snapshot') as unknown as [string, { p_snapshot_hex: string }];
    const saved = snapshotToProseMirrorJSON(new Uint8Array(Buffer.from(saveCall[1].p_snapshot_hex, 'hex')));
    expect(JSON.stringify(saved)).toContain('New');
    expect(JSON.stringify(saved)).not.toContain('Old');
    expect(rpc).toHaveBeenCalledWith('replace_node_blocks', expect.objectContaining({ p_node_id: 'n' }));
    expect(channel.send).toHaveBeenCalledWith(expect.objectContaining({ event: 'sync' }));
  });

  it('throws with the database code when the snapshot save is refused', async () => {
    const { db } = fakeDb({ rpcError: { code: '42501', message: 'denied' } });
    await expect(saveNodeDoc(db, 'n', null, sample)).rejects.toMatchObject({ code: '42501' });
  });
});
