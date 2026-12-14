import { describe, it, expect } from 'vitest';
import * as Y from 'yjs';
import { mergeSnapshots } from './merge-snapshot';

const text = (u: Uint8Array) => {
  const d = new Y.Doc();
  Y.applyUpdate(d, u);
  return d.getText('t').toString();
};

describe('mergeSnapshots', () => {
  it('keeps a server-side edit the open editor never received', () => {
    const base = new Y.Doc();
    base.getText('t').insert(0, 'Hello world');
    const baseState = Y.encodeStateAsUpdate(base);

    // Server applies an accepted suggestion / agent append.
    const server = new Y.Doc();
    Y.applyUpdate(server, baseState);
    server.getText('t').insert(11, '!!');
    const stored = Y.encodeStateAsUpdate(server);

    // Editor missed it and keeps typing, then autosaves its full state.
    const editor = new Y.Doc();
    Y.applyUpdate(editor, baseState);
    editor.getText('t').insert(0, '> ');
    const incoming = Y.encodeStateAsUpdate(editor);

    expect(text(incoming)).toBe('> Hello world'); // a plain overwrite loses "!!"
    expect(text(mergeSnapshots(stored, incoming))).toBe('> Hello world!!');
  });

  it('keeps deletions made in the editor', () => {
    const base = new Y.Doc();
    base.getText('t').insert(0, 'abc');
    const stored = Y.encodeStateAsUpdate(base);
    const editor = new Y.Doc();
    Y.applyUpdate(editor, stored);
    editor.getText('t').delete(1, 1);
    expect(text(mergeSnapshots(stored, Y.encodeStateAsUpdate(editor)))).toBe('ac');
  });

  it('returns the incoming state when nothing is stored or it is unreadable', () => {
    const d = new Y.Doc();
    d.getText('t').insert(0, 'x');
    const inc = Y.encodeStateAsUpdate(d);
    expect(mergeSnapshots(null, inc)).toBe(inc);
    expect(text(mergeSnapshots(new Uint8Array([1, 2, 3, 255]), inc))).toBe('x');
  });
});
