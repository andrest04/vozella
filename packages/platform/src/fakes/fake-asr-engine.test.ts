import { describe, expect, it } from 'vitest';
import {
  FAKE_QUESTION_PHRASE,
  FakeSpeechEngine,
  fakeAsrPhrasesFromEnv,
  fakeAsrReviseFromEnv,
} from './fake-asr-engine';

async function finals(phrases?: readonly string[]): Promise<string[]> {
  const engine = phrases ? new FakeSpeechEngine(0, phrases) : new FakeSpeechEngine();
  const recognizer = await engine.createRecognizer({ latency: 'live' } as never);
  const stream = await recognizer.startStream({
    interimResults: false,
    diarization: false,
  } as never);
  // 9 s of 16 kHz audio: three finals.
  await stream.push(new Float32Array(16_000 * 9), 16_000);
  return (await stream.pullAvailable()).filter((r) => r.isFinal).map((r) => r.transcript);
}

describe('FakeSpeechEngine script', () => {
  it('reads the three statements by default', async () => {
    expect(await finals()).toEqual([
      'Buenos días a todos y gracias por venir.',
      'Hoy revisamos el presupuesto del trimestre.',
      'Quedamos en cerrar las fechas de entrega esta semana.',
    ]);
    expect(fakeAsrPhrasesFromEnv({})).toHaveLength(3);
  });

  it('revises its interims when asked: a rough last word, then the corrected words', async () => {
    const engine = new FakeSpeechEngine(0, ['Buenos días a todos.'], { revise: true });
    const recognizer = await engine.createRecognizer({ latency: 'live' } as never);
    const stream = await recognizer.startStream({
      interimResults: true,
      diarization: false,
    } as never);
    const heard: string[] = [];
    // 3 s of audio in 750 ms pushes: each push a quarter of the phrase further.
    for (let i = 0; i < 4; i += 1) {
      await stream.push(new Float32Array(12_000), 16_000);
      for (const result of await stream.pullAvailable()) {
        heard.push(`${result.isFinal ? 'final' : 'interim'}:${result.transcript}`);
      }
    }
    expect(heard).toEqual([
      'interim:bueno',
      'interim:buenos dia',
      'interim:buenos días a',
      'final:Buenos días a todos.',
      'interim:bueno',
    ]);
    expect(fakeAsrReviseFromEnv({ VOZELLA_FAKE_ASR_REVISE: '1' })).toBe(true);
    expect(fakeAsrReviseFromEnv({})).toBe(false);
  });

  it('puts the question second when VOZELLA_FAKE_ASR_QUESTION=1', async () => {
    const phrases = fakeAsrPhrasesFromEnv({ VOZELLA_FAKE_ASR_QUESTION: '1' });
    expect(phrases).toHaveLength(4);
    expect((await finals(phrases))[1]).toBe(FAKE_QUESTION_PHRASE);
  });
});
