import { dictationStatusSchema, type DictationStatusDto } from '@vozella/contracts';
import { useEffect, useState } from 'react';

/**
 * The dictation status main owns: the state of the current dictation and the shortcut. It listens
 * first and then asks once, so a push that lands before the answer is never overwritten by the
 * older answer. Null until main has said anything usable.
 */
export function useDictationStatus(): DictationStatusDto | null {
  const [status, setStatus] = useState<DictationStatusDto | null>(null);

  useEffect(() => {
    let alive = true;
    const off = window.vozella.on('dictation.state', (next) => {
      if (alive) setStatus(next);
    });
    window.vozella
      .invoke('dictation.getStatus', {})
      .then((answer) => {
        const parsed = dictationStatusSchema.safeParse(answer);
        if (alive && parsed.success) setStatus((current) => current ?? parsed.data);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
      off();
    };
  }, []);

  return status;
}
