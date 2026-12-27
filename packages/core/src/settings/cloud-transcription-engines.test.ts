import { describe, expect, it } from 'vitest';
import { API_PROVIDER_KINDS, parseSettingsJson, serializeSettings } from '../library/settings';
import { API_ENGINE_LIST } from './api-engine-table';
import {
  CLOUD_TRANSCRIPTION_ENGINES,
  CLOUD_TRANSCRIPTION_ENGINE_LIST,
  CLOUD_TRANSCRIPTION_KINDS,
  isCloudTranscriptionKind,
  LOCAL_TRANSCRIPTION_ENGINE,
  REMOVED_CLOUD_TRANSCRIPTION_KINDS,
  resolveCloudTranscriptionModel,
  resolveTranscriptionEngine,
  TRANSCRIPTION_ENGINE_KINDS,
} from './cloud-transcription-engines';

describe('the cloud transcription engine table', () => {
  it('offers ElevenLabs, the one cloud provider', () => {
    expect([...CLOUD_TRANSCRIPTION_KINDS]).toEqual(['ElevenLabs']);
    expect(CLOUD_TRANSCRIPTION_ENGINE_LIST.map((engine) => engine.kind)).toEqual(['ElevenLabs']);
  });

  it.each(Object.entries(CLOUD_TRANSCRIPTION_ENGINES))(
    'files %s under its own kind',
    (key, engine) => {
      expect(engine.kind).toBe(key);
    },
  );

  it('declares the transcription models and the default of each provider', () => {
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

  it('checks an ElevenLabs key by asking for a realtime Scribe token, with the bare key in xi-api-key', () => {
    expect(CLOUD_TRANSCRIPTION_ENGINES.ElevenLabs).toMatchObject({
      displayName: 'ElevenLabs',
      nameKey: 'Ui_ElevenLabsName',
      baseUrl: 'https://api.elevenlabs.io/v1',
      keyCheck: {
        method: 'POST',
        path: '/single-use-token/realtime_scribe',
        header: 'xi-api-key',
        authScheme: null,
      },
    });
  });

  it.each(CLOUD_TRANSCRIPTION_ENGINE_LIST)(
    '$kind: a fixed https endpoint without a trailing slash',
    (engine) => {
      expect(engine.baseUrl).toMatch(/^https:\/\/[a-z0-9.-]+(\/[a-z0-9/-]*[a-z0-9])?$/);
      expect(engine.keyCheck.path).toMatch(/^\/[a-z0-9/_-]+$/);
      // A header name in lower case, as `fetch` sends it.
      expect(engine.keyCheck.header).toMatch(/^[a-z][a-z0-9-]*$/);
    },
  );

  it.each(CLOUD_TRANSCRIPTION_ENGINE_LIST)(
    '$kind is not a summary or chat engine: no API engine has its kind or name',
    (engine) => {
      expect(API_PROVIDER_KINDS as readonly string[]).not.toContain(engine.kind);
      expect(API_ENGINE_LIST.map((api) => api.displayName)).not.toContain(engine.displayName);
      expect(API_ENGINE_LIST.map((api) => api.nameKey as string)).not.toContain(engine.nameKey);
    },
  );

  it('links the page of each provider where a key is created', () => {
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
});

describe('isCloudTranscriptionKind', () => {
  it.each(['ElevenLabs'])('%s can transcribe', (kind) => {
    expect(isCloudTranscriptionKind(kind)).toBe(true);
  });

  it.each([
    'Groq',
    'OpenAi',
    'Deepgram',
    'Anthropic',
    'Gemini',
    'OpenAiCompatible',
    'Local',
    '',
    null,
    undefined,
  ])('%s cannot', (kind) => {
    expect(isCloudTranscriptionKind(kind)).toBe(false);
  });
});

describe('resolveCloudTranscriptionModel', () => {
  it('uses the default when nothing is saved', () => {
    expect(resolveCloudTranscriptionModel('ElevenLabs', '  ')).toBe('scribe_v2');
    expect(resolveCloudTranscriptionModel('ElevenLabs', null)).toBe('scribe_v2');
  });

  it('keeps a saved id the engine lists, trimmed', () => {
    expect(resolveCloudTranscriptionModel('ElevenLabs', ' scribe_v3 ')).toBe('scribe_v3');
  });

  it('a model saved for another engine never reaches this one: it gets its own default', () => {
    // One setting holds the model of whichever engine was selected when it was saved.
    expect(resolveCloudTranscriptionModel('ElevenLabs', 'whisper-large-v3-turbo')).toBe(
      'scribe_v2',
    );
    expect(resolveCloudTranscriptionModel('ElevenLabs', 'nova-3')).toBe('scribe_v2');
    // A live model id is not a value of the setting: it names the batch model.
    expect(resolveCloudTranscriptionModel('ElevenLabs', 'scribe_v3_live')).toBe('scribe_v2');
  });

  it('an id no engine lists is not sent either', () => {
    expect(resolveCloudTranscriptionModel('ElevenLabs', 'whisper-next')).toBe('scribe_v2');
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
