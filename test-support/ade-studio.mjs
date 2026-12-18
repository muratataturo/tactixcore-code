import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createEd25519DeviceKey, studioProfile, StudioOAuthStore } from '../src/studio-mcp.mjs';

export const sampleTeams = [
  ['club-a', 'north', 'みなとユナイテッド', 'トップ', 6],
  ['club-a', 'port', '白波FC', 'U-18', 3],
  ['club-b', 'north', '北陵アカデミー', 'U-15', 1],
  ['club-a', 'coast', '海岸通りSC', 'トップ', 0],
  ['club-a', 'forest', '森の丘クラブ', 'U-18', 0]
].map(([account_id, team_id, name, category, game_count]) =>
  ({ account_id, team_id, name, category, game_count, bound_users: ['PRIVATE_MEMBER'] }));

const games = ['第6節　対 アズールSC', '第5節　対 オリーブFC', '第4節　対 北浜クラブ',
  '第3節　対 山岳ユナイテッド', '第2節　対 泉ヶ丘FC', '第1節　対 西の森'];
const phases = ['build_up', 'transition_to_counter', 'defensive_press', 'transition_to_recovery', 'pass_work'];

function records(name, args, media) {
  if (name === 'list_teams') return { teams: sampleTeams, count: sampleTeams.length };
  const { account_id, team_id, game_id: workspace_id } = args;
  const team = sampleTeams.find(t => t.team_id === team_id && t.account_id === account_id);
  assert(team);
  if (name === 'list_games') {
    const list = games.slice(0, team.game_count).map((name, i) => ({
      name, team_id, account_id, kind: 'own', game_id: 'game' + i, workspace_id: 'work' + i, videos_count: i === 2 ? 0 : 2
    }));
    return { games: list, count: list.length };
  }
  assert.match(workspace_id, /^work\d$/);
  const i = Number(workspace_id.slice(4));
  const target = { account_id, team_id, workspace_id, game_id: 'game' + i };
  if (name === 'get_video_metadata' || name === 'get_video_download_info') {
    const videos = i === 2 ? [] : ['前半', '後半'].map((half, n) => ({
      id: 'v' + n, filename: half + '.mp4', duration_sec: 2732.5, size_bytes: media.length, width: 1920, height: 1080,
      source_url: 'https://example.invalid/PRIVATE_SOURCE', asset_id: 'PRIVATE_ASSET' + n,
      sha256: createHash('sha256').update(media).digest('hex'), media_type: 'video/mp4',
      download_path: '/api/studio/v1/workspaces/' + account_id + '/' + workspace_id + '/media/PRIVATE_ASSET' + n
    }));
    if (name === 'get_video_download_info') {
      const video = videos.find(v => v.id === args.video_id && v.asset_id === args.asset_id);
      assert(video);
      return { ...target, ...video, video_id: video.id, chunk_bytes: 1024 * 1024 };
    }
    return { ...target, videos, count: videos.length };
  }
  if (name === 'get_transition_annotations') {
    const items = Array.from({ length: i === 2 ? 0 : 18 - i * 2 }, (_, j) => ({
      item_id: 'note' + j, video: { id: 'v' + (j < 9 ? 0 : 1), source_uri: '/PRIVATE_SOURCE' },
      segment: { start_sec: 42 + (j % 9) * 85, end_sec: 54 + (j % 9) * 85 },
      label: { transition_type: phases[(j * j + i + Math.floor(j / 5)) % phases.length],
        outcome: j % 3 === 2 ? 'defending' : 'attacking', play_type: j % 7 ? 'open_play' : 'set_play_ck',
        notes: 'PRIVATE_NOTES', positions: { player: 'PRIVATE_PLAYER' } }
    }));
    return { ...target, items, count: items.length, content_revision: 7 };
  }
  assert.equal(name, 'get_analysis_results');
  const results = ['ownteam', 'detection'].map(kind => ({ kind, status: 'completed', created: 1746252600,
    finished: '2025-05-03T08:00:00Z', job_id: 'PRIVATE_JOB', result: { text: 'PRIVATE_RESULT' } }));
  return { ...target, results, count: results.length };
}

// Includes the actual OAuth signing and MCP client. All HTTP responses are fixtures.
export function studioFixture(profile, { signedIn = true, expired = false, respond, login,
  media = Buffer.from('0123456789abcdef') } = {}) {
  const { origin } = studioProfile('dev');
  const store = new StudioOAuthStore(profile);
  const calls = [];
  const access = 'synthetic-access';
  const token = { device_id: 'synthetic-user', access_token: access, refresh_token: 'synthetic-refresh',
    scope: 'workspace:read', expires_in: 900 };
  function authorize(device = token.device_id) {
    store.set(origin, { ...token, device_id: device, device: createEd25519DeviceKey(), environment: 'dev',
      expires_at: Date.now() + (expired ? -60000 : 900000), scopes: ['workspace:read'] });
  }
  if (signedIn) authorize();
  const fetchStudio = async (url, init) => {
    assert.equal(new URL(url).origin, origin);
    assert.equal(init.redirect, 'error');
    if (init.method === 'GET') {
      assert.match(new URL(url).pathname, /^\/api\/studio\/v1\/workspaces\/club-[ab]\/work\d\/media\/PRIVATE_ASSET[01]$/);
      assert.equal(init.headers.Authorization, 'DPoP ' + access);
      assert(init.headers.DPoP);
      const [, a, b] = /^bytes=(\d+)-(\d+)$/.exec(init.headers.Range);
      calls.push({ name: 'range', range: init.headers.Range });
      const data = media.subarray(Number(a), Number(b) + 1);
      const response = new Response(data, { status: 206, headers: {
        'Content-Type': 'video/mp4', 'Content-Range': 'bytes ' + a + '-' + b + '/' + media.length,
        'X-Content-SHA256': createHash('sha256').update(media).digest('hex'), 'Content-Length': data.length
      } });
      return await respond?.('range', { start: +a, end: +b }, response, init.signal) ?? response;
    }
    assert.equal(init.method, 'POST');
    if (url === origin + '/auth/requests') {
      const payload = JSON.parse(init.body);
      assert.deepEqual(payload.scopes, ['workspace:read']);
      return Response.json({ authorization_uri: login?.(payload) ?? origin + '/auth/authorize/trial' });
    }
    if (url === origin + '/auth/token') {
      calls.push({ name: 'renew' });
      return await respond?.('renew', {}, null, init.signal) ?? Response.json(token);
    }
    assert.equal(url, origin + '/mcp/studio/');
    assert.equal(init.headers.Authorization, 'DPoP ' + access);
    assert(init.headers.DPoP);
    const rpc = JSON.parse(init.body);
    if (rpc.method === 'notifications/initialized') return new Response(null, { status: 202 });
    if (rpc.method === 'initialize') return Response.json({ result: {} });
    assert.equal(rpc.method, 'tools/call');
    const { name, arguments: args } = rpc.params;
    calls.push({ name, args });
    const data = records(name, args, media);
    const changed = await respond?.(name, args, data, init.signal);
    if (changed instanceof Response) return changed;
    return Response.json({ result: { structuredContent: changed ?? data } });
  };
  return { fetchStudio, calls, authorize, logout: () => store.delete(origin) };
}
