import { describe, expect, it } from 'vitest';
import { API_PROVIDER_KINDS, parseSettingsJson, serializeSettings } from '../library/settings';
import { API_ENGINES } from './api-providers';
import {
  TRANSCRIPTION_PROVIDERS,
  TRANSCRIPTION_PROVIDER_KINDS,
} from './transcription-provider-table';
import {
  CLOUD_TRANSCRIPTION_ENGINES,
  CLOUD_TRANSCRIPTION_ENGINE_LIST,
  CLOUD_TRANSCRIPTION_KINDS,
  CLOUD_TRANSCRIPTION_MAX_FILE_BYTES,
  cloudTranscriptionProvider,
  isCloudTranscriptionKind,
  LOCAL_TRANSCRIPTION_ENGINE,
  REMOVED_CLOUD_TRANSCRIPTION_KINDS,
  resolveCloudTranscriptionModel,
  resolveTranscriptionEngine,
  TRANSCRIPTION_ENGINE_KINDS,
} from './cloud-transcription-engines';

describe('the cloud transcription engine table', () => {
  it('offers Groq first, then OpenAI, Deepgram and ElevenLabs', () => {
    expect([...CLOUD_TRANSCRIPTION_KINDS]).toEqual(['Groq', 'OpenAi', 'Deepgram', 'ElevenLabs']);
    expect(CLOUD_TRANSCRIPTION_ENGINE_LIST.map((engine) => engine.kind)).toEqual([
      'Groq',
      'OpenAi',
      'Deepgram',
      'ElevenLabs',
    ]);
  });

  it.each(Object.entries(CLOUD_TRANSCRIPTION_ENGINES))(
    'files %s under its own kind, which holds a key: an API engine or a transcription-only provider',
    (key, engine) => {
      expect(engine.kind).toBe(key);
      expect([...API_PROVIDER_KINDS, ...TRANSCRIPTION_PROVIDER_KINDS]).toContain(engine.kind);
    },
  );

  it('declares the transcription models and the default of each provider', () => {
    expect(CLOUD_TRANSCRIPTION_ENGINES.Groq.models).toEqual([
      'whisper-large-v3-turbo',
      'whisper-large-v3',
    ]);
    expect(CLOUD_TRANSCRIPTION_ENGINES.Groq.defaultModel).toBe('whisper-large-v3-turbo');
    expect(CLOUD_TRANSCRIPTION_ENGINES.OpenAi.models).toEqual(['whisper-1']);
    expect(CLOUD_TRANSCRIPTION_ENGINES.OpenAi.defaultModel).toBe('whisper-1');
    expect(CLOUD_TRANSCRIPTION_ENGINES.Deepgram.models).toEqual(['nova-3']);
    expect(CLOUD_TRANSCRIPTION_ENGINES.Deepgram.modelNames).toEqual({ 'nova-3': 'Nova-3' });
    expect(CLOUD_TRANSCRIPTION_ENGINES.Deepgram.defaultModel).toBe('nova-3');
    // One setting names the batch model; the live adapter streams with its realtime pair.
    expect(CLOUD_TRANSCRIPTION_ENGINES.ElevenLabs.models).toEqual(['scribe_v2', 'scribe_v3']);
    expect(CLOUD_TRANSCRIPTION_ENGINES.ElevenLabs.modelNames).toEqual({
      scribe_v2: 'Scribe v2',
      scribe_v3: 'Scribe v3',
    });
    expect(CLOUD_TRANSCRIPTION_ENGINES.ElevenLabs.defaultModel).toBe('scribe_v2');
  });

  it.each(CLOUD_TRANSCRIPTION_ENGINE_LIST)(
    '$kind: the default is a listed model and every model has a name',
    (engine) => {
      expect(engine.models).toContain(engine.defaultModel);
      expect(Object.keys(engine.modelNames)).toEqual([...engine.models]);
    },
  );

  it('names the protocol each provider speaks and how its live text arrives', () => {
    expect(
      CLOUD_TRANSCRIPTION_ENGINE_LIST.map((engine) => [
        engine.kind,
        engine.protocol,
        engine.liveText,
      ]),
    ).toEqual([
      ['Groq', 'openai-audio-transcriptions', 'pieces'],
      ['OpenAi', 'openai-audio-transcriptions', 'pieces'],
      ['Deepgram', 'deepgram-listen', 'streaming'],
      ['ElevenLabs', 'elevenlabs-scribe', 'streaming'],
    ]);
  });

  it('links the page of each provider where a key is created', () => {
    expect(CLOUD_TRANSCRIPTION_ENGINES.Groq.keyPageUrl).toBe('https://console.groq.com/keys');
    expect(CLOUD_TRANSCRIPTION_ENGINES.OpenAi.keyPageUrl).toBe(
      'https://platform.openai.com/api-keys',
    );
    expect(CLOUD_TRANSCRIPTION_ENGINES.Deepgram.keyPageUrl).toBe('https://console.deepgram.com/');
    expect(CLOUD_TRANSCRIPTION_ENGINES.ElevenLabs.keyPageUrl).toBe(
      'https://elevenlabs.io/app/settings/api-keys',
    );
  });

  it.each(CLOUD_TRANSCRIPTION_ENGINE_LIST)(
    '$kind: the key page is a plain https page',
    (engine) => {
      // A host and a path, with no user, query or fragment: the link carries nothing about the user.
      expect(engine.keyPageUrl).toMatch(/^https:\/\/[a-z0-9.-]+\/[a-z0-9/-]*$/);
    },
  );

  it('records the limits the chunking engine must respect', () => {
    expect(CLOUD_TRANSCRIPTION_MAX_FILE_BYTES).toBe(25 * 1024 * 1024);
    expect(CLOUD_TRANSCRIPTION_ENGINES.Groq.limits).toEqual({
      requestsPerMinute: 20,
      audioSecondsPerHour: 7200,
      minBilledSeconds: 10,
    });
    expect(CLOUD_TRANSCRIPTION_ENGINES.OpenAi.limits).toEqual({
      requestsPerMinute: null,
      audioSecondsPerHour: null,
      minBilledSeconds: null,
    });
    // Deepgram's docs give no request or audio quota: nothing is invented.
    expect(CLOUD_TRANSCRIPTION_ENGINES.Deepgram.limits).toEqual({
      requestsPerMinute: null,
      audioSecondsPerHour: null,
      minBilledSeconds: null,
    });
    // ElevenLabs documents no per-minute or per-hour quota and no minimum billed length either.
    expect(CLOUD_TRANSCRIPTION_ENGINES.ElevenLabs.limits).toEqual({
      requestsPerMinute: null,
      audioSecondsPerHour: null,
      minBilledSeconds: null,
    });
  });
});

