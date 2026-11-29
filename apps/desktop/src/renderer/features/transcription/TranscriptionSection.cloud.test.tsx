// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { Providers } from '../../app/test-providers';
import { TranscriptionSection } from './TranscriptionSection';
import { openTranscriptionInSettings } from './transcription-focus';
import { baseStatus, installTranscriptionApi, sectionProps } from './transcription-test-kit';

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(window, 'vozella');
});

/** The local engine is on this PC; ElevenLabs is selected and has no key. */
const elevenLabsNoKey = {
  ...baseStatus,
  engine: 'ElevenLabs',
  ready: false,
  cloudNotReadyReason: 'key-missing',
};
const elevenLabsReady = { ...baseStatus, engine: 'ElevenLabs', ready: true };

const mount = (props = sectionProps(), locale: 'en' | 'es' = 'en') => {
  render(
    <Providers locale={locale}>
      <TranscriptionSection {...props} />
    </Providers>,
  );
  return props;
};

const choice = () => screen.findByRole('radiogroup', { name: 'Where meetings are transcribed' });
const updates = (api: ReturnType<typeof installTranscriptionApi>) =>
  api.calls.filter((call) => call.name === 'settings.update').map((call) => call.input);

describe('TranscriptionSection: the engine choice', () => {
  it('offers this PC and each cloud engine as one radio group, with this PC chosen by default', async () => {
    installTranscriptionApi();
    mount();
    const group = await choice();
    const radios = within(group).getAllByRole('radio');
    expect(radios.map((radio) => radio.getAttribute('aria-checked'))).toEqual([
      'true',
      'false',
      'false',
    ]);
    expect(within(group).getByRole('radio', { name: /^On this PC/ })).toBeChecked();
    expect(within(group).getByRole('radio', { name: /^Deepgram/ })).not.toBeChecked();
    expect(within(group).getByRole('radio', { name: /^ElevenLabs/ })).not.toBeChecked();
    // Nothing about a cloud engine is shown while this PC transcribes.
    expect(screen.queryByTestId('cloud-engine-setup')).toBeNull();
    expect(screen.queryByText(/is sent to/)).toBeNull();
  });

  it('says whether each cloud engine has its key, in words', async () => {
    installTranscriptionApi();
    mount(sectionProps({ keys: ['ElevenLabs'] }));
    const group = await choice();
    // In the radio's own name for a screen reader, and as visible words beside it.
    expect(
      within(group).getByRole('radio', { name: /^ElevenLabs.*Key saved/ }),
    ).toBeInTheDocument();
    expect(within(group).getByRole('radio', { name: /^Deepgram.*Needs key/ })).toBeInTheDocument();
    expect(within(group).getByTestId('engine-key-ElevenLabs')).toHaveTextContent('Key saved');
    expect(within(group).getByTestId('engine-key-Deepgram')).toHaveTextContent('Needs key');
    expect(within(group).queryByTestId('engine-key-Local')).toBeNull();
  });

  it('offers Deepgram, then ElevenLabs, each with its own key and the promise of text as you speak', async () => {
    installTranscriptionApi();
    mount(sectionProps({ keys: ['Deepgram'] }));
    const group = await choice();
    const deepgram = within(group).getByRole('radio', { name: /^Deepgram.*Key saved/ });
    const elevenLabs = within(group).getByRole('radio', { name: /^ElevenLabs.*Needs key/ });
    expect(within(group).getAllByRole('radio').slice(-2)).toEqual([deepgram, elevenLabs]);
    expect(
      within(group).getByText(
        'In the cloud, with your own ElevenLabs API key. The text appears as you speak.',
      ),
    ).toBeVisible();
    expect(within(group).getByTestId('engine-key-ElevenLabs')).toHaveTextContent('Needs key');
    expect(
      within(group).getByText(
        'In the cloud, with your own Deepgram API key. The text appears as you speak.',
      ),
    ).toBeVisible();
    expect(within(group).getByTestId('engine-key-Deepgram')).toHaveTextContent('Key saved');
  });

  it('choosing Deepgram saves it and drops a model that is not its own', async () => {
    const api = installTranscriptionApi({ 'transcription.getStatus': () => elevenLabsReady });
    mount(sectionProps({ keys: ['ElevenLabs'], cloudModel: 'scribe_v3' }));
    await userEvent.click(within(await choice()).getByRole('radio', { name: /^Deepgram/ }));
    await waitFor(() => {
      expect(updates(api)).toEqual([
        { patch: { transcriptionEngine: 'Deepgram', cloudTranscriptionModelId: null } },
      ]);
    });
  });

  it('choosing a cloud engine saves it and asks for the status again', async () => {
    let status: Record<string, unknown> = baseStatus;
    const api = installTranscriptionApi({
      'transcription.getStatus': () => status,
      'settings.update': () => {
        status = elevenLabsNoKey;
        return {};
      },
    });
    mount();
    await userEvent.click(within(await choice()).getByRole('radio', { name: /^ElevenLabs/ }));
    expect(await screen.findByTestId('cloud-engine-setup')).toBeVisible();
    expect(updates(api)).toEqual([{ patch: { transcriptionEngine: 'ElevenLabs' } }]);
    expect(within(await choice()).getByRole('radio', { name: /^ElevenLabs/ })).toBeChecked();
  });

  it('choosing a cloud engine keeps a saved model it lists and drops one it does not', async () => {
    const api = installTranscriptionApi();
    mount(sectionProps({ cloudModel: 'scribe_v3' }));
    await userEvent.click(within(await choice()).getByRole('radio', { name: /^ElevenLabs/ }));
    await waitFor(() => {
      expect(updates(api)).toEqual([{ patch: { transcriptionEngine: 'ElevenLabs' } }]);
    });
    cleanup();

    const again = installTranscriptionApi();
    // Saved while another provider was the engine, or typed into the settings file.
    mount(sectionProps({ cloudModel: 'nova-3' }));
    await userEvent.click(within(await choice()).getByRole('radio', { name: /^ElevenLabs/ }));
    await waitFor(() => {
      expect(updates(again)).toEqual([
        { patch: { transcriptionEngine: 'ElevenLabs', cloudTranscriptionModelId: null } },
      ]);
    });
  });

  it('going back to this PC clears the setting and keeps the saved cloud model', async () => {
    const api = installTranscriptionApi({ 'transcription.getStatus': () => elevenLabsReady });
    mount(sectionProps({ keys: ['ElevenLabs'], cloudModel: 'scribe_v3' }));
    await userEvent.click(within(await choice()).getByRole('radio', { name: /^On this PC/ }));
    await waitFor(() => {
      expect(updates(api)).toEqual([{ patch: { transcriptionEngine: null } }]);
    });
  });

  it('follows a status push from main, as when another window changed the engine', async () => {
    const api = installTranscriptionApi();
    mount();
    expect(within(await choice()).getByRole('radio', { name: /^On this PC/ })).toBeChecked();
    api.emit('transcription.statusChanged', elevenLabsNoKey);
    expect(await screen.findByTestId('cloud-engine-setup')).toBeVisible();
    expect(within(await choice()).getByRole('radio', { name: /^ElevenLabs/ })).toBeChecked();
  });
});

