/** Full scale of a PCM16 sample. */
const INT16_FULL_SCALE = 32767;

/**
 * Share (0..1) of the samples at or above `threshold` of full scale, either sign: a measure of how
 * much of the audio was clipped. Float samples are full scale at 1; int16 at 32767. 0 for none.
 */
export function clippingRatio(samples: Float32Array | Int16Array, threshold = 0.999): number {
  if (samples.length === 0) return 0;
  const limit = samples instanceof Int16Array ? INT16_FULL_SCALE * threshold : threshold;
  let clipped = 0;
  for (const sample of samples) {
    if (Math.abs(sample) >= limit) clipped += 1;
  }
  return clipped / samples.length;
}
