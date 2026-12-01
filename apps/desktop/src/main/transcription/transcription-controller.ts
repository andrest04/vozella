import {
  retranscriptionFinished,
  retranscriptionStateChanged,
  transcriptionInstallProgress,
  transcriptionLiveUpdate,
  transcriptionStatusChanged,
  type EngineStatusDto,
  type EventChannel,
  type InstallOutcomeDto,
  type InstallProgressDto,
  type PayloadInputOf,
} from '@vozella/contracts';
import {
  API_FAILURE_UI_KEYS,
  applyHighlights,
  CancelSource,
  cloudTranscriptionProvider,
  droppedPercent,
  ensureEndedHeader,
  evaluateRetranscription,
  isApiProviderError,
  MeetingRetranscriptionRunner,
  parseOffsetDate,
  pcm16ToFloat32,
  resolveTranscriptionLanguage,
  TranscriptionCancelledError,
  type CancelSignal,
  type DictationSpeech,
  type Logger,
  type MeetingBusyRegistry,
  type MeetingRecord,
  type MeetingRepository,
  type RecordingPipelineRequest,
  type RetranscriptionAvailability,
  type RetranscriptionPipeline,
  type RetranscriptionPipelineCallbacks,
  type RetranscriptionResult,
  type SettingsStore,
  type SourceLevels,
  type SpeechEngineProvider,
  type TranslateFn,
} from '@vozella/core';
import type { TranscriptionRuntime } from '@vozella/platform';

export type Broadcast = <C extends EventChannel>(channel: C, payload: PayloadInputOf<C>) => void;

export interface TranscriptionControllerDeps {
  readonly runtime: TranscriptionRuntime;
  readonly settings: SettingsStore;
  readonly meetings: MeetingRepository;
  readonly busy: MeetingBusyRegistry;
  readonly broadcast: Broadcast;
  readonly logger: Logger;
  /** Looks a string up in the current app language at the moment of use. */
  readonly t: TranslateFn;
  /** Mixed recording frames (PCM16, 16 kHz mono) while a take runs. Returns the unsubscribe. */
  /**
   * The mixed recording frames. `levels` are the microphone and output levels per 50 ms before
   * mixing, when the capture measured them; they name the local user `[ You ]`.
   */
  readonly onRecordingFrames: (
    listener: (pcm: Uint8Array, levels?: readonly SourceLevels[]) => void,
  ) => () => void;
  readonly fileExists: (path: string) => boolean;
  /** The note template text for a meeting; the summary module supplies it. */
  readonly templateInstructions?: (record: MeetingRecord) => Promise<string | null>;
  /** Tells the workspace a meeting changed so other views refresh. */
  readonly onMeetingChanged: (meetingId: string) => void;
  readonly formatFailure?: (error: unknown) => string;
  /** The summary stage after a re-transcription saved its transcript; the summary module supplies it. */
  readonly summarize?: (
    request: RecordingPipelineRequest,
    cancel: CancelSignal,
  ) => Promise<
    | { readonly status: 'completed' }
    | { readonly status: 'cancelled' }
    | { readonly status: 'skipped' }
    | { readonly status: 'failed'; readonly message: string }
  >;
  /** Serializes record writes per meeting with the summary and tab writes. */
  readonly queue?: { run<T>(key: string, task: () => Promise<T>): Promise<T> };
  readonly defer?: (task: () => void) => void;
  /**
   * Port: true while a take is being recorded. The recording module supplies it (it sets
   * `isCaptureActive` on the workspace); re-transcription is refused meanwhile.
   */
  readonly isCaptureActive?: () => boolean;
}

export interface LiveStartResult {
  /** False when live transcription is switched off in Settings; only the offline pass will run. */
  readonly active: boolean;
}

