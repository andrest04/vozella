import {
  CancelSource,
  ManualSpeechTimer,
  readSettings,
  type ApiProviderError,
  type SpeechToTextRequest,
} from '@vozella/core';
import { describe, expect, it } from 'vitest';
import { FakeApiKeyStore } from '../fakes/fake-api-key-store';
import { FakeFetch, type FakeHttpReply } from '../fakes/fake-fetch';
import { ScriptedLiveSockets } from '../fakes/scripted-live-socket';
import {
  createCloudSpeechToTextClient,
  createStreamingSpeechProvider,
} from './cloud-speech-factory';
import { ElevenLabsLiveSpeechProvider } from './elevenlabs-live-speech-provider';
import { ElevenLabsSpeechToTextClient } from './elevenlabs-speech-to-text-client';

const RATE = 16_000;

const chunk = (): SpeechToTextRequest => ({
  samples: new Float32Array(RATE).fill(0.25),
  sampleRate: RATE,
  language: 'es-US',
});

const ELEVENLABS_KEY = 'xi-factory-secret-0123456789';

const ELEVENLABS_ANSWER = {
  language_code: 'es',
  text: 'Hola.',
  words: [{ text: 'Hola.', start: 0, end: 0.5, type: 'word' }],
};

const none = (): CancelSource['signal'] => new CancelSource().signal;

const settle = async (): Promise<void> => {
  for (let i = 0; i < 80; i += 1) await Promise.resolve();
};

describe('createCloudSpeechToTextClient: the adapter of each protocol', () => {
  it('builds the ElevenLabs Scribe client, with its endpoint, the default model and stored key', async () => {
    const fake = new FakeFetch({ chunks: [JSON.stringify(ELEVENLABS_ANSWER)] });
    const made = createCloudSpeechToTextClient(
      { keys: new FakeApiKeyStore({ ElevenLabs: ELEVENLABS_KEY }), fetch: fake.fetch },
      { kind: 'ElevenLabs', settings: readSettings({}) },
    );
    expect(made).toBeInstanceOf(ElevenLabsSpeechToTextClient);
    expect((await made.transcribe(chunk(), none())).text).toBe('Hola.');
    const call = fake.calls[0];
    expect(call?.url).toBe('https://api.elevenlabs.io/v1/speech-to-text');
    expect(call?.form?.get('model_id')).toBe('scribe_v2');
    expect(call?.headers['xi-api-key']).toBe(ELEVENLABS_KEY);
  });

  it.each([
    ['scribe_v3', 'scribe_v3'],
    ['nova-3', 'scribe_v2'],
    ['whisper-large-v3-turbo', 'scribe_v2'],
  ])('ElevenLabs asked with the saved model %s uploads with %s', async (model, sent) => {
    const fake = new FakeFetch({ chunks: [JSON.stringify(ELEVENLABS_ANSWER)] });
    const made = createCloudSpeechToTextClient(
      { keys: new FakeApiKeyStore({ ElevenLabs: ELEVENLABS_KEY }), fetch: fake.fetch },
      { kind: 'ElevenLabs', settings: readSettings({}), model },
    );
    await made.transcribe(chunk(), none());
    expect(fake.calls[0]?.form?.get('model_id')).toBe(sent);
  });

  it('fails as KeyMissing without a stored key, before any request', async () => {
    const fake = new FakeFetch({});
    const made = createCloudSpeechToTextClient(
      { keys: new FakeApiKeyStore(), fetch: fake.fetch },
      { kind: 'ElevenLabs', settings: readSettings({}) },
    );
    await expect(made.transcribe(chunk(), none())).rejects.toMatchObject({
      kind: 'KeyMissing',
      displayName: 'ElevenLabs',
    });
    expect(fake.calls).toHaveLength(0);
  });
});

