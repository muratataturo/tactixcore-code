import { createServer } from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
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
  ['/source.mjs', 'source.mjs'],
  ['/timeline.mjs', 'timeline.mjs'], ['/composer.mjs', 'composer.mjs'],
  ['/work.css', 'work.css'], ['/layout.css', 'layout.css'],
  ['/mascot.png', '../../../assets/mascot/idle.png']
]);
const headers = {
  'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff',
  'Cross-Origin-Resource-Policy': 'same-origin', 'Cross-Origin-Opener-Policy': 'same-origin',
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; media-src blob:; font-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()'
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
    ensure(size <= 1024 * 1024, 'PAYLOAD_LIMIT', '送信データが大きすぎます。', 413);
    chunks.push(chunk);
  }
  let data;
  try { data = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { /* invalid */ }
  ensure(data && typeof data === 'object' && !Array.isArray(data));
  return data;
}

async function watch(host, res, since) {
  if (host.cursor === since) {
    await new Promise(resolve => {
      const finish = () => { clearTimeout(timer); unsubscribe(); res.off('close', finish); resolve(); };
      const timer = setTimeout(finish, 20000);
      const unsubscribe = host.onChange(finish);
      res.once('close', finish);
    });
  }
  return { cursor: host.cursor };
}

export async function startAde(options) {
  const pages = loadAssets();
  const host = createHost(options);
  const token = randomBytes(32).toString('base64url');
  const auth = Buffer.from('Bearer ' + token);
  let address;
  let closing;
  const server = createServer({ requestTimeout: 15000, headersTimeout: 10000 }, async (req, res) => {
    function reply(status, value, type = 'application/json') {
      if (res.destroyed) return;
      res.writeHead(status, { ...headers, 'Content-Type': type + (type === 'image/png' ? '' : '; charset=utf-8') });
      res.end(Buffer.isBuffer(value) ? value : JSON.stringify(value));
    }
    try {
      ensure(address && req.headers.host === address, 'WRONG_HOST', '起動時のアドレスを使ってください。', 403);
      if (req.method === 'GET' && pages.has(req.url)) {
        const { bytes, type } = pages.get(req.url);
        return reply(200, bytes, type);
      }
      ensure(req.method === 'POST' && /^\/api\/[a-zA-Z]+$/.test(req.url), 'NOT_FOUND', '見つかりません。', 404);
      ensure(req.headers.origin === 'http://' + address && authorized(req.headers.authorization, auth),
        'DENIED', '起動時のリンクから開き直してください。', 403);
      const input = await body(req);
      const action = req.url.slice(5);
      const data = action === 'watch' ? await watch(host, res, input.cursor) : await host.dispatch(action, input);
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
        const stopped = new Promise(resolve => server.close(resolve));
        server.closeAllConnections();
        await Promise.all([stopped, host.close()]);
      })();
    }
  };
}
