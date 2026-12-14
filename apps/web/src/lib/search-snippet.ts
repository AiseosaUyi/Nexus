/**
 * Build a short plain-text snippet from `text` centred on the first match of
 * any term in `query`. Pure and DOM-free so it can run on the server and be
 * unit tested.
 *
 * - Collapses whitespace.
 * - Matches case-insensitively; tries the whole query first, then each word
 *   (2+ chars) of it, so "launch plan" still finds "...the plan for launch...".
 * - Falls back to the start of the text when nothing matches (Postgres FTS
 *   stems words, so "running" can match "run" and miss a literal search).
 * - Adds an ellipsis on whichever side was cut, and avoids cutting mid-word
 *   when a nearby space exists.
 */
export function buildSnippet(text: string | null | undefined, query: string, maxLength = 140): string {
  const clean = (text ?? '').replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  if (clean.length <= maxLength) return clean;

  const haystack = clean.toLowerCase();
  const q = query.trim().toLowerCase();
  const candidates = [q, ...q.split(/\s+/).filter((w) => w.length >= 2)].filter(Boolean);

  let matchIndex = -1;
  let matchLength = 0;
  for (const term of candidates) {
    const idx = haystack.indexOf(term);
    if (idx !== -1) {
      matchIndex = idx;
      matchLength = term.length;
      break;
    }
  }

  let start: number;
  if (matchIndex === -1) {
    start = 0;
  } else {
    // Put roughly a third of the window before the match.
    const lead = Math.floor((maxLength - Math.min(matchLength, maxLength)) / 3);
    start = Math.max(0, matchIndex - lead);
  }
  let end = Math.min(clean.length, start + maxLength);
  if (end === clean.length) start = Math.max(0, end - maxLength);

  // Snap to word boundaries (only if a space is close by).
  if (start > 0) {
    const space = clean.indexOf(' ', start);
    if (space !== -1 && space - start < 15 && (matchIndex === -1 || space < matchIndex)) start = space + 1;
  }
  if (end < clean.length) {
    const space = clean.lastIndexOf(' ', end);
    if (space > start && end - space < 15 && space >= matchIndex + matchLength) end = space;
  }

  const body = clean.slice(start, end).trim();
  return `${start > 0 ? '…' : ''}${body}${end < clean.length ? '…' : ''}`;
}
