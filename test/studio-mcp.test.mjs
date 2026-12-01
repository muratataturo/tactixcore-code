import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createPublicKey, randomBytes, verify as cryptoVerify } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, unlinkSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { main } from '../src/cli.mjs';
import {
  createStudioTool, createTerminalProgressReporter, DEFAULT_CACHE_POLICY, formatBytes, formatDuration,
  formatProgressLine, manageCacheCleanSchedule, renderProgressBar, StudioDataManager, studioExtension
} from '../src/studio-mcp.mjs';

function verifyDpop(proof, method, expectedUrl, expectedJwk, expectedToken = null) {
  const [a, b, c] = proof.split('.');
  const header = JSON.parse(Buffer.from(a, 'base64url').toString('utf8'));
  const payload = JSON.parse(Buffer.from(b, 'base64url').toString('utf8'));
  assert.equal(header.typ, 'dpop+jwt');
  assert.equal(header.alg, 'EdDSA');
  assert.deepEqual(header.jwk, expectedJwk);
  const pubKey = createPublicKey({ key: header.jwk, format: 'jwk' });
  assert.equal(cryptoVerify(null, Buffer.from(`${a}.${b}`, 'utf8'), pubKey, Buffer.from(c, 'base64url')), true);
  assert.equal(payload.htm, method.toUpperCase());
  assert.equal(payload.htu, expectedUrl);
  if (expectedToken) {
    assert.equal(payload.ath, createHash('sha256').update(expectedToken, 'utf8').digest('base64url'));
  }
}

