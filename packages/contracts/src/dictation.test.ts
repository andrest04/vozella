import { describe, expect, it } from 'vitest';
import {
  dictationHistoryChanged,
  dictationStateChanged,
  dictationStatusSchema,
  eventChannels,
  requestChannels,
} from './index';

const shortcut = { status: 'registered', accelerator: 'CommandOrControl+Shift+Space' } as const;

describe('dictation contracts', () => {
  it('registers the requests and the events by name', () => {
    expect(Object.keys(requestChannels)).toEqual(
      expect.arrayContaining([
        'dictation.getStatus',
        'dictation.getHistory',
        'dictation.toggle',
        'dictation.cancel',
      ]),
    );
    expect(Object.keys(eventChannels)).toEqual(
      expect.arrayContaining(['dictation.state', 'dictation.history']),
    );
  });

  it('carries every controller state with the shortcut status', () => {
    const states = [
      { status: 'idle' },
      { status: 'listening', source: 'app', level: 0.5 },
      { status: 'transcribing' },
      { status: 'typed', appName: 'chrome.exe' },
      { status: 'error', reason: 'focus-changed', appName: 'notepad.exe' },
    ];
    for (const state of states) {
      expect(dictationStatusSchema.safeParse({ state, shortcut }).success).toBe(true);
    }
  });

  it('rejects an unknown reason and a level outside 0..1', () => {
    const bad = [
      { status: 'error', reason: 'gremlins', appName: null },
      { status: 'listening', source: 'mic', level: 1.5 },
    ];
    for (const state of bad) {
      expect(dictationStateChanged.payload.safeParse({ state, shortcut }).success).toBe(false);
    }
  });

  it('says whether the shortcut is held down or the dictation keeps listening by itself', () => {
    const state = { status: 'listening', source: 'mic', level: 0.2 };
    for (const hold of ['held', 'latched']) {
      expect(dictationStatusSchema.safeParse({ state, shortcut, hold }).success, hold).toBe(true);
    }
    // No dictation running: no hold.
    expect(dictationStatusSchema.safeParse({ state: { status: 'idle' }, shortcut }).success).toBe(
      true,
    );
    for (const hold of ['pressed', null]) {
      expect(dictationStatusSchema.safeParse({ state, shortcut, hold }).success, String(hold)).toBe(
        false,
      );
    }
  });

  it('carries the history entries', () => {
    const entry = { id: 1, text: 'hola', atMs: 5, appName: null, outcome: 'interrupted' };
    expect(dictationHistoryChanged.payload.safeParse({ entries: [entry] }).success).toBe(true);
    expect(
      dictationHistoryChanged.payload.safeParse({ entries: [{ ...entry, outcome: 'lost' }] })
        .success,
    ).toBe(false);
  });
});
