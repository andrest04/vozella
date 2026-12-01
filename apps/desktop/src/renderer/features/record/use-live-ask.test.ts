import { describe, expect, it } from 'vitest';
import type { StringKey } from '../../i18n/translate';
import { IDLE_ANSWER, answerErrorMessage, needsEngineSetup } from './use-live-ask';

const translate = (key: StringKey): string => `<${key}>`;

describe('answerErrorMessage', () => {
  it('is empty without an error', () => {
    expect(answerErrorMessage(IDLE_ANSWER, translate)).toBe('');
  });

  it('translates a catalog key', () => {
    const answer = { ...IDLE_ANSWER, error: { key: 'Ui_LiveAnswerNoProvider', text: '' } };
    expect(answerErrorMessage(answer, translate)).toBe('<Ui_LiveAnswerNoProvider>');
  });

  it('shows ready text as it is', () => {
    const answer = { ...IDLE_ANSWER, error: { key: null, text: 'The CLI failed.' } };
    expect(answerErrorMessage(answer, translate)).toBe('The CLI failed.');
  });
});

describe('needsEngineSetup', () => {
  it('is true only when no summary engine could take the ask', () => {
    const noProvider = {
      ...IDLE_ANSWER,
      error: { key: 'Ui_LiveAnswerNoProvider', text: '', reason: 'no-provider' as const },
    };
    expect(needsEngineSetup(noProvider)).toBe(true);
    expect(needsEngineSetup(IDLE_ANSWER)).toBe(false);
    expect(
      needsEngineSetup({ ...IDLE_ANSWER, error: { key: 'RecordPage_LiveAnswerEmpty', text: '' } }),
    ).toBe(false);
    expect(
      needsEngineSetup({ ...IDLE_ANSWER, error: { key: null, text: 'The CLI failed.' } }),
    ).toBe(false);
  });
});
