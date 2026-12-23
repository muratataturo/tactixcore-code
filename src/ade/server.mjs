import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { createReadStream, createWriteStream, lstatSync, mkdirSync, readFileSync, unlinkSync } from 'node:fs';
import { basename, extname, join } from 'node:path';
import { once } from 'node:events';
import { createHost } from './host.mjs';
import { AdeError, ensure, messageFor } from './errors.mjs';

const types = { html: 'text/html', css: 'text/css', mjs: 'text/javascript', svg: 'image/svg+xml', png: 'image/png' };
const assets = new Map([
  ['/', 'index.html'], ['/styles.css', 'styles.css'], ['/app.mjs', 'app.mjs'], ['/icons.mjs', 'icons.mjs'],
  ['/render.mjs', 'render.mjs'], ['/panels.mjs', 'panels.mjs'], ['/mark.svg', 'mark.svg'],
  ['/pitch.mjs', 'pitch.mjs'], ['/inspector.mjs', 'inspector.mjs'],
  ['/media.mjs', 'media.mjs'], ['/compare.mjs', 'compare.mjs'],
  ['/studio.mjs', 'studio.mjs'], ['/studio-detail.mjs', 'studio-detail.mjs'], ['/studio.css', 'studio.css'],
  ['/enhancements.css', 'enhancements.css'], ['/annotate.mjs', 'annotate.mjs'], ['/terminal.mjs', 'terminal.mjs'],
  ['/text.mjs', 'text.mjs'], ['/source.mjs', 'source.mjs'],
  ['/timeline.mjs', 'timeline.mjs'], ['/composer.mjs', 'composer.mjs'],
  ['/work.css', 'work.css'], ['/layout.css', 'layout.css'],
  ['/mascot.png', '../../../assets/mascot/idle.png']
]);
const headers = {
  'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff',
  'Cross-Origin-Resource-Policy': 'same-origin', 'Cross-Origin-Opener-Policy': 'same-origin',
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; media-src 'self' blob:; font-src 'self'; frame-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  'Permissions-Policy': 'camera=(), microphone=(self), geolocation=()'
};

const REPORT_CSP = "default-src 'self' data: blob:; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' data: https://fonts.gstatic.com; img-src 'self' data: blob:; media-src 'self' blob:; frame-src 'self'; object-src 'none'; base-uri 'self'; form-action 'none'";
const REPORT_MIME = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm'
};

function loadAssets() {
  const pages = new Map();
  for (const [url, name] of [...assets, ['/marked.mjs', import.meta.resolve('marked')]]) {
    const bytes = readFileSync(new URL(name, new URL('./ui/', import.meta.url)));
    pages.set(url, { bytes, type: types[url === '/marked.mjs' ? 'mjs' : name.split('.').pop()] });
  }
  return pages;
}

function authorized(header, token) {
  if (!header) return false;
  const supplied = Buffer.from(header);
  return supplied.length === token.length && timingSafeEqual(supplied, token);
}

const MAX_UPLOAD_BYTES = 2 * 1024 * 1024 * 1024;
const ALLOWED_VIDEO_EXTS = new Set(['.mp4', '.mov', '.webm', '.m4v']);

async function handleVideoUpload(host, req) {
  let rawName = 'match.mp4';
  if (typeof req.headers['x-filename'] === 'string' && req.headers['x-filename'].trim()) {
    try { rawName = decodeURIComponent(req.headers['x-filename']); } catch { ensure(false, 'BAD_FILENAME', 'ファイル名を確認してください。'); }
  }
  const baseName = rawName.replace(/^.*[/\\]/, '').replace(/[\u0000-\u001f\u007f]/g, '').trim() || 'match.mp4';
  const ext = extname(baseName).toLowerCase();
  ensure(ALLOWED_VIDEO_EXTS.has(ext), 'BAD_FILE_TYPE', '動画ファイル（.mp4 / .mov / .webm / .m4v）を選択してください。', 415);
  const stem = baseName.slice(0, baseName.length - ext.length).replace(/[^a-zA-Z0-9._-]+/g, '_').replace(/^\.+/, '').slice(0, 64) || 'video';
  const root = host.uploadRoot();
  const dir = join(root, 'uploads');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  ensure(!lstatSync(dir).isSymbolicLink(), 'UNSAFE_PATH', 'アップロード先が安全ではありません。', 400);
  const safeName = `${randomUUID().slice(0, 8)}-${stem}${ext}`;
  const target = join(dir, safeName);
  req.setTimeout(0);
  const ws = createWriteStream(target, { flags: 'wx', mode: 0o600 });
  const hash = createHash('sha256');
  let bytes = 0;
  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    ws.destroy();
    try { unlinkSync(target); } catch { /* ignore missing partial */ }
  };
  try {
    for await (const chunk of req) {
      bytes += chunk.length;
      if (bytes > MAX_UPLOAD_BYTES) {
        cleanup();
        ensure(false, 'PAYLOAD_LIMIT', '動画ファイルは 2 GiB 以下にしてください。', 413);
      }
      hash.update(chunk);
      if (!ws.write(chunk)) await once(ws, 'drain');
    }
    ensure(bytes > 0, 'EMPTY_FILE', '空のファイルはアップロードできません。', 400);
    await new Promise((resolve, reject) => {
      ws.once('error', reject);
      ws.end(resolve);
    });
    return { path: `uploads/${safeName}`, name: baseName, bytes, sha256: hash.digest('hex') };
  } catch (error) {
    cleanup();
    throw error;
  }
}

