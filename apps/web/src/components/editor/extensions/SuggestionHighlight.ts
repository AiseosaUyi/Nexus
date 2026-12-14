import { Extension } from '@tiptap/core';
import type { Node as PMNode } from '@tiptap/pm/model';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';

// Underlines the text of open suggested edits inside the post editor, so a
// reviewer sees what is up for change where it is, not only in a side list.
// Purely visual: decorations are never saved and never touch the Yjs doc.
// Clicking a highlight dispatches `nexus:focus-suggestion` ({ id }), which
// SuggestionsPanel uses to open and scroll to that suggestion.

export interface SuggestionNeedle {
  id: string;
  text: string;
}

export const suggestionHighlightKey = new PluginKey<DecorationSet>('suggestionHighlight');

/** Inline atoms (mentions, hard breaks) become this so a match can't span them. */
const ATOM = '￼';

/**
 * Document ranges for each needle. Same rule as the server (lib/docs/suggest.ts):
 * the text must sit inside one textblock and appear exactly once in the whole
 * document; anything else is skipped rather than highlighted in the wrong place.
 */
export function findSuggestionRanges(doc: PMNode, needles: SuggestionNeedle[]): { id: string; from: number; to: number }[] {
  if (needles.length === 0) return [];

  // Flatten each textblock to a string plus a map from string index to doc position.
  const blocks: { text: string; posAt: number[] }[] = [];
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    let text = '';
    const posAt: number[] = [];
    node.forEach((child, offset) => {
      const start = pos + 1 + offset;
      if (child.isText) {
        const t = child.text ?? '';
        for (let i = 0; i < t.length; i++) posAt.push(start + i);
        text += t;
      } else {
        posAt.push(start);
        text += ATOM;
      }
    });
    blocks.push({ text, posAt });
    return false;
  });

  const out: { id: string; from: number; to: number }[] = [];
  for (const n of needles) {
    const needle = n.text;
    if (!needle || needle.includes(ATOM)) continue;
    let hit: { from: number; to: number } | null = null;
    let count = 0;
    for (const b of blocks) {
      let i = b.text.indexOf(needle);
      while (i !== -1 && count < 2) {
        count++;
        hit = { from: b.posAt[i], to: b.posAt[i + needle.length - 1] + 1 };
        i = b.text.indexOf(needle, i + 1);
      }
      if (count > 1) break;
    }
    if (count === 1 && hit) out.push({ id: n.id, ...hit });
  }
  return out;
}

function build(doc: PMNode, needles: SuggestionNeedle[]): DecorationSet {
  const ranges = findSuggestionRanges(doc, needles);
  if (ranges.length === 0) return DecorationSet.empty;
  return DecorationSet.create(
    doc,
    ranges.map((r) =>
      Decoration.inline(r.from, r.to, {
        class: 'nexus-suggestion',
        'data-suggestion-id': r.id,
        title: 'Suggested edit: click to review',
      }),
    ),
  );
}

export const SuggestionHighlight = Extension.create({
  name: 'suggestionHighlight',

  addProseMirrorPlugins() {
    let needles: SuggestionNeedle[] = [];
    return [
      new Plugin<DecorationSet>({
        key: suggestionHighlightKey,
        state: {
          init: () => DecorationSet.empty,
          apply(tr, old) {
            const next = tr.getMeta(suggestionHighlightKey) as SuggestionNeedle[] | undefined;
            if (next) {
              needles = next;
              return build(tr.doc, needles);
            }
            if (!tr.docChanged) return old;
            return needles.length ? build(tr.doc, needles) : DecorationSet.empty;
          },
        },
        props: {
          decorations(state) {
            return suggestionHighlightKey.getState(state);
          },
          handleClick(_view, _pos, event) {
            const el = (event.target as HTMLElement | null)?.closest?.('[data-suggestion-id]');
            const id = el?.getAttribute('data-suggestion-id');
            if (!id) return false;
            window.dispatchEvent(new CustomEvent('nexus:focus-suggestion', { detail: { id } }));
            return false; // still place the cursor normally
          },
        },
      }),
    ];
  },
});
