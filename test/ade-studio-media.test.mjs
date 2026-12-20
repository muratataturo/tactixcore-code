import test from 'node:test';
import assert from 'node:assert/strict';
import { setup } from '../test-support/ade.mjs';
import { studioFixture } from '../test-support/ade-studio.mjs';
import { startAde } from '../src/ade/server.mjs';

async function selection(query) {
  const { teams } = await query('teams');
  const team = teams[0].key;
  const { games } = await query('games', { team });
  const game = games[0].key;
  const { rows } = await query('inspect', { team, games: [game] });
  const video = rows[0].videos[0].playback;
  return { team, game, video, confirm: true };
}

async function host(t, options) {
  const f = setup(t);
  const source = studioFixture(f.profile, options);
  const { dispatch, host } = f.start({ fetchStudio: source.fetchStudio });
  const query = (action, input) => dispatch('studio', { action, ...input });
  const params = await selection(query);
  const read = (handle, range, signal = new AbortController().signal) => host.media(handle, range, signal);
  return { ...source, params, query, read };
}

test('only an explicit choice of the inspected video authorizes a fixed-size dev range', async t => {
  const c = await host(t, { respond(name, args, data) {
    if (name === 'get_video_download_info') data.chunk_bytes = 5;
  } });
  const p = c.params;
  assert(p.video);
  for (const change of [{ confirm: false }, { game: 'other' }, { video: 'v0' }, { team: 'club-a' },
    { url: 'https://example.invalid' }]) await assert.rejects(c.query('play', { ...p, ...change }));
  assert(!c.calls.some(call => ['range', 'get_video_download_info'].includes(call.name)));
  const grant = await c.query('play', p);
  assert.deepEqual(Object.keys(grant), ['handle']);
  const { handle } = grant;
  assert.match(handle, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(c.calls.at(-1).name, 'get_video_download_info');
  for (const bad of ['bytes=-0', 'bytes=17-', 'bytes=4-2', 'bytes=1-3,8-10', 'bytes=999999999999999999-', 'kb=1-3']) {
    assert.deepEqual(await c.read(handle, bad), { size: 16 });
  }
  assert(!c.calls.some(call => call.name === 'range'));
  for (const [range, expected] of [[undefined, '01234'], ['bytes=4-5', '45'], ['bytes=8-', '89abc'],
    ['bytes=-3', 'def'], ['bytes=13-30', 'def']]) {
    assert.equal((await c.read(handle, range)).bytes.toString(), expected);
  }
  await c.query('stop', { handle });
  await assert.rejects(c.read(handle), { code: 'STUDIO_EXPIRED' });
});

test('range grants expire after inactivity and never buffer an entire large video in one request', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const c = await host(t, { media: Buffer.alloc(3 * 1024 * 1024), respond(name, args, data) {
    if (name === 'get_video_download_info') data.chunk_bytes = 8 * 1024 * 1024;
  } });
  const { handle } = await c.query('play', c.params);
  t.mock.timers.tick(9 * 60000);
  const first = await c.read(handle, 'bytes=0-');
  assert.equal(first.bytes.length, 2 * 1024 * 1024);
  t.mock.timers.tick(2 * 60000);
  assert.equal((await c.read(handle, 'bytes=-1')).bytes.length, 1);
  t.mock.timers.tick(10 * 60000);
  await assert.rejects(c.read(handle, 'bytes=0-1'), { code: 'STUDIO_EXPIRED' });
  assert.equal(c.calls.filter(call => call.name === 'range').length, 2);
});

test('video access stays bound to the dev account, workspace and inspected metadata', async t => {
  let patch = {};
  const c = await host(t, { respond(name, args, data) {
    if (name === 'get_video_download_info') Object.assign(data, patch);
  } });
  for (patch of [{ account_id: 'club-b' }, { workspace_id: 'different' }, { video_id: 'v1' },
    { asset_id: 'PRIVATE_ASSET1' }, { sha256: 'b'.repeat(64) }, { size_bytes: 2 }, { chunk_bytes: 0 },
    { media_type: 'text/html' }, { download_path: '/api/studio/v1/workspaces/club-a/work1/media/PRIVATE_ASSET0' },
    { download_path: 'https://example.invalid' }]) await assert.rejects(c.query('play', c.params));
  assert(!c.calls.some(call => call.name === 'range'));
  patch = {};
  const { handle } = await c.query('play', c.params);
  c.authorize('other');
  await assert.rejects(c.read(handle), { code: 'STUDIO_EXPIRED' });
  assert(!c.calls.some(call => call.name === 'range'));
  const d = await host(t, { respond(name, args, data) {
    if (name === 'get_video_metadata') delete data.videos[0].sha256;
  } });
  assert.equal(d.params.video, undefined);
  await assert.rejects(d.query('play', d.params));
});

test('the ADE withholds mismatched segments and content from a session that logged out during transfer', async t => {
  let kind;
  const c = await host(t, { respond(name, args, res) {
    if (name !== 'range') return;
    if (kind === 'session') return void c.logout();
    if (kind === 'truncated') return new Response('short', { status: 206, headers: res.headers });
    if (kind === 'oversized') return new Response('larger than requested', { status: 206, headers: res.headers });
    if (kind === 'status') return new Response('unexpected HTML');
    res.headers.set(kind, 'wrong');
  } });
  const { handle } = await c.query('play', c.params);
  for (kind of ['x-content-sha256', 'content-range', 'content-length', 'content-type', 'content-encoding',
    'status', 'truncated', 'oversized']) await assert.rejects(c.read(handle), { code: 'STUDIO_MEDIA' });
  kind = 'session';
  await assert.rejects(c.read(handle), { code: 'STUDIO_EXPIRED' });
});