async function body(req) {
  ensure(req.headers['content-type'] === 'application/json', 'EXPECTED_JSON', 'JSON が必要です。', 415);
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 1024 * 1024) {
      chunks.length = 0;
      ensure(false, 'PAYLOAD_LIMIT', '送信データが大きすぎます。', 413);
    }
    chunks.push(chunk);
  }
  let data;
  try { data = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { /* invalid */ }
  ensure(data && typeof data === 'object' && !Array.isArray(data));
  return data;
}

async function watch(host, res, since) {
  if (Number.isInteger(since) && host.cursor === since && !res.destroyed && !res.writableEnded) {
    await new Promise(resolve => {
      const finish = () => { clearTimeout(timer); unsubscribe(); res.off('close', finish); resolve(); };
      const timer = setTimeout(finish, 20000);
      const unsubscribe = host.onChange(finish);
      res.once('close', finish);
    });
  }
  return { cursor: host.cursor };
}

function streamEvents(host, req, res, activeStreams) {
  req.setTimeout(0);
  res.setTimeout(0);
  res.writeHead(200, {
    ...headers,
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-store',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no'
  });
  let lastCursor = -1;
  let closed = false;
  const cleanup = () => {
    if (closed) return;
    closed = true;
    clearInterval(keepalive);
    clearTimeout(maxLife);
    unsubscribe();
    activeStreams.delete(closeNow);
    res.off('close', cleanup);
    req.off('aborted', cleanup);
  };
  const closeNow = () => {
    cleanup();
    if (!res.destroyed && !res.writableEnded) res.end();
  };
  const safeWrite = data => {
    if (closed || res.destroyed || res.writableEnded) return false;
    try { res.write(data); return true; } catch { closeNow(); return false; }
  };
  const sendCursorSafe = () => {
    if (closed || res.destroyed || res.writableEnded) return;
    const cursor = host.cursor;
    if (cursor === lastCursor) return;
    lastCursor = cursor;
    safeWrite('data: ' + JSON.stringify({ cursor }) + '\n\n');
  };
  let unsubscribe = () => {};
  const subscribe = () => {
    if (closed || res.destroyed || res.writableEnded) return;
    unsubscribe = host.onChange(() => {
      sendCursorSafe();
      if (!closed) subscribe();
    });
  };
  const keepalive = setInterval(() => {
    safeWrite(': ping\n\n');
  }, 15_000);
  keepalive.unref?.();
  // Disconnect suspended clients after 30 minutes so dead sockets are reclaimed (hermes-agent #174432).
  const maxLife = setTimeout(closeNow, 30 * 60_000);
  maxLife.unref?.();
  activeStreams.add(closeNow);
  res.once('close', cleanup);
  req.once('aborted', cleanup);
  subscribe();
  sendCursorSafe();
}

// Only pinned standalone team reviews get a bundle. The isolated helper verifies
// the display files against evidence.json before streaming any bytes to the client.
async function sendReportBundle(res, bundle) {
  const helper = fileURLToPath(new URL('../../runtime/vertex-review/scripts/report_bundle.py', import.meta.url));
  const child = spawn('python3', ['-I', '-B', helper, bundle.engineDir, bundle.bundleDigest], {
    stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true, env: { PATH: process.env.PATH }
  });
  const finished = once(child, 'close').then(([code]) => code, () => -1);
  const controller = new AbortController();
  const stop = () => {
    controller.abort();
    if (child.exitCode === null && !child.killed) child.kill();
  };
  res.once('close', stop);
  try {
    for await (const chunk of child.stdout) {
      if (res.destroyed) return;
      if (!res.headersSent) res.writeHead(200, {
        ...headers, 'Content-Type': 'application/zip', 'Content-Disposition': 'attachment; filename="review.zip"'
      });
      if (!res.write(chunk)) await once(res, 'drain', { signal: controller.signal });
    }
    ensure(await finished === 0 && res.headersSent, 'UNVERIFIED', '閲覧ファイルの照合または ZIP の作成に失敗しました。', 409);
    res.end();
  } catch (error) {
    if (res.headersSent) res.destroy();
    else if (!res.destroyed) throw error;
  } finally {
    res.off('close', stop);
    stop();
    await finished;
  }
}