/** A run of the offline pass for the recording module (after Stop and after import). */
export interface OfflineRun {
  readonly audioPath: string;
  readonly recordedAtMs: number | null;
  readonly onProgress?: (percent: number) => void;
  readonly cancel?: CancelSignal;
}

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/** The settings the engine status is built from besides the two this module saves itself. */
const ENGINE_STATUS_SETTINGS = ['transcriptionEngine', 'cloudTranscriptionModelId'] as const;

/** True when a saved settings patch changes which engine transcribes, so the status is stale. */
export const changesTranscriptionEngine = (patch: Readonly<Record<string, unknown>>): boolean =>
  ENGINE_STATUS_SETTINGS.some((field) => Object.hasOwn(patch, field));

/**
 * What the pages and the recording module use of the transcription module: the engine state and
 * its downloads, the two settings, the live session fed by the recording frames, the offline
 * pass, and re-transcription of a saved meeting.
 */
export class TranscriptionController {
  private installing: InstallProgressDto | null = null;
  private install: {
    cancel: CancelSource;
    done: Promise<InstallOutcomeDto>;
    /** `engine`: the selected one. `local-engine`: the local one while a cloud engine is selected. */
    kind: 'engine' | 'local-engine' | 'speaker-model';
  } | null = null;
  private unsubscribeFrames: (() => void) | null = null;
  private unsubscribeUpdates: (() => void) | null = null;
  private lastDisplayText = '';
  private lastLiveDraftIsFinal = false;
  private readonly liveListeners = new Set<(displayText: string, committedText: string) => void>();
  private readonly liveFailureListeners = new Set<(reason: string) => void>();
  private readonly runner: MeetingRetranscriptionRunner;
  private readonly disposers: (() => void)[] = [];

  constructor(private readonly deps: TranscriptionControllerDeps) {
    this.runner = new MeetingRetranscriptionRunner({
      pipeline: this.pipeline(),
      templateInstructions: (record) =>
        deps.templateInstructions?.(record) ?? Promise.resolve(null),
      formatFailure: deps.formatFailure ?? messageOf,
      startStatus: deps.t('Status_Transcribing'),
      defer: deps.defer ?? ((task) => setImmediate(task)),
      onMeetingChanged: (id) => {
        deps.onMeetingChanged(id);
      },
    });
    this.disposers.push(
      this.runner.onStateChanged(() => {
        deps.broadcast(retranscriptionStateChanged, this.runner.current);
      }),
      this.runner.onFinished((result) => {
        deps.broadcast(retranscriptionFinished, result);
      }),
      // A meeting being re-transcribed cannot be deleted or moved from under the run.
      deps.busy.register({
        isBusy: (id) => this.runner.current.isRunning && this.runner.current.meetingId === id,
      }),
      deps.runtime.status.onChanged(() => {
        void this.publishStatus();
      }),
      deps.runtime.status.onLiveDropsChanged(() => {
        void this.publishStatus();
      }),
      deps.runtime.onLiveFailure(({ error }) => {
        // The provider's reason as a sentence, in the app language of this moment.
        const reason = (deps.formatFailure ?? messageOf)(error);
        for (const listener of [...this.liveFailureListeners]) listener(reason);
      }),
    );
  }

  dispose(): void {
    this.install?.cancel.cancel();
    this.runner.cancel();
    this.unsubscribeFrames?.();
    this.unsubscribeUpdates?.();
    for (const dispose of this.disposers) dispose();
    void this.deps.runtime.disposeDictation().catch(() => undefined);
  }

  // ------------------------------------------------------------------ status

