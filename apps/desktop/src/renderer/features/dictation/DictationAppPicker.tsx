import type { ReactNode } from 'react';
import { Badge, Meter, RadioGroup, type RadioOption } from '../../ui';

export interface DictationAppOption {
  /** The executable path: what dictation matches against the apps playing when it starts. */
  readonly exePath: string;
  readonly name: string;
  /** False for the saved app while it plays nothing. */
  readonly playing: boolean;
  /** 0..100. */
  readonly level: number;
  /** The app's own icon, drawn by the container. */
  readonly glyph: ReactNode;
}

export interface DictationAppPickerProps {
  readonly label: string;
  readonly options: readonly DictationAppOption[];
  /** The saved executable path, or null. */
  readonly value: string | null;
  readonly disabled: boolean;
  readonly notPlayingLabel: string;
  /** Shown when no app plays audio and none is saved. */
  readonly emptyLabel: string;
  readonly onChange: (option: DictationAppOption) => void;
}

const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/** The apps playing audio as rows, each with its level, like the recording sources. */
export function DictationAppPicker({
  label,
  options,
  value,
  disabled,
  notPlayingLabel,
  emptyLabel,
  onChange,
}: DictationAppPickerProps) {
  if (options.length === 0) {
    return <p className="text-ui text-ink-muted">{emptyLabel}</p>;
  }
  const rows: RadioOption[] = options.map((option) => ({
    value: option.exePath,
    disabled,
    label: (
      <span className="inline-flex flex-wrap items-center gap-2">
        <span className="inline-flex min-h-5 items-center gap-2">
          {option.glyph}
          {option.name}
        </span>
        {option.playing ? null : <Badge tone="outline">{notPlayingLabel}</Badge>}
      </span>
    ),
    trailing: (
      <Meter value={option.playing ? option.level : 0} label={option.name} className="w-24" />
    ),
  }));
  const selected = value === null ? null : options.find((option) => same(option.exePath, value));
  return (
    <RadioGroup
      label={label}
      layout="rows"
      value={selected?.exePath ?? ''}
      options={rows}
      onValueChange={(next) => {
        const picked = options.find((option) => option.exePath === next);
        if (picked) onChange(picked);
      }}
      className="border-y border-hairline"
    />
  );
}
