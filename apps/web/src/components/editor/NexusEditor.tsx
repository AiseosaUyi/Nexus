'use client';

import { useEditor, EditorContent } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import Placeholder from '@tiptap/extension-placeholder';
import Link from '@tiptap/extension-link';
import TaskList from '@tiptap/extension-task-list';
import TaskItem from '@tiptap/extension-task-item';
import Collaboration from '@tiptap/extension-collaboration';
import { ySyncPluginKey } from '@tiptap/y-tiptap';
import * as Y from 'yjs';
import { SlashCommand, suggestion } from './extensions/SlashCommand';
import { Table as TiptapTable } from '@tiptap/extension-table';
import { TableRow } from '@tiptap/extension-table-row';
import { TableCell } from '@tiptap/extension-table-cell';
import { TableHeader } from '@tiptap/extension-table-header';
import { Image } from '@tiptap/extension-image';
import { Typography } from '@tiptap/extension-typography';
import { HorizontalRule } from '@tiptap/extension-horizontal-rule';
import { Details, DetailsContent, DetailsSummary } from '@tiptap/extension-details';
import { Youtube } from '@tiptap/extension-youtube';
import { Callout } from './extensions/Callout';
import { Audio } from './extensions/Audio';
import { File } from './extensions/File';
import { PageLink } from './extensions/PageLink';
import { CalendarEmbed } from './extensions/CalendarEmbed';
import { Comment } from './extensions/Comment';
import { SuggestionHighlight, suggestionHighlightKey, type SuggestionNeedle } from './extensions/SuggestionHighlight';
import { Mention, mentionSuggestion } from './extensions/Mention';
import { BlockType } from '@nexus/api/schema';
import React, { useEffect, useMemo, useRef, useState, useCallback } from 'react';
import { syncBlocks, mergeYjsSnapshot, getTeamMembers } from '@/app/(dashboard)/w/[workspace_slug]/actions';
import { useDebouncedCallback } from 'use-debounce';
import { createClient } from '@/lib/supabase/client';
import { SupabaseYjsProvider } from '@/lib/realtime/SupabaseYjsProvider';
import AIPromptBar from './AIPromptBar';
import BlockPickerPanel from './BlockPickerPanel';
import CommentComposer, { type CommentComposerHandle } from './CommentComposer';
import { Bold, Italic, Strikethrough, Code, Plus, MessageSquarePlus, PenLine, Loader2 } from 'lucide-react';
import { cn } from '@/lib/utils';

// Walks the editor doc, collects every threadId present on a Comment mark,
// and dispatches `nexus:thread-ids`. CommentSidebar uses this to flag orphan
// threads (rows in DB whose text was deleted from the doc).
function broadcastThreadIds(editor: { state: { doc: { descendants: (cb: (n: any) => void) => void } } }) {
  const ids = new Set<string>();
  editor.state.doc.descendants((node: any) => {
    if (!node.marks) return;
    for (const mark of node.marks) {
      if (mark.type?.name === 'comment' && typeof mark.attrs?.threadId === 'string') {
        ids.add(mark.attrs.threadId);
      }
    }
  });
  window.dispatchEvent(
    new CustomEvent('nexus:thread-ids', { detail: { threadIds: Array.from(ids) } })
  );
}

interface NexusEditorProps {
  initialContent?: any;
  initialSnapshot?: Uint8Array | null;
  nodeId: string;
  /** Workspace id — used for @mention lookups. */
  businessId?: string;
  userName: string;
  userColor?: string;
  onChange?: (json: any) => void;
  /** Calendar post this page belongs to: adds "Suggest" to the selection toolbar. */
  suggestEntryId?: string;
  /** Open suggested edits to underline in the text (purely visual). */
  suggestionHighlights?: SuggestionNeedle[];
}

interface ToolbarPosition {
  top: number;
  left: number;
}

