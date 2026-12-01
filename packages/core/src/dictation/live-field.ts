import { MAX_BACKSPACES } from './text-injector';
import { graphemes, typingEdit, type TypingEdit } from './typing-edit';

/**
 * The smallest edit from `shown` to `wanted` that stays within the Backspace cap. A correction
 * that would need more appends only: the rest of `wanted` past what is shown is typed and the
 * difference stays on screen (the history keeps the exact text).
 */
function cappedEdit(shown: string, wanted: string): TypingEdit {
  const edit = typingEdit(shown, wanted);
  if (edit.backspaces <= MAX_BACKSPACES) return edit;
  return { backspaces: 0, text: graphemes(wanted).slice(graphemes(shown).length).join('') };
}

/**
 * What a live dictation keeps in the field, one utterance at a time. Only the utterance at the
 * head (the oldest one not yet settled) is ever edited, and only within what dictation typed for
 * it, so no edit reaches text that was there before or an utterance already finished. A finished
 * utterance is typed with a space after it and is never touched again.
 *
 * It holds no keys and no timers: the caller asks for the next edit when the field may receive
 * one, applies it, and reports it. While edits wait, only the newest words of the utterance count.
 */
export class LiveField {
  /** What dictation typed for the utterance at the head. */
  private shown = '';
  /** Finished utterances not yet settled in the field, oldest first, each with its space. */
  private readonly finals: string[] = [];
  /** The words of the utterance still being heard, as they are now. */
  private interim = '';

  /** The utterance being heard is now `text`; '' when the engine took it back. */
  hear(text: string): void {
    this.interim = text;
  }

  /** The utterance being heard is finished as `text`. */
  finish(text: string): void {
    this.finals.push(`${text} `);
    this.interim = '';
  }

  /** The edit that brings the field closer to what was heard, or null when it shows all of it. */
  next(): TypingEdit | null {
    for (;;) {
      const final = this.finals[0];
      const edit = cappedEdit(this.shown, final ?? this.interim);
      if (edit.backspaces > 0 || edit.text !== '') return edit;
      if (final === undefined) return null;
      // A finished utterance that is on screen is settled: the next one starts after it.
      this.finals.shift();
      this.shown = '';
    }
  }

  /** The edit `next` gave reached the field whole. */
  applied(edit: TypingEdit): void {
    const kept = graphemes(this.shown);
    this.shown = kept.slice(0, Math.max(0, kept.length - edit.backspaces)).join('') + edit.text;
  }

  /** True when the field shows everything heard so far. */
  get settled(): boolean {
    return this.next() === null;
  }
}
