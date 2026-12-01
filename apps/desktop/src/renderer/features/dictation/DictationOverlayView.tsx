import { AppWindow, Check, CircleAlert, Mic, Volume2, type LucideIcon } from 'lucide-react';
import { AudioBars, Icon, ShortcutHint } from '../../ui';
import type { DictationOverlayModel } from './overlay-model';

type SourceKind = Extract<DictationOverlayModel, { kind: 'listening' }>['source'];

/** The same marks the recording sources use. */
const SOURCE_ICONS: Readonly<Record<SourceKind, LucideIcon>> = {
  mic: Mic,
  system: Volume2,
  app: AppWindow,
};

/** While transcribing, the bars idle at this level: they keep breathing without a voice. */
const TRANSCRIBING_LEVEL = 30;

export interface DictationOverlayLabels {
  /** Beside the shortcut's key caps, once a press stops the dictation. */
  readonly stop: string;
  /** While the shortcut is held down, letting go stops the dictation. */
  readonly release: string;
  readonly cancel: string;
}

export interface DictationOverlayViewProps {
  /** Null draws no capsule; the live regions stay so a later state is still announced. */
  readonly model: DictationOverlayModel | null;
  /** `out` fades the capsule away when its hold ends. */
  readonly phase: 'in' | 'out';
  /** Key caps of the dictation shortcut, such as ['Ctrl', 'Shift', 'Space']. */
  readonly stopKeys: readonly string[];
  readonly labels: DictationOverlayLabels;
}

function Leading({ model }: { model: DictationOverlayModel }) {
  switch (model.kind) {
    case 'listening':
      return (
        <span className="inline-flex items-center gap-2">
          <Icon icon={SOURCE_ICONS[model.source]} size={16} className="text-ink-muted" />
          <AudioBars level={model.level} />
        </span>
      );
    case 'transcribing':
      return <AudioBars level={TRANSCRIBING_LEVEL} className="opacity-60" />;
    case 'typed':
      return <Icon icon={Check} size={16} />;
    case 'error':
      return <Icon icon={CircleAlert} size={16} />;
  }
}

/**
 * The dictation overlay: one dark capsule at the bottom of the screen, never focused and never
 * clicked. The capsule is hidden from screen readers; two live regions say each state instead
 * (polite for progress, assertive for errors), and a level change never repeats them.
 */
export function DictationOverlayView({
  model,
  phase,
  stopKeys,
  labels,
}: DictationOverlayViewProps) {
  const polite = model && !model.urgent ? model.announcement : '';
  const urgent = model?.urgent ? model.announcement : '';
  return (
    <div className="flex h-full items-end justify-center p-3">
      {model ? (
        <div
          data-overlay-capsule=""
          data-phase={phase}
          aria-hidden="true"
          className="dictation-capsule inline-flex min-h-11 max-w-full items-center gap-3 rounded-full border border-hairline bg-paper-raised py-2 pr-5 pl-4 text-ui-lg text-ink forced-colors:border-[CanvasText]"
          style={{ boxShadow: 'var(--pill-shadow)' }}
        >
          <Leading model={model} />
          <span className="min-w-0 font-medium">{model.label}</span>
          {model.kind === 'listening' ? (
            <span className="inline-flex shrink-0 items-center gap-4 border-l border-hairline pl-4 text-caption text-ink-muted">
              {model.stop === 'release' ? (
                <span>{labels.release}</span>
              ) : (
                <ShortcutHint label={labels.stop} chords={[stopKeys]} onInk={false} />
              )}
              <ShortcutHint label={labels.cancel} chords={[['Esc']]} onInk={false} />
            </span>
          ) : null}
        </div>
      ) : null}
      <div role="status" aria-live="polite" className="sr-only">
        {polite}
      </div>
      <div role="alert" aria-live="assertive" className="sr-only">
        {urgent}
      </div>
    </div>
  );
}
