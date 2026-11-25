import { describe, expect, it } from 'vitest';
import {
  alignWords,
  charErrorRate,
  normalizeTranscript,
  punctuationRecall,
  transcriptBody,
  wordErrorRate,
} from './transcript-metrics';

describe('normalizeTranscript', () => {
  it('raw keeps case and punctuation but collapses whitespace and trims', () => {
    expect(normalizeTranscript('  ¿Qué   tal?\n\tBien. ', 'raw')).toBe('¿Qué tal? Bien.');
  });

  it('turns NFD input into the same text as NFC input', () => {
    const nfd = 'Qué año';
    expect(normalizeTranscript(nfd, 'raw')).toBe(normalizeTranscript('Qué año', 'raw'));
  });

  it('loose lowercases, strips punctuation, dashes and accents', () => {
    expect(
      normalizeTranscript('¡Hola! «Él» dijo: (sí) — vale… ¿Cómo? "bien"; fin-de-año.', 'loose'),
    ).toBe('hola el dijo si vale como bien fin de año');
  });

  it('loose keeps ñ, also from an NFD or uppercase Ñ', () => {
    expect(normalizeTranscript('Niño AÑO año', 'loose')).toBe('niño año año');
  });

  it('loose turns ü and other marked vowels into their base letter', () => {
    expect(normalizeTranscript('Pingüino ÁRBOL', 'loose')).toBe('pinguino arbol');
  });
});

describe('alignWords', () => {
  it('counts nothing for equal sequences', () => {
    expect(alignWords(['a', 'b'], ['a', 'b'])).toEqual({
      substitutions: 0,
      deletions: 0,
      insertions: 0,
      referenceWords: 2,
    });
  });

  it('separates substitutions, deletions and insertions', () => {
    expect(alignWords(['a', 'b', 'c', 'd'], ['a', 'x', 'c'])).toEqual({
      substitutions: 1,
      deletions: 1,
      insertions: 0,
      referenceWords: 4,
    });
    expect(alignWords(['a', 'b'], ['a', 'b', 'c', 'd'])).toEqual({
      substitutions: 0,
      deletions: 0,
      insertions: 2,
      referenceWords: 2,
    });
  });

  it('counts every hypothesis word as an insertion when the reference is empty', () => {
    expect(alignWords([], ['a', 'b', 'c'])).toEqual({
      substitutions: 0,
      deletions: 0,
      insertions: 3,
      referenceWords: 0,
    });
  });
});

describe('wordErrorRate', () => {
  it('is 0 for the same text and 1 for an empty hypothesis', () => {
    expect(wordErrorRate('hola a todos', 'hola a todos', 'raw')).toBe(0);
    expect(wordErrorRate('hola a todos', '', 'raw')).toBe(1);
  });

  it('is errors over reference words, so insertions can push it past 1', () => {
    expect(wordErrorRate('hola', 'hola que tal', 'raw')).toBe(2);
  });

  it('with an empty reference is 0 for an empty hypothesis and 1 otherwise, never a division by zero', () => {
    expect(wordErrorRate('', '', 'raw')).toBe(0);
    expect(wordErrorRate('  ', 'hola que tal', 'raw')).toBe(1);
  });

  it('treats ¿Qué? and que as equal in loose mode but not in raw mode', () => {
    expect(wordErrorRate('¿Qué?', 'que', 'raw')).toBe(1);
    expect(wordErrorRate('¿Qué?', 'que', 'loose')).toBe(0);
  });

  it('still counts ñ against n in loose mode', () => {
    expect(wordErrorRate('año', 'ano', 'loose')).toBe(1);
  });
});

describe('charErrorRate', () => {
  it('counts character edits over the reference characters, spaces included', () => {
    expect(charErrorRate('casa', 'caza', 'raw')).toBe(0.25);
    expect(charErrorRate('la casa', 'la casa', 'raw')).toBe(0);
  });

  it('ignores accents and case in loose mode', () => {
    expect(charErrorRate('Está', 'esta', 'raw')).toBe(0.5);
    expect(charErrorRate('Está', 'esta', 'loose')).toBe(0);
  });

  it('with an empty reference is 0 or 1 like the word rate', () => {
    expect(charErrorRate('', '', 'raw')).toBe(0);
    expect(charErrorRate('', 'abc', 'raw')).toBe(1);
  });
});

describe('punctuationRecall', () => {
  it('is the share of each mark the hypothesis also has, capped at 1', () => {
    expect(
      punctuationRecall('¿Vienes? Sí. Claro, ¿y tú?', '¿Vienes? Sí, claro, y tú. Bien.', [
        '?',
        '¿',
        '.',
        ',',
      ]),
    ).toEqual({ '?': 0.5, '¿': 0.5, '.': 1, ',': 1 });
  });

  it('is null for a mark the reference does not have', () => {
    expect(punctuationRecall('hola', 'hola?', ['?'])).toEqual({ '?': null });
  });
});

describe('transcriptBody', () => {
  it('drops the headers, stamps and speaker labels and keeps one line per spoken line', () => {
    const committed = [
      'Recorded 2026-11-02 14:05',
      '',
      '[00:00.00-00:02.50] [ Speaker-2 ] Buenos días a todos.',
      '[00:02.50-00:04.00] [ You ] ¿Empezamos?',
      '* [00:04.00-00:05.00] Vale.',
      'Ended 2026-11-02 14:06',
    ].join('\r\n');
    expect(transcriptBody(committed)).toBe('Buenos días a todos.\n¿Empezamos?\nVale.');
  });

  it('is empty for an empty transcript', () => {
    expect(transcriptBody('')).toBe('');
  });
});
