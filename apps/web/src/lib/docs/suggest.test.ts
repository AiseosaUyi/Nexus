import { describe, it, expect } from 'vitest';
import * as Y from 'yjs';
import { applySuggestion, locateSuggestion, normaliseWhitespace } from './suggest';
import { diffAppendIntoDoc, snapshotToProseMirrorJSON } from './content';
import type { TiptapDoc, TiptapJSONNode } from './markdown';

const t = (text: string, marks?: TiptapJSONNode['marks']): TiptapJSONNode =>
  marks ? { type: 'text', text, marks } : { type: 'text', text };
const p = (...content: TiptapJSONNode[]): TiptapJSONNode => ({ type: 'paragraph', content });
const doc = (...content: TiptapJSONNode[]): TiptapDoc => ({ type: 'doc', content });
const bold = [{ type: 'bold' }];
const italic = [{ type: 'italic' }];

function ok(r: ReturnType<typeof applySuggestion>): TiptapDoc {
  if (!r.ok) throw new Error(`expected ok, got ${r.reason}`);
  return r.doc;
}

describe('applySuggestion', () => {
  it('replaces plain text inside a paragraph and keeps the rest', () => {
    const d = doc(p(t('We launch on Monday at noon.')));
    expect(ok(applySuggestion(d, 'Monday', 'Tuesday'))).toEqual(doc(p(t('We launch on Tuesday at noon.'))));
  });

  it('does not mutate the input doc', () => {
    const d = doc(p(t('Hello world')));
    const copy = JSON.parse(JSON.stringify(d));
    applySuggestion(d, 'world', 'there');
    expect(d).toEqual(copy);
  });

  it('matches inside bold text and keeps the bold mark', () => {
    const d = doc(p(t('Buy '), t('three tickets', bold), t(' today')));
    expect(ok(applySuggestion(d, 'three', 'four'))).toEqual(
      doc(p(t('Buy '), t('four tickets', bold), t(' today'))),
    );
  });

  it('matches across text nodes in one paragraph and uses the first character’s marks', () => {
    const d = doc(p(t('Save '), t('20% off', bold), t(' this week')));
    expect(ok(applySuggestion(d, 'Save 20%', 'Get 30%'))).toEqual(
      doc(p(t('Get 30%'), t(' off', bold), t(' this week'))),
    );
    // Starting in the bold span: the replacement is bold.
    expect(ok(applySuggestion(d, 'off this', 'off all'))).toEqual(
      doc(p(t('Save '), t('20% off all', bold), t(' week'))),
    );
  });

  it('keeps marks on unrelated spans around the match', () => {
    const d = doc(p(t('Intro', italic), t(' the old line '), t('outro', bold)));
    expect(ok(applySuggestion(d, 'old', 'new'))).toEqual(
      doc(p(t('Intro', italic), t(' the new line '), t('outro', bold))),
    );
  });

  it('returns ambiguous when the text appears more than once', () => {
    const d = doc(p(t('the cat and the hat')));
    expect(applySuggestion(d, 'the', 'a')).toEqual({ ok: false, reason: 'ambiguous' });
  });

  it('returns ambiguous across different blocks too', () => {
    const d = doc(p(t('Sign up now')), { type: 'heading', attrs: { level: 2 }, content: [t('Sign up now')] });
    expect(applySuggestion(d, 'Sign up', 'Join')).toEqual({ ok: false, reason: 'ambiguous' });
  });

  it('a longer phrase disambiguates', () => {
    const d = doc(p(t('the cat and the hat')));
    expect(ok(applySuggestion(d, 'the hat', 'a hat'))).toEqual(doc(p(t('the cat and a hat'))));
  });

  it('returns not_found when the text is missing', () => {
    expect(applySuggestion(doc(p(t('Hello'))), 'Goodbye', 'Hi')).toEqual({ ok: false, reason: 'not_found' });
  });

  it('returns not_found for empty original text', () => {
    expect(applySuggestion(doc(p(t('Hello'))), '   ', 'Hi')).toEqual({ ok: false, reason: 'not_found' });
  });

  it('never matches across two paragraphs', () => {
    const d = doc(p(t('End of one.')), p(t('Start of two.')));
    expect(applySuggestion(d, 'one. Start', 'x')).toEqual({ ok: false, reason: 'not_found' });
    expect(applySuggestion(d, 'one.\n\nStart', 'x')).toEqual({ ok: false, reason: 'not_found' });
  });

  it('never matches across a hard break', () => {
    const d = doc(p(t('Line one'), { type: 'hardBreak' }, t('line two')));
    expect(applySuggestion(d, 'one line', 'x')).toEqual({ ok: false, reason: 'not_found' });
    expect(ok(applySuggestion(d, 'line two', 'line 2'))).toEqual(
      doc(p(t('Line one'), { type: 'hardBreak' }, t('line 2'))),
    );
  });

  it('falls back to whitespace-normalised matching', () => {
    const d = doc(p(t('Doors open  at 7pm sharp')));
    expect(ok(applySuggestion(d, '  open at 7pm ', 'open at 8pm'))).toEqual(doc(p(t('Doors open at 8pm sharp'))));
  });

  it('prefers an exact match before normalising', () => {
    // Exact: one hit. Normalised would find two.
    const d = doc(p(t('a  b')), p(t('a b')));
    expect(ok(applySuggestion(d, 'a  b', 'c'))).toEqual(doc(p(t('c')), p(t('a b'))));
    expect(applySuggestion(doc(p(t('a  b')), p(t('a   b'))), 'a b', 'c')).toEqual({ ok: false, reason: 'ambiguous' });
  });

  it('finds text nested in lists, blockquotes and table cells', () => {
    const d = doc(
      { type: 'bulletList', content: [{ type: 'listItem', content: [p(t('First point'))] }] },
      { type: 'blockquote', content: [p(t('A quote here'))] },
      {
        type: 'table',
        content: [{ type: 'tableRow', content: [{ type: 'tableCell', content: [p(t('Cell text'))] }] }],
      },
    );
    const a = ok(applySuggestion(d, 'First point', 'Main point'));
    expect(JSON.stringify(a)).toContain('Main point');
    expect(JSON.stringify(a)).toContain('A quote here');
    const b = ok(applySuggestion(d, 'Cell', 'Table'));
    expect(JSON.stringify(b)).toContain('Table text');
  });

  it('replaces with empty text (a deletion) and merges neighbours', () => {
    const d = doc(p(t('Very very good')));
    expect(ok(applySuggestion(d, 'very ', ''))).toEqual(doc(p(t('Very good'))));
  });

  it('deleting the whole paragraph text leaves an empty paragraph', () => {
    expect(ok(applySuggestion(doc(p(t('Gone'))), 'Gone', ''))).toEqual(doc({ type: 'paragraph' }));
  });

  it('keeps block attrs', () => {
    const d = doc({ type: 'heading', attrs: { level: 2 }, content: [t('Old title')] });
    expect(ok(applySuggestion(d, 'Old', 'New'))).toEqual(
      doc({ type: 'heading', attrs: { level: 2 }, content: [t('New title')] }),
    );
  });

  it('locateSuggestion mirrors the rules', () => {
    const d = doc(p(t('x y x')));
    expect(locateSuggestion(d, 'y')).toBe('found');
    expect(locateSuggestion(d, 'x')).toBe('ambiguous');
    expect(locateSuggestion(d, 'z')).toBe('not_found');
  });

  it('normaliseWhitespace collapses and trims', () => {
    expect(normaliseWhitespace('  a \n\t b  c ')).toBe('a b c');
  });
});

describe('applySuggestion through the CRDT path', () => {
  it('produces a delta an open editor can merge to reach the accepted text', () => {
    const before = doc(p(t('Launch on '), t('Monday', bold)), p(t('Second paragraph')));
    const existing = diffAppendIntoDoc(null, before).snapshot;

    const next = ok(applySuggestion(snapshotToProseMirrorJSON(existing), 'Monday', 'Tuesday'));
    const { snapshot, delta } = diffAppendIntoDoc(existing, next);
    expect(delta.length).toBeGreaterThan(0);

    const peer = new Y.Doc();
    Y.applyUpdate(peer, existing);
    Y.applyUpdate(peer, delta);
    const peerJSON = snapshotToProseMirrorJSON(Y.encodeStateAsUpdate(peer));
    const savedJSON = snapshotToProseMirrorJSON(snapshot);

    expect(peerJSON).toEqual(savedJSON);
    const s = JSON.stringify(savedJSON);
    expect(s).toContain('Tuesday');
    expect(s).not.toContain('Monday');
    expect(s).toContain('Second paragraph');
    expect(s).toContain('"bold"');
  });
});
