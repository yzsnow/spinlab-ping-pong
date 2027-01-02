const GITHUB_OWNER = 'yzsnow';
const GITHUB_REPO = 'spinlab-ping-pong';
const GITHUB_REPO_URL = `https://github.com/${GITHUB_OWNER}/${GITHUB_REPO}`;
const GITHUB_RELEASE_DOWNLOAD_BASE = `${GITHUB_REPO_URL}/releases/latest/download`;

// Priority-ordered direct-access GitHub Release mirrors (verified live with ?noCache, CORS *, and HTTP 206 Range).
// Empty string '' at the end serves as the official GitHub direct fallback.
const UPDATE_MIRROR_PREFIXES = [
  'https://gh-proxy.org/',
  'https://cdn.gh-proxy.com/',
  'https://gh-proxy.com/',
  'https://ghproxy.net/',
  'https://edgeone.gh-proxy.com/',
  'https://hk.gh-proxy.com/',
  '',
];

function compareSemver(a, b) {
  const pa = String(a).replace(/^v/i, '').split('.').map((n) => Number.parseInt(n, 10) || 0);
  const pb = String(b).replace(/^v/i, '').split('.').map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) > (pb[i] || 0)) return 1;
    if ((pa[i] || 0) < (pb[i] || 0)) return -1;
  }
  return 0;
}

function parseLatestYml(yamlText) {
  if (typeof yamlText !== 'string' || !yamlText.trim()) return null;
  if (/<html|<!doctype/i.test(yamlText)) return null;

  const verMatch = yamlText.match(/^version:\s*['"]?([0-9]+\.[0-9]+\.[0-9]+[^\s'"]*)['"]?/m);
  if (!verMatch) return null;
  const version = verMatch[1].trim();

  const pathMatch = yamlText.match(/^path:\s*['"]?([^\r\n'"]+)['"]?/m);
  const urlMatch = yamlText.match(/^\s*-\s*url:\s*['"]?([^\r\n'"]+)['"]?/m);
  const rawPath = (pathMatch?.[1] || urlMatch?.[1] || '').trim();

  return {
    version,
    path: rawPath || null,
  };
}

function buildMirrorFeedUrl(prefix) {
  return `${prefix}${GITHUB_RELEASE_DOWNLOAD_BASE}`;
}

function buildMirrorDownloadUrl(prefix, filePath) {
  return `${prefix}${GITHUB_RELEASE_DOWNLOAD_BASE}/${encodeURIComponent(filePath)}`;
}

function getMirrorLabel(prefix) {
  if (!prefix) return 'github.com';
  try {
    return new URL(prefix).hostname;
  } catch {
    return prefix;
  }
}

function isAllowedExternalUrl(url) {
  if (typeof url !== 'string' || !url) return false;
  if (url.startsWith(GITHUB_REPO_URL)) return true;
  for (const prefix of UPDATE_MIRROR_PREFIXES) {
    if (prefix && url.startsWith(`${prefix}${GITHUB_REPO_URL}`)) return true;
  }
  return false;
}

async function resolveWorkingMirror(opts = {}) {
  const {
    preferredPrefix,
    excludePrefixes = [],
    timeoutMs = 5500,
    fetchImpl = globalThis.fetch,
  } = opts;

  if (typeof fetchImpl !== 'function') {
    return { ok: false, sawUpstream404: false };
  }

  const excluded = new Set(excludePrefixes);
  const candidates = [];
  if (
    typeof preferredPrefix === 'string' &&
    UPDATE_MIRROR_PREFIXES.includes(preferredPrefix) &&
    !excluded.has(preferredPrefix)
  ) {
    candidates.push(preferredPrefix);
  }
  for (const prefix of UPDATE_MIRROR_PREFIXES) {
    if (!excluded.has(prefix) && !candidates.includes(prefix)) {
      candidates.push(prefix);
    }
  }

  let sawUpstream404 = false;
  for (const prefix of candidates) {
    const feedUrl = buildMirrorFeedUrl(prefix);
    const checkUrl = `${feedUrl}/latest.yml?noCache=${Date.now().toString(32)}`;
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;

    try {
      const res = await fetchImpl(checkUrl, {
        method: 'GET',
        headers: {
          Accept: 'text/yaml, text/plain, */*',
          'Cache-Control': 'no-cache',
        },
        signal: controller ? controller.signal : undefined,
      });

      if (res.status === 404) {
        sawUpstream404 = true;
        continue;
      }
      if (!res.ok) {
        continue;
      }

      const text = await res.text();
      const parsed = parseLatestYml(text);
      if (!parsed) {
        continue;
      }

      return {
        ok: true,
        prefix,
        label: getMirrorLabel(prefix),
        feedUrl,
        version: parsed.version,
        path: parsed.path,
        downloadUrl: parsed.path
          ? buildMirrorDownloadUrl(prefix, parsed.path)
          : `${prefix}${GITHUB_REPO_URL}/releases/latest`,
      };
    } catch {
      // Timeout or network failure on this mirror; try next candidate
    } finally {
      if (timer !== null) clearTimeout(timer);
    }
  }

  return { ok: false, sawUpstream404 };
}

module.exports = {
  GITHUB_OWNER,
  GITHUB_REPO,
  GITHUB_REPO_URL,
  GITHUB_RELEASE_DOWNLOAD_BASE,
  UPDATE_MIRROR_PREFIXES,
  compareSemver,
  parseLatestYml,
  buildMirrorFeedUrl,
  buildMirrorDownloadUrl,
  getMirrorLabel,
  isAllowedExternalUrl,
  resolveWorkingMirror,
};
