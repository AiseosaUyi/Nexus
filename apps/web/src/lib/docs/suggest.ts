// Suggested edits: swap one span of text inside a ProseMirror/Tiptap JSON
// doc. Pure (no I/O), so the matching rules are unit-tested on their own
// (suggest.test.ts). The server action composes the FULL next doc with this,
// then writes it through the same CRDT diff appendToNode uses
// (diffAppendIntoDoc), so open editors merge it as a peer update.
//
// Rules:
// - A match never crosses a block boundary (one paragraph, heading, list
//   item paragraph, table cell paragraph, ...). It may cross text nodes
//   inside that block (e.g. "plain **bold** plain").
// - Exact match first. If there is none, retry with whitespace normalised
//   (runs of spaces/newlines/nbsp collapse to one space, ends trimmed).
// - Exactly one match is required; more than one is 'ambiguous'.
// - Inline non-text nodes (hard breaks, mentions) can't be inside a match.
// - The replacement takes the marks of the first matched character; text
//   before and after the match keeps its own marks.

import type { TiptapDoc, TiptapJSONNode } from './markdown';

export type SuggestionApplyResult =
  | { ok: true; doc: TiptapDoc }
  | { ok: false; reason: 'not_found' | 'ambiguous' };

type Marks = TiptapJSONNode['marks'];

/** Stands in for an inline non-text node so a match can never span it. */
const OBJECT_CHAR = '￼';

interface TextBlock {
  /** Path of child indexes from the doc root to this block. */
  path: number[];
  node: TiptapJSONNode;
  /** The block's inline content flattened to one string. */
  flat: string;
}

function isTextBlock(node: TiptapJSONNode): boolean {
  return (node.content ?? []).some((c) => c.type === 'text');
}

function flatten(node: TiptapJSONNode): string {
  return (node.content ?? []).map((c) => (c.type === 'text' ? c.text ?? '' : OBJECT_CHAR)).join('');
}

function collectTextBlocks(node: TiptapJSONNode, path: number[], out: TextBlock[]): void {
  if (isTextBlock(node)) {
    out.push({ path, node, flat: flatten(node) });
    return;
  }
  (node.content ?? []).forEach((child, i) => collectTextBlocks(child, [...path, i], out));
}

function allIndexesOf(haystack: string, needle: string): number[] {
  const found: number[] = [];
  if (!needle) return found;
  let from = 0;
  for (;;) {
    const i = haystack.indexOf(needle, from);
    if (i === -1) return found;
    found.push(i);
    from = i + 1;
  }
}

const WS = /[\s ]/;

/** Collapses whitespace runs to one space. `map[i]` is the offset in the
 * original string of normalised char i; map[length] is the original length. */
function normalise(text: string): { text: string; map: number[] } {
  let out = '';
  const map: number[] = [];
  let i = 0;
  while (i < text.length) {
    if (WS.test(text[i])) {
      const start = i;
      while (i < text.length && WS.test(text[i])) i++;
      out += ' ';
      map.push(start);
    } else {
      out += text[i];
      map.push(i);
      i++;
    }
  }
  map.push(text.length);
  return { text: out, map };
}

export function normaliseWhitespace(text: string): string {
  return normalise(text).text.trim();
}

interface Match {
  block: TextBlock;
  start: number;
  end: number;
}

function findExact(blocks: TextBlock[], original: string): Match[] {
  const matches: Match[] = [];
  for (const block of blocks) {
    for (const start of allIndexesOf(block.flat, original)) {
      matches.push({ block, start, end: start + original.length });
    }
  }
  return matches;
}

function findNormalised(blocks: TextBlock[], original: string): Match[] {
  const needle = normaliseWhitespace(original);
  if (!needle) return [];
  const matches: Match[] = [];
  for (const block of blocks) {
    const { text, map } = normalise(block.flat);
    for (const nStart of allIndexesOf(text, needle)) {
      const nEnd = nStart + needle.length;
      // The needle is trimmed, so its first and last chars are never a
      // collapsed run: both ends map to a single original char.
      matches.push({ block, start: map[nStart], end: map[nEnd - 1] + 1 });
    }
  }
  return matches;
}

