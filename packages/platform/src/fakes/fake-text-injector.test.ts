import { describe, expect, it } from 'vitest';
import { FakeTextInjector } from './fake-text-injector';

describe('FakeTextInjector', () => {
  it('records every typed string in order', () => {
    const injector = new FakeTextInjector();
    injector.typeText('hola');
    injector.typeText('qué tal');
    expect(injector.typed).toEqual(['hola', 'qué tal']);
  });

  it('reports two key events per UTF-16 unit, all sent', () => {
    const result = new FakeTextInjector().typeText('a😀');
    expect(result).toEqual({ sent: 6, expected: 6 });
  });

  it('starts on a foreign, unblocked notepad target', () => {
    expect(new FakeTextInjector().foregroundTarget()).toMatchObject({
      processName: 'notepad.exe',
      isOwnProcess: false,
      blocked: false,
      menuOpen: false,
      modifiersHeld: false,
    });
  });

  it('can report no foreground window', () => {
    const injector = new FakeTextInjector();
    injector.target = null;
    expect(injector.foregroundTarget()).toBeNull();
  });

  it('can simulate a short count while still recording the attempt', () => {
    const injector = new FakeTextInjector();
    injector.respond = (text) => ({ sent: 0, expected: text.length * 2 });
    expect(injector.typeText('hi')).toEqual({ sent: 0, expected: 4 });
    expect(injector.typed).toEqual(['hi']);
  });
});

describe('FakeTextInjector field', () => {
  it('holds what was typed, as the focused field would', () => {
    const injector = new FakeTextInjector();
    injector.typeText('hola');
    injector.typeText(' mundo');
    expect(injector.fieldText).toBe('hola mundo');
  });

  it('erases the last characters before typing the replacement', () => {
    const injector = new FakeTextInjector();
    injector.typeText('hola mundo');
    injector.replaceText(5, 'amigos');
    expect(injector.fieldText).toBe('hola amigos');
  });

  it('erases one emoji or accented letter per backspace', () => {
    const injector = new FakeTextInjector();
    injector.typeText('sí 👍🏽');
    injector.replaceText(1, '😀');
    expect(injector.fieldText).toBe('sí 😀');
    injector.replaceText(3, 'no');
    expect(injector.fieldText).toBe('sno');
  });

  it('records each replacement and reports two key events per backspace and UTF-16 unit', () => {
    const injector = new FakeTextInjector();
    injector.typeText('abc');
    expect(injector.replaceText(2, 'x😀')).toEqual({ sent: 10, expected: 10 });
    expect(injector.replacements).toEqual([{ backspaces: 2, text: 'x😀' }]);
    expect(injector.typed).toEqual(['abc']);
  });

  it('sends nothing for no backspaces and no text', () => {
    const injector = new FakeTextInjector();
    expect(injector.replaceText(0, '')).toEqual({ sent: 0, expected: 0 });
    expect(injector.replacements).toEqual([]);
  });

  it('empties the field when asked to erase more than it holds', () => {
    const injector = new FakeTextInjector();
    injector.typeText('ab');
    injector.replaceText(5, 'c');
    expect(injector.fieldText).toBe('c');
  });

  it('refuses a bad backspace count and leaves the field alone', () => {
    const injector = new FakeTextInjector();
    injector.typeText('ab');
    for (const n of [-1, 1.5, 1025]) {
      expect(() => injector.replaceText(n, 'x')).toThrow(RangeError);
    }
    expect(injector.fieldText).toBe('ab');
    expect(injector.replacements).toEqual([]);
  });
});