export default function NexusEditor({
  initialContent,
  initialSnapshot,
  nodeId,
  businessId,
  userName,
  userColor = '#b14e2c',
  onChange,
  suggestEntryId,
  suggestionHighlights,
}: NexusEditorProps) {
  const supabase = createClient();
  const editorRef = useRef<HTMLDivElement>(null);
  const [isAIPromptOpen, setIsAIPromptOpen] = useState(false);
  const [toolbarPos, setToolbarPos] = useState<ToolbarPosition | null>(null);
  const [blockHandleTop, setBlockHandleTop] = useState<number | null>(null);
  const [blockPickerOpen, setBlockPickerOpen] = useState(false);
  const [composerOpen, setComposerOpen] = useState(false);
  const [composerSubmitting, setComposerSubmitting] = useState(false);
  // Inline "suggest an edit" composer (calendar posts only).
  const [suggestDraft, setSuggestDraft] = useState<{ original: string; proposed: string; note: string } | null>(null);
  const [suggestError, setSuggestError] = useState<string | null>(null);
  const [suggestSubmitting, setSuggestSubmitting] = useState(false);
  const suggestOpen = suggestDraft !== null;
  const composerRef = useRef<CommentComposerHandle>(null);
  const hoveredBlockEl = useRef<HTMLElement | null>(null);
  
  // 1. Initialize Yjs Doc and Provider
  const ydoc = useMemo(() => {
    const doc = new Y.Doc();
    if (initialSnapshot) {
      try {
        const raw: unknown = initialSnapshot;
        let bytes: Uint8Array | null = null;

        if (typeof raw === 'string' && raw.length > 0) {
          // Try hex format first: \x010203... (PostgreSQL hex output)
          const hexCandidate = raw.startsWith('\\x') ? raw.slice(2) : raw;
          if (hexCandidate.length > 0 && hexCandidate.length % 2 === 0 && /^[0-9a-f]+$/i.test(hexCandidate)) {
            bytes = new Uint8Array(hexCandidate.length / 2);
            for (let i = 0; i < bytes.length; i++) {
              bytes[i] = parseInt(hexCandidate.slice(i * 2, i * 2 + 2), 16);
            }
          } else {
            // Try base64 (PostgREST may return bytea as base64)
            try {
              const binary = atob(raw);
              bytes = new Uint8Array(binary.length);
              for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
            } catch {
              // Not base64 either — ignore
            }
          }
        } else if (raw instanceof Uint8Array) {
          bytes = raw;
        } else if (Array.isArray(raw)) {
          bytes = new Uint8Array(raw as number[]);
        }

        if (bytes && bytes.length > 0) {
          Y.applyUpdate(doc, bytes);
        }
      } catch (e) {
        console.error('[NexusEditor] Failed to decode snapshot:', e);
      }
    }
    return doc;
  }, [initialSnapshot]);

  const provider = useMemo(() => new SupabaseYjsProvider({
    channelName: `node:${nodeId}`,
    supabase,
    doc: ydoc,
  }), [nodeId, supabase, ydoc]);

  // Latest editor instance, read by the debounced syncs below (which are
  // declared before useEditor returns).
  type JSONNode = { type: string; attrs?: Record<string, unknown>; content?: JSONNode[] };
  const latestEditorRef = useRef<{ getJSON: () => JSONNode; isDestroyed: boolean } | null>(null);
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // 2. Debounced Binary Sync — 2s after typing stops, at most every 10s while
  // typing continues. Reports success/failure to PageHeader's save indicator
  // and retries once after 5s on failure.
  const saveSnapshot = useCallback(async (isRetry = false): Promise<void> => {
    window.dispatchEvent(new CustomEvent('nexus:saving'));
    let message: string | null = null;
    try {
      const snapshot = Y.encodeStateAsUpdate(ydoc);
      const result = await mergeYjsSnapshot(nodeId, Array.from(snapshot));
      if (result && 'error' in result && result.error) message = result.error;
    } catch {
      message = 'Couldn’t reach the server to save your changes.';
    }
    if (message === null) {
      window.dispatchEvent(new CustomEvent('nexus:saved'));
      return;
    }
    window.dispatchEvent(new CustomEvent('nexus:save-error', { detail: { message, retrying: !isRetry } }));
    if (!isRetry) {
      if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
      retryTimerRef.current = setTimeout(() => { void saveSnapshot(true); }, 5000);
    }
  }, [ydoc, nodeId]);

  const debouncedSnapshotSave = useDebouncedCallback(() => saveSnapshot(), 2000, { maxWait: 10000 });

  // 3. Debounced Block Sync (every 30s for search indexing). getJSON() runs
  // here, once per sync — not on every keystroke. Only local edits schedule
  // it (see onUpdate), and an unchanged payload is never re-sent: the RPC
  // deletes and re-inserts every block row, which is costly disk IO.
  const lastSyncedBlocksRef = useRef<string | null>(null);
  const debouncedBlockSync = useDebouncedCallback(async () => {
    const ed = latestEditorRef.current;
    if (!ed || ed.isDestroyed) return;
    const json = ed.getJSON();
    const typeMap: Record<string, string> = {
      bulletList: 'list', orderedList: 'list', taskList: 'list',
      blockquote: 'quote', codeBlock: 'code', horizontalRule: 'divider',
      calendarEmbed: 'embed',
    };
    const skipTypes = new Set(['listItem', 'taskItem', 'tableRow', 'tableCell', 'tableHeader']);
    const blockPayloads = (json.content || [])
      .filter((node: JSONNode) => !skipTypes.has(node.type))
      .map((node: JSONNode, index: number) => ({
        type: (typeMap[node.type] || node.type) as BlockType,
        content: { tiptapType: node.type, attrs: node.attrs || {}, content: node.content || [] },
        position: index,
      }));
    const serialized = JSON.stringify(blockPayloads);
    if (serialized === lastSyncedBlocksRef.current) return;
    try {
      const result = await syncBlocks(nodeId, blockPayloads);
      if (!(result && 'error' in result && result.error)) lastSyncedBlocksRef.current = serialized;
    } catch {
      // Search copy only — the snapshot save above is what protects content.
    }
  }, 30000);

  // Debounced so long documents aren't walked on every keystroke.
  const debouncedBroadcastThreadIds = useDebouncedCallback(
    (ed: Parameters<typeof broadcastThreadIds>[0]) => broadcastThreadIds(ed),
    500,
  );

  // @mention member list — fetched once per editor, not per keystroke.
  type Member = { id: string; name: string; email?: string };
  const membersPromiseRef = useRef<Promise<Member[]> | null>(null);
  const loadMembers = useCallback(() => {
    if (!membersPromiseRef.current) {
      membersPromiseRef.current = businessId
        ? getTeamMembers(businessId).then((r) => (r?.data ?? []) as Member[]).catch(() => [] as Member[])
        : Promise.resolve([]);
    }
    return membersPromiseRef.current;
  }, [businessId]);

  // 4. Build the editor first so effects can reference it
  const editor = useEditor({
    immediatelyRender: false,
    extensions: [
      StarterKit.configure({
        // Yjs owns undo history in collaborative mode; ProseMirror's own
        // history would undo collaborators' edits. (v3 renamed `history`.)
        undoRedo: false,
        heading: { levels: [1, 2, 3, 4] },
        link: false, // configured separately below
      }),
      Placeholder.configure({
        placeholder: ({ node }) => {
          if (node.type.name === 'heading') return `Heading ${node.attrs.level}`;
          return "Type '/' for commands, or ⌘J for AI...";
        },
      }),
      Link.configure({
        openOnClick: false,
        autolink: true,
        HTMLAttributes: { class: 'text-accent hover:underline cursor-pointer' },
      }),
      TaskList,
      TaskItem.configure({ nested: true }),
      Details,
      DetailsSummary,
      DetailsContent,
      Callout,
      Audio,
      File,
      PageLink,
      CalendarEmbed.configure({ businessId: businessId ?? null }),
      SuggestionHighlight,
      Comment.configure({
        HTMLAttributes: {
          onClick: (e: any) => {
             const threadId = e.target.getAttribute('data-thread-id');
             if (threadId) {
                // We'll dispatch a custom event that NodePage can listen to
                window.dispatchEvent(new CustomEvent('nexus:open-comment', { detail: { threadId } }));
             }
          }
        }
      }),
      Mention.configure({
        suggestion: {
          ...mentionSuggestion,
          char: '@',
          items: async ({ query }: { query: string }) => {
             const members = await loadMembers();
             const q = query.toLowerCase();
             return members
               .filter((m) => String(m.name ?? '').toLowerCase().includes(q))
               .slice(0, 8);
          }
        }
      }),
      Youtube.configure({
        controls: false,
        nocookie: true,
      }),
      SlashCommand.configure({ suggestion }),
      TiptapTable.configure({ resizable: true }),
      TableRow,
      TableHeader,
      TableCell,
      Image.configure({ inline: false, allowBase64: true }),
      Typography,
      HorizontalRule.configure({
        HTMLAttributes: { class: 'my-8 border-t border-border/20' },
      }),
      Collaboration.configure({ document: ydoc }),
    ],
    editorProps: {
      attributes: {
        class: 'prose prose-sm sm:prose-base lg:prose-lg focus:outline-none min-h-[500px] w-full max-w-none font-sans text-foreground selection:bg-accent/30',
      },
    },
    onCreate: ({ editor }) => {
      latestEditorRef.current = editor;
    },
    onUpdate: ({ editor, transaction }) => {
      latestEditorRef.current = editor;
      if (onChange) onChange(editor.getJSON());
      debouncedSnapshotSave();
      // Initial render and collaborators' edits arrive through the Yjs sync
      // plugin; the tab that made the edit refreshes the search copy.
      const isRemote = transaction.getMeta(ySyncPluginKey)?.isChangeOrigin === true;
      if (!isRemote) debouncedBlockSync();
      debouncedBroadcastThreadIds(editor);
    },
  }, [ydoc]);

  // 5. Fallback: if Y.Doc is empty but we have initialContent, populate via setContent.
  // The Collaboration ySyncPlugin will sync the PM transaction into the Y.Doc automatically.
  const didApplyFallback = useRef(false);
  useEffect(() => {
    if (!editor || didApplyFallback.current) return;
    const fragment = ydoc.getXmlFragment('default');
    if (fragment.length === 0 && initialContent?.content?.length > 0) {
      // Check if initialContent has actual nodes (not just an empty paragraph)
      const hasRealContent = initialContent.content.some(
        (n: any) => n.type !== 'paragraph' || (n.content && n.content.length > 0)
      );
      if (hasRealContent) {
        didApplyFallback.current = true;
        // Use requestAnimationFrame to ensure the editor + ySyncPlugin is fully mounted
        requestAnimationFrame(() => {
          if (!editor.isDestroyed) {
            editor.commands.setContent(initialContent);
            // Trigger a snapshot save so the content persists
            debouncedSnapshotSave();
          }
        });
      }
    }
  }, [editor, ydoc, initialContent, debouncedSnapshotSave]);

  // 6. Presence Tracking
  useEffect(() => {
    if (provider) {
      provider.setPresence({ userId: 'temp-id', name: userName, color: userColor });
    }
  }, [provider, userName, userColor]);

  // Flush pending saves before the page unloads (hard refresh/close) and on
  // unmount (SPA navigation away from this node) — otherwise edits made
  // inside the 10s snapshot debounce window (e.g. an image just inserted)
  // never reach the server and vanish on reload.
  useEffect(() => {
    const flushPending = () => {
      debouncedSnapshotSave.flush();
      debouncedBlockSync.flush();
    };
    // visibilitychange→hidden is the last event mobile Safari reliably fires
    // (tab switch, app switch, lock screen); beforeunload often never fires.
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') flushPending();
    };
    window.addEventListener('beforeunload', flushPending);
    window.addEventListener('pagehide', flushPending);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('beforeunload', flushPending);
      window.removeEventListener('pagehide', flushPending);
      document.removeEventListener('visibilitychange', onVisibility);
      flushPending();
      if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
    };
  }, [debouncedSnapshotSave, debouncedBlockSync]);

  // 6. Track selection for floating toolbar position. Anchored BELOW the
  // selection so the menu doesn't cover the text the user is reading.
  useEffect(() => {
    if (!editor) return;
    const updateToolbar = () => {
      const { from, to } = editor.state.selection;
      if (from === to) { setToolbarPos(null); return; }
      const domSel = window.getSelection();
      if (!domSel || domSel.rangeCount === 0) return;
      const rect = domSel.getRangeAt(0).getBoundingClientRect();
      const container = editorRef.current;
      if (!container) return;
      const containerRect = container.getBoundingClientRect();
      setToolbarPos({
        top: rect.bottom - containerRect.top + 8,
        left: rect.left - containerRect.left + rect.width / 2,
      });
    };
    editor.on('selectionUpdate', updateToolbar);
    // Closing on blur is too aggressive once the composer is open — clicking
    // into the textarea would dismiss the menu. Only blur-close when the
    // composer is NOT active.
    const onBlur = () => {
      if (!composerOpen && !suggestOpen) setToolbarPos(null);
    };
    editor.on('blur', onBlur);
    return () => {
      editor.off('selectionUpdate', updateToolbar);
      editor.off('blur', onBlur);
    };
  }, [editor, composerOpen, suggestOpen]);

  // Push the open suggestions into the highlight plugin whenever they change.
  const highlightKey = (suggestionHighlights ?? []).map((n) => `${n.id}:${n.text}`).join('|');
  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    editor.view.dispatch(editor.state.tr.setMeta(suggestionHighlightKey, suggestionHighlights ?? []));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editor, highlightKey]);

  const openSuggest = useCallback(() => {
    if (!editor) return;
    const { from, to } = editor.state.selection;
    const original = editor.state.doc.textBetween(from, to, '\n').trim();
    if (!original) return;
    setSuggestError(null);
    setSuggestDraft({ original, proposed: original, note: '' });
  }, [editor]);

  const cancelSuggest = useCallback(() => {
    setSuggestDraft(null);
    setSuggestError(null);
    setToolbarPos(null);
  }, []);

  const submitSuggest = useCallback(async () => {
    if (!suggestEntryId || !suggestDraft || suggestSubmitting) return;
    if (suggestDraft.proposed === suggestDraft.original) {
      setSuggestError('Change the text first.');
      return;
    }
    setSuggestSubmitting(true);
    setSuggestError(null);
    try {
      const { createSuggestion } = await import('@/app/(dashboard)/w/[workspace_slug]/suggestion-actions');
      const res = await createSuggestion(suggestEntryId, suggestDraft.original, suggestDraft.proposed, suggestDraft.note.trim() || null);
      if (!res.ok) {
        setSuggestError(res.error);
        return;
      }
      window.dispatchEvent(new CustomEvent('nexus:suggestion-created', {
        detail: { entryId: suggestEntryId, suggestion: res.suggestion },
      }));
      setSuggestDraft(null);
      setToolbarPos(null);
    } finally {
      setSuggestSubmitting(false);
    }
  }, [suggestEntryId, suggestDraft, suggestSubmitting]);

  // Submit the composer — create thread + first comment in one go, apply the
  // Tiptap mark to the active selection, dispatch open-sidebar event.
  const submitComment = useCallback(async () => {
    if (!editor || composerSubmitting) return;
    const json = composerRef.current?.getJSON();
    if (!json || composerRef.current?.isEmpty()) return;
    setComposerSubmitting(true);
    try {
      const { createCommentThread, addComment } = await import(
        '@/app/(dashboard)/w/[workspace_slug]/actions'
      );
      const { data, error } = await createCommentThread(nodeId);
      if (error || !data) {
        console.error('[Comment] create failed:', error);
        return;
      }
      editor.chain().focus().setComment({ threadId: data.id }).run();
      await addComment(data.id, json);
      // Don't auto-open the sidebar — users typically place several comments
      // in a row, and the right-rail sidebar covers the text they're about
      // to comment on next. They can click the Comments button (or any
      // existing inline mark) to open it when they want to read replies.
      composerRef.current?.clear();
      setComposerOpen(false);
      setToolbarPos(null);
    } finally {
      setComposerSubmitting(false);
    }
  }, [editor, nodeId, composerSubmitting]);

  const cancelComposer = useCallback(() => {
    composerRef.current?.clear();
    setComposerOpen(false);
    setToolbarPos(null);
  }, []);

  // 7. Cmd+J to toggle AI Prompt Bar / Cmd+S to force-save
  const handleKeyDown = useCallback((e: KeyboardEvent) => {
    if ((e.metaKey || e.ctrlKey) && e.key === 'j') {
      e.preventDefault();
      setIsAIPromptOpen(prev => !prev);
    }
    if ((e.metaKey || e.ctrlKey) && e.key === 's') {
      e.preventDefault();
      debouncedSnapshotSave.cancel();
      void saveSnapshot();
    }
  }, [debouncedSnapshotSave, saveSnapshot]);

  useEffect(() => {
    const handleApplyComment = (e: any) => {
      const { threadId } = e.detail;
      if (threadId && editor) {
        editor.chain().focus().setComment({ threadId }).run();
      }
    };
    const handleScrollToThread = (e: any) => {
      const { threadId } = e.detail;
      if (!threadId || !editor) return;
      // Find the DOM element rendered by the Comment mark.
      const root = editorRef.current;
      if (!root) return;
      const el = root.querySelector(`span[data-thread-id="${CSS.escape(threadId)}"]`) as HTMLElement | null;
      if (!el) return;
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      el.classList.add('nexus-comment-flash');
      window.setTimeout(() => el.classList.remove('nexus-comment-flash'), 1400);
    };
    // When a thread is resolved, strip the corresponding comment mark from the
    // doc so the yellow highlight goes away. Walks every node, removes the
    // mark only on ranges whose threadId matches.
    const handleThreadResolved = (e: any) => {
      const { threadId } = e.detail;
      if (!threadId || !editor) return;
      const { state } = editor;
      const markType = state.schema.marks.comment;
      if (!markType) return;
      const tr = state.tr;
      state.doc.descendants((node, pos) => {
        node.marks.forEach(mark => {
          if (mark.type === markType && mark.attrs.threadId === threadId) {
            tr.removeMark(pos, pos + node.nodeSize, markType);
          }
        });
      });
      if (tr.docChanged) editor.view.dispatch(tr);
    };
    window.addEventListener('nexus:apply-comment', handleApplyComment);
    window.addEventListener('nexus:scroll-to-thread', handleScrollToThread);
    window.addEventListener('nexus:thread-resolved', handleThreadResolved);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('nexus:apply-comment', handleApplyComment);
      window.removeEventListener('nexus:scroll-to-thread', handleScrollToThread);
      window.removeEventListener('nexus:thread-resolved', handleThreadResolved);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [editor, handleKeyDown]);

  // Broadcast the set of comment-mark threadIds present in the document so
  // CommentSidebar can detect orphaned threads (text deleted but thread row
  // still exists).
  useEffect(() => {
    if (!editor) return;
    broadcastThreadIds(editor);
    // Re-broadcast after collaborative updates from Yjs as well — onUpdate
    // covers local edits but Yjs sync from another tab needs this hook.
    const handler = ({ transaction }: { transaction: { docChanged: boolean } }) => {
      if (transaction.docChanged) debouncedBroadcastThreadIds(editor);
    };
    editor.on('transaction', handler);
    return () => {
      editor.off('transaction', handler);
    };
  }, [editor, debouncedBroadcastThreadIds]);

  // 8. Cleanup
  // connect/release (not destroy) so React's dev double-mount keeps a live
  // channel instead of a CLOSED one; release closes on the next tick.
  useEffect(() => {
    provider.connect();
    return () => { provider.release(); };
  }, [provider]);

  const handleMouseMove = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    if (!editorRef.current) return;
    const proseMirror = editorRef.current.querySelector('.ProseMirror');
    if (!proseMirror) return;

    let el = e.target as HTMLElement;
    while (el && el !== proseMirror) {
      if (el.parentElement === proseMirror) {
        const containerRect = editorRef.current.getBoundingClientRect();
        const elRect = el.getBoundingClientRect();
        setBlockHandleTop(elRect.top - containerRect.top + elRect.height / 2 - 10);
        hoveredBlockEl.current = el;
        return;
      }
      el = el.parentElement as HTMLElement;
    }
    // Mouse is over the ProseMirror padding/margin — keep the last handle position.
    // Only onMouseLeave clears it when the cursor fully exits the editor area.
  }, []);

  const handleBlockAdd = useCallback(() => {
    if (!editor) return;
    const view = editor.view;

    if (hoveredBlockEl.current) {
      try {
        const elRect = hoveredBlockEl.current.getBoundingClientRect();
        const posInfo = view.posAtCoords({ left: elRect.left + 2, top: elRect.top + 2 });
        if (posInfo) {
          const $pos = view.state.doc.resolve(posInfo.pos);
          const node = $pos.node($pos.depth);
          const isBlockEmpty = node.content.size === 0;

          if (isBlockEmpty) {
            // Block is empty — just place cursor there so the picker converts it
            const start = $pos.start($pos.depth);
            editor.chain().focus().setTextSelection(start).run();
          } else {
            // Block has content — insert a new empty paragraph below
            const nodeEnd = $pos.end($pos.depth);
            const insertAt = Math.min(nodeEnd + 1, view.state.doc.content.size);
            editor.chain()
              .focus()
              .insertContentAt(insertAt, { type: 'paragraph' })
              .setTextSelection(insertAt + 1)
              .run();
          }
        }
      } catch {
        editor.chain().focus().insertContent({ type: 'paragraph' }).run();
      }
    } else {
      editor.chain().focus().insertContent({ type: 'paragraph' }).run();
    }
    setBlockPickerOpen(true);
  }, [editor]);

  return (
    <div
      className="w-full relative md:pl-[48px] md:-ml-[48px]"
      ref={editorRef}
      onMouseMove={handleMouseMove}
      onMouseLeave={() => {
        setBlockHandleTop(null);
        hoveredBlockEl.current = null;
      }}
    >
      {/* Block add handle — only on larger screens with hover */}
      {blockHandleTop !== null && (
        <button
          data-block-handle
          style={{ top: blockHandleTop, left: 8 }}
          onMouseDown={(e) => {
            e.preventDefault();
            handleBlockAdd();
          }}
          className="absolute hidden md:flex items-center justify-center w-5 h-5 rounded text-foreground/30 hover:text-foreground/70 hover:bg-hover transition-colors z-10"
          title="Click to add a block below"
        >
          <Plus className="w-3.5 h-3.5" />
        </button>
      )}

      {/* Block picker panel — opens when "+" is clicked */}
      {blockPickerOpen && (
        <BlockPickerPanel
          style={{ position: 'absolute', top: (blockHandleTop ?? 0) + 24, left: 32, zIndex: 50 }}
          onSelect={(apply) => {
            setBlockPickerOpen(false);
            if (editor) apply(editor);
          }}
          onClose={() => setBlockPickerOpen(false)}
        />
      )}

      {/* Floating selection toolbar — anchored BELOW the highlighted range so
          it doesn't cover the text being read. Comment is the prominent action;
          formatting sits next to it as a secondary cluster. AI is intentionally
          omitted here (still available via Cmd+J). When Comment is clicked,
          the bubble morphs into an inline composer so the user types the first
          comment immediately — no orphan threads. */}
      {editor && toolbarPos && !composerOpen && !suggestOpen && (
        <div
          style={{ top: toolbarPos.top, left: toolbarPos.left }}
          className="absolute z-50 flex items-center gap-0.5 bg-background rounded-lg shadow-popover border border-border p-0.5 -translate-x-1/2 mt-2 animate-in fade-in zoom-in-95"
          onMouseDown={e => e.preventDefault()}
        >
          <button
            onClick={() => setComposerOpen(true)}
            className="flex items-center gap-1.5 px-2.5 h-7 rounded text-foreground hover:bg-hover transition-colors text-[12px] font-semibold"
            title="Comment on selection"
          >
            <MessageSquarePlus className="w-3.5 h-3.5" strokeWidth={2.2} />
            Comment
          </button>
          {suggestEntryId && (
            <button
              onClick={openSuggest}
              className="flex items-center gap-1.5 px-2.5 h-7 rounded text-foreground hover:bg-hover transition-colors text-[12px] font-semibold"
              title="Suggest a change to this text"
            >
              <PenLine className="w-3.5 h-3.5" strokeWidth={2.2} />
              Suggest
            </button>
          )}
          <div className="w-px h-4 bg-border mx-0.5" />
          <button
            onClick={() => editor.chain().focus().toggleBold().run()}
            className={cn(
              "w-7 h-7 rounded flex items-center justify-center text-muted hover:bg-hover transition-colors",
              editor.isActive('bold') && "bg-active text-foreground font-bold"
            )}
            title="Bold"
          >
            <Bold className="w-3.5 h-3.5" strokeWidth={2.5} />
          </button>
          <button
            onClick={() => editor.chain().focus().toggleItalic().run()}
            className={cn(
              "w-7 h-7 rounded flex items-center justify-center text-muted hover:bg-hover transition-colors",
              editor.isActive('italic') && "bg-active text-foreground"
            )}
            title="Italic"
          >
            <Italic className="w-3.5 h-3.5" strokeWidth={2.5} />
          </button>
          <button
            onClick={() => editor.chain().focus().toggleStrike().run()}
            className={cn(
              "w-7 h-7 rounded flex items-center justify-center text-muted hover:bg-hover transition-colors",
              editor.isActive('strike') && "bg-active text-foreground"
            )}
            title="Strikethrough"
          >
            <Strikethrough className="w-3.5 h-3.5" strokeWidth={2.5} />
          </button>
          <button
            onClick={() => editor.chain().focus().toggleCode().run()}
            className={cn(
              "w-7 h-7 rounded flex items-center justify-center text-muted hover:bg-hover transition-colors",
              editor.isActive('code') && "bg-active text-foreground"
            )}
            title="Inline code"
          >
            <Code className="w-3.5 h-3.5" strokeWidth={2.5} />
          </button>
        </div>
      )}

      {/* Inline suggest composer: the selected text, struck through, and a box
          prefilled with it to edit. Enter submits, Escape cancels. */}
      {editor && toolbarPos && suggestDraft && (
        <div
          style={{ top: toolbarPos.top, left: toolbarPos.left }}
          className="absolute z-50 -translate-x-1/2 mt-2 w-[min(340px,calc(100vw-32px))] bg-background rounded-xl shadow-popover border border-border p-3 space-y-2 animate-in fade-in zoom-in-95"
          role="dialog"
          aria-label="Suggest an edit"
          onKeyDown={(e) => {
            if (e.key === 'Escape') { e.preventDefault(); cancelSuggest(); }
            if (e.key === 'Enter' && !e.shiftKey && (e.target as HTMLElement).tagName === 'TEXTAREA') {
              e.preventDefault();
              void submitSuggest();
            }
          }}
        >
          <p className="text-[12px] leading-relaxed text-red-500/90 line-through decoration-red-500/50 line-clamp-3 break-words">
            {suggestDraft.original}
          </p>
          <textarea
            autoFocus
            value={suggestDraft.proposed}
            onChange={(e) => setSuggestDraft((d) => (d ? { ...d, proposed: e.target.value } : d))}
            onFocus={(e) => e.currentTarget.select()}
            rows={3}
            aria-label="Change it to"
            className="w-full resize-y bg-sidebar/50 border border-border rounded-lg px-2.5 py-1.5 text-[13px] text-foreground outline-none focus:border-cta/40 transition-colors"
          />
          <input
            value={suggestDraft.note}
            onChange={(e) => setSuggestDraft((d) => (d ? { ...d, note: e.target.value } : d))}
            placeholder="Why (optional)"
            aria-label="Why this change"
            className="w-full bg-sidebar/50 border border-border rounded-lg px-2.5 py-1.5 text-[12px] text-foreground placeholder:text-muted outline-none focus:border-cta/40 transition-colors"
          />
          {suggestError && <p className="text-[12px] text-red-500">{suggestError}</p>}
          <div className="flex items-center justify-between gap-2">
            <span className="text-[10px] text-muted/70 font-medium">Enter to suggest · Esc to cancel</span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={cancelSuggest}
                className="px-2.5 py-1 rounded-md text-[12px] text-muted hover:text-foreground hover:bg-hover transition-colors cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void submitSuggest()}
                disabled={suggestSubmitting || suggestDraft.proposed === suggestDraft.original}
                className="flex items-center gap-1 px-2.5 py-1 rounded-md text-[12px] font-medium bg-cta text-cta-foreground transition-colors disabled:opacity-50 disabled:cursor-not-allowed hover:bg-cta/90 cursor-pointer"
              >
                {suggestSubmitting && <Loader2 className="w-3 h-3 animate-spin" />}
                Suggest
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Inline comment composer — Tiptap mini-editor with @-mention support.
          Replaces the bubble when Comment is clicked. On desktop sits below
          the selection; on mobile takes full available width. */}
      {editor && toolbarPos && composerOpen && (
        <div
          style={{ top: toolbarPos.top, left: toolbarPos.left }}
          className="absolute z-50 -translate-x-1/2 mt-2 w-[min(320px,calc(100vw-32px))] bg-background rounded-xl shadow-popover border border-border p-2 animate-in fade-in zoom-in-95"
          onMouseDown={e => e.preventDefault()}
        >
          <div className="px-2 py-1.5">
            <CommentComposer
              ref={composerRef}
              placeholder="Add a comment… (@ to mention)"
              onSubmit={submitComment}
              onCancel={cancelComposer}
            />
          </div>
          <div className="flex items-center justify-between gap-2 px-1 pt-1 border-t border-border/50">
            <span className="text-[10px] text-muted/70 font-medium">Enter to send · Shift+Enter for newline</span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={cancelComposer}
                className="px-2 py-1 text-[11px] font-bold text-muted hover:text-foreground rounded transition-colors"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={submitComment}
                disabled={composerSubmitting}
                className="px-2.5 py-1 bg-cta text-cta-foreground rounded text-[11px] font-bold disabled:opacity-30 transition-opacity"
              >
                {composerSubmitting ? 'Sending…' : 'Comment'}
              </button>
            </div>
          </div>
        </div>
      )}

      <EditorContent editor={editor} />

      {/* AI Prompt Bar (⌘J) */}
      {editor && (
        <AIPromptBar
          editor={editor}
          isOpen={isAIPromptOpen}
          onClose={() => setIsAIPromptOpen(false)}
        />
      )}
    </div>
  );
}