describe('TranscriptionSection: a cloud engine without its key', () => {
  it('names the provider the audio goes to, where the choice is made', async () => {
    installTranscriptionApi({ 'transcription.getStatus': () => elevenLabsNoKey });
    mount();
    const setup = await screen.findByRole('group', { name: 'ElevenLabs setup' });
    const notice = within(setup).getByText(
      'While ElevenLabs is selected, the audio of each meeting is sent to ElevenLabs to be turned into text.',
    );
    // A notice with a glyph and words, not a color.
    expect(notice.closest('[role="status"]')).not.toBeNull();
  });

  it('shows the key field and Verify, and saves the key for that provider', async () => {
    installTranscriptionApi({ 'transcription.getStatus': () => elevenLabsNoKey });
    const props = mount();
    const setup = await screen.findByRole('group', { name: 'ElevenLabs setup' });
    const key = within(setup).getByLabelText('API key', { selector: 'input' });
    expect(key).toHaveAttribute('type', 'password');
    expect(key).toHaveAccessibleDescription('No key saved yet. It is stored encrypted on this PC.');
    expect(within(setup).getByRole('button', { name: 'Verify' })).toBeEnabled();
    await userEvent.type(key, 'xi-test-123');
    await userEvent.click(within(setup).getByRole('button', { name: 'Save key' }));
    expect(props.model.calls).toEqual([
      { name: 'setApiKey', kind: 'ElevenLabs', key: 'xi-test-123' },
    ]);
    expect(await within(setup).findByText('Key saved.')).toBeVisible();
    expect(key).toHaveValue('');
  });

  it('opens the guide with numbered steps and the link to the provider key page', async () => {
    installTranscriptionApi({ 'transcription.getStatus': () => elevenLabsNoKey });
    mount();
    const setup = await screen.findByRole('group', { name: 'ElevenLabs setup' });
    const toggle = within(setup).getByRole('button', {
      name: 'How to get your ElevenLabs API key',
    });
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    const steps = within(within(setup).getByRole('list')).getAllByRole('listitem');
    expect(steps.map((step) => step.textContent)).toEqual([
      'Open the ElevenLabs API keys page (opens in your browser)',
      'Sign in, or create an account if you do not have one.',
      'Create a new key and copy it.',
      'Paste it in the API key box and select Save key.',
    ]);
    const link = within(setup).getByRole('link', { name: /Open the ElevenLabs API keys page/ });
    expect(link).toHaveAttribute('href', 'https://elevenlabs.io/app/settings/api-keys');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noreferrer');
    expect(
      within(setup).getByText(
        'ElevenLabs bills your own account for the audio it transcribes. Check the current prices on its site before you start.',
      ),
    ).toBeVisible();
    await userEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(within(setup).queryByRole('list')).toBeNull();
  });

  it('keeps live captions off with the reason, and never offers the local download as the fix', async () => {
    installTranscriptionApi({
      'transcription.getStatus': () => ({ ...elevenLabsNoKey, liveEnabled: true }),
    });
    mount();
    const live = await screen.findByRole('switch', { name: 'Live transcription during recording' });
    await waitFor(() => {
      expect(live).toHaveAttribute('aria-disabled', 'true');
    });
    expect(live).not.toBeChecked();
    expect(
      screen.getByRole('group', { name: 'Live transcription during recording' }),
    ).toHaveAccessibleDescription('Add your ElevenLabs API key to use this.');
    expect(screen.queryByText('Download the transcription engine to use this.')).toBeNull();
    // The only notice in the setup is where the audio goes.
    const setup = screen.getByRole('group', { name: 'ElevenLabs setup' });
    expect(within(setup).queryByText(/cannot transcribe/)).toBeNull();
  });
});