  async status(): Promise<EngineStatusDto> {
    const { runtime, settings } = this.deps;
    const saved = await settings.load();
    const usage = runtime.status.current;
    const drops = runtime.status.lastLiveDrops;
    const engine = await runtime.engine();
    const ready = await engine.isReady();
    return {
      ready,
      engine: engine.kind,
      // The only thing a cloud engine can be missing is its key: nothing is installed for it.
      cloudNotReadyReason: engine.kind !== 'Local' && !ready ? 'key-missing' : null,
      modelInstalled: runtime.models.isModelDownloaded(),
      runtimes: { cpu: runtime.runtimes.isReady('cpu'), cuda: runtime.runtimes.isReady('cuda') },
      speakerModelInstalled: runtime.models.isDiarizationModelDownloaded(),
      expectedBackend: await runtime.installer.expectedBackend(),
      usage: usage
        ? {
            backend: usage.backend,
            fallbackReason: usage.fallbackReason,
            diarization: usage.diarization,
          }
        : null,
      liveDroppedPercent: drops ? droppedPercent(drops) : null,
      liveEnabled: saved.liveTranscriptionEnabled,
      speakerLabelsEnabled: saved.speakerDiarizationEnabled,
      language: resolveTranscriptionLanguage(saved),
      installing: this.installing,
    };
  }

  /**
   * Publishes the status again. The engine setting and the API keys are saved by other modules, so
   * whoever saves one calls this: the Record gate, the live switch and the Settings section then
   * show the new engine and whether it can run, without a restart.
   */
  refreshStatus(): Promise<void> {
    return this.publishStatus();
  }

  private async publishStatus(): Promise<void> {
    try {
      this.deps.broadcast(transcriptionStatusChanged, await this.status());
    } catch (error) {
      this.deps.logger.warn('could not publish the engine status', { error: messageOf(error) });
    }
  }

  // ---------------------------------------------------------------- download

  /** The sentence for an engine that cannot run: which key is missing, or that it is not installed. */
  private async notReadyMessage(engine: SpeechEngineProvider): Promise<string | null> {
    if (await engine.isReady()) return null;
    if (engine.kind === 'Local') return this.deps.t('Ui_RetranscriptionEngineNotInstalled');
    const name = cloudTranscriptionProvider(engine.kind).displayName;
    return this.deps.t(API_FAILURE_UI_KEYS.KeyMissing, name);
  }

  /**
   * Downloads what is missing and checks the engine is ready afterwards. A second call while one
   * runs shares the first. Cancelling is not an error. A cloud engine has nothing to
   * download: it is ready, or it fails saying which key is missing.
   *
   * `local` asks for the engine on this device whatever the settings select: Settings offers the
   * download while a cloud engine transcribes, so the user can go back to this device later.
   */
  ensureEngine(options: { readonly local?: boolean } = {}): Promise<InstallOutcomeDto> {
    const kind = options.local === true ? 'local-engine' : 'engine';
    // A transfer that was cancelled still ends on its own time; a new call waits for it and starts
    // again, so it is not handed the cancelled outcome.
    if (this.install?.cancel.cancelled) {
      return this.install.done.then(() => this.ensureEngine(options));
    }
    // Another kind of install is not this one: wait for it, then check again.
    if (this.install && this.install.kind !== kind) {
      return this.install.done.then(() => this.ensureEngine(options));
    }
    if (this.install) return this.install.done;
    const cancel = new CancelSource();
    const done = this.runInstall(cancel, async () => {
      const engine =
        options.local === true ? this.deps.runtime.local : await this.deps.runtime.engine();
      if (engine.kind !== 'Local') {
        const message = await this.notReadyMessage(engine);
        return message === null ? { status: 'ready' } : { status: 'failed', message };
      }
      await this.deps.runtime.installer.ensure((p) => {
        this.reportProgress({
          stage: p.stage,
          percent: p.percent,
          stepIndex: p.stepIndex,
          stepCount: p.stepCount,
        });
      }, cancel.signal);
      if (!this.deps.runtime.installer.isReady()) {
        return { status: 'failed', message: this.deps.t('Error_EngineNotReady') };
      }
      return { status: 'ready' };
    });
    this.install = { cancel, done, kind };
    return done;
  }

  cancelInstall(): boolean {
    if (!this.install) return false;
    this.install.cancel.cancel();
    return true;
  }

