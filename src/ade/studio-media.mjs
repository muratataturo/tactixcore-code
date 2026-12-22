import { randomBytes } from 'node:crypto';
import { digest } from '../analysis-plan.mjs';
import { AdeError, ensure } from './errors.mjs';
import { verifyTarget } from './studio-view.mjs';

const limit = 2 * 1024 * 1024;
const idle = 10 * 60000;
const errorBodyLimit = 4096;
const check = ok => ensure(ok, 'STUDIO_MEDIA', 'dev の映像情報を照合できません。試合を再読み込みしてください。', 502);
const positive = n => Number.isSafeInteger(n) && n > 0;
const MEDIA_ERRORS = new Map([
  ['monthly_cost_quote_expired', ['STUDIO_MEDIA_EXPIRED', 'dev の月次コスト見積もりの有効期限が切れています（monthly_cost_quote_expired）。管理者へ連絡してください。', 503]],
  ['monthly_cost_limit', ['STUDIO_MEDIA_LIMIT', 'dev の月次コスト上限に達しました（monthly_cost_limit）。管理者へ連絡してください。', 429]],
  ['monthly_batch_ledger_changed', ['STUDIO_MEDIA_CONFIG', 'dev の月次コスト設定が API とジョブで一致していません。管理者へ連絡してください。', 409]],
  ['monthly_execution_not_funded', ['STUDIO_MEDIA_CONFIG', 'dev の実行予算確認に通らなかったため映像を取得できませんでした。', 409]],
  ['monthly_state_capacity', ['STUDIO_MEDIA_LIMIT', 'dev の月次コスト台帳が容量上限に達しています。管理者へ連絡してください。', 429]]
]);
const MEDIA_STATUS_ERRORS = new Map([
  [401, ['STUDIO_LOGIN', 'Strategy Navigator の dev にログインし直してください。', 401]],
  [403, ['STUDIO_DENIED', 'この映像へのアクセス権を確認してください。', 403]],
  [429, ['STUDIO_BUSY', 'dev の映像転送が一時的に制限されています。少し待って再試行してください。', 429]],
  [502, ['STUDIO_UNAVAILABLE', 'dev の映像配信ゲートウェイから一時的なエラーが返されました（502）。少し待って再試行してください。', 502]],
  [503, ['STUDIO_UNAVAILABLE', 'dev の映像配信が一時的に利用できません（503）。少し待って再試行してください。', 503]],
  [504, ['STUDIO_TIMEOUT', 'dev の映像配信がタイムアウトしました（504）。少し待って再試行してください。', 504]]
]);

async function readErrorCode(response) {
  if (!response.body || !/json/i.test(response.headers.get('content-type') ?? '')) return '';
  const chunks = [];
  let total = 0;
  try {
    for await (const chunk of response.body) {
      total += chunk.length;
      if (total > errorBodyLimit) {
        chunks.length = 0;
        return '';
      }
      chunks.push(chunk);
    }
    const buf = Buffer.concat(chunks, total);
    chunks.length = 0;
    const parsed = JSON.parse(buf.toString('utf8'));
    const code = parsed?.error;
    return typeof code === 'string' && /^[a-z0-9_]{1,64}$/.test(code) ? code : '';
  } catch {
    chunks.length = 0;
    return '';
  }
}

async function mediaStatusError(response) {
  const fallback = MEDIA_STATUS_ERRORS.get(response.status);
  if (!fallback && response.status !== 409) return undefined;
  const code = await readErrorCode(response);
  const spec = MEDIA_ERRORS.get(code) ?? fallback;
  return spec && new AdeError(spec[0], spec[1], spec[2]);
}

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
    const grant = grants.get(handle);
    const error = grant?.error;
    grant?.cancel.abort();
    grants.delete(handle);
    return error;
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
    check(length > 0 && length <= max);
    let counted = false;
    let response;
    try {
      active++;
      counted = true;
      response = await read(path, { method: 'GET', signal: AbortSignal.any([cancel.signal, signal]),
        headers: { Range: 'bytes=' + start + '-' + end, 'Accept-Encoding': 'identity' } });
      verify();
      if (response.status !== 206) {
        const mapped = await mediaStatusError(response);
        verify();
        if (mapped) {
          grant.error = { code: mapped.code, message: mapped.message };
          throw mapped;
        }
        check(false);
      }
      const h = response.headers;
      check(h.get('content-range') === 'bytes ' + start + '-' + end + '/' + size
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
      grant.error = undefined;
      grant.until = Date.now() + idle;
      return { bytes, start, end, size };
    } finally {
      if (counted) active--;
      if (response?.body && !response.bodyUsed) await response.body.cancel().catch(() => {});
    }
  }
  return { issue, stop, clear, permits, range };
}