describe('TranscriptionSection: a cloud engine with its key', () => {
  it('says the key is saved, folds the guide, and that the key only transcribes', async () => {
    installTranscriptionApi({ 'transcription.getStatus': () => elevenLabsReady });
    mount(sectionProps({ keys: ['ElevenLabs'] }));
    const setup = await screen.findByRole('group', { name: 'ElevenLabs setup' });
    expect(
      within(setup).getByLabelText('API key', { selector: 'input' }),
    ).toHaveAccessibleDescription('Key saved. It is encrypted on this PC and never shown again.');
    expect(within(setup).getByRole('button', { name: 'Remove key' })).toBeEnabled();
    expect(
      within(setup).getByText(
        'This key is used only to transcribe. Summaries and chat use the engine you choose for them.',
      ),
    ).toBeVisible();
    expect(within(setup).queryByText(/also works for summaries and chat/)).toBeNull();
    expect(
      within(setup).getByRole('button', { name: 'How to get your ElevenLabs API key' }),
    ).toHaveAttribute('aria-expanded', 'false');
    expect(within(setup).queryByRole('list')).toBeNull();
  });

  it('Verify and Remove go to the provider, and a Verify that passes says the key works', async () => {
    installTranscriptionApi({ 'transcription.getStatus': () => elevenLabsReady });
    const props = mount(sectionProps({ keys: ['ElevenLabs'] }));
    const setup = await screen.findByRole('group', { name: 'ElevenLabs setup' });
    await userEvent.click(within(setup).getByRole('button', { name: 'Verify' }));
    expect(await within(setup).findByText('Verified. ElevenLabs accepted the key.')).toBeVisible();
    await userEvent.click(within(setup).getByRole('button', { name: 'Remove key' }));
    expect(props.model.calls).toEqual([
      { name: 'verifyApiKey', kind: 'ElevenLabs' },
      { name: 'clearApiKey', kind: 'ElevenLabs' },
    ]);
  });

  it('offers the models of the provider table, the default first, and saves another one', async () => {
    const api = installTranscriptionApi({ 'transcription.getStatus': () => elevenLabsReady });
    mount(sectionProps({ keys: ['ElevenLabs'] }));
    const setup = await screen.findByRole('group', { name: 'ElevenLabs setup' });
    const picker = within(setup).getByRole('combobox', { name: 'Transcription model' });
    expect(picker).toHaveTextContent('Scribe v2');
    await userEvent.click(picker);
    expect((await screen.findAllByRole('option')).map((option) => option.textContent)).toEqual([
      'Scribe v2',
      'Scribe v3',
    ]);
    await userEvent.click(screen.getByRole('option', { name: 'Scribe v3' }));
    await waitFor(() => {
      expect(updates(api)).toEqual([{ patch: { cloudTranscriptionModelId: 'scribe_v3' } }]);
    });
  });

  it('a saved model this engine does not list is not offered: the default is shown', async () => {
    installTranscriptionApi({ 'transcription.getStatus': () => elevenLabsReady });
    // Saved while another engine was selected, or typed into the settings file.
    mount(sectionProps({ keys: ['ElevenLabs'], cloudModel: 'whisper-large-v3' }));
    const picker = await screen.findByRole('combobox', { name: 'Transcription model' });
    expect(picker).toHaveTextContent('Scribe v2');
    await userEvent.click(picker);
    expect((await screen.findAllByRole('option')).map((option) => option.textContent)).toEqual([
      'Scribe v2',
      'Scribe v3',
    ]);
  });

  it('says live captions appear as you speak, and leaves the switch usable', async () => {
    installTranscriptionApi({ 'transcription.getStatus': () => elevenLabsReady });
    mount(sectionProps({ keys: ['ElevenLabs'] }));
    const live = await screen.findByRole('switch', { name: 'Live transcription during recording' });
    await waitFor(() => {
      expect(live).toBeChecked();
    });
    expect(live).not.toHaveAttribute('aria-disabled', 'true');
    expect(
      screen.getByRole('group', { name: 'Live transcription during recording' }),
    ).toHaveAccessibleDescription(
      'Shows captions on screen while you record. With ElevenLabs the text appears as you speak.',
    );
  });

  it('shows speaker labels disabled with the reason, keeping the saved switch', async () => {
    const api = installTranscriptionApi({
      'transcription.getStatus': () => ({ ...elevenLabsReady, speakerLabelsEnabled: true }),
    });
    mount(sectionProps({ keys: ['ElevenLabs'] }));
    const labels = await screen.findByRole('switch', { name: 'Speaker labels' });
    await waitFor(() => {
      expect(labels).toHaveAttribute('aria-disabled', 'true');
    });
    // The saved choice is shown, not cleared.
    expect(labels).toBeChecked();
    const reason =
      'Not available with ElevenLabs in this version. Your choice is kept for when you transcribe on this PC.';
    expect(labels).toHaveAccessibleDescription(reason);
    expect(screen.getByRole('group', { name: 'Speaker labels' })).toHaveAccessibleDescription(
      reason,
    );
    await userEvent.click(labels);
    expect(api.calls.some((call) => call.name === 'transcription.setSpeakerLabels')).toBe(false);
  });
});

