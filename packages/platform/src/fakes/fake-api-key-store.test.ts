import { describe, expect, it } from 'vitest';
import { FakeApiKeyStore } from './fake-api-key-store';

describe('FakeApiKeyStore', () => {
  it('saves, reads and deletes keys per kind', async () => {
    const store = new FakeApiKeyStore({ Anthropic: 'a' });
    expect(await store.has('Anthropic')).toBe(true);
    expect(await store.has('OpenAi')).toBe(false);
    await store.set('OpenAi', 'o');
    expect(await store.get('OpenAi')).toBe('o');
    await store.delete('Anthropic');
    expect(await store.get('Anthropic')).toBeNull();
  });
});

describe('FakeApiKeyStore with a transcription-only provider', () => {
  it('holds the key of every kind the key store takes', async () => {
    const store = new FakeApiKeyStore({ ElevenLabs: 'x', Groq: 'g' });
    expect(await store.get('ElevenLabs')).toBe('x');
    await store.set('ElevenLabs', ' x2 ');
    expect(await store.get('ElevenLabs')).toBe('x2');
    await store.delete('ElevenLabs');
    expect(await store.has('ElevenLabs')).toBe(false);
    expect(await store.get('Groq')).toBe('g');
  });
});
