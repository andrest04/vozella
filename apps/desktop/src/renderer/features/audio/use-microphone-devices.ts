import type { MicrophoneOptionDto } from '@vozella/contracts';
import { useCallback, useEffect, useRef, useState } from 'react';

export interface MicrophoneDevices {
  /** The plugged-in capture devices, without the None and System default rows. */
  readonly devices: readonly MicrophoneOptionDto[];
  /** True once the first list answered or failed. */
  readonly read: boolean;
  /** Reads the list again; the select calls it when it opens. */
  readonly reload: () => void;
}

/**
 * The capture devices for a Settings select. It never remembers a choice (that is each caller's
 * own setting), a stale answer is dropped, and a failed read leaves the list empty, so only System
 * default remains.
 */
export function useMicrophoneDevices(): MicrophoneDevices {
  const [devices, setDevices] = useState<readonly MicrophoneOptionDto[]>([]);
  const [read, setRead] = useState(false);
  const alive = useRef(true);
  const generation = useRef(0);

  const reload = useCallback(() => {
    generation.current += 1;
    const mine = generation.current;
    window.vozella.invoke('audio.microphones.load', { userChoice: null }).then(
      (loaded) => {
        if (!alive.current || mine !== generation.current) return;
        setDevices(loaded.options.filter((option) => option.kind === 'Device'));
        setRead(true);
      },
      () => {
        if (alive.current) setRead(true);
      },
    );
  }, []);

  useEffect(() => {
    alive.current = true;
    reload();
    return () => {
      alive.current = false;
    };
  }, [reload]);

  return { devices, read, reload };
}
