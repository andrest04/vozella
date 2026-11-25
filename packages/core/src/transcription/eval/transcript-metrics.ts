import { extractCommittedBody, isTranscriptHeader, splitCommittedLines } from '../committed-line';

/** Accuracy measures of a transcript against a reference, for the accuracy eval. */

/**
 * `raw` compares the text as written, after NFC and whitespace collapsing. `loose` also ignores
 * case, punctuation and accents, keeping `ñ`, which is a different letter in Spanish.
 */
export type TranscriptNormalization = 'raw' | 'loose';

const COMBINING_TILDE = '̃';

/** Every Unicode punctuation mark: `¿ ¡ ? ! . , ; : " « » ( ) …`, dashes and quotes. */
const PUNCTUATION = /\p{P}/gu;

const collapseWhitespace = (text: string): string => text.replace(/\s+/gu, ' ').trim();

/** Removes the combining marks of NFD text, except the tilde of `ñ`. */
function stripAccentsKeepingEnye(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{M}/gu, (mark, offset: number, whole: string) =>
      mark === COMBINING_TILDE && whole[offset - 1] === 'n' ? mark : '',
    )
    .normalize('NFC');
}

export function normalizeTranscript(text: string, mode: TranscriptNormalization): string {
  const nfc = collapseWhitespace(text.normalize('NFC'));
  if (mode === 'raw') return nfc;
  return collapseWhitespace(stripAccentsKeepingEnye(nfc.toLowerCase()).replace(PUNCTUATION, ' '));
}

export interface WordAlignment {
  readonly substitutions: number;
  readonly deletions: number;
  readonly insertions: number;
  readonly referenceWords: number;
}

/**
 * Levenshtein alignment of two token sequences, keeping only the counts. Two rolling rows, so a
 * long transcript costs time, not memory. On a tie the path prefers a substitution or match, then
 * a deletion, then an insertion, so the counts are deterministic.
 */
export function alignWords(
  reference: readonly string[],
  hypothesis: readonly string[],
): WordAlignment {
  const width = hypothesis.length + 1;
  // Per cell: total cost, substitutions, deletions, insertions of the chosen path.
  let previous = new Int32Array(width * 4);
  let current = new Int32Array(width * 4);
  for (let j = 1; j < width; j += 1) {
    previous[j * 4] = j;
    previous[j * 4 + 3] = j;
  }
  for (let i = 1; i <= reference.length; i += 1) {
    current[0] = i;
    current[1] = 0;
    current[2] = i;
    current[3] = 0;
    for (let j = 1; j < width; j += 1) {
      const same = reference[i - 1] === hypothesis[j - 1];
      const diagonal = (j - 1) * 4;
      const up = j * 4;
      const left = (j - 1) * 4;
      const viaDiagonal = (previous[diagonal] ?? 0) + (same ? 0 : 1);
      const viaUp = (previous[up] ?? 0) + 1;
      const viaLeft = (current[left] ?? 0) + 1;
      const at = j * 4;
      if (viaDiagonal <= viaUp && viaDiagonal <= viaLeft) {
        current.set(previous.subarray(diagonal, diagonal + 4), at);
        current[at] = viaDiagonal;
        if (!same) current[at + 1] = (current[at + 1] ?? 0) + 1;
      } else if (viaUp <= viaLeft) {
        current.set(previous.subarray(up, up + 4), at);
        current[at] = viaUp;
        current[at + 2] = (current[at + 2] ?? 0) + 1;
      } else {
        current.copyWithin(at, left, left + 4);
        current[at] = viaLeft;
        current[at + 3] = (current[at + 3] ?? 0) + 1;
      }
    }
    [previous, current] = [current, previous];
  }
  const end = (width - 1) * 4;
  return {
    substitutions: previous[end + 1] ?? 0,
    deletions: previous[end + 2] ?? 0,
    insertions: previous[end + 3] ?? 0,
    referenceWords: reference.length,
  };
}

/**
 * Errors over reference tokens. With an empty reference there is nothing to divide by: the rate
 * is 0 when the hypothesis is empty too, and 1 (all wrong) when it has anything.
 */
function errorRate(reference: readonly string[], hypothesis: readonly string[]): number {
  if (reference.length === 0) return hypothesis.length === 0 ? 0 : 1;
  const a = alignWords(reference, hypothesis);
  return (a.substitutions + a.deletions + a.insertions) / a.referenceWords;
}

const words = (text: string): string[] => (text === '' ? [] : text.split(' '));

/** Word error rate; can exceed 1 when the hypothesis inserts many words. */
export function wordErrorRate(
  reference: string,
  hypothesis: string,
  mode: TranscriptNormalization,
): number {
  return errorRate(
    words(normalizeTranscript(reference, mode)),
    words(normalizeTranscript(hypothesis, mode)),
  );
}

/** Character error rate over code points of the normalized text, spaces included. */
export function charErrorRate(
  reference: string,
  hypothesis: string,
  mode: TranscriptNormalization,
): number {
  return errorRate(
    Array.from(normalizeTranscript(reference, mode)),
    Array.from(normalizeTranscript(hypothesis, mode)),
  );
}

const countOf = (text: string, mark: string): number =>
  mark === '' ? 0 : text.split(mark).length - 1;

/**
 * Per mark, `min(hypothesis count, reference count) / reference count`; null when the reference
 * has none of that mark. A count proxy, not positional: a mark in the wrong place still counts.
 */
export function punctuationRecall(
  reference: string,
  hypothesis: string,
  marks: readonly string[],
): Record<string, number | null> {
  const ref = reference.normalize('NFC');
  const hyp = hypothesis.normalize('NFC');
  const recall: Record<string, number | null> = {};
  for (const mark of marks) {
    const expected = countOf(ref, mark);
    recall[mark] = expected === 0 ? null : Math.min(countOf(hyp, mark), expected) / expected;
  }
  return recall;
}

/** The spoken text of a committed transcript: one line per stamped line, without headers. */
export function transcriptBody(committed: string): string {
  return splitCommittedLines(committed)
    .filter((line) => !isTranscriptHeader(line))
    .map(extractCommittedBody)
    .filter((body) => body !== '')
    .join('\n');
}
