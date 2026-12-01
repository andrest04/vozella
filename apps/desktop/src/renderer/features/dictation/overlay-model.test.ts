import { dictationErrorReasonSchema, type DictationStateDto } from '@vozella/contracts';
import { describe, expect, it } from 'vitest';
import { createTranslator } from '../../i18n/translate';
import { dictationOverlayModel } from './overlay-model';

const en = createTranslator('en');
const es = createTranslator('es');

const listening = (source: 'mic' | 'system' | 'app', level = 0.5): DictationStateDto => ({
  status: 'listening',
  source,
  level,
});

describe('dictationOverlayModel', () => {
  it('draws nothing while idle', () => {
    expect(dictationOverlayModel({ status: 'idle' }, en)).toBeNull();
  });

  it('says it is listening, names the source for screen readers and scales the level', () => {
    expect(dictationOverlayModel(listening('mic', 0.25), en)).toEqual({
      kind: 'listening',
      source: 'mic',
      level: 25,
      label: 'Listening',
      announcement: 'Listening to your microphone',
      urgent: false,
      stop: 'press',
    });
    expect(dictationOverlayModel(listening('system'), en)?.announcement).toBe(
      'Listening to computer audio',
    );
    expect(dictationOverlayModel(listening('app'), es)?.announcement).toBe(
      'Escuchando la app que elegiste',
    );
  });

  it('announces the source once: a level change keeps the same announcement', () => {
    const quiet = dictationOverlayModel(listening('mic', 0.1), en);
    const loud = dictationOverlayModel(listening('mic', 0.9), en);
    expect(loud?.announcement).toBe(quiet?.announcement);
    expect(loud).toMatchObject({ kind: 'listening', level: 90 });
  });

  it('stops on release while the shortcut is held, and on the next press otherwise', () => {
    expect(dictationOverlayModel(listening('mic'), en, 'held')).toMatchObject({ stop: 'release' });
    expect(dictationOverlayModel(listening('mic'), en, 'latched')).toMatchObject({ stop: 'press' });
    expect(dictationOverlayModel(listening('mic'), en)).toMatchObject({ stop: 'press' });
  });

  it('says it is transcribing', () => {
    expect(dictationOverlayModel({ status: 'transcribing' }, en)).toMatchObject({
      kind: 'transcribing',
      label: 'Transcribing',
      announcement: 'Transcribing',
      urgent: false,
    });
  });

  it('names the app the text went to, or "the app" when it is unknown', () => {
    expect(dictationOverlayModel({ status: 'typed', appName: 'msedge.exe' }, en)).toMatchObject({
      kind: 'typed',
      label: 'Typed in Edge',
      urgent: false,
    });
    expect(dictationOverlayModel({ status: 'typed', appName: null }, es)?.label).toBe(
      'Escrito en la app',
    );
  });

  it('turns every error reason into a sentence, announced at once', () => {
    for (const reason of dictationErrorReasonSchema.options) {
      for (const t of [en, es]) {
        const model = dictationOverlayModel({ status: 'error', reason, appName: 'zoom.exe' }, t);
        expect(model?.kind, reason).toBe('error');
        expect(model?.urgent, reason).toBe(true);
        expect(model?.label, reason).not.toMatch(/Ui_|\{\d/);
        expect(model?.announcement, reason).toBe(model?.label);
      }
    }
  });

  it('names the app that is not playing, or says "the chosen app"', () => {
    expect(
      dictationOverlayModel({ status: 'error', reason: 'app-not-playing', appName: 'zoom.exe' }, en)
        ?.label,
    ).toBe("Zoom isn't playing audio");
    expect(
      dictationOverlayModel({ status: 'error', reason: 'app-not-playing', appName: null }, en)
        ?.label,
    ).toBe("The chosen app isn't playing audio");
  });

  it('points to Settings when the text was kept instead of typed', () => {
    for (const reason of ['focus-changed', 'interrupted'] as const) {
      expect(
        dictationOverlayModel({ status: 'error', reason, appName: null }, en)?.label,
      ).toContain('Settings');
    }
  });
});