describe('createStreamingSpeechProvider', () => {
  const streaming = (
    reply: FakeHttpReply = {},
    key: string | null = ELEVENLABS_KEY,
    model: string | null = null,
    dictation = false,
  ) => {
    const sockets = new ScriptedLiveSockets();
    const fake = new FakeFetch(reply);
    const provider = createStreamingSpeechProvider(
      {
        keys: new FakeApiKeyStore(key === null ? {} : { ElevenLabs: key }),
        timer: new ManualSpeechTimer(),
        fetch: fake.fetch,
        socket: sockets.factory,
      },
      { kind: 'ElevenLabs', settings: readSettings({}), model, dictation },
    );
    if (provider === null) throw new Error('ElevenLabs must stream');
    const closed: (ApiProviderError | null)[] = [];
    const heard: string[] = [];
    const session = provider.open(
      { language: 'es-US', sampleRate: RATE, cancel: none() },
      {
        opened: () => heard.push('opened'),
        interim: () => undefined,
        final: () => undefined,
        closed: (error) => closed.push(error),
      },
    );
    return { provider, session, sockets, fake, closed, heard };
  };

  /** Starts the session, sends 1 s of speech then 750 ms of quiet, and says whether it committed. */
  const commitsAtShortPause = async (dictation: boolean): Promise<boolean> => {
    const { session, sockets } = streaming({}, ELEVENLABS_KEY, null, dictation);
    await settle();
    const socket = sockets.sockets[0];
    socket?.open();
    socket?.message({ message_type: 'session_started', session_id: 's', config: {} });
    session.send(new Float32Array(RATE).fill(0.5));
    session.send(new Float32Array((RATE * 3) / 4));
    return (socket?.sent ?? []).some(
      (frame) => typeof frame === 'string' && (JSON.parse(frame) as { commit: boolean }).commit,
    );
  };

  it('a dictation session commits at a short pause; a meeting one does not', async () => {
    expect(await commitsAtShortPause(true)).toBe(true);
    expect(await commitsAtShortPause(false)).toBe(false);
  });

  it('builds the Scribe realtime provider on its endpoint, with the live pair of the default model', async () => {
    const { provider, sockets, heard } = streaming();
    await settle();
    expect(provider).toBeInstanceOf(ElevenLabsLiveSpeechProvider);
    expect(provider.displayName).toBe('ElevenLabs');
    const socket = sockets.sockets[0];
    const url = new URL(socket?.url ?? '');
    expect(url.origin + url.pathname).toBe('wss://api.elevenlabs.io/v1/speech-to-text/realtime');
    expect(url.searchParams.get('model_id')).toBe('scribe_v2_realtime');
    expect(url.searchParams.get('language_code')).toBe('es');
    expect(socket?.headers).toEqual({ 'xi-api-key': ELEVENLABS_KEY });
    socket?.open();
    socket?.message({ message_type: 'session_started', session_id: 's', config: {} });
    expect(heard).toEqual(['opened']);
  });

  it.each([
    ['scribe_v3', 'scribe_v3_live'],
    ['scribe_v2', 'scribe_v2_realtime'],
    ['nova-3', 'scribe_v2_realtime'],
  ])('the saved model %s streams with %s', async (model, live) => {
    const { sockets } = streaming({}, ELEVENLABS_KEY, model);
    await settle();
    expect(new URL(sockets.sockets[0]?.url ?? '').searchParams.get('model_id')).toBe(live);
  });

  it('fails as KeyMissing without a stored key', async () => {
    const { sockets, closed } = streaming({}, null);
    await settle();
    expect(sockets.sockets).toHaveLength(0);
    expect(closed[0]).toMatchObject({ kind: 'KeyMissing', displayName: 'ElevenLabs' });
  });

  it('asks the provider about the key when the socket never opens: a refused key is KeyInvalid', async () => {
    const { sockets, fake, closed } = streaming({
      status: 401,
      chunks: [`{"detail":{"status":"invalid_api_key","message":"${ELEVENLABS_KEY}"}}`],
    });
    await settle();
    sockets.sockets[0]?.fail();
    sockets.sockets[0]?.serverClose(1006);
    await settle();
    expect(fake.calls).toHaveLength(1);
    expect(fake.calls[0]).toMatchObject({
      url: 'https://api.elevenlabs.io/v1/single-use-token/realtime_scribe',
      method: 'POST',
      headers: { 'xi-api-key': ELEVENLABS_KEY },
    });
    expect(closed).toHaveLength(1);
    expect(closed[0]).toMatchObject({ kind: 'KeyInvalid', displayName: 'ElevenLabs' });
    expect(closed[0]?.message).not.toContain(ELEVENLABS_KEY);
  });

  it('reads an unreachable provider as Network', async () => {
    const { sockets, closed } = streaming({ networkError: true });
    await settle();
    sockets.sockets[0]?.serverClose(1006);
    await settle();
    expect(closed[0]).toMatchObject({ kind: 'Network' });
  });

  it('an accepted key whose socket never opens is a connection failure', async () => {
    const { sockets, fake, closed } = streaming({ chunks: ['{"token":"sutkn_test"}'] });
    await settle();
    sockets.sockets[0]?.serverClose(1006);
    await settle();
    expect(fake.calls).toHaveLength(1);
    expect(closed[0]).toMatchObject({ kind: 'Network', displayName: 'ElevenLabs' });
  });
});
