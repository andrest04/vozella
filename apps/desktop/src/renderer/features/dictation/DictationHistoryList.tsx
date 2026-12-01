import { Button } from '../../ui';

export interface DictationHistoryRow {
  readonly id: number;
  readonly text: string;
  /** Local time, 24 hour clock: "14:05". */
  readonly time: string;
  /** "Typed in Chrome" or "Not typed in Notepad". */
  readonly meta: string;
  /** The copy button's accessible name, which names the time. */
  readonly copyName: string;
}

export interface DictationHistoryListProps {
  readonly rows: readonly DictationHistoryRow[];
  readonly emptyLabel: string;
  readonly copyLabel: string;
  /** What the button of the row just copied says for a moment: "Copied" or "Couldn't copy". */
  readonly feedback: { readonly id: number; readonly label: string } | null;
  readonly onCopy: (id: number) => void;
}

/**
 * The last dictations, newest first: flat rows divided by hairlines, the time in the mono gutter
 * like the library, the text, where it went, and a copy button for text that was not typed.
 */
export function DictationHistoryList({
  rows,
  emptyLabel,
  copyLabel,
  feedback,
  onCopy,
}: DictationHistoryListProps) {
  if (rows.length === 0) {
    return <p className="py-3 text-ui text-ink-muted">{emptyLabel}</p>;
  }
  return (
    <ul className="border-y border-hairline" data-testid="dictation-history">
      {rows.map((row) => {
        const note = feedback?.id === row.id ? feedback.label : null;
        return (
          <li
            key={row.id}
            className="flex items-start gap-4 border-b border-hairline py-3 last:border-b-0"
          >
            <span className="w-12 shrink-0 pt-0.5 font-mono text-caption text-ink-faint tabular-nums">
              {row.time}
            </span>
            <span className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="line-clamp-2 text-ui-lg break-words text-ink">{row.text}</span>
              <span className="text-caption text-ink-muted">{row.meta}</span>
            </span>
            <span className="flex shrink-0 items-center gap-2">
              <span role="status" className="text-caption text-ink-muted">
                {note}
              </span>
              <Button
                variant="quiet"
                size="sm"
                aria-label={row.copyName}
                onClick={() => {
                  onCopy(row.id);
                }}
              >
                {copyLabel}
              </Button>
            </span>
          </li>
        );
      })}
    </ul>
  );
}