  private async runInstall(
    cancel: CancelSource,
    work: () => Promise<InstallOutcomeDto>,
  ): Promise<InstallOutcomeDto> {
    try {
      return await work();
    } catch (error) {
      if (cancel.cancelled) return { status: 'cancelled' };
      this.deps.logger.warn('engine download failed', { error: messageOf(error) });
      return { status: 'failed', message: messageOf(error) };
    } finally {
      this.installing = null;
      this.install = null;
      void this.publishStatus();
    }
  }

  private reportProgress(progress: InstallProgressDto, publish = true): void {
    this.installing = progress;
    if (publish) this.deps.broadcast(transcriptionInstallProgress, progress);
  }

  async deleteEngine(): Promise<'Deleted' | 'RuntimeInUse' | 'Incomplete'> {
    if (this.install) return 'Incomplete';
    const outcome = await this.deps.runtime.installer.deleteEngine();
    // The engine delete removes the speaker model too, so the labels go off with it.
    if (
      !this.deps.runtime.models.isDiarizationModelDownloaded() &&
      (await this.deps.settings.load()).speakerDiarizationEnabled
    ) {
      await this.deps.settings.update({ speakerDiarizationEnabled: false });
    }
    void this.publishStatus();
    return outcome;
  }

  // ---------------------------------------------------------------- settings

  async setLiveEnabled(enabled: boolean): Promise<boolean> {
    const current = await this.deps.settings.load();
    if (current.liveTranscriptionEnabled === enabled) return false;
    await this.deps.settings.update({ liveTranscriptionEnabled: enabled });
    void this.publishStatus();
    return true;
  }

  /**
   * Turning the labels on without the model downloads it first. If that fails the setting stays
   * off and the failure is returned.
   */
  async setSpeakerLabels(
    enabled: boolean,
  ): Promise<
    | { status: 'saved'; enabled: boolean }
    | { status: 'cancelled' }
    | { status: 'failed'; message: string }
  > {
    const current = await this.deps.settings.load();
    if (enabled && !this.deps.runtime.models.isDiarizationModelDownloaded()) {
      const outcome = await this.downloadSpeakerModel();
      if (outcome.status === 'cancelled') return { status: 'cancelled' };
      if (outcome.status === 'failed') return { status: 'failed', message: outcome.message };
    }
    if (current.speakerDiarizationEnabled !== enabled) {
      await this.deps.settings.update({ speakerDiarizationEnabled: enabled });
    }
    void this.publishStatus();
    return { status: 'saved', enabled };
  }

  downloadSpeakerModel(): Promise<InstallOutcomeDto> {
    if (this.install?.cancel.cancelled) {
      return this.install.done.then(() => this.downloadSpeakerModel());
    }
    if (this.install && this.install.kind !== 'speaker-model') {
      return this.install.done.then(() => this.downloadSpeakerModel());
    }
    if (this.install) return this.install.done;
    const cancel = new CancelSource();
    const done = this.runInstall(cancel, async () => {
      await this.deps.runtime.installer.ensureDiarizationModel((percent) => {
        this.reportProgress({ stage: 'speaker-model', percent, stepIndex: 0, stepCount: 1 });
      }, cancel.signal);
      return this.deps.runtime.models.isDiarizationModelDownloaded()
        ? { status: 'ready' }
        : { status: 'failed', message: this.deps.t('Error_EngineNotReady') };
    });
    this.install = { cancel, done, kind: 'speaker-model' };
    return done;
  }

  /** Removes the file and turns the labels off, so the page never promises labels it cannot make. */
  async deleteSpeakerModel(): Promise<
    { status: 'deleted' } | { status: 'failed'; message: string }
  > {
    try {
      await this.deps.runtime.models.deleteDiarizationModel();
    } catch (error) {
      return { status: 'failed', message: messageOf(error) };
    }
    await this.deps.settings.update({ speakerDiarizationEnabled: false });
    void this.publishStatus();
    return { status: 'deleted' };
  }

  // -------------------------------------------------------------- live and offline