async function startMockStudio({ videoSizeBytes = null, failMediaFirstN = 0 } = {}) {
  const videoBytes = videoSizeBytes
    ? Buffer.alloc(videoSizeBytes, 0x61)
    : Buffer.from('MOCK_VIDEO_BYTES_'.repeat(2500));
  const videoSha = createHash('sha256').update(videoBytes).digest('hex');
  const requests = new Map();
  const codes = new Map();
  const devices = new Map();
  let mediaCalls = 0;
  let refreshCalls = 0;
  let mediaFailuresRemaining = failMediaFirstN;

  const server = createServer(async (req, res) => {
    const origin = `http://127.0.0.1:${server.address().port}`;
    const url = new URL(req.url, origin);
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const raw = Buffer.concat(chunks).toString('utf8');
    const json = (status, data) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(data)); };

    if (req.method === 'POST' && url.pathname === '/auth/requests') {
      const body = JSON.parse(raw);
      assert.equal(body.client_id, 'tactixcore-code');
      const rid = randomBytes(8).toString('hex');
      requests.set(rid, body);
      return json(200, { request_id: rid, authorization_uri: `${origin}/auth/authorize/${rid}` });
    }
    if (req.method === 'GET' && url.pathname.startsWith('/auth/authorize/')) {
      const rid = url.pathname.split('/').pop();
      const row = requests.get(rid);
      const code = randomBytes(16).toString('base64url');
      codes.set(code, row);
      res.writeHead(303, { Location: `${row.redirect_uri}?code=${encodeURIComponent(code)}&state=${encodeURIComponent(row.state)}` });
      res.end();
      return;
    }
    if (req.method === 'POST' && url.pathname === '/auth/token') {
      const form = new URLSearchParams(raw);
      if (form.get('grant_type') === 'refresh_token') {
        refreshCalls++;
        const device = devices.get(form.get('device_id'));
        if (!device || device.refresh !== form.get('refresh_token')) return json(401, { error: 'invalid_grant' });
        verifyDpop(req.headers.dpop, 'POST', `${origin}/auth/token`, device.jwk);
        const access = 'acc_' + randomBytes(12).toString('hex');
        const refresh = 'ref_' + randomBytes(12).toString('hex');
        device.access = access;
        device.refresh = refresh;
        return json(200, { access_token: access, refresh_token: refresh, token_type: 'DPoP', expires_in: 900, scope: 'workspace:read' });
      }
      const code = form.get('code');
      const row = codes.get(code);
      codes.delete(code);
      assert.equal(createHash('sha256').update(form.get('code_verifier'), 'ascii').digest('base64url'), row.code_challenge);
      verifyDpop(req.headers.dpop, 'POST', `${origin}/auth/token`, row.jwk);
      const deviceId = randomBytes(8).toString('hex');
      const access = 'acc_' + randomBytes(12).toString('hex');
      const refresh = 'ref_' + randomBytes(12).toString('hex');
      devices.set(deviceId, { jwk: row.jwk, access, refresh });
      return json(200, { access_token: access, refresh_token: refresh, device_id: deviceId, token_type: 'DPoP', expires_in: 900, scope: 'workspace:read' });
    }
    const auth = () => {
      const h = req.headers.authorization || '';
      if (!h.startsWith('DPoP ')) return null;
      const tok = h.slice(5);
      const found = [...devices.entries()].find(([, d]) => d.access === tok);
      if (!found) return null;
      verifyDpop(req.headers.dpop, req.method, `${origin}${url.pathname}`, found[1].jwk, tok);
      return found;
    };
    if (req.method === 'POST' && url.pathname === '/auth/revoke') {
      const a = auth();
      if (!a) return json(401, { error: 'auth_required' });
      devices.delete(a[0]);
      return json(200, { revoked: true });
    }
    if (req.method === 'POST' && url.pathname === '/mcp/studio/') {
      if (!auth()) return json(401, { error: 'auth_required' });
      const rpc = JSON.parse(raw);
      if (rpc.method === 'notifications/initialized') { res.writeHead(202); res.end(); return; }
      if (rpc.method === 'initialize') return json(200, { jsonrpc: '2.0', id: rpc.id, result: { protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'tactixcore-studio-mcp', version: '1.0.0' } } });
      if (rpc.method === 'tools/call') {
        const { name, arguments: args } = rpc.params;
        let data;
        if (name === 'list_workspaces') data = { workspaces: [{ id: 'm1', owner_team_id: 'team_a', name: 'Match 1' }], count: 1 };
        if (name === 'get_video_metadata') data = { team_id: args.team_id, game_id: args.game_id, workspace_id: args.game_id, count: 1, videos: [{ id: 'v1', asset_id: 'a1', filename: 'clip.mp4', sha256: videoSha, size_bytes: videoBytes.length, download_path: `/api/studio/v1/workspaces/${args.team_id}/${args.game_id}/media/a1` }] };
        if (name === 'get_transition_annotations') data = { team_id: args.team_id, game_id: args.game_id, workspace_id: args.game_id, content_revision: 2, count: 1, items: [{ id: 'tr1', video: { id: 'v1' }, segment: { start_sec: 1, end_sec: 5 } }] };
        if (name === 'get_video_download_info') data = { team_id: args.team_id, game_id: args.game_id, workspace_id: args.game_id, video_id: 'v1', asset_id: 'a1', filename: 'clip.mp4', sha256: videoSha, size_bytes: videoBytes.length, download_path: `/api/studio/v1/workspaces/${args.team_id}/${args.game_id}/media/a1`, chunk_bytes: 20000 };
        return json(200, { jsonrpc: '2.0', id: rpc.id, result: { content: [{ type: 'text', text: JSON.stringify(data) }], structuredContent: data, isError: false } });
      }
    }
    if (req.method === 'GET' && url.pathname === '/api/studio/v1/workspaces/team_a/m1/media/a1') {
      if (!auth()) return json(401, { error: 'auth_required' });
      mediaCalls++;
      if (mediaFailuresRemaining > 0) {
        mediaFailuresRemaining--;
        return json(503, { error: 'temporarily_unavailable' });
      }
      const range = req.headers.range;
      const [, s, e] = range.match(/^bytes=(\d+)-(\d+)$/);
      const slice = videoBytes.subarray(Number(s), Number(e) + 1);
      res.writeHead(206, { 'Content-Type': 'video/mp4', 'Content-Length': String(slice.length), 'Content-Range': `bytes ${s}-${e}/${videoBytes.length}` });
      res.end(slice);
      return;
    }
    json(404, { error: 'not_found' });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return { origin: `http://127.0.0.1:${server.address().port}`, videoBytes, videoSha, getMediaCalls: () => mediaCalls, getRefreshCalls: () => refreshCalls, close: () => new Promise(resolve => server.close(resolve)) };
}

