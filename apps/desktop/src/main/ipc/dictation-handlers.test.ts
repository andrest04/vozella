import type { DictationStatusDto } from '@vozella/contracts';
import type { Logger } from '@vozella/core';
import { describe, expect, it, vi } from 'vitest';
import type { IpcEventLike } from '../security/trusted-origin';
import { registerDictationHandlers, type DictationService } from './dictation-handlers';
import type { IpcMainLike } from './ipc-server';

const logger = (): Logger => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() });
const event: IpcEventLike = {
  sender: { id: 1 },
  senderFrame: { url: 'vozella://app/index.html', parent: null },
};

const idle: DictationStatusDto = {
  state: { status: 'idle' },
  shortcut: { status: 'registered', accelerator: 'CommandOrControl+Shift+Space' },
};

function setup(service: Partial<DictationService> = {}) {
  const dictation: DictationService = {
    status: () => idle,
    history: () => ({ entries: [] }),
    toggle: vi.fn(),
    cancel: vi.fn(() => Promise.resolve()),
    ...service,
  };
  const handlers = new Map<string, (event: never, ...args: unknown[]) => unknown>();
  const ipc: IpcMainLike = { handle: (name, listener) => void handlers.set(name, listener) };
  registerDictationHandlers({
    server: { ipc, isTrusted: () => true, logger: logger() },
    dictation,
  });
  const call = async (name: string, input: unknown = {}) =>
    (await handlers.get(name)?.(event as never, input)) as { ok: boolean; value?: unknown };
  return { call, dictation, registered: [...handlers.keys()] };
}

describe('dictation handlers', () => {
  it('registers the status, history, toggle and cancel requests', () => {
    expect(setup().registered).toEqual([
      'dictation.getStatus',
      'dictation.getHistory',
      'dictation.toggle',
      'dictation.cancel',
    ]);
  });

  it('serves the status and the history', async () => {
    const entry = { id: 1, text: 'hola', atMs: 5, appName: null, outcome: 'typed' as const };
    const { call } = setup({ history: () => ({ entries: [entry] }) });
    expect(await call('dictation.getStatus')).toEqual({ ok: true, value: idle });
    expect(await call('dictation.getHistory')).toEqual({ ok: true, value: { entries: [entry] } });
  });

  it('toggles and cancels, answering the status after each', async () => {
    const { call, dictation } = setup();
    expect(await call('dictation.toggle')).toEqual({ ok: true, value: idle });
    expect(await call('dictation.cancel')).toEqual({ ok: true, value: idle });
    expect(dictation.toggle).toHaveBeenCalledTimes(1);
    expect(dictation.cancel).toHaveBeenCalledTimes(1);
  });
});