  /** The live transcript text as it changes, for the recording module. Returns the unsubscribe. */
  onLiveUpdate(listener: (displayText: string, committedText: string) => void): () => void {
    this.liveListeners.add(listener);
    return () => {
      this.liveListeners.delete(listener);
    };
  }

  /**
   * How much of a span (engine time, ms) the microphone dominated in the running live pass, 0..1.
   * Null when no pass runs or no levels arrived yet. Type at cursor tells the user's lines by it.
   */
  liveMicDominantShare(startMs: number, endMs: number): number | null {
    return this.deps.runtime.live.micDominantShare(startMs, endMs);
  }

  /**
   * A live pass on a cloud engine stopped because the provider refused it (key, credit, model),
   * with the reason as a sentence: a refused upload of an engine that works in pieces, or a
   * refused session of one that streams. The take goes on recording; the recording module shows
   * the reason while it does. Returns the unsubscribe.
   */
  onLiveFailure(listener: (reason: string) => void): () => void {
    this.liveFailureListeners.add(listener);
    return () => {
      this.liveFailureListeners.delete(listener);
    };
  }

  /**
   * Starts the live pass for a take when Settings allows it and feeds it the mixed recording
   * frames. The recording module calls this after the capture has started.
   */
  async startLive(recordedAtMs: number | null): Promise<LiveStartResult> {
    const settings = await this.deps.settings.load();
    if (!settings.liveTranscriptionEnabled) return { active: false };
    const { live } = this.deps.runtime;
    this.lastDisplayText = '';
    this.lastLiveDraftIsFinal = false;
    this.unsubscribeUpdates?.();
    this.unsubscribeUpdates = live.onTranscriptUpdated((update) => {
      this.lastDisplayText = update.displayText;
      this.deps.broadcast(transcriptionLiveUpdate, update);
      for (const listener of [...this.liveListeners])
        listener(update.displayText, update.committedText);
    });
    try {
      await live.start({
        language: resolveTranscriptionLanguage(settings),
        recordedAtMs,
        speakerDiarization: settings.speakerDiarizationEnabled,
      });
    } catch (error) {
      this.unsubscribeUpdates();
      this.unsubscribeUpdates = null;
      throw error;
    }
    this.unsubscribeFrames?.();
    this.unsubscribeFrames = this.deps.onRecordingFrames((pcm, levels) => {
      live.pushFrame(pcm16ToFloat32(pcm), 16_000, levels);
    });
    return { active: true };
  }

  /**
   * Ends the live pass and returns the draft. If stopping fails, the text on screen is the draft
   * (blank becomes null) so the take keeps something.
   */
  async stopLive(): Promise<string | null> {
    this.unsubscribeFrames?.();
    this.unsubscribeFrames = null;
    // Updates stay subscribed while Stop drains the queue, so the last text still reaches the pane.
    this.lastLiveDraftIsFinal = false;
    try {
      const draft = await this.deps.runtime.live.stop();
      this.lastLiveDraftIsFinal = this.deps.runtime.live.lastDraftIsComplete;
      return draft;
    } catch (error) {
      this.deps.logger.warn('live transcription did not stop cleanly', { error: messageOf(error) });
      return this.lastDisplayText.trim() === '' ? null : this.lastDisplayText;
    } finally {
      this.unsubscribeUpdates?.();
      this.unsubscribeUpdates = null;
    }
  }

  /**
   * True when the draft the last `stopLive` returned is the transcript of the whole take, so the
   * pass after Stop would only upload the same audio again. Only a cloud engine whose live pass
   * transcribed every sample says so (every piece uploaded, or a streaming session that answered
   * for all it was sent); with the local engine it is always false.
   */
  get liveDraftIsFinal(): boolean {
    return this.lastLiveDraftIsFinal;
  }

