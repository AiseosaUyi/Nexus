import { describe, expect, it } from 'vitest';
import { getSchema } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { Node as PMNode } from '@tiptap/pm/model';
import { findSuggestionRanges } from './SuggestionHighlight';

const schema = getSchema([StarterKit]);

function doc(json: unknown) {
  return PMNode.fromJSON(schema, json);
}

const p = (...content: unknown[]) => ({ type: 'paragraph', content });
const t = (text: string, marks?: unknown[]) => ({ type: 'text', text, ...(marks ? { marks } : {}) });

describe('findSuggestionRanges', () => {
  it('finds a unique match, including across formatting', () => {
    const d = doc({ type: 'doc', content: [p(t('Hello '), t('bold', [{ type: 'bold' }]), t(' world'))] });
    const [r] = findSuggestionRanges(d, [{ id: 'a', text: 'lo bold w' }]);
    expect(d.textBetween(r.from, r.to)).toBe('lo bold w');
  });

  it('finds text in a later paragraph', () => {
    const d = doc({ type: 'doc', content: [p(t('First line')), p(t('Second line here'))] });
    const [r] = findSuggestionRanges(d, [{ id: 'a', text: 'line here' }]);
    expect(d.textBetween(r.from, r.to)).toBe('line here');
  });

  it('skips text that appears twice or not at all', () => {
    const d = doc({ type: 'doc', content: [p(t('go go')), p(t('stop'))] });
    expect(findSuggestionRanges(d, [{ id: 'a', text: 'go' }, { id: 'b', text: 'missing' }])).toEqual([]);
  });

  it('does not match across paragraphs or a hard break', () => {
    const d = doc({ type: 'doc', content: [p(t('end')), p(t('start')), p(t('one'), { type: 'hardBreak' }, t('two'))] });
    expect(findSuggestionRanges(d, [{ id: 'a', text: 'endstart' }, { id: 'b', text: 'onetwo' }])).toEqual([]);
  });

  it('handles several needles at once', () => {
    const d = doc({ type: 'doc', content: [p(t('alpha bravo charlie'))] });
    const r = findSuggestionRanges(d, [{ id: 'a', text: 'alpha' }, { id: 'c', text: 'charlie' }]);
    expect(r.map((x) => [x.id, d.textBetween(x.from, x.to)])).toEqual([['a', 'alpha'], ['c', 'charlie']]);
  });
});
