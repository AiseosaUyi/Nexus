import * as Y from 'yjs';

/**
 * Merge an editor's full Yjs state into the stored one instead of replacing it.
 *
 * An open editor saves its whole document every few seconds. If it missed a live
 * update (an accepted suggestion, an agent append over MCP), a plain overwrite would
 * erase that change. Yjs updates are a CRDT: merging keeps every insert and delete
 * from both sides, so the stored page always contains everything either side saw.
 * Returns the incoming bytes unchanged when there is nothing stored or the stored
 * state cannot be read.
 */
export function mergeSnapshots(stored: Uint8Array | null, incoming: Uint8Array): Uint8Array {
  if (!stored || stored.length === 0) return incoming;
  try {
    return Y.mergeUpdates([stored, incoming]);
  } catch (err) {
    console.warn('[mergeSnapshots] stored snapshot unreadable, saving incoming state as is', err);
    return incoming;
  }
}
