// Per-channel versions of a calendar post: channel facts (limits, how much of
// a caption shows before "more") and a checker for one caption. Pure, no I/O.
// Unit-tested in channels.test.ts.

export const CHANNELS = ['instagram', 'x', 'linkedin', 'facebook', 'tiktok', 'threads', 'blog', 'newsletter'] as const;
export type Channel = (typeof CHANNELS)[number];

export interface ChannelInfo {
  label: string;
  /** Hard character limit, or null when there isn't one that matters. */
  charLimit: number | null;
  /** Lines the feed shows before "more" (the preview card's line clamp). 0 = all. */
  previewLines: number;
  /** Hashtags above this count draw a warning. null = no advice. */
  maxHashtags: number | null;
  hashtagHint: string;
}

export const CHANNEL_INFO: Record<Channel, ChannelInfo> = {
  instagram: { label: 'Instagram', charLimit: 2200, previewLines: 2, maxHashtags: 30, hashtagHint: '3 to 5 relevant hashtags. 30 is the most allowed.' },
  x:         { label: 'X',         charLimit: 280,  previewLines: 0, maxHashtags: 2,  hashtagHint: '1 or 2 hashtags at most.' },
  linkedin:  { label: 'LinkedIn',  charLimit: 3000, previewLines: 3, maxHashtags: 5,  hashtagHint: '3 to 5 hashtags at the end.' },
  facebook:  { label: 'Facebook',  charLimit: 63206, previewLines: 5, maxHashtags: 3, hashtagHint: 'Hashtags are optional here. Keep it to 1 to 3.' },
  tiktok:    { label: 'TikTok',    charLimit: 2200, previewLines: 2, maxHashtags: 5,  hashtagHint: '3 to 5 hashtags, mixing broad and niche.' },
  threads:   { label: 'Threads',   charLimit: 500,  previewLines: 0, maxHashtags: 1,  hashtagHint: 'Threads allows one topic tag per post.' },
  blog:      { label: 'Blog',      charLimit: null, previewLines: 4, maxHashtags: null, hashtagHint: 'No hashtags. Use a clear title and an intro that sums it up.' },
  newsletter:{ label: 'Newsletter', charLimit: null, previewLines: 4, maxHashtags: null, hashtagHint: 'No hashtags. Lead with the subject line on the first line.' },
};

export function isChannel(v: unknown): v is Channel {
  return typeof v === 'string' && (CHANNELS as readonly string[]).includes(v);
}

const URL_RE = /\bhttps?:\/\/[^\s<>()]+/gi;
const HASHTAG_RE = /(^|\s)#[\p{L}\p{N}_]+/gu;
/** X shortens every link to 23 characters, whatever its real length. */
export const X_LINK_LENGTH = 23;

/** Characters as people count them (emoji and accents as one, not UTF-16 units). */
function graphemeLength(text: string): number {
  // Plain ASCII: one character each, except CRLF, which is one grapheme.
  if (/^[\x00-\x7F]*$/.test(text)) return text.length - (text.match(/\r\n/g)?.length ?? 0);
  const Seg = (Intl as unknown as { Segmenter?: new (l?: string, o?: { granularity: string }) => { segment(s: string): Iterable<unknown> } }).Segmenter;
  if (!Seg) return [...text].length;
  // Count while iterating; don't keep the segment objects. On older V8 (Node
  // 20) each one holds its own copy of the input, so collecting them all with
  // Array.from is quadratic in memory: a 100k-char caption needed >10 GB.
  // Lines are segmented one at a time to keep that copy small.
  const seg = new Seg(undefined, { granularity: 'grapheme' });
  let n = 0;
  for (const line of text.split(/(?<=\n)/)) {
    for (const _ of seg.segment(line)) n++; // eslint-disable-line @typescript-eslint/no-unused-vars
  }
  return n;
}

/** Length the network will count. X counts links as 23 characters each. */
export function channelLength(channel: Channel, text: string): number {
  if (channel !== 'x') return graphemeLength(text);
  const links = text.match(URL_RE) ?? [];
  const withoutLinks = text.replace(URL_RE, '');
  return graphemeLength(withoutLinks) + links.length * X_LINK_LENGTH;
}

export function countHashtags(text: string): number {
  return (text.match(HASHTAG_RE) ?? []).length;
}

export interface VariantCheck {
  length: number;
  limit: number | null;
  over: boolean;
  warnings: string[];
}

/** Length against the channel's limit, plus plain-language warnings. */
export function checkVariant(channel: Channel, text: string): VariantCheck {
  const info = CHANNEL_INFO[channel];
  const length = channelLength(channel, text);
  const limit = info.charLimit;
  const over = limit !== null && length > limit;
  const warnings: string[] = [];

  if (over && limit !== null) warnings.push(`${length - limit} characters over the ${info.label} limit.`);

  const hasLink = URL_RE.test(text);
  URL_RE.lastIndex = 0;
  if (channel === 'x' && hasLink) warnings.push(`X counts links as ${X_LINK_LENGTH} characters.`);
  if ((channel === 'instagram' || channel === 'tiktok') && hasLink) {
    warnings.push(`Links in ${info.label} captions aren't clickable. Say "link in bio" instead.`);
  }

  const tags = countHashtags(text);
  if (info.maxHashtags !== null && tags > info.maxHashtags) {
    warnings.push(
      channel === 'instagram'
        ? `Instagram allows up to 30 hashtags. This has ${tags}.`
        : `${tags} hashtags is a lot for ${info.label}. ${info.hashtagHint}`,
    );
  }

  if (channel === 'linkedin' && length > 210) warnings.push('LinkedIn shows about the first 210 characters before "see more".');
  if (channel === 'instagram' && length > 125) warnings.push('Instagram shows about the first 125 characters before "more".');
  if (channel === 'newsletter' && text.trim() && !text.trim().split('\n')[0].trim()) {
    warnings.push('Put the subject line first.');
  }

  return { length, limit, over, warnings };
}

/**
 * Plain caption text from the post's markdown: drops heading and list markers,
 * bold/italic/code marks, and turns [label](url) into "label url". Keeps line
 * breaks. Used for "Start from post".
 */
export function markdownToPlainText(md: string): string {
  return md
    .replace(/\r\n/g, '\n')
    .replace(/^```[^\n]*\n([\s\S]*?)```/gm, '$1')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_m, label: string, url: string) => (label === url ? url : `${label} ${url}`))
    .replace(/^[ \t]{0,3}#{1,6}\s+/gm, '')
    .replace(/^[ \t]{0,3}>[ \t]?/gm, '')
    .replace(/^[ \t]*[-*+]\s+\[[ xX]\]\s+/gm, '')
    .replace(/^[ \t]*[-*+]\s+/gm, '• ')
    .replace(/^([ \t]*)(\d+)\.\s+/gm, '$1$2. ')
    .replace(/^[ \t]*(---|\*\*\*|___)\s*$/gm, '')
    .replace(/(\*\*|__)(.+?)\1/g, '$2')
    .replace(/(^|[^\w*])\*(?!\s)([^*\n]+?)\*(?!\w)/g, '$1$2')
    .replace(/(^|[^\w_])_(?!\s)([^_\n]+?)_(?!\w)/g, '$1$2')
    .replace(/~~(.+?)~~/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\\([\\`*_{}\[\]()#+\-.!>~|])/g, '$1')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
