import '@fontsource-variable/schibsted-grotesk';
import '@fontsource/ibm-plex-mono/400.css';
import '../styles/index.css';
import './dictation-overlay.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { DictationOverlayContainer } from '../features/dictation/DictationOverlayContainer';
import { I18nProvider } from '../i18n/I18nProvider';
import type { Locale } from '../i18n/translate';

// Always dark, like the pill: it floats over whatever app is in front. High contrast follows the
// system colors through forced-colors.
document.documentElement.setAttribute('data-theme', 'dark');

async function startupLocale(): Promise<Locale | undefined> {
  try {
    return (await window.vozella.invoke('i18n.getLocale', {})).locale;
  } catch {
    return undefined;
  }
}

const container = document.getElementById('root');
if (!container) throw new Error('missing #root');
const root = createRoot(container);
void startupLocale().then((locale) => {
  if (locale) document.documentElement.lang = locale;
  root.render(
    <StrictMode>
      <I18nProvider {...(locale ? { initialLocale: locale } : {})}>
        <DictationOverlayContainer />
      </I18nProvider>
    </StrictMode>,
  );
});