test('the loopback media route requires its own cookie and exposes only the requested video bytes', async t => {
  const { root, profile } = setup(t);
  const f = studioFixture(profile);
  const app = await startAde({ root, profile, env: {}, fetchStudio: f.fetchStudio });
  t.after(() => app.close());
  const { origin, hash } = new URL(app.url);
  let cookie;
  const query = async (action, params) => {
    const res = await fetch(origin + '/api/studio', { method: 'POST', headers: {
      Origin: origin, Authorization: 'Bearer ' + hash.slice(1), 'Content-Type': 'application/json'
    }, body: JSON.stringify({ action, ...params }) });
    assert.equal(res.status, 200);
    cookie = res.headers.get('set-cookie');
    return res.json();
  };
  const p = await selection(query);
  assert.equal(cookie, null);
  const { handle } = await query('play', p);
  const url = origin + '/studio-media/' + handle;
  assert(cookie.includes('Path=/studio-media/' + handle + '; HttpOnly; SameSite=Strict'));
  const secret = cookie.split(';')[0];
  assert(!secret.includes(handle) && !secret.includes(hash.slice(1)));
  const request = extra => fetch(url, { headers: { Cookie: secret, ...extra } });
  for (const extra of [{ Cookie: '' }, { Cookie: hash.slice(1) }, { Origin: 'http://example.invalid' },
    { 'Sec-Fetch-Site': 'cross-site' }, { 'Sec-Fetch-Dest': 'document' }]) assert.equal((await request(extra)).status, 403);
  const second = await query('play', p);
  assert.notEqual(handle, second.handle);
  assert.equal((await request({ Cookie: cookie.split(';')[0] })).status, 403);
  const invalid = await request({ Range: 'bytes=20-' });
  assert.equal(invalid.status, 416);
  assert.equal(invalid.headers.get('content-range'), 'bytes */16');
  assert(!f.calls.some(call => call.name === 'range'));
  const valid = await request({ Range: 'bytes=3-7', 'Sec-Fetch-Dest': 'video', 'Sec-Fetch-Site': 'same-origin' });
  assert.equal(valid.status, 206);
  assert.equal(valid.headers.get('content-range'), 'bytes 3-7/16');
  assert.equal(valid.headers.get('cache-control'), 'private, no-store');
  assert.equal(valid.headers.get('content-type'), 'video/mp4');
  assert.equal(valid.headers.get('x-content-sha256'), null);
  assert.equal(await valid.text(), '34567');
  await query('stop', { handle });
  assert(cookie.endsWith('Max-Age=0'));
  assert.equal((await request()).status, 410);
});

test('known backend media error codes are mapped without leaking raw upstream text and returned by stop', async t => {
  let reply = () => new Response('ok');
  const c = await host(t, { respond(name, args, res) {
    if (name === 'range') return reply(res);
  } });
  const cases = [
    [503, { error: 'monthly_cost_quote_expired', secret: 'LEAK_TOKEN' }, 'STUDIO_MEDIA_EXPIRED', 'monthly_cost_quote_expired'],
    [429, { error: 'monthly_cost_limit' }, 'STUDIO_MEDIA_LIMIT', 'monthly_cost_limit'],
    [409, { error: 'monthly_batch_ledger_changed' }, 'STUDIO_MEDIA_CONFIG', '一致していません'],
    [409, { error: 'monthly_execution_not_funded' }, 'STUDIO_MEDIA_CONFIG', '実行予算確認'],
    [429, { error: 'monthly_state_capacity' }, 'STUDIO_MEDIA_LIMIT', '容量上限'],
    [401, { error: 'unknown_secret_detail' }, 'STUDIO_LOGIN', 'ログインし直して'],
    [403, { error: 'unknown_secret_detail' }, 'STUDIO_DENIED', 'アクセス権'],
    [503, { error: 'raw_upstream_secret' }, 'STUDIO_UNAVAILABLE', '一時的に利用できません']
  ];
  for (const [status, body, code, snippet] of cases) {
    const { handle } = await c.query('play', c.params);
    reply = () => new Response(JSON.stringify(body), {
      status, headers: { 'Content-Type': 'application/json' }
    });
    await assert.rejects(c.read(handle), error => {
      assert.equal(error.code, code);
      assert.equal(error.status, status);
      assert(error.message.includes(snippet));
      assert(!error.message.includes('LEAK_TOKEN'));
      assert(!error.message.includes('raw_upstream_secret'));
      assert(!error.message.includes('unknown_secret_detail'));
      return true;
    });
    const stopped = await c.query('stop', { handle });
    assert.equal(stopped.error?.code, code);
    assert(stopped.error?.message.includes(snippet));
  }
  const { handle: oversizedHandle } = await c.query('play', c.params);
  reply = () => new Response(JSON.stringify({ error: 'monthly_cost_quote_expired', pad: 'x'.repeat(5000) }), {
    status: 503, headers: { 'Content-Type': 'application/json' }
  });
  await assert.rejects(c.read(oversizedHandle), { code: 'STUDIO_UNAVAILABLE', status: 503 });
  assert.equal((await c.query('stop', { handle: oversizedHandle })).error?.code, 'STUDIO_UNAVAILABLE');

  const { handle: recoveredHandle } = await c.query('play', c.params);
  reply = () => new Response(JSON.stringify({ error: 'monthly_cost_quote_expired' }), {
    status: 503, headers: { 'Content-Type': 'application/json' }
  });
  await assert.rejects(c.read(recoveredHandle), { code: 'STUDIO_MEDIA_EXPIRED' });
  reply = res => res;
  assert.equal((await c.read(recoveredHandle, 'bytes=0-3')).bytes.toString(), '0123');
  assert.deepEqual(await c.query('stop', { handle: recoveredHandle }), {});
});
