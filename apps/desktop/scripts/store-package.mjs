// What the Microsoft Store package needs beyond the shared electron-builder configuration.

/**
 * The package version for an app version. The Store refuses packages whose version starts with 0
 * and reserves the fourth part, so the major goes up by one: 0.24.0 is 1.24.0.0 and 1.0.0 is
 * 2.0.0.0, which keeps every release newer than the one before. The app still shows its own version.
 */
export function storePackageVersion(appVersion) {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(appVersion);
  if (!match) throw new Error(`Not a version the Store package can use: ${appVersion}`);
  const [, major, minor, patch] = match;
  return `${Number(major) + 1}.${minor}.${patch}.0`;
}

/** The manifest with the Store version in its Identity element. */
export function withStoreVersion(manifest, appVersion) {
  const identityVersion = /(<Identity\b[^>]*\sVersion=")[^"]*(")/;
  if (!identityVersion.test(manifest)) throw new Error('The manifest has no Identity version');
  return manifest.replace(identityVersion, `$1${storePackageVersion(appVersion)}$2`);
}

/**
 * Who the package belongs to. Partner Center assigns the three values (Product identity page) and
 * an upload must match them exactly. With none set, the package is only good for local tests.
 */
export function storeIdentity(env) {
  const values = {
    VOZELLA_STORE_IDENTITY_NAME: env.VOZELLA_STORE_IDENTITY_NAME,
    VOZELLA_STORE_PUBLISHER: env.VOZELLA_STORE_PUBLISHER,
    VOZELLA_STORE_PUBLISHER_NAME: env.VOZELLA_STORE_PUBLISHER_NAME,
  };
  const missing = Object.keys(values).filter((name) => !values[name]);
  if (missing.length === Object.keys(values).length) {
    return {
      identityName: 'Vozella.Local',
      publisher: 'CN=Vozella Local',
      publisherDisplayName: 'Vozella',
      local: true,
    };
  }
  if (missing.length > 0) throw new Error(`Incomplete Store identity: set ${missing.join(', ')}`);
  return {
    identityName: values.VOZELLA_STORE_IDENTITY_NAME,
    publisher: values.VOZELLA_STORE_PUBLISHER,
    publisherDisplayName: values.VOZELLA_STORE_PUBLISHER_NAME,
    local: false,
  };
}