test('standalone tactixcore-code CLI supports --version and studio commands from any directory', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'tc-code-studio-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const outputs = [];
  assert.equal(await main(['--version'], { out: s => outputs.push(s), err: () => {} }), 0);
  const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.ok(outputs[0].startsWith(`tactixcore-code ${version} (pi `));

  const helpOut = [];
  assert.equal(await main(['--help'], { out: s => helpOut.push(s), err: () => {} }), 0);
  assert.match(helpOut[0], /studio login\|status\|logout\|teams\|games\|.*--quiet/);

  const statusOut = [];
  assert.equal(await main(['studio', 'status', '--environment', 'dev'], {
    env: { XDG_CONFIG_HOME: dir },
    out: s => statusOut.push(s),
    err: () => {}
  }), 0);
  const parsed = JSON.parse(statusOut[0]);
  assert.equal(parsed.connected, false);
  assert.equal(parsed.environment, 'dev');
});

test('StudioDataManager, studio_mcp tool, and /studio extension handle OAuth, cache, clean, and auto-refetch', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'tc-code-studio-e2e-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const mock = await startMockStudio();
  t.after(mock.close);

  const manager = new StudioDataManager(dir, {
    async openBrowser(authUri) {
      const r = await fetch(authUri, { redirect: 'manual' });
      assert.equal(r.status, 303);
      assert.equal((await fetch(r.headers.get('location'))).status, 200);
    }
  });

  const tool = createStudioTool(manager);
  const runTool = async args => JSON.parse((await tool.execute('id', args)).content[0].text);

  const loggedIn = await runTool({ action: 'login', environment: 'dev', origin: mock.origin });
  assert.equal(loggedIn.connected, true);
  assert.equal(statSync(join(dir, 'studio-auth.json')).mode & 0o777, 0o600);

  const first = await runTool({ action: 'ensure_match', environment: 'dev', origin: mock.origin, team_id: 'team_a', workspace_id: 'm1' });
  assert.equal(first.videos[0].source, 'remote');
  assert.equal(first.videos[0].sha256, mock.videoSha);
  assert.deepEqual(readFileSync(first.videos[0].path), mock.videoBytes);
  const callsAfterFirst = mock.getMediaCalls();

  const second = await runTool({ action: 'ensure_match', environment: 'dev', origin: mock.origin, team_id: 'team_a', workspace_id: 'm1' });
  assert.equal(second.videos[0].source, 'cache');
  assert.equal(mock.getMediaCalls(), callsAfterFirst);

  // External delete -> auto-refetch
  unlinkSync(first.videos[0].path);
  assert.equal(existsSync(first.videos[0].path), false);
  const refetched = await runTool({ action: 'ensure_video', environment: 'dev', origin: mock.origin, team_id: 'team_a', workspace_id: 'm1', video_id: 'v1' });
  assert.equal(refetched.source, 'remote');
  assert.equal(refetched.refetched_missing, true);

  // /studio command registration & clean
  const commands = new Map();
  studioExtension(manager)({ registerCommand: (name, def) => commands.set(name, def) });
  assert.ok(commands.has('studio'));
  const notifications = [];
  await commands.get('studio').handler('clean --videos-only', { ui: { notify: (msg, level) => notifications.push({ msg, level }) } });
  assert.match(notifications[0].msg, /removed 1 files/);
  assert.equal(existsSync(refetched.path), false);

  await runTool({ action: 'logout', environment: 'dev', origin: mock.origin });
});

