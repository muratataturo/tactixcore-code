import assert from 'node:assert/strict';
import { test } from 'node:test';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { request } from 'node:http';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { main } from '../src/cli.mjs';
import { startAde } from '../src/ade/server.mjs';
import { createDemo } from '../src/ade/demo.mjs';
import { setup } from '../test-support/ade.mjs';
import { fixtureKey } from '../test-support/ade-stream.mjs';

const cli = fileURLToPath(new URL('../bin/tactixcore-code.mjs', import.meta.url));

test('the bundled example edit reproduces the half-by-half shot totals after approval', async t => {
  const f = setup(t);
  const demo = createDemo(f.base);
  const c = f.start({ ...demo, demo: true });
  const { threads, thread } = await c.dispatch('init');
  const id = threads.find(row => row.pending === 1).id;
  const { changes } = await c.read(id);
  const original = readFileSync(join(demo.root, 'analysis.mjs'), 'utf8');
  await c.action('approve', { change: changes[0].id }, id);
  // This is a fixed, checked-in example created in an empty test directory.
  const { summarize } = await import(pathToFileURL(join(demo.root, 'analysis.mjs')));
  assert.deepEqual(summarize(thread.match.shots, 1), { shots: 5, xg: '0.57', xgPerShot: '0.11' });
  assert.deepEqual(summarize(thread.match.shots, 2), { shots: 7, xg: '1.29', xgPerShot: '0.18' });
  assert.equal(summarize([], 2).xgPerShot, null);
  await c.action('undo', { change: changes[0].id }, id);
  assert.equal(readFileSync(join(demo.root, 'analysis.mjs'), 'utf8'), original);
});

function connection(url) {
  const { hash, origin } = new URL(url);
  const headers = { Origin: origin, Authorization: 'Bearer ' + hash.slice(1), 'Content-Type': 'application/json' };
  async function api(action, body = {}, override = {}) {
    const response = await fetch(origin + '/api/' + action, { method: 'POST', headers: { ...headers, ...override },
      body: typeof body === 'string' ? body : JSON.stringify(body) });
    return { status: response.status, data: await response.json() };
  }
  return { api, origin };
}

