import { Node, mergeAttributes } from '@tiptap/core';
import { DEFAULT_EMBED_ATTRS, parseEmbedAttrs, type CalendarEmbedAttrs } from '@/lib/calendar/embed';

// Schema-only spec for the calendar embed block: no React, no DOM work at
// schema-construction time, so it is safe in server-side schemas
// (lib/docs/content.ts) and in editors that should keep the block without
// rendering it live (ReadOnlyEditor, GuestEditor). NexusEditor uses
// CalendarEmbed.tsx, which extends this with a React NodeView.
//
// Why every schema that loads a snapshot should include it: y-prosemirror
// DELETES Yjs elements whose node type the schema doesn't know when a live
// editor binds to the doc, and PMNode.fromJSON throws on them. Without this
// spec, a guest edit would silently drop the embed and an MCP append would fail.

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    calendarEmbed: {
      /** Insert a calendar embed block. */
      insertCalendarEmbed: (attrs?: Partial<CalendarEmbedAttrs>) => ReturnType;
    };
  }
}

export const CALENDAR_EMBED_NODE = 'calendarEmbed';

export const CalendarEmbedNode = Node.create({
  name: CALENDAR_EMBED_NODE,
  group: 'block',
  atom: true,
  selectable: true,
  draggable: true,

  addAttributes() {
    return {
      tag: {
        default: DEFAULT_EMBED_ATTRS.tag,
        parseHTML: (el: HTMLElement) => parseEmbedAttrs({ tag: el.getAttribute('data-tag') }).tag,
        renderHTML: (attrs: { tag?: string }) => (attrs.tag ? { 'data-tag': attrs.tag } : {}),
      },
      status: {
        default: DEFAULT_EMBED_ATTRS.status,
        parseHTML: (el: HTMLElement) => parseEmbedAttrs({ status: el.getAttribute('data-status') }).status,
        renderHTML: (attrs: { status?: string }) => (attrs.status ? { 'data-status': attrs.status } : {}),
      },
      range: {
        default: DEFAULT_EMBED_ATTRS.range,
        parseHTML: (el: HTMLElement) => parseEmbedAttrs({ range: el.getAttribute('data-range') }).range,
        renderHTML: (attrs: { range?: string }) => ({ 'data-range': attrs.range ?? DEFAULT_EMBED_ATTRS.range }),
      },
    };
  },

  parseHTML() {
    return [{ tag: 'div[data-type="calendar-embed"]' }];
  },

  // Static fallback wherever the React view isn't registered.
  renderHTML({ HTMLAttributes }) {
    return [
      'div',
      mergeAttributes(HTMLAttributes, {
        'data-type': 'calendar-embed',
        class: 'my-3 rounded-lg border border-border/30 px-3 py-2 text-[13px] text-foreground/60',
      }),
      'Content calendar',
    ];
  },

  renderText() {
    return '[Content calendar]';
  },

  addCommands() {
    return {
      insertCalendarEmbed:
        (attrs) =>
        ({ commands }) =>
          commands.insertContent({ type: this.name, attrs: { ...DEFAULT_EMBED_ATTRS, ...parseEmbedAttrs(attrs ?? {}) } }),
    };
  },
});
