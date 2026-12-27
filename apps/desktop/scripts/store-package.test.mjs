import { describe, expect, it } from 'vitest';
import { storeIdentity, storePackageVersion, withStoreVersion } from './store-package.mjs';

describe('storePackageVersion', () => {
  it('raises the major by one, because the Store refuses a version that starts with 0', () => {
    expect(storePackageVersion('0.24.0')).toBe('1.24.0.0');
    expect(storePackageVersion('0.24.3')).toBe('1.24.3.0');
  });

  it('keeps 1.0.0 newer than every 0.x release', () => {
    expect(storePackageVersion('1.0.0')).toBe('2.0.0.0');
  });

  it('refuses a version it cannot map', () => {
    expect(() => storePackageVersion('0.24.0-beta.1')).toThrow('0.24.0-beta.1');
  });
});

describe('withStoreVersion', () => {
  it('changes only the version of the Identity element', () => {
    const manifest =
      '<?xml version="1.0"?>\n<Identity Name="a"\n  Publisher="CN=x"\n  Version="0.24.0.0" />\n<T MinVersion="10.0.19041.0" />';
    expect(withStoreVersion(manifest, '0.24.0')).toBe(
      manifest.replace('Version="0.24.0.0"', 'Version="1.24.0.0"'),
    );
  });

  it('fails when the manifest has no Identity version', () => {
    expect(() => withStoreVersion('<Package />', '0.24.0')).toThrow('Identity');
  });
});

describe('storeIdentity', () => {
  const env = {
    VOZELLA_STORE_IDENTITY_NAME: '123Dev.Vozella',
    VOZELLA_STORE_PUBLISHER: 'CN=ABC',
    VOZELLA_STORE_PUBLISHER_NAME: 'Dev',
  };

  it('uses the Partner Center values', () => {
    expect(storeIdentity(env)).toEqual({
      identityName: '123Dev.Vozella',
      publisher: 'CN=ABC',
      publisherDisplayName: 'Dev',
      local: false,
    });
  });

  it('falls back to a local identity when none is set', () => {
    expect(storeIdentity({}).local).toBe(true);
  });

  it('refuses a partial identity and names what is missing', () => {
    expect(() => storeIdentity({ ...env, VOZELLA_STORE_PUBLISHER: '' })).toThrow(
      'VOZELLA_STORE_PUBLISHER',
    );
  });
});
