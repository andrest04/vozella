/**
 * The edit that turns the text on screen into the next text: press Backspace `backspaces` times,
 * then type `text`. Backspaces count user-perceived characters (graphemes), the unit a
 * Backspace erases in a text field.
 */
export interface TypingEdit {
  readonly backspaces: number;
  readonly text: string;
}

const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

/** The user-perceived characters of `text`, in order: an emoji or a letter with its accent is one. */
export function graphemes(text: string): string[] {
  return Array.from(segmenter.segment(text), (s) => s.segment);
}

/** How many Backspaces erase `text` when it sits right before the caret. */
export function graphemeCount(text: string): number {
  return graphemes(text).length;
}

/**
 * The smallest erase-then-type edit from `onScreen` to `next`: it keeps their longest common
 * prefix, measured in whole graphemes so it never splits an emoji, a surrogate pair or a letter
 * from its combining accent.
 */
export function typingEdit(onScreen: string, next: string): TypingEdit {
  const shown = graphemes(onScreen);
  const wanted = graphemes(next);
  let kept = 0;
  while (kept < shown.length && kept < wanted.length && shown[kept] === wanted[kept]) kept++;
  return { backspaces: shown.length - kept, text: wanted.slice(kept).join('') };
}
