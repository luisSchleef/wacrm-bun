import { describe, expect, it } from 'bun:test';
import {
  DEFAULT_META_API_ORIGIN,
  DEFAULT_META_API_VERSION,
  metaApiBase,
  metaApiOrigin,
  metaApiVersion,
} from './meta-version';

describe('metaApiVersion', () => {
  it('uses the default when the variable is unset or empty', () => {
    expect(metaApiVersion(undefined)).toBe(DEFAULT_META_API_VERSION);
    expect(metaApiVersion('')).toBe(DEFAULT_META_API_VERSION);
  });

  it('accepts a vNN.N override', () => {
    expect(metaApiVersion(' v25.0 ')).toBe('v25.0');
    expect(metaApiBase('v25.0')).toBe('https://graph.facebook.com/v25.0');
  });

  it('falls back to the default on a malformed value', () => {
    expect(metaApiVersion('25')).toBe(DEFAULT_META_API_VERSION);
    expect(metaApiVersion('v25.0/../x')).toBe(DEFAULT_META_API_VERSION);
  });
});

describe('metaApiOrigin', () => {
  it('defaults to graph.facebook.com when unset or empty', () => {
    expect(metaApiOrigin(undefined)).toBe(DEFAULT_META_API_ORIGIN);
    expect(metaApiOrigin('')).toBe(DEFAULT_META_API_ORIGIN);
  });

  it('accepts loopback http origins for local simulated Meta servers', () => {
    expect(metaApiOrigin('http://127.0.0.1:41234/')).toBe(
      'http://127.0.0.1:41234'
    );
    expect(metaApiBase('v21.0', metaApiOrigin('http://127.0.0.1:41234'))).toBe(
      'http://127.0.0.1:41234/v21.0'
    );
  });

  it('rejects non-loopback, arbitrary https, or malformed origins', () => {
    expect(metaApiOrigin('http://example.com')).toBe(DEFAULT_META_API_ORIGIN);
    expect(metaApiOrigin('https://attacker.example')).toBe(
      DEFAULT_META_API_ORIGIN
    );
    expect(metaApiOrigin('https://127.0.0.1:41234')).toBe(
      DEFAULT_META_API_ORIGIN
    );
    expect(metaApiOrigin('not-a-url')).toBe(DEFAULT_META_API_ORIGIN);
    expect(metaApiOrigin('http://user:pass@127.0.0.1:41234')).toBe(
      DEFAULT_META_API_ORIGIN
    );
  });
});