describe('where the name, the endpoint and the key of a cloud engine come from', () => {
  it.each(['Groq', 'OpenAi'] as const)('%s resolves to the API engine of the same kind', (kind) => {
    expect(cloudTranscriptionProvider(kind)).toBe(API_ENGINES[kind]);
  });

  it('Deepgram resolves to its transcription-only provider', () => {
    expect(cloudTranscriptionProvider('Deepgram')).toBe(TRANSCRIPTION_PROVIDERS.Deepgram);
    expect(cloudTranscriptionProvider('Deepgram').displayName).toBe('Deepgram');
  });

  it('ElevenLabs resolves to its transcription-only provider', () => {
    expect(cloudTranscriptionProvider('ElevenLabs')).toBe(TRANSCRIPTION_PROVIDERS.ElevenLabs);
    expect(cloudTranscriptionProvider('ElevenLabs').displayName).toBe('ElevenLabs');
  });
});

describe('isCloudTranscriptionKind', () => {
  it.each(['Groq', 'OpenAi', 'Deepgram', 'ElevenLabs'])('%s can transcribe', (kind) => {
    expect(isCloudTranscriptionKind(kind)).toBe(true);
  });

  it.each(['Anthropic', 'Gemini', 'OpenAiCompatible', 'Local', '', null, undefined])(
    '%s cannot',
    (kind) => {
      expect(isCloudTranscriptionKind(kind)).toBe(false);
    },
  );
});

