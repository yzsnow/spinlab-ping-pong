import { createRequire } from 'node:module';
import { describe, expect, it, vi } from 'vitest';
import {
  UPDATE_MIRROR_PREFIXES,
  buildMirrorDownloadUrl,
  buildMirrorFeedUrl,
  compareSemver,
  parseLatestYml,
  resolveWorkingMirror,
} from '../ui/updateMirrors';

const require = createRequire(import.meta.url);
const cjsMirrors = require('../../electron/updateMirrors.cjs') as {
  UPDATE_MIRROR_PREFIXES: string[];
  compareSemver: (a: string, b: string) => number;
  parseLatestYml: (t: string) => { version: string; path: string | null } | null;
  isAllowedExternalUrl: (u: string) => boolean;
  resolveWorkingMirror: typeof resolveWorkingMirror;
};

const SAMPLE_LATEST_YML = `version: 1.2.2
files:
  - url: SpinLab-PingPong-Setup-1.2.2.exe
    sha512: abcdef==
    size: 148761046
path: SpinLab-PingPong-Setup-1.2.2.exe
sha512: abcdef==
releaseDate: '2027-01-02T09:00:00.000Z'
`;

describe('Direct-access multi-mirror auto-updater', () => {
  it('keeps TS and Electron CJS mirror priority lists identical', () => {
    expect(cjsMirrors.UPDATE_MIRROR_PREFIXES).toEqual([...UPDATE_MIRROR_PREFIXES]);
    expect(UPDATE_MIRROR_PREFIXES[UPDATE_MIRROR_PREFIXES.length - 1]).toBe('');
  });

  it('compares semantic versions accurately', () => {
    expect(compareSemver('1.2.1', '1.2.0')).toBe(1);
    expect(compareSemver('1.10.0', '1.2.9')).toBe(1);
    expect(compareSemver('v1.2.1', '1.2.1')).toBe(0);
    expect(compareSemver('1.2.0', '1.2.1')).toBe(-1);
    expect(cjsMirrors.compareSemver('v2.0.0', '1.9.9')).toBe(1);
  });

  it('parses latest.yml and rejects HTML error pages or malformed responses', () => {
    expect(parseLatestYml(SAMPLE_LATEST_YML)).toEqual({
      version: '1.2.2',
      path: 'SpinLab-PingPong-Setup-1.2.2.exe',
    });

    const filesOnlyYml = `version: 1.3.0\nfiles:\n  - url: SpinLab-PingPong-Setup-1.3.0.exe\n`;
    expect(parseLatestYml(filesOnlyYml)).toEqual({
      version: '1.3.0',
      path: 'SpinLab-PingPong-Setup-1.3.0.exe',
    });

    expect(parseLatestYml('<!DOCTYPE html><html><body>502 Bad Gateway</body></html>')).toBeNull();
    expect(parseLatestYml('not yaml at all')).toBeNull();
    expect(cjsMirrors.parseLatestYml(SAMPLE_LATEST_YML)).toEqual({
      version: '1.2.2',
      path: 'SpinLab-PingPong-Setup-1.2.2.exe',
    });
  });

  it('fails over across broken mirrors and respects preferredPrefix / excludePrefixes', async () => {
    const called: string[] = [];
    const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      called.push(url);
      if (url.startsWith('https://gh-proxy.org/')) {
        throw new Error('timeout');
      }
      if (url.startsWith('https://cdn.gh-proxy.com/')) {
        return new Response('<html>502</html>', { status: 200 });
      }
      if (url.startsWith('https://gh-proxy.com/')) {
        return new Response('rate limit', { status: 429 });
      }
      return new Response(SAMPLE_LATEST_YML, { status: 200 });
    });

    const res = await resolveWorkingMirror({ fetchImpl: mockFetch as unknown as typeof fetch });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.prefix).toBe('https://ghproxy.net/');
      expect(res.label).toBe('ghproxy.net');
      expect(res.version).toBe('1.2.2');
      expect(res.feedUrl).toBe(buildMirrorFeedUrl('https://ghproxy.net/'));
      expect(res.downloadUrl).toBe(
        buildMirrorDownloadUrl('https://ghproxy.net/', 'SpinLab-PingPong-Setup-1.2.2.exe'),
      );
    }
    expect(called.length).toBe(4);

    // Excluded primary should skip straight to next healthy node
    const backup = await cjsMirrors.resolveWorkingMirror({
      preferredPrefix: 'https://ghproxy.net/',
      excludePrefixes: ['https://ghproxy.net/'],
      fetchImpl: (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith('https://edgeone.gh-proxy.com/')) {
          return new Response(SAMPLE_LATEST_YML, { status: 200 });
        }
        return new Response('fail', { status: 503 });
      }) as unknown as typeof fetch,
    });
    expect(backup.ok).toBe(true);
    if (backup.ok) {
      expect(backup.prefix).toBe('https://edgeone.gh-proxy.com/');
    }
  });

  it('reports sawUpstream404 when mirrors return 404', async () => {
    const res = await resolveWorkingMirror({
      fetchImpl: (async () => new Response('Not Found', { status: 404 })) as unknown as typeof fetch,
    });
    expect(res).toEqual({ ok: false, sawUpstream404: true });
  });

  it('allowlists only official repo URLs and trusted mirror-prefixed repo URLs', () => {
    expect(cjsMirrors.isAllowedExternalUrl('https://github.com/yzsnow/spinlab-ping-pong/releases')).toBe(true);
    expect(
      cjsMirrors.isAllowedExternalUrl(
        'https://gh-proxy.org/https://github.com/yzsnow/spinlab-ping-pong/releases/latest/download/SpinLab-PingPong-Setup-1.2.2.exe',
      ),
    ).toBe(true);
    expect(cjsMirrors.isAllowedExternalUrl('https://evil.example.com/malware.exe')).toBe(false);
    expect(
      cjsMirrors.isAllowedExternalUrl('https://gh-proxy.org/https://github.com/other/repo/releases'),
    ).toBe(false);
  });
});
