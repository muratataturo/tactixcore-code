import { createServer } from 'node:http';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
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
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; media-src 'self' blob:; font-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  'Permissions-Policy': 'camera=(), microphone=(self), geolocation=()'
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
  const sendCursor = () => {
    if (closed || res.destroyed || res.writableEnded) return;
    const cursor = host.cursor;
    if (cursor === lastCursor) return;
    lastCursor = cursor;
    res.write('data: ' + JSON.stringify({ cursor }) + '\n\n');
  };
  const cleanup = () => {
    if (closed) return;
    closed = true;
    clearInterval(keepalive);
    unsubscribe();
    activeStreams.delete(closeNow);
    res.off('close', cleanup);
    req.off('aborted', cleanup);
  };
  const closeNow = () => {
    cleanup();
    if (!res.destroyed && !res.writableEnded) res.end();
  };
  let unsubscribe = () => {};
  const subscribe = () => {
    if (closed || res.destroyed || res.writableEnded) return;
    unsubscribe = host.onChange(() => {
      sendCursor();
      if (!closed) subscribe();
    });
  };
  const keepalive = setInterval(() => {
    if (!closed && !res.destroyed && !res.writableEnded) res.write(': ping\n\n');
  }, 15_000);
  keepalive.unref?.();
  activeStreams.add(closeNow);
  res.once('close', cleanup);
  req.once('aborted', cleanup);
  subscribe();
  sendCursor();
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
      if (req.method === 'GET' && req.url === '/api/events') {
        const fields = req.headers;
        ensure((!fields.origin || fields.origin === 'http://' + address)
          && (!fields['sec-fetch-site'] || fields['sec-fetch-site'] === 'same-origin')
          && authorized(fields.authorization, auth),
        'DENIED', '起動時のリンクから開き直してください。', 403);
        return streamEvents(host, req, res, activeStreams);
      }
      ensure(req.method === 'POST' && /^\/api\/[a-zA-Z]+$/.test(req.url), 'NOT_FOUND', '見つかりません。', 404);
      ensure(req.headers.origin === 'http://' + address && authorized(req.headers.authorization, auth),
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
