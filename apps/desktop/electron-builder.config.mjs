import { readFileSync, writeFileSync } from 'node:fs';
import { storeIdentity, withStoreVersion } from './scripts/store-package.mjs';

// electron-builder configuration.
//
// Three variants of the same app:
//   release (default)  hardened fuses; this is what ships.
//   e2e                identical, except the Node inspector CLI fuse stays on, because
//                      Playwright's _electron.launch drives the app through it.
//                      It must never ship.
//   store              the release app as an MSIX package for the Microsoft Store, which signs
//                      and updates it.
// Select with VOZELLA_PACKAGE_VARIANT=e2e or =store.
const requested = process.env.VOZELLA_PACKAGE_VARIANT;
const variant = requested === 'e2e' || requested === 'store' ? requested : 'release';
const isStore = variant === 'store';
const appVersion = JSON.parse(
  readFileSync(new URL('./package.json', import.meta.url), 'utf8'),
).version;

function storeOptions() {
  const { local, ...identity } = storeIdentity(process.env);
  if (local) {
    console.warn('No VOZELLA_STORE_* identity set: this package cannot be uploaded to the Store.');
  }
  return {
    ...identity,
    applicationId: 'Vozella',
    displayName: 'Vozella',
    backgroundColor: '#0a0a0a',
    // The first one is the default language.
    languages: ['en-US', 'es'],
    // Lists the app under the microphone privacy settings.
    capabilities: ['runFullTrust', 'microphone'],
    // The startup task behind "Open Vozella when Windows starts".
    customExtensionsPath: 'build/appx-extensions.xml',
    minVersion: '10.0.19041.0',
    maxVersionTested: '10.0.26100.0',
    // The tiles come from build/appx (scripts/make_icons.py --store-out).
    artifactName: 'Vozella-Store-${version}-${arch}.msix',
  };
}

/** @type {import('electron-builder').Configuration} */
export default {
  appId: 'app.vozella.desktop',
  productName: 'Vozella',
  executableName: 'Vozella',
  copyright: 'Vozella',
  directories: { output: variant === 'release' ? 'release' : `release-${variant}` },
  // The bundles in out/ contain everything except koffi, which electron-builder adds
  // from `dependencies`. Sources, tests and tooling stay out of the archive.
  files: ['out/**/*', 'package.json'],
  asar: true,
  // A native library cannot be loaded from inside an archive.
  asarUnpack: ['out/native/**/*.node', '**/node_modules/koffi/**/*.node'],
  npmRebuild: false,
  // The window and tray icons are read from disk at run time (a file inside the archive cannot
  // be used by the shell), so they are copied next to the exe: resources/icons/*.ico.
  extraResources: [
    { from: 'build/icon.ico', to: 'icons/icon.ico' },
    { from: 'build/tray.ico', to: 'icons/tray.ico' },
  ],
  // Packaging subset (items 152 to 155): x64 only, NSIS by default and MSIX for the Store. ARM64 and x86 are not built.
  win: {
    icon: 'build/icon.ico',
    target: [{ target: 'nsis', arch: ['x64'] }],
    // Unsigned for now. Code signing is configured when a certificate exists.
    signAndEditExecutable: true,
  },
  nsis: {
    oneClick: false,
    perMachine: false,
    allowToChangeInstallationDirectory: true,
    installerIcon: 'build/icon.ico',
    uninstallerIcon: 'build/icon.ico',
    installerHeaderIcon: 'build/icon.ico',
    deleteAppDataOnUninstall: false,
    // Uninstall clean up: removes the "open at Windows sign in" entry.
    include: 'build/installer.nsh',
    artifactName: `Vozella-Setup-\${version}${variant === 'e2e' ? '-e2e' : ''}.\${ext}`,
  },
  ...(isStore && {
    appx: storeOptions(),
    appxManifestCreated: (manifestFile) => {
      const manifest = readFileSync(manifestFile, 'utf8');
      writeFileSync(manifestFile, withStoreVersion(manifest, appVersion));
    },
    // The Windows 10.0.26100 kit, for makeappx and makepri.
    toolsets: { winCodeSign: '1.1.0' },
  }),
  // Where installed copies look for updates (electron-updater reads the app-update.yml this
  // writes into resources). It also makes packaging write latest.yml and the installer's
  // .blockmap next to it. Packaging never uploads (`--publish never`): the release workflow
  // attaches these files with `gh release create`, so their names must match the assets.
  // The Store updates its own package, so that variant has no feed.
  publish: isStore
    ? null
    : [{ provider: 'github', owner: 'andrest04', repo: 'vozella', releaseType: 'release' }],
  electronFuses: {
    runAsNode: false,
    enableCookieEncryption: true,
    enableNodeOptionsEnvironmentVariable: false,
    enableNodeCliInspectArguments: variant === 'e2e',
    enableEmbeddedAsarIntegrityValidation: true,
    onlyLoadAppFromAsar: true,
    loadBrowserProcessSpecificV8Snapshot: false,
    // The renderer is served from the vozella:// scheme, not file://.
    grantFileProtocolExtraPrivileges: false,
  },
};
