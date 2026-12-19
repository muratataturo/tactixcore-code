import { randomBytes } from 'node:crypto';
import { digest } from '../analysis-plan.mjs';
import { ensure } from './errors.mjs';
import { verifyTarget } from './studio-view.mjs';

const limit = 2 * 1024 * 1024;
const idle = 10 * 60000;
const check = ok => ensure(ok, 'STUDIO_MEDIA', 'dev の映像情報を照合できません。試合を再読み込みしてください。', 502);
const positive = n => Number.isSafeInteger(n) && n > 0;

// The browser receives a selection key, never a remote URL, asset ID or digest.
export function videoSources(team, game, raw, videos) {
  const sources = new Map();
  for (const [i, v] of raw.entries()) {
    if (typeof v.asset_id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.+-]{0,127}$/.test(v.asset_id)
      || typeof v.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(v.sha256) || !positive(v.size_bytes)) continue;
    const path = '/api/studio/v1/workspaces/' + encodeURIComponent(team.account) + '/' +
      encodeURIComponent(game.workspace) + '/media/' + encodeURIComponent(v.asset_id);
    if (v.download_path !== path) continue;
    const source = { id: v.id, asset: v.asset_id, size: v.size_bytes, hash: v.sha256, path };
    const key = digest(JSON.stringify([team.key, game.key, source]));
    sources.set(key, source);
    videos[i].playback = key;
  }
  return sources;
}

function requestedRange(header, size, max) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header ?? 'bytes=0-');
  if (!match || !(match[1] || match[2])) return;
  const a = Number(match[1]), b = Number(match[2]);
  if (!Number.isSafeInteger(a) || !Number.isSafeInteger(b)) return;
  const start = match[1] ? a : Math.max(0, size - b);
  const end = Math.min(match[1] && match[2] ? b : size - 1, size - 1, start + max - 1);
  if (start <= end) return { start, end };
}

export function studioMedia(read, connected) {
  const grants = new Map();
  let active = 0;
  function stop(handle) {
    grants.get(handle)?.cancel.abort();
    grants.delete(handle);
  }
  function clear() { for (const key of grants.keys()) stop(key); }
  function issue(team, game, source, info, valid) {
    verifyTarget(info, team, game);
    check(info.video_id === source.id && info.asset_id === source.asset && info.download_path === source.path
      && info.size_bytes === source.size && info.sha256 === source.hash && info.media_type === 'video/mp4'
      && positive(info.chunk_bytes));
    for (const [key, g] of grants) if (!g.valid() || g.until <= Date.now()) stop(key);
    if (grants.size >= 8) stop(grants.keys().next().value);
    const handle = randomBytes(32).toString('base64url');
    grants.set(handle, { ...source, valid, max: Math.min(limit, info.chunk_bytes),
      cancel: new AbortController(), until: Date.now() + idle });
    return { handle };
  }
  function permits(path) {
    const now = Date.now();
    for (const g of grants.values()) {
      if (g.path === path && g.valid() && g.until > now) return true;
    }
    return false;
  }
  async function range(handle, header, signal) {
    const grant = grants.get(handle);
    function verify() {
      if (!connected() || !grant || grants.get(handle) !== grant || !grant.valid() || grant.until <= Date.now()) {
        stop(handle);
        ensure(false, 'STUDIO_EXPIRED', '映像を開き直してください。', 410);
      }
    }
    verify();
    ensure(active < 4, 'STUDIO_BUSY', '映像の読み込み中です。', 429);
    const { size, path, hash, max, cancel } = grant;
    const segment = requestedRange(header, size, max);
    if (!segment) return { size };
    const { start, end } = segment;
    const length = end - start + 1;
    active++;
    let response;
    try {
      response = await read(path, { method: 'GET', signal: AbortSignal.any([cancel.signal, signal]),
        headers: { Range: 'bytes=' + start + '-' + end, 'Accept-Encoding': 'identity' } });
      verify();
      const h = response.headers;
      check(response.status === 206 && h.get('content-range') === 'bytes ' + start + '-' + end + '/' + size
        && h.get('content-length') === String(length) && h.get('x-content-sha256') === hash
        && h.get('content-type') === 'video/mp4' && !h.has('content-encoding') && response.body);
      const bytes = Buffer.alloc(length);
      let offset = 0;
      for await (const chunk of response.body) {
        check(offset + chunk.length <= length);
        bytes.set(chunk, offset);
        offset += chunk.length;
      }
      check(offset === length);
      verify();
      grant.until = Date.now() + idle;
      return { bytes, start, end, size };
    } finally {
      active--;
      if (response?.body && !response.bodyUsed) await response.body.cancel().catch(() => {});
    }
  }
  return { issue, stop, clear, permits, range };
}
