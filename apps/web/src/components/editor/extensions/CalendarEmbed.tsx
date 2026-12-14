import { ReactNodeViewRenderer } from '@tiptap/react';
import { CalendarEmbedNode } from './CalendarEmbedNode';
import CalendarEmbedView from './CalendarEmbedView';

export interface CalendarEmbedOptions {
  /** Workspace whose calendar the block lists. Without it the block shows a hint. */
  businessId: string | null;
}

/** The live, editor-side calendar embed: the schema-only node plus a React view. */
export const CalendarEmbed = CalendarEmbedNode.extend<CalendarEmbedOptions>({
  addOptions() {
    return { businessId: null };
  },

  addNodeView() {
    return ReactNodeViewRenderer(CalendarEmbedView);
  },
});