describe('TranscriptionSection: Deepgram, a provider that only transcribes', () => {
  const deepgramNoKey = {
    ...baseStatus,
    engine: 'Deepgram',
    ready: false,
    cloudNotReadyReason: 'key-missing',
  };
  const deepgramReady = { ...baseStatus, engine: 'Deepgram', ready: true };

  it('names the provider the audio goes to and saves the key for Deepgram', async () => {
    installTranscriptionApi({ 'transcription.getStatus': () => deepgramNoKey });
    const props = mount();
    const setup = await screen.findByRole('group', { name: 'Deepgram setup' });
    expect(
      within(setup).getByText(
        'While Deepgram is selected, the audio of each meeting is sent to Deepgram to be turned into text.',
      ),
    ).toBeVisible();
    const key = within(setup).getByLabelText('API key', { selector: 'input' });
    await userEvent.type(key, 'dg-test-123');
    await userEvent.click(within(setup).getByRole('button', { name: 'Save key' }));
    expect(props.model.calls).toEqual([
      { name: 'setApiKey', kind: 'Deepgram', key: 'dg-test-123' },
    ]);
    expect(await within(setup).findByText('Key saved.')).toBeVisible();
  });

  it('links the Deepgram console in the key guide', async () => {
    installTranscriptionApi({ 'transcription.getStatus': () => deepgramNoKey });
    mount();
    const setup = await screen.findByRole('group', { name: 'Deepgram setup' });
    expect(
      within(setup).getByRole('button', { name: 'How to get your Deepgram API key' }),
    ).toHaveAttribute('aria-expanded', 'true');
    expect(
      within(setup).getByRole('link', { name: /Open the Deepgram API keys page/ }),
    ).toHaveAttribute('href', 'https://console.deepgram.com/');
  });

  it('names Nova-3 as its one model, with nothing to choose', async () => {
    installTranscriptionApi({ 'transcription.getStatus': () => deepgramReady });
    // A model saved while another engine was selected is not shown, nor what Deepgram is asked for.
    mount(sectionProps({ keys: ['Deepgram'], cloudModel: 'scribe_v3' }));
    const setup = await screen.findByRole('group', { name: 'Deepgram setup' });
    const row = within(setup).getByRole('group', { name: 'Transcription model' });
    expect(row).toHaveTextContent('Nova-3');
    expect(row).toHaveAccessibleDescription('The speech model Deepgram uses to transcribe.');
    expect(within(setup).queryByRole('combobox')).toBeNull();
    expect(within(setup).queryByText(/Scribe v/)).toBeNull();
  });

  it('says live captions appear as you speak', async () => {
    installTranscriptionApi({ 'transcription.getStatus': () => deepgramReady });
    mount(sectionProps({ keys: ['Deepgram'] }));
    const live = await screen.findByRole('switch', { name: 'Live transcription during recording' });
    await waitFor(() => {
      expect(live).toBeChecked();
    });
    expect(
      screen.getByRole('group', { name: 'Live transcription during recording' }),
    ).toHaveAccessibleDescription(
      'Shows captions on screen while you record. With Deepgram the text appears as you speak.',
    );
  });
});

