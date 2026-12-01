import { describe, expect, it } from 'vitest';
import { LiveField } from './live-field';
import { MAX_BACKSPACES } from './text-injector';
import { graphemes, type TypingEdit } from './typing-edit';

/** A field that applies every edit the live field asks for, as the injector would. */
function typing() {
  const field = new LiveField();
  const edits: TypingEdit[] = [];
  let text = 'Antes: ';
  const flush = (): void => {
    for (let edit = field.next(); edit !== null; edit = field.next()) {
      edits.push(edit);
      const kept = graphemes(text);
      text = kept.slice(0, kept.length - edit.backspaces).join('') + edit.text;
      field.applied(edit);
    }
  };
  return { field, edits, flush, text: () => text };
}

describe('LiveField', () => {
  it('appends words as they are heard', () => {
    const t = typing();
    t.field.hear('buenos');
    t.flush();
    t.field.hear('buenos días');
    t.flush();
    expect(t.edits).toEqual([
      { backspaces: 0, text: 'buenos' },
      { backspaces: 0, text: ' días' },
    ]);
    expect(t.text()).toBe('Antes: buenos días');
  });

  it('corrects a revised last word in place, erasing only what changed', () => {
    const t = typing();
    t.field.hear('buenos dia');
    t.flush();
    t.field.hear('buenos días a');
    t.flush();
    expect(t.edits.at(-1)).toEqual({ backspaces: 2, text: 'ías a' });
    expect(t.text()).toBe('Antes: buenos días a');
  });

  it('a finished utterance brings capitals and punctuation, with a space after it', () => {
    const t = typing();
    t.field.hear('buenos días a');
    t.flush();
    t.field.finish('Buenos días a todos.');
    t.flush();
    expect(t.text()).toBe('Antes: Buenos días a todos. ');
    expect(t.field.settled).toBe(true);
  });

  it('never touches a finished utterance again: the next one is edited after it', () => {
    const t = typing();
    t.field.finish('Uno.');
    t.flush();
    t.field.hear('dos');
    t.flush();
    t.field.hear('');
    t.flush();
    expect(t.text()).toBe('Antes: Uno. ');
    expect(t.edits.at(-1)).toEqual({ backspaces: 3, text: '' });
  });

  it('keeps only the newest words while edits wait, and catches up in order', () => {
    const t = typing();
    t.field.hear('uno');
    t.field.finish('Uno.');
    t.field.hear('do');
    t.field.hear('dos');
    expect(t.field.settled).toBe(false);
    t.flush();
    expect(t.edits).toEqual([
      { backspaces: 0, text: 'Uno. ' },
      { backspaces: 0, text: 'dos' },
    ]);
    expect(t.text()).toBe('Antes: Uno. dos');
  });

  it(`appends only once a correction would need more than ${String(MAX_BACKSPACES)} Backspaces`, () => {
    const t = typing();
    const long = 'a'.repeat(MAX_BACKSPACES + 10);
    t.field.hear(long);
    t.flush();
    t.field.finish(`B${long}`);
    t.flush();
    expect(t.edits.at(-1)).toEqual({ backspaces: 0, text: 'a ' });
    expect(t.edits.every((edit) => edit.backspaces <= MAX_BACKSPACES)).toBe(true);
    expect(t.field.settled).toBe(true);
  });
});
