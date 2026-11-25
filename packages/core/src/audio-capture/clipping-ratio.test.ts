import { describe, expect, it } from 'vitest';
import { clippingRatio } from './clipping-ratio';

describe('clippingRatio', () => {
  it('is 0 for no samples', () => {
    expect(clippingRatio(new Float32Array(0))).toBe(0);
    expect(clippingRatio(new Int16Array(0))).toBe(0);
  });

  it('is the share of float samples at or above full scale, either sign', () => {
    expect(clippingRatio(new Float32Array([0, 0.5, 1, -1, 0.9995, -0.2, 0.998, 0]))).toBe(3 / 8);
  });

  it('is the share of int16 samples at or above full scale, either sign', () => {
    expect(clippingRatio(new Int16Array([0, 32767, -32768, 1000, -32767, 32700]))).toBe(3 / 6);
  });

  it('takes a lower threshold', () => {
    expect(clippingRatio(new Float32Array([0.95, 0.5, -0.92, 0.1]), 0.9)).toBe(0.5);
  });
});