describe('TranscriptionSection: the local engine while a cloud engine is selected', () => {
  const ENGINE = 'Nemotron 3.5 ASR Streaming 0.6B';
  const noLocal = {
    ...elevenLabsReady,
    modelInstalled: false,
    runtimes: { cpu: false, cuda: false },
  };

  it('stays in the section as a secondary row that says it is not in use', async () => {
    installTranscriptionApi({ 'transcription.getStatus': () => noLocal });
    mount(sectionProps({ keys: ['ElevenLabs'] }));
    const row = await screen.findByRole('group', { name: 'Engine on this PC' });
    expect(row).toHaveAccessibleDescription(
      'Not in use while ElevenLabs is selected. Download it if you want to transcribe on this PC later.',
    );
    // The cloud engine is ready, yet the local one is still reported as it is on disk.
    expect(within(row).getByText('Not installed')).toBeVisible();
    expect(within(row).getByRole('button', { name: `Download ${ENGINE}` })).toBeEnabled();
    expect(within(row).queryByRole('button', { name: `Delete ${ENGINE}` })).toBeNull();
    expect(screen.queryByRole('group', { name: 'Transcription engine' })).toBeNull();
  });

  it('Download asks main for the local engine by name, since the selected one downloads nothing', async () => {
    const api = installTranscriptionApi({
      'transcription.getStatus': () => noLocal,
      'transcription.ensureEngine': () => ({ status: 'ready' }),
    });
    mount(sectionProps({ keys: ['ElevenLabs'] }));
    await userEvent.click(await screen.findByRole('button', { name: `Download ${ENGINE}` }));
    await waitFor(() => {
      expect(api.calls.find((call) => call.name === 'transcription.ensureEngine')?.input).toEqual({
        local: true,
      });
    });
  });

  it('with this PC selected, Download keeps sharing the transfer of the Record gate', async () => {
    const api = installTranscriptionApi({
      'transcription.getStatus': () => ({ ...noLocal, engine: 'Local', ready: false }),
      'transcription.ensureEngine': () => ({ status: 'ready' }),
    });
    mount();
    await userEvent.click(await screen.findByRole('button', { name: `Download ${ENGINE}` }));
    await waitFor(() => {
      expect(api.calls.find((call) => call.name === 'transcription.ensureEngine')?.input).toEqual(
        {},
      );
    });
  });

  it('shows an installed local engine as installed and deletable', async () => {
    installTranscriptionApi({ 'transcription.getStatus': () => elevenLabsNoKey });
    mount();
    const row = await screen.findByRole('group', { name: 'Engine on this PC' });
    expect(within(row).getByText('Installed')).toBeVisible();
    expect(within(row).getByRole('button', { name: `Download ${ENGINE}` })).toBeDisabled();
    expect(within(row).getByRole('button', { name: `Delete ${ENGINE}` })).toBeEnabled();
  });
});

