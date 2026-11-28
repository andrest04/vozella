import { readFileSync } from 'node:fs';
import path from 'node:path';
import { POPUP_EXIT_MS } from '@vozella/core';
import { describe, expect, it } from 'vitest';

// The CSS is the copy that renders. The exit must match the core constant that the main process
// uses for its exit timer; the entrance only lives in the CSS.
const css = readFileSync(path.join(__dirname, 'popup.css'), 'utf8');

describe('popup animation timing', () => {
  it('the entrance takes 280 ms, eased out', () => {
    expect(css).toContain('popup-in 280ms cubic-bezier(0.215,');
  });

  it('the exit is the core duration the main timer waits for, eased in', () => {
    expect(css).toContain(`popup-out ${POPUP_EXIT_MS}ms cubic-bezier(0.55,`);
  });

  it('the entrance slides in from 24 px away', () => {
    expect(css).toContain('translateX(24px)');
  });
});
