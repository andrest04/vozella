import { describe, expect, it } from 'vitest';
import type { HoldKeyEvent } from '@vozella/core';
import { FakeHoldKey } from './fake-hold-key';

describe('FakeHoldKey', () => {
  it('exposes the watched accelerator while a session is active', () => {
    const keys = new FakeHoldKey();
    expect(keys.accelerator).toBeNull();
    const session = keys.start('Ctrl+Space', () => undefined);
    expect(keys.accelerator).toBe('Ctrl+Space');
    session.setAccelerator('F9');
    expect(keys.accelerator).toBe('F9');
    session.stop();
    expect(keys.accelerator).toBeNull();
  });

  it('exposes the escape capture flag', () => {
    const keys = new FakeHoldKey();
    const session = keys.start('Ctrl+Space', () => undefined);
    expect(keys.escapeCapture).toBe(false);
    session.setEscapeCapture(true);
    expect(keys.escapeCapture).toBe(true);
  });

  it('can be told to fail at start', () => {
    const keys = new FakeHoldKey();
    keys.failWith = 'hook refused';
    expect(() => keys.start('Ctrl+Space', () => undefined)).toThrow('hook refused');
    expect(keys.accelerator).toBeNull();
  });

  it('counts starts', () => {
    const keys = new FakeHoldKey();
    keys.start('Ctrl+Space', () => undefined).stop();
    keys.start('Ctrl+Space', () => undefined);
    expect(keys.starts).toBe(2);
  });

  it('emits to nobody when no session is active', () => {
    const keys = new FakeHoldKey();
    const seen: HoldKeyEvent[] = [];
    keys.start('Ctrl+Space', (e) => seen.push(e)).stop();
    keys.emit('down');
    expect(seen).toEqual([]);
  });
});
