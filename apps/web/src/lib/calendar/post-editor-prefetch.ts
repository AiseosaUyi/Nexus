'use client';

// Opening a post in the calendar's side panel needs two slow things: the
// editor's code and the post's page (getPostEditor). Hovering a card starts
// both early; the panel then takes the prefetched page if it is fresh.
// A prefetched page is used once and only within FRESH_MS, so the panel never
// opens on an old snapshot (live edits after load arrive over realtime).

import { getPostEditor } from '@/app/(dashboard)/w/[workspace_slug]/actions';

const FRESH_MS = 15_000;
type Result = Awaited<ReturnType<typeof getPostEditor>>;
const pending = new Map<string, { at: number; promise: Promise<Result> }>();
let editorCode: Promise<unknown> | null = null;

/** Start loading the editor bundle (once per page load). */
export function preloadEditorCode(): void {
  editorCode ??= import('@/components/editor/NexusEditor').catch(() => {
    editorCode = null;
  });
}

/** Hover intent on a card: warm the editor code and the post's page. */
export function prefetchPost(entryId: string): void {
  preloadEditorCode();
  const hit = pending.get(entryId);
  if (hit && Date.now() - hit.at < FRESH_MS) return;
  const promise = getPostEditor(entryId);
  promise.catch(() => pending.delete(entryId));
  pending.set(entryId, { at: Date.now(), promise });
}

/** The panel opening: use a fresh prefetch if there is one, else load now. */
export function loadPost(entryId: string): Promise<Result> {
  const hit = pending.get(entryId);
  pending.delete(entryId);
  if (hit && Date.now() - hit.at < FRESH_MS) return hit.promise;
  return getPostEditor(entryId);
}
