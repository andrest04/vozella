// Composition root of the main process. Everything is wired here and nowhere else.
import { hasAudioBytes } from './audio-file';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';
import {
  libraryChanged,
  recordingCloseRequest,
  recordingStateChanged,
  settingsMeetingPopupChanged,
  workspaceCallPromptClosed,
  type AppInfo,
  type EventChannel,
  type PayloadInputOf,
  type ThemePreference,
} from '@vozella/contracts';
import { MeetingBusyRegistry, readEngineChoices, Workspace } from '@vozella/core';
import {
  JsonWindowStateStore,
  createNativePorts,
  loadNativeAddon,
  createThreadedDocumentExtractor,
  ForbiddenDataRootError,
  LibraryRuntime,
  liveRepository,
  readWavDurationSeconds,
  recoverCrashedRecordings,
  RotatingFileLogger,
  SystemClock,
  type RunMode,
} from '@vozella/platform';
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  globalShortcut,
  ipcMain,
  Menu,
  nativeImage,
  nativeTheme,
  net,
  protocol,
  safeStorage,
  screen,
  session,
  shell,
  Tray,
} from 'electron';
import { composeApiKeys } from './api-keys/compose-api-keys';
import { resolveAppVersion } from './bootstrap/app-version';
import { builtDevVersion } from './bootstrap/dev-version';
import {
  bootstrapDataRoots,
  resolveGuardInput,
  type BootstrappedPaths,
} from './bootstrap/data-roots';
import { isFakeNative, resolveRunMode } from './bootstrap/run-mode';
import {
  acquireSingleInstance,
  RELAUNCH_ARG,
  relaunchApp,
  sleepSync,
} from './bootstrap/single-instance';
import { installGlobalErrorHandling } from './errors/global-errors';
import { LocaleState, resolveStartupLanguage } from './i18n/locale-state';
import { mainCatalogs } from './i18n/main-catalogs';
import { registerHandlers } from './ipc/handlers';
import type { IpcServerDeps } from './ipc/ipc-server';
import { createFlagFileScanner, fakeCallFlagPath } from './detection/fake-call-scanner';
import { MeetingDetectionController } from './detection/meeting-detection-controller';
import { createPopupHandle } from './detection/popup-handle';
import { composePill, composePillHandlers } from './live-copilot/compose-pill';
import type { PillController } from './live-copilot/pill-controller';
import { registerMeetingPromptHandlers } from './ipc/meeting-prompt-handlers';
import { AudioController } from './audio/audio-controller';
import { registerAudioHandlers } from './ipc/audio-handlers';
import { composeChat } from './chat/compose-chat';
import {
  changesDictation,
  composeDictation,
  refreshDictationSettings,
} from './dictation/compose-dictation';
import { dictationInjector } from './dictation/dictation-injector';
import { installDictationProbe } from './dictation/dictation-probe';
import type { DictationShortcuts } from './dictation/dictation-shortcuts';
import { dictationKeys } from './dictation/test-mode-shortcuts';
import { composeProjects } from './projects/compose-projects';
import { composeSettings } from './settings/compose-settings';
import { composeSummaries } from './summaries/compose-summaries';
import { composeTranscription } from './transcription/compose-transcription';
import { changesTranscriptionEngine } from './transcription/transcription-controller';
import { composeUpdates } from './updates/compose-updates';
import { createElectronUpdaterPort } from './updates/electron-updater-port';
import { AsrWorkerHost } from './workers/asr-worker-host';
import { createAppIconProvider } from './audio/app-icon';
import { RecordingTakes } from './audio/recording-take';
import { composeRecording } from './recording/compose-recording';
import { createYouTubeAudio } from './recording/youtube-import';
import { CloseGuard, RendererCloseDialogs } from './recording/close-guard';
import { ExitFlow } from './bootstrap/exit-flow';
import { StartupSequence } from './bootstrap/startup-sequence';
import {
  createRecordingEntryPoints,
  registerRecordingBusyProbe,
  startTakeNotesRequests,
} from './recording/entry-points';
import { registerRecordingHandlers } from './ipc/recording-handlers';
import { LiveAsk, type LiveChatContext } from './recording/live-ask-handlers';
import { bridgeWorkspace, registerLibraryHandlers } from './ipc/library-handlers';
import { sendEvent } from './ipc/ipc-server';
import { registerSettingsHandlers } from './ipc/settings-handlers';
import { buildCsp } from './security/csp';
import { mimeTypeFor, resolveAppAssetPath } from './security/app-protocol';
import { parseMediaId, serveMeetingAudio } from './security/media-route';
import { hardenSession, hardenWebContents } from './security/harden';
import {
  APP_SCHEME,
  isTrustedIpcSender,
  type IpcEventLike,
  type TrustedOrigins,
} from './security/trusted-origin';
import { RecordingHandoff } from './recording/recording-handoff';
import { AppTray } from './tray/app-tray';
import { trayMenuTemplate, trayRecordingState, type TrayActionId } from './tray/tray-model';
import { installShellProbe } from './bootstrap/shell-probe';
import { activateMainWindow } from './windows/activate-main-window';
import { resolveIconPath } from './windows/app-icon-path';
import { createMainWindow } from './windows/main-window';
import { electronLoginItem } from './open-at-login/electron-login-item';
import {
  HIDDEN_LAUNCH_ARG,
  isHiddenLaunch,
  OpenAtLogin,
  showMainWindowOnReady,
} from './open-at-login/open-at-login';
import { launchedByStore, storeLoginItem } from './open-at-login/store-login-item';
import { loadWindowPlacement, trackWindowState } from './windows/window-state';
import { createDictationOverlayWindow } from './windows/dictation-overlay-window';
import { createMeetingPromptWindow } from './windows/meeting-prompt-window';
import {
  titleBarOverlayFor,
  windowBackground,
  type ResolvedTheme,
} from './windows/title-bar-theme';
import { windowDialogs } from './window-dialogs';
import { AudioWorkerHost } from './workers/audio-worker-host';
import { forkUtilityWorker } from './workers/electron-worker-process';
import { resolveNativeAddonPath } from './workers/native-addon-path';

