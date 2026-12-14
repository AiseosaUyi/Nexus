import { describe, expect, it } from 'vitest';
import {
  CHANNEL_INFO, CHANNELS, channelLength, checkVariant, countHashtags, isChannel, markdownToPlainText, X_LINK_LENGTH,
} from './channels';

describe('channel metadata', () => {
  it('has the published limits', () => {
    expect(CHANNEL_INFO.x.charLimit).toBe(280);
    expect(CHANNEL_INFO.threads.charLimit).toBe(500);
    expect(CHANNEL_INFO.instagram.charLimit).toBe(2200);
    expect(CHANNEL_INFO.linkedin.charLimit).toBe(3000);
    expect(CHANNEL_INFO.facebook.charLimit).toBe(63206);
    expect(CHANNEL_INFO.tiktok.charLimit).toBe(2200);
    expect(CHANNEL_INFO.blog.charLimit).toBeNull();
  });
  it('covers every channel the database allows', () => {
    expect([...CHANNELS].sort()).toEqual(['blog', 'facebook', 'instagram', 'linkedin', 'newsletter', 'threads', 'tiktok', 'x']);
    expect(isChannel('x')).toBe(true);
    expect(isChannel('myspace')).toBe(false);
  });
});

describe('channelLength', () => {
  it('counts emoji as one character', () => {
    expect(channelLength('instagram', 'hi 👋🏽')).toBe(4);
  });
  it('counts CRLF as one character', () => {
    expect(channelLength('linkedin', 'a\r\nb')).toBe(3);
    expect(channelLength('linkedin', 'é\r\nb')).toBe(3);
  });
  it('counts long non-ASCII captions without blowing up memory', () => {
    // Regression: Array.from over Intl.Segmenter was quadratic in memory on Node 20.
    const line = 'Café 👋🏽 déjà vu\n';
    expect(channelLength('facebook', line.repeat(4000))).toBe(15 * 4000);
  });
  it('counts each link as 23 on X only', () => {
    const text = 'Read this https://example.com/a/very/long/path/that/goes/on/and/on';
    expect(channelLength('x', text)).toBe('Read this '.length + X_LINK_LENGTH);
    expect(channelLength('linkedin', text)).toBe(text.length);
  });
});

describe('checkVariant', () => {
  it('flags going over the limit', () => {
    const r = checkVariant('x', 'a'.repeat(290));
    expect(r).toMatchObject({ length: 290, limit: 280, over: true });
    expect(r.warnings[0]).toBe('10 characters over the X limit.');
  });
  it('is fine under the limit', () => {
    expect(checkVariant('threads', 'Short and sweet')).toEqual({ length: 15, limit: 500, over: false, warnings: [] });
  });
  it('explains how X counts links', () => {
    expect(checkVariant('x', 'New post https://nexus.app/p').warnings).toContain('X counts links as 23 characters.');
  });
  it('says Instagram links are not clickable', () => {
    expect(checkVariant('instagram', 'See https://x.co').warnings.join(' ')).toMatch(/link in bio/);
  });
  it('warns on too many hashtags', () => {
    const tags = Array.from({ length: 31 }, (_, i) => `#t${i}`).join(' ');
    expect(checkVariant('instagram', tags).warnings).toContain('Instagram allows up to 30 hashtags. This has 31.');
    expect(checkVariant('x', '#a #b #c').warnings.join(' ')).toMatch(/3 hashtags is a lot for X/);
  });
  it('notes where LinkedIn cuts off', () => {
    expect(checkVariant('linkedin', 'a'.repeat(300)).warnings).toContain('LinkedIn shows about the first 210 characters before "see more".');
  });
  it('has no limit for blog posts', () => {
    expect(checkVariant('blog', 'a'.repeat(100000))).toMatchObject({ limit: null, over: false });
  });
});

describe('countHashtags', () => {
  it('ignores # inside words and URLs', () => {
    expect(countHashtags('#one two#three https://a.com/#frag #four_5')).toBe(2);
  });
});

describe('markdownToPlainText', () => {
  it('strips markdown but keeps the words and links', () => {
    const md = '# Big news\n\nWe **launched** the _new_ thing. [Read more](https://nexus.app/blog)\n\n- one\n- two\n\n> quoted `code`';
    expect(markdownToPlainText(md)).toBe('Big news\n\nWe launched the new thing. Read more https://nexus.app/blog\n\n• one\n• two\n\nquoted code');
  });
  it('drops task boxes and escapes', () => {
    expect(markdownToPlainText('- [ ] do it\n- [x] done\n\n1\\. not a list')).toBe('do it\ndone\n\n1. not a list');
  });
});