function sameMarks(a: Marks, b: Marks): boolean {
  return JSON.stringify(a ?? []) === JSON.stringify(b ?? []);
}

function textNode(text: string, marks: Marks): TiptapJSONNode {
  return marks && marks.length ? { type: 'text', text, marks } : { type: 'text', text };
}

/** Rebuilds a block's inline children with [start, end) replaced. */
function replaceInline(children: TiptapJSONNode[], start: number, end: number, proposed: string): TiptapJSONNode[] {
  const before: TiptapJSONNode[] = [];
  const after: TiptapJSONNode[] = [];
  let replacementMarks: Marks | undefined;
  let offset = 0;

  for (const child of children) {
    const len = child.type === 'text' ? (child.text ?? '').length : 1;
    const childStart = offset;
    const childEnd = offset + len;
    offset = childEnd;

    if (child.type !== 'text') {
      // Non-text inline nodes are never inside a match (OBJECT_CHAR).
      if (childEnd <= start) before.push(child);
      else after.push(child);
      continue;
    }
    const text = child.text ?? '';
    if (childEnd <= start) {
      before.push(child);
      continue;
    }
    if (childStart >= end) {
      after.push(child);
      continue;
    }
    // Overlaps the match.
    const localStart = Math.max(0, start - childStart);
    const localEnd = Math.min(len, end - childStart);
    if (localStart > 0) before.push(textNode(text.slice(0, localStart), child.marks));
    if (replacementMarks === undefined) replacementMarks = child.marks ?? [];
    if (localEnd < len) after.push(textNode(text.slice(localEnd), child.marks));
  }

  const middle = proposed ? [textNode(proposed, replacementMarks)] : [];
  const merged: TiptapJSONNode[] = [];
  for (const node of [...before, ...middle, ...after]) {
    const prev = merged[merged.length - 1];
    if (prev && prev.type === 'text' && node.type === 'text' && sameMarks(prev.marks, node.marks)) {
      merged[merged.length - 1] = textNode((prev.text ?? '') + (node.text ?? ''), prev.marks);
    } else if (node.type !== 'text' || node.text) {
      merged.push(node);
    }
  }
  return merged;
}

/** Returns a copy of `root` with the node at `path` swapped for `next`. */
function replaceAtPath(root: TiptapJSONNode, path: number[], next: TiptapJSONNode): TiptapJSONNode {
  if (path.length === 0) return next;
  const [head, ...rest] = path;
  const content = [...(root.content ?? [])];
  content[head] = replaceAtPath(content[head], rest, next);
  return { ...root, content };
}

/**
 * Replaces the one occurrence of `original` with `proposed` in `doc`.
 * Never mutates `doc`.
 */
export function applySuggestion(doc: TiptapDoc, original: string, proposed: string): SuggestionApplyResult {
  if (!original || !original.trim()) return { ok: false, reason: 'not_found' };

  const blocks: TextBlock[] = [];
  (doc.content ?? []).forEach((child, i) => collectTextBlocks(child, [i], blocks));

  let matches = findExact(blocks, original);
  if (matches.length === 0) matches = findNormalised(blocks, original);
  if (matches.length === 0) return { ok: false, reason: 'not_found' };
  if (matches.length > 1) return { ok: false, reason: 'ambiguous' };

  const { block, start, end } = matches[0];
  const children = replaceInline(block.node.content ?? [], start, end, proposed);
  const nextBlock: TiptapJSONNode = { ...block.node, content: children };
  if (children.length === 0) delete nextBlock.content;

  return { ok: true, doc: replaceAtPath(doc, block.path, nextBlock) as TiptapDoc };
}

/** Same matching rules, without building the new doc. */
export function locateSuggestion(doc: TiptapDoc, original: string): 'found' | 'not_found' | 'ambiguous' {
  const r = applySuggestion(doc, original, original);
  return r.ok ? 'found' : r.reason;
}