// Must run before ready: the renderer is served from a privileged custom scheme.
protocol.registerSchemesAsPrivileged([
  {
    scheme: APP_SCHEME,
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true },
  },
]);

function main(): void {
  const mode: RunMode = resolveRunMode(app.isPackaged, process.env);

  let paths: BootstrappedPaths;
  try {
    paths = bootstrapDataRoots(app, mode, process.env);
  } catch (error) {
    // The guard refused the data root, or it cannot be created. Nothing else may run.
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`Vozella cannot start: ${message}\n`);
    if (mode !== 'test' && !(error instanceof ForbiddenDataRootError && mode === 'development')) {
      dialog.showErrorBox('Vozella cannot start', message);
    }
    app.exit(2);
    return;
  }

  const logger = new RotatingFileLogger({
    dir: paths.logsDir,
    fileName: 'main.log',
    scope: 'main',
    onWriteError: (error) => {
      process.stderr.write(`log write failed: ${String(error)}\n`);
    },
  });

  installGlobalErrorHandling(process, {
    logger,
    showFatal: (title, detail) => {
      if (mode !== 'test') dialog.showErrorBox(title, detail);
    },
    exit: (code) => app.exit(code),
  });

  // Startup steps are named, logged and shown once when one fails. The language is only
  // known after its own step, so a failure before that is worded in English.
  let startupLocale: { t: (key: string, ...args: string[]) => string } | undefined;
  const startup = new StartupSequence({
    logger,
    automated: mode === 'test',
    showError: (message) => {
      dialog.showErrorBox(message.title, message.content);
    },
    describeFailure: (_step, detail) => ({
      title: startupLocale?.t('Ui_StartupFailedTitle') ?? 'Vozella could not finish starting',
      content:
        startupLocale?.t('Ui_StartupFailedContent', detail) ??
        `Something went wrong while starting: ${detail}. Some features may not work. The details are in the log file.`,
    }),
    exit: (code) => app.exit(code),
  });

  if (
    !acquireSingleInstance({
      requestLock: () => app.requestSingleInstanceLock(),
      relaunched: process.argv.includes(RELAUNCH_ARG),
      sleep: sleepSync,
    })
  ) {
    logger.info('another instance is running, quitting');
    app.exit(0);
    return;
  }

  // An unpackaged run shows the last tag, the commits since it and the sha (About, logs).
  const packageVersion = resolveAppVersion(__dirname, '1.0.0.0');
  const appVersion = app.isPackaged ? packageVersion : (builtDevVersion() ?? packageVersion);
  const fakeNative = isFakeNative(process.env);
  const devServerUrl = app.isPackaged ? undefined : process.env.ELECTRON_RENDERER_URL;
  const trusted: TrustedOrigins = {
    devServerOrigin: devServerUrl ? new URL(devServerUrl).origin : undefined,
  };
  const windowIds = new Set<number>();
  let mainWindow: BrowserWindow | undefined;
  /** The live copilot pill; made with the main window and closed with it. */
  let pill: PillController | undefined;
  /** Dictation; made with the transcription, its shortcut is held whenever it is on. */
  let dictation: DictationShortcuts | undefined;
  /** File dialogs parented to the main window while it exists. */
  const dialogs = windowDialogs(() => mainWindow);
  /** Every request channel checks its sender against the app's own windows first. */
  const ipcServer: IpcServerDeps = {
    ipc: ipcMain,
    logger,
    isTrusted: (event: IpcEventLike) => isTrustedIpcSender(event, windowIds, trusted),
  };

  logger.info('starting', {
    version: app.getVersion(),
    electron: process.versions.electron,
    mode,
    packaged: app.isPackaged,
    fakeNative,
    dataRootSource: paths.source,
  });

  const nativeAddonPath = resolveNativeAddonPath({
    isPackaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
    mainDir: __dirname,
    platform: process.platform,
    arch: process.arch,
  });

  const audio = new AudioWorkerHost({
    logger: logger.child('audio'),
    spawn: () =>
      forkUtilityWorker({
        name: 'audio',
        modulePath: path.join(__dirname, 'workers', 'audio.js'),
        env: {
          VOZELLA_FAKE_NATIVE: fakeNative ? '1' : '0',
          VOZELLA_NATIVE_ADDON: nativeAddonPath,
          VOZELLA_MAIN_PID: String(process.pid),
        },
        logger: logger.child('audio'),
      }),
  });

  const asr = new AsrWorkerHost({
    logger: logger.child('asr'),
    spawn: () =>
      forkUtilityWorker({
        name: 'asr',
        modulePath: path.join(__dirname, 'workers', 'asr.js'),
        env: {},
        logger: logger.child('asr'),
      }),
  });

  // A second launch brings the first window forward. Its arguments are accepted and ignored
  // Nothing in the app acts on a command line.
  app.on('second-instance', () => {
    activateMainWindow(mainWindow);
  });

  app.on('web-contents-created', (_event, contents) => {
    hardenWebContents(
      contents,
      trusted,
      (kind, url) => {
        logger.warn('blocked', { kind, url });
      },
      (url) => {
        // The fake native build records nothing and opens nothing.
        if (!fakeNative) void shell.openExternal(url);
      },
    );
    // A page that never loads (or a broken preload) leaves an empty window; say why in the log.
    contents.on('did-fail-load', (_e, errorCode, errorDescription, url, isMainFrame) => {
      // -3 is ERR_ABORTED: a navigation replaced by another one, not a failure.
      if (isMainFrame && errorCode !== -3) {
        logger.error('page failed to load', { errorCode, errorDescription, url });
      }
    });
    contents.on('preload-error', (_e, preloadPath, error) => {
      logger.error('preload failed', { preloadPath, message: error.message });
    });
  });

  app.on('render-process-gone', (_event, contents, details) => {
    logger.error('renderer process gone', { reason: details.reason, exitCode: details.exitCode });
    abandonCloseDialogs();
    if (details.reason !== 'clean-exit' && !contents.isDestroyed()) contents.reload();
  });
  app.on('child-process-gone', (_event, details) => {
    logger.error('child process gone', { type: details.type, reason: details.reason });
  });

  app.on('window-all-closed', () => {
    app.quit();
  });

  // Set once the handlers exist; a quit waits for the writes they hold.
  let libraryWrites: { settled: () => Promise<void> } | undefined;
  let quitting = false;
  // Close protection (165): the exit gates (recording first) decide before anything shuts down.
  let mayExit: () => Promise<boolean> = () => Promise.resolve(true);
  // Settles close dialogs nobody can answer any more (renderer reload or crash).
  let abandonCloseDialogs: () => void = () => undefined;
  const exitFlow = new ExitFlow({
    mayExit: () => mayExit(),
    quit: () => {
      app.quit();
    },
    closeWindow: () => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.close();
    },
    logger: logger.child('recording'),
  });
  // Things that must stop on a real quit. `before-quit` also fires when the gate then says keep
  // open, so nothing that a recording needs may be stopped from a bare listener.
  const onExit: (() => void)[] = [];
  const stopOnExit = (stop: () => void): void => {
    onExit.push(stop);
  };
  app.on('before-quit', (event) => {
    if (quitting) return;
    if (!exitFlow.beforeQuit(event)) return;
    quitting = true;
    event.preventDefault();
    for (const stop of onExit) {
      try {
        stop();
      } catch (error) {
        logger.error('stop on quit failed', { error: String(error) });
      }
    }
    void Promise.race([
      libraryWrites?.settled() ?? Promise.resolve(),
      new Promise<void>((resolve) => setTimeout(resolve, 3000)),
    ])
      .then(() => audio.dispose())
      .then(() => asr.dispose())
      .catch((error: unknown) => {
        logger.error('audio worker dispose failed', { error });
      })
      .finally(() => {
        logger.info('quit');
        app.quit();
      });
  });

  const info = (): AppInfo => ({
    name: app.getName(),
    version: appVersion,
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node,
    platform: process.platform,
    arch: process.arch,
    isPackaged: app.isPackaged,
    fakeNative,
    dataRoot: {
      appData: paths.appData,
      meetings: paths.meetings,
      source: paths.source,
    },
  });

  // Library storage: the busy registry is where the recording and re-transcription modules
  // report meetings they hold; the workspace is the app-lifetime hub.
  const busy = new MeetingBusyRegistry();
  const workspace = new Workspace();
  // PDF, Word and PowerPoint text is extracted in a worker thread, never on this one. Chat
  // attachments and project context files share the one extractor.
  const extractor = createThreadedDocumentExtractor(
    () => new Worker(path.join(__dirname, 'workers', 'extract.js')),
  );
  const library = new LibraryRuntime({
    mode,
    roots: paths,
    guard: resolveGuardInput(app, process.env),
    logger: logger.child('library'),
    clock: new SystemClock(),
    newId: () => randomUUID(),
    busy,
    extractor,
    openPath: (target) => shell.openPath(target),
    pickFolder: async (defaultPath) => {
      const result = await dialogs.showOpenDialog({
        defaultPath,
        properties: ['openDirectory', 'createDirectory'],
      });
      return result.canceled ? null : (result.filePaths[0] ?? null);
    },
    version: appVersion,
    // The fake-native build never touches the real Recycle Bin.
    ...(fakeNative ? {} : { discard: (path: string) => shell.trashItem(path) }),
    onChanged: (reason) => {
      broadcast(libraryChanged, { reason });
    },
    onSettingsDamaged: (info) => {
      settings.notices.add({ kind: 'settings-recovered', keptAs: info.keptAs });
    },
  });

  // Whether the llama runtime in use offloads to the GPU, for the model fit ratings and the
  // "Recommended for your PC" pick. Unknown until the summary runtime picks a backend below.
  let llamaGpuOffload: () => boolean | undefined = () => undefined;

  // The one API key store (BYOK): encrypted with safeStorage under the app data root, in memory
  // in the fake native build. Summaries, recording readiness and the key channels share it.
  const apiKeys = composeApiKeys({
    fakeNative,
    appDataDirectory: paths.appData,
    cipher: safeStorage,
  });

  // Machine probes and Settings page services. In the fake native build the machine, the CLIs,
  // the model downloads are doubles, so nothing touches the network.
  const { hardware, summaryModels, summaryCli, settings } = composeSettings({
    fakeNative,
    env: process.env,
    activeGpuOffload: () => llamaGpuOffload(),
    apiKeys,
    store: library.settings,
    appDataDirectory: paths.appData,
    osLanguages: () => app.getPreferredSystemLanguages(),
    // The new process starts as this one exits; it waits for the single instance lock.
    relaunch: () => {
      relaunchApp({
        argv: process.argv,
        relaunch: (options) => {
          app.relaunch(options);
        },
        quit: () => {
          // The restart already asked the exit gates: its quit does not ask again (99).
          exitFlow.approve();
          app.quit();
        },
        defer: (run) => {
          setImmediate(run);
        },
      });
    },
    broadcast,
  });

  /** The addon for the startup task, loaded only in a Store install. */
  const loadStoreAddon = () =>
    // A real require, so the bundler leaves the .node load to runtime.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    loadNativeAddon(nativeAddonPath, (file) => require(file) as unknown);

  /** The kill-on-close job that leaves no llama-server behind. Without it the sidecar watchdog runs. */
  function loadProcessJob() {
    try {
      return createNativePorts({
        fake: false,
        addonPath: nativeAddonPath,
        // A real require, so the bundler leaves the .node load to runtime.
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        load: (file) => require(file) as unknown,
      }).processJob;
    } catch (error) {
      logger.warn('native process job unavailable; using the watchdog', { error: String(error) });
      return undefined;
    }
  }

  function broadcast<C extends EventChannel>(channel: C, payload: PayloadInputOf<C>): void {
    for (const window of BrowserWindow.getAllWindows()) {
      sendEvent(window.webContents, channel, payload);
    }
    // The pill follows the recording: its visibility rule and the start handoff.
    if (channel.name === recordingStateChanged.name) {
      const state = payload as PayloadInputOf<typeof recordingStateChanged>;
      pill?.onRecordingState(state.isRecording);
    }
  }

  let detection: MeetingDetectionController | undefined;
  function startMeetingDetection(): MeetingDetectionController {
    const ports = fakeNative
      ? createNativePorts({ fake: true })
      : createNativePorts({
          fake: false,
          addonPath: nativeAddonPath,
          // A real require, so rolldown leaves the .node load to runtime.
          // eslint-disable-next-line @typescript-eslint/no-require-imports
          load: (addon) => require(addon) as unknown,
          onError: (error) => {
            logger.warn('window scan failed', { error: error.message });
          },
        });
    const callFlag = fakeCallFlagPath(process.env, mode === 'test');
    const controller = new MeetingDetectionController({
      scanner: callFlag ? createFlagFileScanner(callFlag) : ports.windowScan,
      workspace,
      settings: library.settings,
      popup: createPopupHandle(
        createMeetingPromptWindow(
          () => mainWindow ?? null,
          devServerUrl ? new URL('/meeting-prompt.html', devServerUrl).toString() : undefined,
        ),
        (webContentsId) => windowIds.add(webContentsId),
      ),
      getMainWindow: () => (mainWindow && !mainWindow.isDestroyed() ? mainWindow : null),
      scheduler: {
        setInterval: (callback, ms) => {
          const timer = setInterval(callback, ms);
          return () => {
            clearInterval(timer);
          };
        },
      },
      setTimeout: (callback, ms) => {
        const timer = setTimeout(callback, ms);
        return () => {
          clearTimeout(timer);
        };
      },
      broadcastPopupSetting: (enabled) => {
        broadcast(settingsMeetingPopupChanged, { enabled });
      },
      broadcastCallPromptClosed: (reason) => {
        broadcast(workspaceCallPromptClosed, { reason });
      },
      logger: logger.child('detection'),
    });
    controller.start();
    stopOnExit(() => {
      controller.dispose();
    });
    return controller;
  }

  const resolvedTheme = (): ResolvedTheme => (nativeTheme.shouldUseDarkColors ? 'dark' : 'light');

  /** Applies the user's choice to nativeTheme (so prefers-color-scheme follows) and the chrome. */
  const setThemePreference = (preference: ThemePreference): ResolvedTheme => {
    nativeTheme.themeSource = preference;
    return resolvedTheme();
  };
  nativeTheme.on('updated', () => {
    const theme = resolvedTheme();
    // Only the main window: the frameless call popup has no title bar overlay and is always dark.
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.setTitleBarOverlay(titleBarOverlayFor(theme));
      mainWindow.setBackgroundColor(windowBackground(theme));
    }
  });

  void app
    .whenReady()
    .then(async () => {
      // No menu bar. The default menu would bind Ctrl+R to a page reload and
      // open the dev tools, which collides with Ctrl+R on the Record page.
      Menu.setApplicationMenu(null);
      serveRendererFromAppScheme(async (id) => {
        // The audio path comes only from the repository record of the meeting.
        try {
          return (await library.meetings.get(id))?.audioFilePath ?? null;
        } catch {
          return null;
        }
      });
      settings.warmUp();
      hardenSession(session.defaultSession, { devServerOrigin: trusted.devServerOrigin });

      // The library runtime runs the migrations. A throw is a failed step; a migration error it
      // survived is `startupError`, shown after the window is visible.
      await startup.run('migrations', () => library.start());
      await startup.run('events', () => {
        bridgeWorkspace(workspace, broadcast);
      });

      // A crash or a kill leaves a recording with an unwritten header. Fix those now, in the
      // background, so every later reader (duration, playback, transcription) can open them.
      void recoverCrashedRecordings(paths.meetings)
        .then((report) => {
          if (report.repaired.length > 0 || report.failed.length > 0) {
            logger.info('recovered crashed recordings', {
              repaired: report.repaired.length,
              failed: report.failed.length,
            });
          }
        })
        .catch((error: unknown) => {
          logger.warn('could not scan for crashed recordings', { error: String(error) });
        });

      // The language of the app is applied before any window exists.
      const language = await startup.run('language', () =>
        resolveStartupLanguage(
          () => library.settings.load(),
          app.getPreferredSystemLanguages(),
          (error) => {
            logger.warn('could not read the saved app language; using the OS language', { error });
          },
        ),
      );
      const locale = new LocaleState(
        language.ok ? language.value : { tag: 'en-US', saved: false },
        mainCatalogs,
        (key, requested, fallback) => {
          logger.warn('missing string', { key, locale: requested, fallback });
        },
      );
      startupLocale = locale;
      // A migration error the library survived is shown by the window itself (StartupNotice),
      // read from library.getLocation once the page is up, so no native dialog duplicates it.
      logger.info('app language', { tag: locale.tag, saved: locale.saved });

      // Open at login: the OS entry follows the setting, restored here and rewritten on a toggle.
      const openAtLogin = new OpenAtLogin({
        port: process.windowsStore ? storeLoginItem(loadStoreAddon) : electronLoginItem(app),
        packaged: app.isPackaged,
        logger: logger.child('open-at-login'),
      });
      void library.settings
        .load()
        .then((saved) => {
          void openAtLogin.reconcile(saved.openAtLogin);
        })
        .catch((error: unknown) => {
          logger.warn('could not read the open at login setting', { error: String(error) });
        });

      registerHandlers({
        logger,
        info,
        setThemePreference,
        nativeSelfTest: () => audio.ping(),
        server: ipcServer,
      });
      registerSettingsHandlers({
        server: ipcServer,
        runtime: settings,
        locale,
        broadcast,
        onSummaryProviderSaved: () => liveAsk.refreshWebSupport(),
        // A cloud transcription engine is ready only with its key: the Record gate, the live
        // switch and the Settings section follow a saved or removed key without a restart.
        onApiKeyChanged: () => void transcriptionController.refreshStatus(),
      });
      libraryWrites = registerLibraryHandlers({
        server: ipcServer,
        runtime: library,
        workspace,
        broadcast,
        onSettingsSaved: (patch) => {
          if (changesTranscriptionEngine(patch)) void transcriptionController.refreshStatus();
          if (typeof patch.openAtLogin === 'boolean') void openAtLogin.apply(patch.openAtLogin);
          if (dictation && changesDictation(patch)) {
            refreshDictationSettings(dictation, logger.child('dictation'));
          }
        },
      });

      composeProjects({
        library,
        workspace,
        broadcast,
        server: ipcServer,
        dialogs,
        logger: logger.child('projects'),
        filterName: locale.t('Ui_ChatAttachFilter'),
      });

      // Audio capture: the recording module takes `audioController` to start and stop recordings.
      const audioController = new AudioController({
        host: audio,
        settings: library.settings,
        broadcast,
        logger: logger.child('audio'),
        scheduler: {
          every: (ms, task) => {
            const timer = setInterval(task, ms);
            return () => {
              clearInterval(timer);
            };
          },
        },
      });
      const recordingTakes = new RecordingTakes({
        controller: audioController,
        inboxDirectory: () => library.paths.inboxDirectory,
        nowMs: () => Date.now(),
        wavDurationSeconds: readWavDurationSeconds,
        logger: logger.child('recording'),
        // The call popup stays away while a take runs.
        onCaptureActive: (active) => {
          workspace.setCaptureActive(active);
        },
        // The transcription controller is built below; the take only calls it later.
        live: {
          start: (recordedAtMs) => transcriptionController.startLive(recordedAtMs),
          stop: () => transcriptionController.stopLive(),
        },
      });
      registerAudioHandlers({
        server: ipcServer,
        controller: audioController,
        takes: recordingTakes,
        appIcon: createAppIconProvider((exePath) => app.getFileIcon(exePath, { size: 'normal' })),
        pickAudioFile: async (extensions) => {
          const result = await dialogs.showOpenDialog({
            defaultPath: app.getPath('downloads'),
            properties: ['openFile'],
            filters: [{ name: 'Audio', extensions: extensions.map((e) => e.replace('.', '')) }],
          });
          return result.canceled ? null : (result.filePaths[0] ?? null);
        },
      });
      stopOnExit(() => {
        audioController.dispose();
      });

      const summaries = composeSummaries({
        library,
        hardware,
        models: summaryModels,
        cli: summaryCli,
        apiKeys,
        settingsModels: settings.models,
        llamaRoot: path.join(paths.appData, 'LlamaRuntime'),
        fakeNative,
        env: process.env,
        loadProcessJob,
        publishGpuOffload: (read) => {
          llamaGpuOffload = read;
        },
        activeGpuOffload: () => llamaGpuOffload(),
        busy,
        projectContext: liveRepository(() => library.projectContext),
        workspace,
        broadcast,
        logger: logger.child('summaries'),
        translate: (key, ...args) => locale.t(key, ...args),
        server: ipcServer,
        dialogs,
        documentsDirectory: () => app.getPath('documents'),
        writeClipboard: (text) => {
          return clipboard.writeText(text);
        },
        stopOnExit,
        onWillQuit: (run) => {
          app.on('will-quit', run);
        },
      });
      const summaryRuntime = summaries.runtime;

      // The live ask is built with the recording below; until then Live has no digest to add.
      let liveChatContext: () => LiveChatContext = () => ({
        digest: null,
        title: null,
        notes: null,
        projectId: null,
      });
      const { service: chatService } = composeChat({
        library,
        resolver: summaryRuntime.resolver,
        // The model picker's engines: settings, the CLI probe, the key store and the model files
        // on disk. No hardware detection (that is the Settings page's job).
        engineChoices: () =>
          readEngineChoices({
            store: library.settings,
            cli: summaryCli,
            apiKeys,
            models: settings.models,
          }),
        logger: logger.child('chat'),
        translate: (key, ...args) => locale.t(key, ...args),
        uiLanguage: () => locale.tag,
        liveContext: () => liveChatContext(),
        broadcast,
        server: ipcServer,
        dialogs,
        tempDirectory: () => app.getPath('temp'),
        documentsDirectory: () => app.getPath('documents'),
        extractor,
        projectContext: liveRepository(() => library.projectContext),
        threads: liveRepository(() => library.chatThreads),
        writeClipboard: (text) => {
          return clipboard.writeText(text);
        },
        openExternal: (url) => {
          if (!fakeNative) return shell.openExternal(url);
          // E2E double: nothing opens; the address is appended to a file the spec can read.
          const log = process.env.VOZELLA_FAKE_OPENED_LOG;
          if (log)
            fs.appendFileSync(
              log,
              `${url}
`,
            );
          return Promise.resolve();
        },
        promptLogFile: fakeNative ? process.env.VOZELLA_FAKE_CHAT_PROMPT_LOG : undefined,
      });

      const transcriptionController = composeTranscription({
        library,
        asr,
        fakeNative,
        env: process.env,
        apiKeys,
        hardware,
        audio,
        busy,
        workspace,
        broadcast,
        logger: logger.child('transcription'),
        translate: (key, ...args) => locale.t(key, ...args),
        fileExists: (file) => hasAudioBytes(file),
        queue: summaries.patchQueue,
        summarize: (request, cancel) => summaries.controller.summarizeForPipeline(request, cancel),
        formatFailure: (error) => summaries.controller.formatError(error),
        reveal: (file) => {
          shell.showItemInFolder(file);
        },
        server: ipcServer,
        stopOnExit,
      });

      // Dictation: the shortcut, watched whenever dictation is on (no recording needed), captures
      // the chosen source and types the text into the field in front. The native key hook reports
      // press and release (hold to talk); the global shortcut stands in when it cannot. An
      // automated run installs no hook and keeps the shortcut and Esc in memory (a probe plays
      // them) unless a spec sets VOZELLA_E2E_DICTATION_SHORTCUT=1, so a test never takes them
      // from the desktop.
      const injector = dictationInjector({
        fakeNative,
        loadInjector: () =>
          createNativePorts({
            fake: false,
            addonPath: nativeAddonPath,
            // A real require, so the bundler leaves the .node load to runtime.
            // eslint-disable-next-line @typescript-eslint/no-require-imports
            load: (file) => require(file) as unknown,
          }).textInjector,
        logger: logger.child('dictation'),
      });
      // Test mode only: the e2e reads what the fake injector typed and moves its foreground.
      if (mode === 'test') installDictationProbe(injector);
      const keys = dictationKeys({
        mode,
        env: process.env,
        os: globalShortcut,
        fakeNative,
        loadHoldKey: () =>
          createNativePorts({
            fake: false,
            addonPath: nativeAddonPath,
            // A real require, so the bundler leaves the .node load to runtime.
            // eslint-disable-next-line @typescript-eslint/no-require-imports
            load: (file) => require(file) as unknown,
            onError: (error) => {
              logger.child('dictation').warn('dictation key hook failed', { error: error.message });
            },
          }).holdKey,
        logger: logger.child('dictation'),
      });
      dictation = composeDictation({
        audio,
        transcription: transcriptionController,
        injector,
        settings: library.settings,
        shortcuts: keys.shortcuts,
        holdKey: keys.holdKey,
        clipsDirectory: path.join(library.paths.rootDirectory, 'Dictation'),
        broadcast,
        logger: logger.child('dictation'),
        server: ipcServer,
        stopOnExit,
        // A non-focusable capsule at the bottom of the screen while a dictation runs.
        overlay: createDictationOverlayWindow(
          (webContentsId) => windowIds.add(webContentsId),
          devServerUrl ? new URL('/dictation-overlay.html', devServerUrl).toString() : undefined,
        ),
      });

      // Recording: the service owns a take from Record to the saved summary.
      const liveAsk = new LiveAsk({
        settings: library.settings,
        resolver: summaryRuntime.resolver,
        recording: () => recording.liveAskContext,
        projectContext: liveRepository(() => library.projectContext),
        logger: logger.child('live-ask'),
        broadcast,
        // The engine setup link of a "no engine" answer: the same restore and focus as the pill's
        // Open Vozella button, then the main window opens Settings on the summary engines.
        showMainWindow: () => activateMainWindow(mainWindow),
        formatFailure: (error) => summaries.controller.formatError(error),
        nowMs: () => Date.now(),
        // The rolling digest never loads the local model; it runs only when it is already up, and
        // skips its update while a local chat answer streams, so the two never share the model.
        localModelLoaded: () =>
          summaryRuntime.host.loadedModelPath !== undefined && !chatService.localAnswerInFlight,
      });
      liveChatContext = () => liveAsk.chatContext();
      const recording = composeRecording({
        liveAsk: liveAsk.hooks,
        library,
        controller: audioController,
        takes: recordingTakes,
        transcription: transcriptionController,
        summaryService: summaries.service,
        resolver: summaryRuntime.resolver,
        summaryModels,
        cli: summaryCli,
        apiKeys,
        settings: library.settings,
        projectContext: liveRepository(() => library.projectContext),
        workspace,
        broadcast,
        logger: logger.child('recording'),
        translate: (key, ...args) => locale.t(key, ...args),
        locale: () => locale.locale,
        titleCatalog: (tag) => ({
          MeetingTitleFormat: mainCatalogs[tag].MeetingTitleFormat ?? '',
          MeetingTitleDateFormat: mainCatalogs[tag].MeetingTitleDateFormat ?? '',
        }),
        formatFailure: (error) => summaries.controller.formatError(error),
        wavDurationSeconds: readWavDurationSeconds,
        // yt-dlp is downloaded on first use beside the other runtimes; downloads go to temp.
        youtube: createYouTubeAudio({
          binDir: path.join(paths.appData, 'yt-dlp'),
          tempRoot: path.join(os.tmpdir(), 'vozella-youtube'),
          logger: logger.child('youtube'),
        }),
      });
      // Entry points for the other modules, the busy probe (164), the take-notes request (180) and
      // close protection (165).
      const recordingEntry = createRecordingEntryPoints(recording, workspace);
      registerRecordingBusyProbe(busy, recordingEntry);
      startTakeNotesRequests(workspace, recordingEntry, logger.child('recording'));
      const closeDialogs = new RendererCloseDialogs({
        send: (request) => {
          broadcast(recordingCloseRequest, request);
        },
        windowAvailable: () => mainWindow !== undefined && !mainWindow.isDestroyed(),
        newId: () => randomUUID(),
      });
      abandonCloseDialogs = () => {
        closeDialogs.abandonPending();
      };
      const closeGuard = new CloseGuard({
        service: recording,
        dialogs: closeDialogs,
        restoreWindow: () => {
          activateMainWindow(mainWindow);
        },
        logger: logger.child('recording'),
      });
      settings.exitGates.register(() => closeGuard.mayClose());
      mayExit = () => settings.exitGates.mayExit();
      // Automatic updates (installed releases only): the install asks the same exit gates.
      const updates = composeUpdates({
        isPackaged: app.isPackaged,
        // An MSIX install; the Store updates it.
        isStoreBuild: process.windowsStore,
        env: process.env,
        currentVersion: appVersion,
        logger: logger.child('updates'),
        server: ipcServer,
        gates: settings.exitGates,
        approveQuit: () => {
          exitFlow.approve();
        },
        broadcast,
        createPort: () => createElectronUpdaterPort(logger.child('updates')),
      });
      stopOnExit(() => {
        updates.stop();
      });
      registerRecordingHandlers({
        server: ipcServer,
        service: recording,
        closeDialogs,
        liveAsk,
      });

      // Live copilot pill: created on first need, driven by the main window's focus and
      // the recording state, closed with the main window. The start handoff itself (dismiss the
      // popup, minimize the main window) is the shell's RecordingHandoff below; the pill's own
      // minimize is the same idempotent call.
      pill = composePill({
        settings: library.settings,
        logger: logger.child('pill'),
        title: () => locale.t('LiveCopilot_Title'),
        entryUrl: devServerUrl ? new URL('/pill.html', devServerUrl).toString() : undefined,
        trustSender: (webContentsId) => windowIds.add(webContentsId),
        getMainWindow: () => (mainWindow && !mainWindow.isDestroyed() ? mainWindow : null),
        dismissMeetingPopup: () => detection?.dismiss(),
      });
      composePillHandlers({
        server: ipcServer,
        getPill: () => pill,
        recording,
        openApp: () => {
          activateMainWindow(mainWindow);
        },
        republishLiveAsk: () => {
          liveAsk.republish();
        },
      });

      const iconInput = {
        isPackaged: app.isPackaged,
        resourcesPath: process.resourcesPath,
        appPath: app.getAppPath(),
      };
      const windowStateStore = new JsonWindowStateStore(
        path.join(paths.appData, 'window-state.json'),
        {
          onError: (error) => {
            logger.warn('window state was not saved', { error: String(error) });
          },
        },
      );
      const placement = await loadWindowPlacement(windowStateStore, screen);
      // The Store's startup task passes no arguments, so its start gets the flag here.
      const launchArgs =
        process.windowsStore && launchedByStore(loadStoreAddon, process.argv)
          ? [...process.argv, HIDDEN_LAUNCH_ARG]
          : process.argv;
      const startsInTray = mode !== 'test' && isHiddenLaunch(launchArgs);
      if (startsInTray) logger.info('started at sign in: waiting in the tray');
      mainWindow = createMainWindow({
        devServerUrl,
        // A start at sign in stays in the tray; the tray or a second launch shows the window.
        showOnReady: showMainWindowOnReady({ mode, env: process.env, argv: launchArgs }),
        startInTray: startsInTray,
        theme: resolvedTheme(),
        placement,
        iconPath: resolveIconPath(iconInput, 'icon.ico'),
      });
      trackWindowState(mainWindow, windowStateStore, placement.bounds);
      const id = mainWindow.webContents.id;
      windowIds.add(id);

      // Recording start handoff and the secondary windows that close with the main
      // window. The live copilot pill subscribes with `handoff.onHandoff` and registers
      // itself with `handoff.registerSecondary`.
      const handoff = new RecordingHandoff({
        getMainWindow: () => mainWindow ?? null,
        dismissPopup: () => detection?.dismiss(),
      });
      const probe = mode === 'test' ? installShellProbe() : undefined;
      handoff.onHandoff((event) => probe?.handoffEvents.push(event));
      mainWindow.on('focus', () => {
        handoff.setMainWindowActive(true);
        pill?.setMainWindowActive(true);
      });
      mainWindow.on('blur', () => {
        handoff.setMainWindowActive(false);
        pill?.setMainWindowActive(false);
      });
      // Minimize and restore re-evaluate the pill (mainWindowActive starts true).
      mainWindow.on('minimize', () => pill?.setMainWindowActive(false));
      mainWindow.on('restore', () => pill?.setMainWindowActive(mainWindow?.isFocused() ?? false));
      // A hidden start at sign in has no active window: a take started from the call popup
      // then shows the pill, as it does after the start minimized a visible window.
      if (startsInTray) {
        logger.info('started hidden at sign in');
        handoff.setMainWindowActive(false);
        pill.setMainWindowActive(false);
      }

      // The tray restores the window after the recording start minimized it. Closing the window
      // still exits the app, so the tray goes with it. Automated runs skip it unless a test asks.
      let tray: AppTray | undefined;
      if (mode !== 'test' || process.env.VOZELLA_E2E_TRAY === '1') {
        const appTray = new AppTray({
          createTray: () => {
            const real = new Tray(
              nativeImage.createFromPath(resolveIconPath(iconInput, 'tray.ico')),
            );
            if (probe) {
              const setToolTip = real.setToolTip.bind(real);
              real.setToolTip = (tip: string) => {
                probe.trayTooltip = tip;
                setToolTip(tip);
              };
            }
            return real;
          },
          buildMenu: (items, run) => {
            if (probe) {
              probe.trayItems = items.map((item) => ({ id: item.id, label: item.label }));
              probe.trayRun = (id) => {
                run(id as TrayActionId);
              };
            }
            return Menu.buildFromTemplate(trayMenuTemplate(items, run));
          },
          t: (key) => locale.t(key),
          open: () => {
            activateMainWindow(mainWindow);
          },
          // The same path as every other quit: before-quit asks the exit gates first, and the
          // close guard asks before a take that is still recording is stopped.
          quit: () => {
            app.quit();
          },
          recording: {
            // The call popup's Start: show the window, then a blank take-notes request. Main
            // restores the remembered sources, the start minimizes the window and shows the pill,
            // and an incomplete setup goes back to the Record page and its setup dialog.
            start: () => {
              activateMainWindow(mainWindow);
              workspace.requestTakeNotes();
            },
            // The calls the pill makes over IPC; the service refuses what the state does not allow.
            pause: () => recording.pause(),
            resume: () => recording.resume(),
            stop: () => recording.stop(),
          },
          onActionError: (id, error) => {
            logger.warn('the tray action failed', {
              action: id,
              error: error instanceof Error ? error.message : String(error),
            });
          },
        });
        appTray.setRecordingState(trayRecordingState(recording.getState()));
        // Every published state, so the menu follows pause and resume as well as the phase.
        recording.onStateChanged((state) => {
          appTray.setRecordingState(trayRecordingState(state));
        });
        tray = appTray;
      }
      let lastRecording = false;
      recording.gate.onChange(() => {
        const phase = recording.gate.phase;
        const isRecording = phase === 'Recording' || phase === 'Stopping';
        if (isRecording === lastRecording) return;
        lastRecording = isRecording;
        handoff.update(isRecording);
      });
      mainWindow.on('close', (event) => {
        exitFlow.windowClose(event);
      });
      mainWindow.webContents.on('did-start-loading', () => {
        abandonCloseDialogs();
      });
      mainWindow.on('closed', () => {
        // The call watcher goes with the window.
        detection?.dispose();
        windowIds.delete(id);
        mainWindow = undefined;
        handoff.closeSecondary();
        pill?.dispose();
        pill = undefined;
        tray?.destroy();
      });
      mainWindow.webContents.once('did-finish-load', () => {
        logger.info('window ready');
      });

      // Meeting call detection: polls the open windows and shows the floating popup. Started
      // once the main window exists, stopped on quit.
      registerMeetingPromptHandlers(ipcServer, {
        startTakingNotes: () => detection?.startTakingNotes(),
        dismiss: () => detection?.dismiss(),
        neverAgain: async () => {
          await detection?.neverAgain();
        },
        hover: (inside) => detection?.hover(inside),
        isShown: () => detection?.isShown ?? false,
        shownApp: () => detection?.shownApp,
      });
      // Detection is a convenience: a missing addon is logged and must not stop the app.
      const watchers = await startup.run('watchers', () => startMeetingDetection(), {
        silent: true,
      });
      detection = watchers.ok ? watchers.value : undefined;

      // The migration error waits until the window is on screen. Automated runs only log it.
      const window = mainWindow;
      if (mode === 'test' || window.isVisible()) startup.flushNotice();
      else window.once('show', () => startup.flushNotice());
    })
    .catch((error: unknown) => {
      // A step that cannot be wrapped threw: say so once and stop, instead of a half started app.
      void startup.run(
        'window',
        () => {
          throw error instanceof Error ? error : new Error(String(error));
        },
        { fatal: true },
      );
    });
}

function serveRendererFromAppScheme(
  resolveAudio: (meetingId: string) => Promise<string | null>,
): void {
  const rendererRoot = path.join(__dirname, '..', 'renderer');
  const csp = buildCsp({ dev: false });
  protocol.handle(APP_SCHEME, async (request) => {
    if (parseMediaId(request.url) !== null) return serveMeetingAudio(request, resolveAudio);
    const file = resolveAppAssetPath(rendererRoot, request.url);
    if (!file || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      return new Response('not found', { status: 404 });
    }
    const response = await net.fetch(pathToFileURL(file).toString());
    const headers = new Headers(response.headers);
    headers.set('Content-Type', mimeTypeFor(file));
    headers.set('Content-Security-Policy', csp);
    headers.set('X-Content-Type-Options', 'nosniff');
    return new Response(response.body, { status: response.status, headers });
  });
}

main();
