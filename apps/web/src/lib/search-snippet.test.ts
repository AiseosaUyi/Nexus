import { describe, it, expect } from 'vitest';
import { buildSnippet } from './search-snippet';

const filler = (n: number, word = 'lorem') => Array.from({ length: n }, () => word).join(' ');

describe('buildSnippet', () => {
  it('returns empty string for empty or missing text', () => {
    expect(buildSnippet('', 'x')).toBe('');
    expect(buildSnippet(null, 'x')).toBe('');
    expect(buildSnippet(undefined, 'x')).toBe('');
    expect(buildSnippet('   \n\t ', 'x')).toBe('');
  });

  it('returns short text unchanged, with whitespace collapsed', () => {
    expect(buildSnippet('Hello   there\n\nworld', 'there')).toBe('Hello there world');
  });

  it('centres the window on a match deep in the text and adds ellipses on cut sides', () => {
    const text = `${filler(60)} the quarterly launch plan is here ${filler(60)}`;
    const out = buildSnippet(text, 'launch plan', 80);
    expect(out.toLowerCase()).toContain('launch plan');
    expect(out.startsWith('…')).toBe(true);
    expect(out.endsWith('…')).toBe(true);
    expect(out.length).toBeLessThanOrEqual(82);
  });

  it('matches case-insensitively', () => {
    const text = `${filler(40)} Roadmap ${filler(40)}`;
    expect(buildSnippet(text, 'ROADMAP', 60)).toContain('Roadmap');
  });

  it('falls back to individual query words when the full phrase is absent', () => {
    const text = `${filler(40)} the plan for the ${filler(5)} launch ${filler(40)}`;
    const out = buildSnippet(text, 'launch plan', 60);
    expect(out).toMatch(/launch|plan/);
  });

  it('falls back to the start of the text when nothing matches (e.g. FTS stemming)', () => {
    const text = `First words here ${filler(80)}`;
    const out = buildSnippet(text, 'zzz', 50);
    expect(out.startsWith('First words here')).toBe(true);
    expect(out.endsWith('…')).toBe(true);
  });

  it('does not add a leading ellipsis for a match near the start', () => {
    const text = `Budget review ${filler(80)}`;
    const out = buildSnippet(text, 'budget', 60);
    expect(out.startsWith('Budget review')).toBe(true);
  });

  it('shows the tail without a trailing ellipsis for a match at the very end', () => {
    const text = `${filler(80)} final sentinel`;
    const out = buildSnippet(text, 'sentinel', 60);
    expect(out.endsWith('final sentinel')).toBe(true);
    expect(out.startsWith('…')).toBe(true);
  });
});
