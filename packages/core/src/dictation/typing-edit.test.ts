import { describe, expect, it } from 'vitest';
import { graphemeCount, graphemes, typingEdit } from './typing-edit';

describe('graphemeCount', () => {
  it('counts one per letter, accented ones included', () => {
    expect(graphemeCount('año')).toBe(3);
    expect(graphemeCount('é')).toBe(1);
  });

  it('counts a decomposed accent with its base letter as one', () => {
    expect(graphemeCount('é')).toBe(1);
  });

  it('counts a surrogate-pair emoji, a skin tone and a ZWJ family as one each', () => {
    expect(graphemeCount('😀')).toBe(1);
    expect(graphemeCount('👍🏽')).toBe(1);
    expect(graphemeCount('👨‍👩‍👧')).toBe(1);
  });

  it('is zero for empty text', () => {
    expect(graphemeCount('')).toBe(0);
  });
});

describe('graphemes', () => {
  it('splits text into user-perceived characters, in order', () => {
    expect(graphemes('ñ😀é')).toEqual(['ñ', '😀', 'é']);
  });
});

describe('typingEdit', () => {
  it('only appends when the next text extends what is on screen', () => {
    expect(typingEdit('hola', 'hola qué')).toEqual({ backspaces: 0, text: ' qué' });
  });

  it('types everything into an empty field', () => {
    expect(typingEdit('', 'hola')).toEqual({ backspaces: 0, text: 'hola' });
  });

  it('replaces the last word from where it starts to differ', () => {
    expect(typingEdit('I want to by', 'I want to buy')).toEqual({ backspaces: 1, text: 'uy' });
    expect(typingEdit('the cat sat', 'the cat sang')).toEqual({ backspaces: 1, text: 'ng' });
  });

  it('fixes punctuation and capitalization in place', () => {
    expect(typingEdit('hola como', 'Hola, cómo')).toEqual({
      backspaces: 9,
      text: 'Hola, cómo',
    });
    expect(typingEdit('ok then', 'ok then.')).toEqual({ backspaces: 0, text: '.' });
    expect(typingEdit('ok then.', 'ok then?')).toEqual({ backspaces: 1, text: '?' });
  });

  it('counts accented letters as one backspace each', () => {
    expect(typingEdit('mañana sí', 'mañana no')).toEqual({ backspaces: 2, text: 'no' });
    expect(typingEdit('café', 'cafe')).toEqual({ backspaces: 1, text: 'e' });
  });

  it('never splits an emoji or its surrogate pair', () => {
    // 😀 and 😁 share their high surrogate; the edit still replaces the whole emoji.
    expect(typingEdit('hi 😀', 'hi 😁')).toEqual({ backspaces: 1, text: '😁' });
    expect(typingEdit('ok 👍', 'ok 👍🏽')).toEqual({ backspaces: 1, text: '👍🏽' });
    expect(typingEdit('a 😀 b', 'a 😀 c')).toEqual({ backspaces: 1, text: 'c' });
  });

  it('never splits a letter from a combining accent typed after it', () => {
    expect(typingEdit('cafe', 'café')).toEqual({ backspaces: 1, text: 'é' });
  });

  it('erases everything when the next text is empty', () => {
    expect(typingEdit('señor 😀', '')).toEqual({ backspaces: 7, text: '' });
  });

  it('does nothing when the text is unchanged', () => {
    expect(typingEdit('igual ñ 😀', 'igual ñ 😀')).toEqual({ backspaces: 0, text: '' });
    expect(typingEdit('', '')).toEqual({ backspaces: 0, text: '' });
  });

  it('erases a tail the recognizer dropped', () => {
    expect(typingEdit('hello there um', 'hello there')).toEqual({ backspaces: 3, text: '' });
  });
});