  /** The offline pass over a finished WAV, with the language and speaker labels from Settings. */
  async transcribeFile(run: OfflineRun): Promise<string> {
    const settings = await this.deps.settings.load();
    return this.deps.runtime.offline.transcribe({
      audioPath: run.audioPath,
      language: resolveTranscriptionLanguage(settings),
      recordedAtMs: run.recordedAtMs,
      speakerDiarization: settings.speakerDiarizationEnabled,
      ...(run.onProgress ? { onProgress: run.onProgress } : {}),
      ...(run.cancel ? { cancel: run.cancel } : {}),
    });
  }

  // ---------------------------------------------------------------- dictation

  /**
   * Dictation's speech port: the engine selected in Settings, through the runtime's dictation
   * passes. Nothing here broadcasts or reaches the recording's live pass; the language is the
   * saved one and speaker labels are always off (dictated text has no speakers).
   */
  dictationSpeech(): DictationSpeech {
    const { runtime, settings, logger } = this.deps;
    const language = async (): Promise<string | null> =>
      resolveTranscriptionLanguage(await settings.load());
    return {
      isReady: async () => (await runtime.dictationEngine()).isReady(),
      warm: (mode) => {
        runtime.warmDictation(mode).catch((error: unknown) => {
          logger.warn('could not warm the dictation engine', { error: messageOf(error) });
        });
      },
      transcribeFile: async (audioPath, cancel) =>
        runtime.dictationOffline.transcribe({
          audioPath,
          language: await language(),
          recordedAtMs: null,
          speakerDiarization: false,
          cancel,
        }),
      startLive: async () => {
        await runtime.dictationLive.start({
          language: await language(),
          recordedAtMs: null,
          speakerDiarization: false,
        });
      },
      pushLive: (pcm) => {
        runtime.dictationLive.pushFrame(pcm16ToFloat32(pcm), 16_000);
      },
      stopLive: () => runtime.dictationLive.stop(),
      onLiveCommitted: (listener) =>
        runtime.dictationLive.onTranscriptUpdated((update) => {
          listener(update.committedText);
        }),
    };
  }

  // ---------------------------------------------------------- re-transcription

  get retranscription(): MeetingRetranscriptionRunner['current'] {
    return this.runner.current;
  }

  /** The run state plus the kept results of finished runs. */
  retranscriptionSnapshot(): MeetingRetranscriptionRunner['current'] & {
    readonly lastResults: RetranscriptionResult[];
  } {
    return { ...this.runner.current, lastResults: [...this.runner.lastResults] };
  }

  dismissRetranscription(meetingId: string): void {
    this.runner.dismiss(meetingId);
  }

  async retranscriptionAvailability(meetingId: string): Promise<RetranscriptionAvailability> {
    const record = await this.deps.meetings.get(meetingId);
    return evaluateRetranscription(
      record,
      this.deps.busy.isBusy(meetingId) ||
        this.runner.current.isRunning ||
        (this.deps.isCaptureActive?.() ?? false),
      this.deps.fileExists,
    );
  }

  /** Resolves when the run has ended; its result arrives as an event. */
  async startRetranscription(
    meetingId: string,
  ): Promise<
    | { started: true; reason: null }
    | { started: false; reason: 'NoAudio' | 'Busy' | 'AlreadyRunning' | 'NotFound' }
  > {
    const record = await this.deps.meetings.get(meetingId);
    if (record === null) return { started: false, reason: 'NotFound' };
    if (this.runner.current.isRunning) return { started: false, reason: 'AlreadyRunning' };
    const availability = evaluateRetranscription(
      record,
      this.deps.busy.isBusy(meetingId) || (this.deps.isCaptureActive?.() ?? false),
      this.deps.fileExists,
    );
    if (availability !== 'Available') return { started: false, reason: availability };
    void this.runner.start(record);
    return { started: true, reason: null };
  }

  cancelRetranscription(): void {
    this.runner.cancel();
  }