test('progress formatting and stderr terminal reporting keep stdout clean JSON', async t => {
  assert.equal(formatBytes(0), '0 B');
  assert.equal(formatBytes(1536), '1.50 KiB');
  assert.equal(formatBytes(3 * 1024 * 1024 * 1024), '3.00 GiB');
  assert.equal(formatDuration(45), '45s');
  assert.equal(formatDuration(125), '2m05s');
  assert.equal(formatDuration(3665), '1h01m');
  assert.equal(renderProgressBar(50, 10), '[█████░░░░░]');

  const dlLine = formatProgressLine({
    phase: 'download',
    prefix: 'video 1/1',
    filename: 'veo.mp4',
    completed: 512 * 1024 * 1024,
    total: 1024 * 1024 * 1024,
    bytesPerSec: 16 * 1024 * 1024,
    etaSec: 32
  });
  assert.match(dlLine, /\[studio\] video 1\/1 \[██████████░░░░░░░░░░\]  50\.0%/);
  assert.match(dlLine, /ETA 32s/);
  assert.match(dlLine, /veo\.mp4/);

  // TTY reporter writes inline ANSI updates and clears on finish
  const ttyWrites = [];
  const ttyReporter = createTerminalProgressReporter({
    stream: { isTTY: true, write: s => ttyWrites.push(s) }
  });
  ttyReporter.report({ phase: 'download', prefix: 'video 1/1', filename: 'a.mp4', completed: 10, total: 100 });
  ttyReporter.finish();
  assert.ok(ttyWrites.some(w => w.includes('\r\x1b[2K')));
  assert.equal(ttyWrites.at(-1), '\n');

  // Non-TTY reporter emits newline-delimited lines; quiet reporter emits nothing
  const pipeWrites = [];
  const pipeReporter = createTerminalProgressReporter({
    stream: { isTTY: false, write: s => pipeWrites.push(s) }
  });
  pipeReporter.report({ phase: 'step', message: '[1/2] metadata: fetching' });
  pipeReporter.finish();
  assert.equal(pipeWrites.length, 1);
  assert.match(pipeWrites[0], /^\[studio\] \[1\/2\] metadata: fetching\n$/);

  const quietWrites = [];
  const quietReporter = createTerminalProgressReporter({
    quiet: true,
    stream: { isTTY: false, write: s => quietWrites.push(s) }
  });
  quietReporter.report({ phase: 'step', message: '[1/2] metadata' });
  quietReporter.finish();
  assert.equal(quietWrites.length, 0);

  // End-to-end fetch with progressStream -> stderr gets progress, stdout stays pure JSON
  const dir = mkdtempSync(join(tmpdir(), 'tc-code-studio-progress-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const mock = await startMockStudio();
  t.after(mock.close);

  const manager = new StudioDataManager(dir, {
    async openBrowser(authUri) {
      const r = await fetch(authUri, { redirect: 'manual' });
      await fetch(r.headers.get('location'));
    }
  });
  await manager.oauth.login({ environment: 'dev', origin: mock.origin });

  const stdoutChunks = [];
  const stderrChunks = [];
  const { runStudioCommand } = await import('../src/studio-mcp.mjs');
  const code = await runStudioCommand(
    ['fetch', '--team', 'team_a', '--game', 'm1', '--environment', 'dev', '--origin', mock.origin],
    {
      profile: dir,
      out: s => stdoutChunks.push(s),
      err: () => {},
      progressStream: { isTTY: false, write: s => stderrChunks.push(s) }
    }
  );
  assert.equal(code, 0);
  const parsed = JSON.parse(stdoutChunks.join(''));
  assert.equal(parsed.videos[0].source, 'remote');
  assert.ok(stderrChunks.some(s => s.includes('[studio]')));
  assert.ok(stderrChunks.some(s => s.includes(' done ')));

  // --quiet suppresses stderr progress
  const quietStdout = [];
  const quietStderr = [];
  const codeQuiet = await runStudioCommand(
    ['fetch', '--team', 'team_a', '--game', 'm1', '--environment', 'dev', '--origin', mock.origin, '--quiet'],
    {
      profile: dir,
      out: s => quietStdout.push(s),
      err: () => {},
      progressStream: { isTTY: false, write: s => quietStderr.push(s) }
    }
  );
  assert.equal(codeQuiet, 0);
  assert.equal(JSON.parse(quietStdout.join('')).videos[0].source, 'cache');
  assert.equal(quietStderr.length, 0);
});

test('multi-chunk video download (>10 chunks) cleans up WriteStream error listeners without MaxListenersExceededWarning', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'tc-code-studio-multichunk-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  // 16 chunks of 64 KiB (minimum chunkBytes in ensureVideoFile) -> exceeds default 10-listener limit if leaked
  const mock = await startMockStudio({ videoSizeBytes: 16 * 64 * 1024 });
  t.after(mock.close);

  const warnings = [];
  const onWarning = w => warnings.push(w);
  process.on('warning', onWarning);
  t.after(() => process.off('warning', onWarning));

  const manager = new StudioDataManager(dir, {
    async openBrowser(authUri) {
      const r = await fetch(authUri, { redirect: 'manual' });
      await fetch(r.headers.get('location'));
    }
  });
  await manager.oauth.login({ environment: 'dev', origin: mock.origin });

  const res = await manager.ensureVideoFile({
    environment: 'dev',
    origin: mock.origin,
    team_id: 'team_a',
    game_id: 'm1',
    video_id: 'v1'
  });
  assert.equal(res.source, 'remote');
  assert.equal(res.sha256, mock.videoSha);
  assert.equal(mock.getMediaCalls(), 16);
  const maxListenerWarnings = warnings.filter(w => w.name === 'MaxListenersExceededWarning');
  assert.equal(maxListenerWarnings.length, 0);
});

test('ensureVideoFile retries transient 503 chunks, deduplicates concurrent OAuth refresh, and cleans orphan .part files', async t => {
  const { mkdirSync, writeFileSync } = await import('node:fs');
  const dir = mkdtempSync(join(tmpdir(), 'tc-code-studio-resilience-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const mock = await startMockStudio({ failMediaFirstN: 2 });
  t.after(mock.close);

  const manager = new StudioDataManager(dir, {
    async openBrowser(authUri) {
      const r = await fetch(authUri, { redirect: 'manual' });
      await fetch(r.headers.get('location'));
    }
  });
  await manager.oauth.login({ environment: 'dev', origin: mock.origin });

  // Concurrent refresh calls should coalesce into a single /auth/token request
  const [r1, r2, r3] = await Promise.all([
    manager.oauth.refresh(mock.origin),
    manager.oauth.refresh(mock.origin),
    manager.oauth.refresh(mock.origin)
  ]);
  assert.equal(mock.getRefreshCalls(), 1);
  assert.equal(r1.access_token, r2.access_token);
  assert.equal(r2.access_token, r3.access_token);

  // Transient 503 errors on first 2 chunks should retry and succeed
  const retryEvents = [];
  const videoRes = await manager.ensureVideoFile({
    environment: 'dev',
    origin: mock.origin,
    team_id: 'team_a',
    game_id: 'm1',
    video_id: 'v1',
    retry_base_ms: 5,
    max_retries: 3,
    onProgress: ev => { if (ev.phase === 'retry') retryEvents.push(ev); }
  });
  assert.equal(videoRes.source, 'remote');
  assert.equal(videoRes.sha256, mock.videoSha);
  assert.equal(retryEvents.length, 2);

  // Orphaned .part file should be cleaned up by studio clean
  const orphanDir = join(dir, 'studio-cache', 'deadbeef0000', 'teams', 'team_a', 'm1', 'media');
  mkdirSync(orphanDir, { recursive: true });
  const orphanPart = join(orphanDir, 'aborted.mp4.123456.part');
  writeFileSync(orphanPart, Buffer.alloc(1024, 0x42));
  assert.equal(existsSync(orphanPart), true);

  const cleanRes = manager.clean({ all: true });
  assert.equal(existsSync(orphanPart), false);
  assert.ok(cleanRes.removed_paths.some(p => p.endsWith('aborted.mp4.123456.part')));
});

test('cache policy auto-prunes older games on fetch while protecting current game, and manages launchd plist', async t => {
  const { mkdirSync, writeFileSync } = await import('node:fs');
  const dir = mkdtempSync(join(tmpdir(), 'tc-code-studio-policy-'));
  const launchDir = mkdtempSync(join(tmpdir(), 'tc-code-launchagents-'));
  t.after(() => {
    rmSync(dir, { recursive: true, force: true });
    rmSync(launchDir, { recursive: true, force: true });
  });
  const mock = await startMockStudio();
  t.after(mock.close);

  const manager = new StudioDataManager(dir, {
    async openBrowser(authUri) {
      const r = await fetch(authUri, { redirect: 'manual' });
      await fetch(r.headers.get('location'));
    }
  });
  assert.equal(manager.getCachePolicy().max_bytes, DEFAULT_CACHE_POLICY.max_bytes);
  assert.equal(manager.getCachePolicy().enabled, true);

  // Set a tight policy (50 KiB) so the newly downloaded ~42.5 KiB video stays, while an older 30 KiB entry is evicted
  const savedPolicy = manager.setCachePolicy({ max_bytes: 50 * 1024, max_age_hours: 24 * 14, enabled: true });
  assert.equal(savedPolicy.max_bytes, 50 * 1024);

  // Seed an older cached game video
  const oldPath = join(dir, 'studio-cache', 'older0000000', 'teams', 'team_a', 'old_game', 'media', 'old.mp4');
  mkdirSync(join(dir, 'studio-cache', 'older0000000', 'teams', 'team_a', 'old_game', 'media'), { recursive: true });
  writeFileSync(oldPath, Buffer.alloc(30 * 1024, 0x55));
  const idx = manager._readIndex();
  idx.entries['older0000000:team_a:old_game:video_file:old'] = {
    key: 'older0000000:team_a:old_game:video_file:old',
    origin: mock.origin,
    team_id: 'team_a',
    game_id: 'old_game',
    workspace_id: 'old_game',
    kind: 'video_file',
    video_id: 'v_old',
    asset_id: 'old',
    path: oldPath,
    sha256: '0'.repeat(64),
    size_bytes: 30 * 1024,
    fetched_at: '2026-01-01T00:00:00.000Z',
    last_accessed_at: '2026-01-01T00:00:00.000Z'
  };
  manager._writeIndex(idx);

  await manager.oauth.login({ environment: 'dev', origin: mock.origin });
  const pruneEvents = [];
  const fetched = await manager.ensureVideoFile({
    environment: 'dev',
    origin: mock.origin,
    team_id: 'team_a',
    game_id: 'm1',
    video_id: 'v1',
    onProgress: ev => { if (ev.phase === 'cache_prune') pruneEvents.push(ev); }
  });
  assert.equal(existsSync(fetched.path), true);
  assert.equal(existsSync(oldPath), false);
  assert.equal(pruneEvents.length, 1);

  // Schedule install / status / uninstall (without calling system launchctl in test)
  const installed = manageCacheCleanSchedule('install', { profileDir: dir, launchAgentsDir: launchDir, hour: 3, runLaunchctl: false });
  assert.equal(installed.installed, true);
  assert.equal(installed.schedule, 'daily 03:00');
  const plistText = readFileSync(installed.plist_path, 'utf8');
  assert.match(plistText, /com\.tactixcore\.code\.studio-cache-clean/);
  assert.match(plistText, /--policy/);
  assert.equal(manageCacheCleanSchedule('status', { profileDir: dir, launchAgentsDir: launchDir, runLaunchctl: false }).installed, true);
  const uninstalled = manageCacheCleanSchedule('uninstall', { profileDir: dir, launchAgentsDir: launchDir, runLaunchctl: false });
  assert.equal(uninstalled.installed, false);
  assert.equal(existsSync(installed.plist_path), false);
});