describe('resolveCloudTranscriptionModel', () => {
  it('uses the default when nothing is saved', () => {
    expect(resolveCloudTranscriptionModel('Groq', null)).toBe('whisper-large-v3-turbo');
    expect(resolveCloudTranscriptionModel('Groq', '  ')).toBe('whisper-large-v3-turbo');
    expect(resolveCloudTranscriptionModel('OpenAi', undefined)).toBe('whisper-1');
    expect(resolveCloudTranscriptionModel('Deepgram', null)).toBe('nova-3');
    expect(resolveCloudTranscriptionModel('ElevenLabs', null)).toBe('scribe_v2');
  });

  it('keeps a saved id the engine lists, trimmed', () => {
    expect(resolveCloudTranscriptionModel('Groq', ' whisper-large-v3 ')).toBe('whisper-large-v3');
  });

  it('a model saved for another engine never reaches this one: it gets its own default', () => {
    // One setting holds the model of whichever engine was selected when it was saved.
    expect(resolveCloudTranscriptionModel('Deepgram', 'whisper-large-v3-turbo')).toBe('nova-3');
    expect(resolveCloudTranscriptionModel('Groq', 'nova-3')).toBe('whisper-large-v3-turbo');
    expect(resolveCloudTranscriptionModel('OpenAi', 'whisper-large-v3')).toBe('whisper-1');
    expect(resolveCloudTranscriptionModel('ElevenLabs', 'nova-3')).toBe('scribe_v2');
    // A live model id is not a value of the setting: it names the batch model.
    expect(resolveCloudTranscriptionModel('ElevenLabs', 'scribe_v3_live')).toBe('scribe_v2');
  });

  it('an id no engine lists is not sent either', () => {
    expect(resolveCloudTranscriptionModel('OpenAi', 'whisper-next')).toBe('whisper-1');
  });

  it.each(CLOUD_TRANSCRIPTION_ENGINE_LIST)('$kind resolves each of its own models', (engine) => {
    for (const model of engine.models) {
      expect(resolveCloudTranscriptionModel(engine.kind, model)).toBe(model);
    }
  });
});

describe('the transcription engine setting', () => {
  it('offers Local first, then the cloud kinds of the table', () => {
    expect(LOCAL_TRANSCRIPTION_ENGINE).toBe('Local');
    expect([...TRANSCRIPTION_ENGINE_KINDS]).toEqual(['Local', ...CLOUD_TRANSCRIPTION_KINDS]);
  });

  it.each([
    [null, 'Local'],
    ['', 'Local'],
    ['Local', 'Local'],
    ['ElevenLabs', 'ElevenLabs'],
    // A provider that was removed is Local too, not another cloud provider.
    ['Groq', 'Local'],
    ['OpenAi', 'Local'],
    ['Deepgram', 'Local'],
    // An API engine that cannot transcribe, another case, or anything unknown is Local.
    ['Anthropic', 'Local'],
    ['groq', 'Local'],
    ['deepgram', 'Local'],
    ['elevenlabs', 'Local'],
    ['Whisper', 'Local'],
  ] as const)('reads %j as %s', (saved, kind) => {
    expect(resolveTranscriptionEngine({ transcriptionEngine: saved })).toBe(kind);
  });
});

describe('a settings file saved with a transcription provider that was removed', () => {
  it.each([
    ['Groq', 'whisper-large-v3-turbo'],
    ['OpenAi', 'whisper-1'],
    ['Deepgram', 'nova-3'],
  ])('%s loads and transcribes on this PC, never on another cloud provider', (engine, model) => {
    const { settings, raw } = parseSettingsJson(
      JSON.stringify({ transcriptionEngine: engine, cloudTranscriptionModelId: model }),
    );
    expect(resolveTranscriptionEngine(settings)).toBe(LOCAL_TRANSCRIPTION_ENGINE);
    // The file is not rewritten behind the user's back: the saved values survive a re-save.
    expect(JSON.parse(serializeSettings(raw))).toMatchObject({
      transcriptionEngine: engine,
      cloudTranscriptionModelId: model,
    });
  });

  it('names the removed kinds, none of which is offered any more', () => {
    expect([...REMOVED_CLOUD_TRANSCRIPTION_KINDS]).toEqual(['Groq', 'OpenAi', 'Deepgram']);
    for (const kind of REMOVED_CLOUD_TRANSCRIPTION_KINDS) {
      expect(resolveTranscriptionEngine({ transcriptionEngine: kind })).toBe('Local');
    }
  });
});
