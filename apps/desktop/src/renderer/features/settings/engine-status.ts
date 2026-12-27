import type { SettingsPageDto, SummaryEngineReadinessDto } from '@vozella/contracts';
import type { StringKey } from '../../i18n/translate';
import { isApiKind } from '../ai-provider/api-engines';

export type EngineKind = SettingsPageDto['engines'][number]['kind'];

/**
 * The rows of the engine list. Every API key engine shares the `ApiKey` row, whose setup holds the
 * choice of provider: they differ only in whose key it is.
 */
export type EngineRowId = 'Local' | 'ClaudeCode' | 'Codex' | 'ApiKey';

/** The rows in the order the app offers them; Grok is not offered. */
export const ENGINE_ROWS: readonly { readonly id: EngineRowId; readonly name: StringKey }[] = [
  { id: 'Local', name: 'Settings_ProviderLocal.Text' },
  { id: 'ClaudeCode', name: 'Settings_ProviderClaude.Text' },
  { id: 'Codex', name: 'Settings_ProviderCodex.Text' },
  { id: 'ApiKey', name: 'Ui_ApiKeyEngine' },
];

/** The row that holds an engine. */
export const engineRowOf = (kind: EngineKind): EngineRowId => (isApiKind(kind) ? 'ApiKey' : kind);

export const isEngineKind = (kind: string): kind is EngineKind =>
  isApiKind(kind) || ENGINE_ROWS.some((row) => row.id !== 'ApiKey' && row.id === kind);

/** The short status beside an engine's name. */
export type EngineStatus =
  'in-use' | 'ready' | 'key-saved' | 'not-found' | 'needs-key' | 'not-set-up';

export const ENGINE_STATUS_KEYS: Readonly<Record<EngineStatus, StringKey>> = {
  'in-use': 'Ui_SummaryEngineInUse',
  ready: 'Ui_SummaryEngineReady',
  'key-saved': 'Ui_SummaryEngineKeySaved',
  'not-found': 'Ui_SummaryEngineNotFound',
  'needs-key': 'Ui_SummaryEngineNeedsKey',
  'not-set-up': 'Ui_SummaryEngineNotSetUp',
};

/**
 * In use wins; otherwise what the readiness means for this kind of engine. A ready API engine says
 * its key is saved, unless it needs none (a local OpenAI-compatible server). Null when the page did
 * not report the engine.
 */
export function engineStatus(
  kind: EngineKind,
  readiness: SummaryEngineReadinessDto | null,
  options: { readonly inUse: boolean; readonly keySet: boolean },
): EngineStatus | null {
  if (options.inUse) return 'in-use';
  switch (readiness) {
    case 'ready':
      return isApiKind(kind) && options.keySet ? 'key-saved' : 'ready';
    case 'cli-missing':
      return 'not-found';
    case 'needs-key':
      return 'needs-key';
    case 'needs-server':
    case 'needs-model':
      return 'not-set-up';
    default:
      return null;
  }
}