  /**
   * The part of the recording pipeline this module can run alone: the offline pass replaces the
   * transcript of the saved meeting, with the Ended header and the old stars. Until the offline
   * pass has text the saved transcript is untouched. Summaries are the summary
   * module's, so a run ends as `TranscriptOnly`.
   */
  private pipeline(): RetranscriptionPipeline {
    return {
      run: async (request, callbacks, cancel) => {
        let saved: boolean;
        try {
          saved = await this.replaceTranscript(request, callbacks, cancel);
        } catch (error) {
          if (error instanceof TranscriptionCancelledError || cancel.cancelled) throw error;
          // Any other failure before the new transcript is saved (121).
          callbacks.onFinished(this.deps.t('Error_ProcessRecording', messageOf(error)));
          return;
        }
        if (!saved || cancel.cancelled || this.deps.summarize === undefined) return;
        // No summary provider chosen: the run ends with the transcript only.
        const provider = (await this.deps.settings.load()).selectedSummaryProvider;
        if (provider === null || provider.trim() === '') return;
        callbacks.onStatus(this.deps.t('Status_GeneratingSummary'));
        let summary: Awaited<ReturnType<NonNullable<typeof this.deps.summarize>>>;
        try {
          summary = await this.deps.summarize(request, cancel);
        } catch (error) {
          // The new transcript is already saved: a throw here is a failed summary, not a failed run (121).
          callbacks.onSummaryFailedAfterTranscriptSaved(
            error instanceof Error ? error.message : String(error),
          );
          return;
        }
        if (summary.status === 'completed') {
          callbacks.onMeetingCompleted();
          this.deps.onMeetingChanged(request.meetingId);
        } else if (summary.status === 'failed') {
          callbacks.onSummaryFailedAfterTranscriptSaved(summary.message);
        }
      },
    };
  }

  private async replaceTranscript(
    request: RecordingPipelineRequest,
    callbacks: RetranscriptionPipelineCallbacks,
    cancel: CancelSignal,
  ): Promise<boolean> {
    const { t } = this.deps;
    const notReady = await this.notReadyMessage(await this.deps.runtime.engine());
    if (notReady !== null) {
      callbacks.onFinished(notReady);
      return false;
    }
    const recordedAt = parseOffsetDate(request.recordedAt)?.ms ?? null;
    const endedAt =
      request.endedAt === null ? null : (parseOffsetDate(request.endedAt)?.ms ?? null);
    let text: string;
    try {
      text = await this.transcribeFile({
        audioPath: request.audioFilePath,
        recordedAtMs: recordedAt,
        cancel,
        onProgress: (percent) => {
          callbacks.onStatus(t('Status_TranscribingPercent', percent));
        },
      });
    } catch (error) {
      if (error instanceof TranscriptionCancelledError || cancel.cancelled) throw error;
      // A cloud engine fails with an API failure, which has its own sentence. Anything else (the
      // engine on this PC, the audio file) keeps its own message, as before cloud engines existed.
      const detail = isApiProviderError(error)
        ? (this.deps.formatFailure ?? messageOf)(error)
        : messageOf(error);
      callbacks.onFinished(t('Error_TranscriptionFailedAudioKept', detail));
      return false;
    }
    if (text.trim() === '') {
      callbacks.onFinished(t('Error_NoTranscript'));
      return false;
    }
    const transcript = applyHighlights(
      ensureEndedHeader(text, recordedAt, endedAt),
      request.highlightsMs,
    );
    // Read and write inside the per-meeting queue so a notes save cannot slip in between.
    const write = async (): Promise<boolean> => {
      const current = await this.deps.meetings.get(request.meetingId);
      if (current === null) return false;
      await this.deps.meetings.save({ ...current, transcript });
      return true;
    };
    const saved = this.deps.queue
      ? await this.deps.queue.run(request.meetingId, write)
      : await write();
    if (!saved) {
      callbacks.onFinished(t('Error_NoTranscript'));
      return false;
    }
    callbacks.onMeetingSaved(request.meetingId);
    return true;
  }
}