export async function startAde(options) {
  const pages = loadAssets();
  const host = createHost(options);
  const token = randomBytes(32).toString('base64url');
  const auth = Buffer.from('Bearer ' + token);
  // A native video element cannot set the ADE Authorization header. Bind each
  // approved video to its own path and HttpOnly cookie, independent of that key.
  const mediaKey = randomBytes(32);
  const cookie = handle => 'adeVideo=' + createHmac('sha256', mediaKey).update(handle).digest('base64url');
  const reportCookie = handle => 'adeReport=' + createHmac('sha256', mediaKey).update('report:' + handle).digest('base64url');
  let address;
  let closing;
  const activeStreams = new Set();
  const server = createServer({ requestTimeout: 15000, headersTimeout: 10000 }, async (req, res) => {
    function reply(status, value, type = 'application/json') {
      if (res.destroyed) return;
      res.writeHead(status, { ...headers, 'Content-Type': type + (type === 'image/png' ? '' : '; charset=utf-8') });
      res.end(Buffer.isBuffer(value) ? value : JSON.stringify(value));
    }
    try {
      ensure(address && req.headers.host === address, 'WRONG_HOST', '起動時のアドレスを使ってください。', 403);
      const urlPath = req.url === '/' || req.url.startsWith('/?thread=') ? '/' : req.url;
      if (req.method === 'GET' && pages.has(urlPath)) {
        const { bytes, type } = pages.get(urlPath);
        return reply(200, bytes, type);
      }
      const path = /^\/studio-media\/([a-zA-Z0-9_-]{43})$/.exec(req.url);
      if (req.method === 'GET' && path) {
        const handle = path[1];
        const fields = req.headers;
        ensure((!fields.origin || fields.origin === 'http://' + address)
          && (!fields['sec-fetch-site'] || fields['sec-fetch-site'] === 'same-origin')
          && (!fields['sec-fetch-dest'] || fields['sec-fetch-dest'] === 'video')
          && fields.cookie?.split(/;\s*/).some(c => authorized(c, Buffer.from(cookie(handle)))),
        'DENIED', '映像を開き直してください。', 403);
        const controller = new AbortController();
        res.once('close', () => controller.abort());
        const { bytes, start, end, size } = await host.media(handle, fields.range, controller.signal);
        if (res.destroyed) return;
        res.writeHead(bytes ? 206 : 416, { ...headers, 'Cache-Control': 'private, no-store',
          'Content-Type': 'video/mp4', 'Content-Length': bytes?.length ?? 0, 'Accept-Ranges': 'bytes',
          'Content-Range': 'bytes ' + (bytes ? start + '-' + end : '*') + '/' + size });
        return res.end(bytes);
      }
      const reportMatch = /^\/report-artifact\/([a-zA-Z0-9_-]{43})\/(.+)$/.exec(urlPath.split('?')[0]);
      if (req.method === 'GET' && reportMatch) {
        const [, handle, relPath] = reportMatch;
        const fields = req.headers;
        ensure((!fields.origin || fields.origin === 'http://' + address)
          && (!fields['sec-fetch-site'] || fields['sec-fetch-site'] === 'same-origin' || fields['sec-fetch-site'] === 'none')
          && fields.cookie?.split(/;\s*/).some(c => authorized(c, Buffer.from(reportCookie(handle)))),
        'DENIED', 'レポートを開き直してください。', 403);
        if (relPath === 'review.zip') {
          const bundle = host.reportBundle(handle);
          ensure(bundle, 'NO_REPORT', 'このレポートの ZIP は利用できません。', 404);
          await sendReportBundle(res, bundle);
          return;
        }
        const resolved = host.resolveReportArtifact(handle, relPath);
        if (!resolved) {
          res.writeHead(404, { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Type': 'text/plain; charset=utf-8' });
          return res.end('Artifact not found');
        }
        const ext = extname(resolved.path).toLowerCase();
        const contentType = REPORT_MIME[ext];
        ensure(contentType, 'DENIED', '許可されていない形式です。', 403);
        const parsedUrl = new URL(req.url, 'http://' + address);
        const download = parsedUrl.searchParams.get('download') === '1';
        const baseHeaders = {
          'Cache-Control': 'private, no-store',
          'Referrer-Policy': 'no-referrer',
          'X-Content-Type-Options': 'nosniff',
          'Content-Type': contentType,
          ...(ext === '.html' || ext === '.htm' ? { 'Content-Security-Policy': resolved.interactive
            ? REPORT_CSP : "default-src 'none'; sandbox; frame-ancestors 'none'" } : {}),
          ...(download ? { 'Content-Disposition': `attachment; filename="${basename(resolved.path).replace(/[^A-Za-z0-9._-]/g, '_')}"` } : {})
        };
        if (!download && (ext === '.mp4' || ext === '.webm') && fields.range) {
          const m = /^bytes=(\d*)-(\d*)$/.exec(fields.range);
          ensure(m, 'BAD_RANGE', '範囲指定を確認してください。', 416);
          const total = resolved.size;
          const start = m[1] ? Number(m[1]) : Math.max(0, total - Number(m[2] || 0));
          const end = m[1] && m[2] ? Math.min(total - 1, Number(m[2])) : total - 1;
          if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= total || end < start) {
            res.writeHead(416, { ...baseHeaders, 'Content-Range': `bytes */${total}`, 'Content-Length': 0 });
            return res.end();
          }
          res.writeHead(206, { ...baseHeaders, 'Accept-Ranges': 'bytes', 'Content-Range': `bytes ${start}-${end}/${total}`, 'Content-Length': end - start + 1 });
          const stream = createReadStream(resolved.path, { start, end });
          res.once('close', () => stream.destroy());
          return stream.pipe(res);
        }
        res.writeHead(200, { ...baseHeaders, 'Accept-Ranges': 'bytes', 'Content-Length': resolved.size });
        const stream = createReadStream(resolved.path);
        res.once('close', () => stream.destroy());
        return stream.pipe(res);
      }
      if (req.method === 'GET' && req.url === '/api/events') {
        const fields = req.headers;
        ensure((!fields.origin || fields.origin === 'http://' + address)
          && (!fields['sec-fetch-site'] || fields['sec-fetch-site'] === 'same-origin')
          && authorized(fields.authorization, auth),
        'DENIED', '起動時のリンクから開き直してください。', 403);
        return streamEvents(host, req, res, activeStreams);
      }
      if (req.method === 'POST' && req.url === '/api/upload') {
        ensure(req.headers.origin === 'http://' + address
          && (!req.headers['sec-fetch-site'] || req.headers['sec-fetch-site'] === 'same-origin')
          && authorized(req.headers.authorization, auth),
        'DENIED', '起動時のリンクから開き直してください。', 403);
        const data = await handleVideoUpload(host, req);
        return reply(200, data);
      }
      ensure(req.method === 'POST' && /^\/api\/[a-zA-Z]+$/.test(req.url), 'NOT_FOUND', '見つかりません。', 404);
      ensure(req.headers.origin === 'http://' + address
        && (!req.headers['sec-fetch-site'] || req.headers['sec-fetch-site'] === 'same-origin')
        && authorized(req.headers.authorization, auth),
      'DENIED', '起動時のリンクから開き直してください。', 403);
      const input = await body(req);
      const action = req.url.slice(5);
      const data = action === 'watch' ? await watch(host, res, input.cursor) : await host.dispatch(action, input);
      if (action === 'studio' && !res.destroyed && ['play', 'stop'].includes(input.action)) {
        const issued = input.action === 'play';
        const handle = issued ? data.handle : input.handle;
        if (typeof handle === 'string' && /^[a-zA-Z0-9_-]{43}$/.test(handle)) {
          res.setHeader('Set-Cookie', cookie(handle) + '; Path=/studio-media/' + handle
            + '; HttpOnly; SameSite=Strict; Max-Age=' + (issued ? 7200 : 0));
        }
      }
      if (action === 'reportArtifact' && !res.destroyed && typeof data?.handle === 'string' && /^[a-zA-Z0-9_-]{43}$/.test(data.handle)) {
        res.setHeader('Set-Cookie', reportCookie(data.handle) + '; Path=/report-artifact/' + data.handle + '/'
          + '; HttpOnly; SameSite=Strict; Max-Age=7200');
      }
      reply(200, data);
    } catch (error) {
      reply(error instanceof AdeError ? error.status : 400, {
        code: error instanceof AdeError ? error.code : 'REQUEST_FAILED', message: messageFor(error)
      });
    }
  });
  server.maxConnections = 48;
  try {
    server.listen({ host: '127.0.0.1', port: options.port ?? 0, exclusive: true });
    await once(server, 'listening');
    address = '127.0.0.1:' + server.address().port;
  } catch (error) { await host.close(); throw error; }

  return {
    url: 'http://' + address + '/#' + token,
    close() {
      return closing ??= (async () => {
        for (const closeStream of [...activeStreams]) closeStream();
        const stopped = new Promise(resolve => server.close(resolve));
        server.closeAllConnections();
        await Promise.all([stopped, host.close()]);
      })();
    }
  };
}
