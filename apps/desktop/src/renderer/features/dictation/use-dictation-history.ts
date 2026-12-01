import { dictationHistorySchema, type DictationHistoryEntryDto } from '@vozella/contracts';
import { useEffect, useState } from 'react';
import type { Translate } from '../../i18n/translate';
import { friendlyAppName } from './app-name';
import type { DictationHistoryRow } from './DictationHistoryList';

/**
 * The last dictations main keeps in memory, newest first. It listens first and then asks once, so
 * a push that lands before the answer is never overwritten by the older answer.
 */
export function useDictationHistory(): readonly DictationHistoryEntryDto[] {
  const [entries, setEntries] = useState<readonly DictationHistoryEntryDto[] | null>(null);

  useEffect(() => {
    let alive = true;
    const off = window.vozella.on('dictation.history', (next) => {
      if (alive) setEntries(next.entries);
    });
    window.vozella
      .invoke('dictation.getHistory', {})
      .then((answer) => {
        const parsed = dictationHistorySchema.safeParse(answer);
        if (alive && parsed.success) setEntries((current) => current ?? parsed.data.entries);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
      off();
    };
  }, []);

  return entries ?? [];
}

/** The time of a dictation on a 24 hour clock, so every row has the same width. */
export function formatDictationTime(atMs: number, locale: string): string {
  return new Intl.DateTimeFormat(locale, {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(new Date(atMs));
}

/** What the list draws for each entry: where the text went, or that it is only here. */
export function dictationHistoryRows(
  entries: readonly DictationHistoryEntryDto[],
  locale: string,
  t: Translate,
): DictationHistoryRow[] {
  return entries.map((entry) => {
    const app = friendlyAppName(entry.appName) ?? t('Ui_DictationAppGeneric');
    const time = formatDictationTime(entry.atMs, locale);
    return {
      id: entry.id,
      text: entry.text,
      time,
      meta:
        entry.outcome === 'typed' ? t('Ui_DictationTyped', app) : t('Ui_DictationHistoryKept', app),
      copyName: t('Ui_DictationCopyName', time),
    };
  });
}