describe('TranscriptionSection: links from the Record page', () => {
  it('a link to the key puts the focus in the key field', async () => {
    installTranscriptionApi({ 'transcription.getStatus': () => elevenLabsNoKey });
    openTranscriptionInSettings('key');
    mount();
    const setup = await screen.findByRole('group', { name: 'ElevenLabs setup' });
    await waitFor(() => {
      expect(within(setup).getByLabelText('API key', { selector: 'input' })).toHaveFocus();
    });
  });

  it('a link to the choice puts the focus on the engine in use and selects nothing', async () => {
    const api = installTranscriptionApi();
    openTranscriptionInSettings('choice');
    mount();
    const group = await choice();
    await waitFor(() => {
      expect(within(group).getByRole('radio', { name: /^On this PC/ })).toHaveFocus();
    });
    expect(updates(api)).toEqual([]);
  });

  it('a link that arrives while the section is on screen is followed too', async () => {
    installTranscriptionApi({ 'transcription.getStatus': () => elevenLabsNoKey });
    mount();
    const setup = await screen.findByRole('group', { name: 'ElevenLabs setup' });
    expect(within(setup).getByLabelText('API key', { selector: 'input' })).not.toHaveFocus();
    openTranscriptionInSettings('key');
    await waitFor(() => {
      expect(within(setup).getByLabelText('API key', { selector: 'input' })).toHaveFocus();
    });
  });
});

describe('TranscriptionSection: Spanish', () => {
  it('names the choice, the notice, the key hint and the guide in Spanish', async () => {
    // Without a key, so the key guide is open.
    installTranscriptionApi({ 'transcription.getStatus': () => elevenLabsNoKey });
    mount(sectionProps(), 'es');
    const setup = await screen.findByRole('group', { name: 'Configuración de ElevenLabs' });
    expect(
      screen.getByRole('radiogroup', { name: 'Dónde se transcriben las reuniones' }),
    ).toBeVisible();
    expect(
      screen.getByText(
        'En la nube, con tu propia clave de API de ElevenLabs. El texto aparece mientras hablas.',
      ),
    ).toBeVisible();
    expect(
      within(setup).getByText(
        'Mientras ElevenLabs esté seleccionado, el audio de cada reunión se envía a ElevenLabs para convertirlo en texto.',
      ),
    ).toBeVisible();
    expect(
      within(setup).getByText(
        'Esta clave solo se usa para transcribir. Los resúmenes y el chat usan el motor que elijas para ellos.',
      ),
    ).toBeVisible();
    expect(
      within(setup).getByRole('link', { name: /Abre la página de claves de API de ElevenLabs/ }),
    ).toHaveAttribute('href', 'https://elevenlabs.io/app/settings/api-keys');
  });

  it('words the live captions of a streaming engine in Spanish', async () => {
    installTranscriptionApi({ 'transcription.getStatus': () => elevenLabsReady });
    mount(sectionProps({ keys: ['ElevenLabs'] }), 'es');
    await screen.findByRole('group', { name: 'Configuración de ElevenLabs' });
    expect(
      screen.getByRole('group', { name: 'Transcripción en vivo durante la grabación' }),
    ).toHaveAccessibleDescription(
      'Muestra subtítulos en pantalla mientras grabas. Con ElevenLabs, el texto aparece mientras hablas.',
    );
  });
});