test('loopback host serves a fixed asset set and only accepts same-origin authenticated JSON', async t => {
  const { root, profile } = setup(t);
  const instance = await startAde({ root, profile, env: {}, key: fixtureKey });
  t.after(() => instance.close());
  const { api, origin } = connection(instance.url);
  assert.equal(new URL(origin).hostname, '127.0.0.1');
  const page = await fetch(origin);
  assert.equal(page.status, 200);
  assert.equal(page.headers.get('cache-control'), 'no-store');
  assert.equal(page.headers.get('referrer-policy'), 'no-referrer');
  assert.match(page.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  const html = await page.text();
  assert(!html.includes(fixtureKey));
  assert(!html.includes(new URL(instance.url).hash.slice(1)));
  assert.match(html, /app\.mjs/);
  for (const path of ['/app.mjs', '/styles.css', '/mascot.png', '/mark.svg', '/marked.mjs']) {
    assert.equal((await fetch(origin + path)).status, 200);
  }
  for (const path of ['/api/init', '/package.json', '/src/ade/host.mjs', '/index.html']) {
    assert.equal((await fetch(origin + path)).status, 404);
  }
  const wrongHost = await new Promise((resolve, reject) => {
    const req = request(origin, { headers: { host: 'elsewhere.invalid' } }, res => { res.resume(); resolve(res.statusCode); });
    req.on('error', reject);
    req.end();
  });
  assert.equal(wrongHost, 403);
  for (const headers of [{ Origin: 'https://elsewhere.invalid' }, { Origin: 'null' }, { Authorization: '' }]) {
    assert.equal((await api('init', {}, headers)).status, 403);
  }
  assert.equal((await api('init', {}, { 'Content-Type': 'text/plain' })).status, 415);
  assert.equal((await api('init', '{')).status, 400);
  assert.equal((await api('init', { oversized: 'x'.repeat(1024 * 1024) })).status, 413);
  const init = await api('init');
  assert.equal(init.status, 200);
  assert.equal(init.data.providerAvailable, true);
  assert.doesNotMatch(JSON.stringify(init), /sk-or-v1-/);
  const { id, revision } = init.data.thread;
  const waiting = api('watch', { cursor: init.data.cursor });
  const result = await api('rename', { id, revision, title: 'New title' });
  assert.equal(result.status, 200);
  assert.ok((await waiting).data.cursor > init.data.cursor);
  assert.equal((await api('rename', { id, revision, title: 'Stale' })).status, 409);
  assert.equal((await api('unknown', { id, revision: revision + 1 })).status, 400);
  await instance.close();
  await instance.close();
});

test('v0.94: GET /api/events streams cursor updates with auth guard and cleans up on abort', async t => {
  const { parseSseChunks } = await import('../src/ade/ui/text.mjs');
  const firstChunk = parseSseChunks(': ping\n\ndata: {"cursor":1}\n\ndata: {"cur');
  assert.deepEqual(firstChunk.events, [{ cursor: 1 }]);
  assert.equal(firstChunk.rest, 'data: {"cur');
  const secondChunk = parseSseChunks(firstChunk.rest + 'sor":2}\n\n');
  assert.deepEqual(secondChunk.events, [{ cursor: 2 }]);
  assert.equal(secondChunk.rest, '');

  const { root, profile } = setup(t);
  const instance = await startAde({ root, profile, env: {}, key: fixtureKey });
  t.after(() => instance.close());
  const { api, origin } = connection(instance.url);
  const token = new URL(instance.url).hash.slice(1);
  assert.equal((await fetch(origin + '/api/events')).status, 403);
  assert.equal((await fetch(origin + '/api/events', {
    headers: { Authorization: 'Bearer ' + token, Origin: 'https://elsewhere.invalid' }
  })).status, 403);

  const ac = new AbortController();
  const sseRes = await fetch(origin + '/api/events', {
    headers: { Authorization: 'Bearer ' + token, Accept: 'text/event-stream' },
    signal: ac.signal
  });
  assert.equal(sseRes.status, 200);
  assert.match(sseRes.headers.get('content-type'), /text\/event-stream/);
  const reader = sseRes.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  const pending = [];
  const readEvent = async () => {
    while (!pending.length) {
      const { value, done } = await reader.read();
      if (done) throw new Error('SSE ended early');
      buf += decoder.decode(value, { stream: true });
      const parsed = parseSseChunks(buf);
      buf = parsed.rest;
      pending.push(...parsed.events);
    }
    return pending.shift();
  };
  const initial = await readEvent();
  const init = await api('init');
  assert.ok(initial.cursor >= 0);
  await api('rename', { id: init.data.thread.id, revision: init.data.thread.revision, title: 'SSE Rename 1' });
  let next = await readEvent();
  while (next.cursor <= init.data.cursor) next = await readEvent();
  assert.ok(next.cursor > init.data.cursor);
  // Verify stream resubscribes after host.onChange (signal.once) fires!
  const prevCursor = next.cursor;
  await api('rename', { id: init.data.thread.id, revision: init.data.thread.revision + 1, title: 'SSE Rename 2' });
  next = await readEvent();
  while (next.cursor <= prevCursor) next = await readEvent();
  assert.ok(next.cursor > prevCursor);
  ac.abort();
  await reader.cancel().catch(() => {});
  await instance.close();
});

test('ADE option combinations and help do not inspect the environment or expose a supplied key', async () => {
  const run = async (...args) => {
    const output = [];
    const code = await main(['ade', ...args], { env: {}, out: x => output.push(x), err: x => output.push(x) });
    assert.doesNotMatch(output.join('\n'), /sk-or-v1-/);
    return code;
  };
  assert.equal(await run('--help'), 0);
  for (const args of [['--port', '65536'], ['--port', '-1'], ['--demo', '--match', 'test.json'], ['--demo', '--allow-tests'],
    ['--offline', '--allow-tests'], ['--demo', '--workspace', '.'], ['--port', '0', '--port', '0'],
    ['--unknown'], ['--key-file', fixtureKey, '--offline']]) assert.equal(await run(...args), 2);
  assert.equal(await run('--no-open', '--key-file', fixtureKey), 1);
});

test('demo CLI makes a disposable workspace, ignores inherited configuration and shuts down cleanly', { timeout: 20000 }, async t => {
  const f = setup(t);
  const child = spawn(process.execPath, [cli, 'ade', '--demo', '--no-open', '--port', '0'], {
    cwd: f.root, env: { HOME: f.root, TMPDIR: f.base, PATH: process.env.PATH, OPENROUTER_API_KEY: fixtureKey,
      TACTIXCORE_PLAYGROUND: '/missing/playground' }, stdio: ['ignore', 'pipe', 'pipe'] });
  const exited = once(child, 'exit');
  t.after(() => { if (child.exitCode === null) child.kill(); });
  const output = createInterface({ input: child.stdout });
  const [line] = await Promise.race([once(output, 'line'), exited.then(() => [null])]);
  assert(line?.startsWith('TactixCore Code ADE'));
  assert(!line.includes(fixtureKey));
  const { api } = connection(line.split(' ').at(-1));
  const { data: info } = await api('init');
  assert.equal(info.demo, true);
  assert.equal(info.offline, true);
  assert.equal(info.providerAvailable, false);
  assert.equal(info.thread.match.shots.length, 12);
  assert.equal(info.threads.filter(t => t.pending > 0).length, 1);
  assert.equal((await api('reviews')).data.items.length, 1);
  assert.ok(existsSync(info.rootPath));
  child.kill('SIGTERM');
  assert.equal((await exited)[0], 0);
  assert(!existsSync(info.rootPath));
  assert.deepEqual(readdirSync(f.root), []);
});
