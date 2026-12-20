import { randomUUID } from 'node:crypto';
import { StudioOAuthClient, StudioMCPClient, StudioDataManager, studioProfile } from '../studio-mcp.mjs';
import { digest } from '../analysis-plan.mjs';
import { AdeError, ensure } from './errors.mjs';
import { teamList, gameList, verifyTarget, videoView, eventView, resultView, tally, studioBrief } from './studio-view.mjs';
import { studioMedia, videoSources } from './studio-media.mjs';

const environment = 'dev';
const { origin } = studioProfile(environment);
const authError = () => new AdeError('STUDIO_LOGIN', 'Strategy Navigator の dev にログインしてください。', 401);
const changed = () => new AdeError('STUDIO_CHANGED', 'ログイン状態または一覧が変わりました。チームを再読み込みしてください。', 409);
const unavailable = () => new AdeError('STUDIO_UNAVAILABLE', 'dev に接続できません。通信状況とアクセス権を確認して再試行してください。', 502);
const fields = {
  status: [], login: ['confirm'], cancel: [], teams: [], games: ['team'], inspect: ['team', 'games'],
  play: ['team', 'game', 'video', 'confirm'], stop: ['handle']
};

// The browser cannot supply an origin, environment, MCP method, raw object ID
// or path. Every selectable key comes from the current dev identity's catalog.
export function studioService(profile, { enabled, transport, opener }) {
  const lifetime = new AbortController();
  const downloads = new Set();
  function fetchDev(url, options) {
    const target = new URL(url);
    const isDownload = options.method === 'GET' && downloads.has(target.pathname);
    ensure(target.origin === origin && !target.username && !target.password && !target.search && !target.hash
      && ((options.method === 'POST' && ['/auth/requests', '/auth/token', '/mcp/studio/'].includes(target.pathname))
        || (options.method === 'GET' && (media.permits(target.pathname) || isDownload))));
    const base = isDownload && options.signal ? [lifetime.signal, options.signal]
      : [lifetime.signal, AbortSignal.timeout(40000), ...(options.signal ? [options.signal] : [])];
    const signal = AbortSignal.any(base);
    return (transport ?? globalThis.fetch)(url, { ...options, signal, redirect: 'error' });
  }
  const oauth = enabled && new StudioOAuthClient(profile, { fetchImpl: fetchDev });
  const api = enabled && new StudioMCPClient(oauth);
  const media = studioMedia((path, options) => oauth.authorizedFetch(origin, path, options), () => status().connected);
  const briefs = new Map();
  const videoTargets = new Map();
  let session = '', teams = new Map(), login, active = 0, generation = 0;

  function reset(identity) {
    generation++;
    session = identity;
    teams = new Map();
    briefs.clear();
    videoTargets.clear();
    downloads.clear();
    media.clear();
    api?.initializedOrigins?.clear();
  }
  function collectSegments(events, videoId) {
    if (!events?.items?.length) return [];
    const raw = [];
    for (let i = 0; i < events.items.length; i++) {
      const it = events.items[i];
      if (it.video !== videoId) continue;
      const st = Number(it.start), en = Number(it.end);
      if (!Number.isFinite(st) || !Number.isFinite(en) || st < 0 || en < st) continue;
      raw.push([st, Math.min(en, st + 20)]);
    }
    raw.sort((a, b) => a[0] - b[0]);
    const merged = [];
    for (let i = 0; i < raw.length; i++) {
      const [st, en] = raw[i];
      if (merged.length && st < merged[merged.length - 1][1] + 2) {
        merged[merged.length - 1][1] = Math.min(merged[merged.length - 1][0] + 20, Math.max(merged[merged.length - 1][1], en));
      } else {
        merged.push([st, Math.max(st + 8, en)]);
      }
    }
    return merged.slice(0, 40).map(([s, e]) => ({ start_sec: Number(s.toFixed(2)), end_sec: Number(e.toFixed(2)) }));
  }
  function rememberTarget(identity, team, game, source, video, segments = []) {
    const targetKey = digest(JSON.stringify([identity, team.key, game.key, source.id, source.asset]));
    videoTargets.delete(targetKey);
    if (videoTargets.size >= 64) videoTargets.delete(videoTargets.keys().next().value);
    videoTargets.set(targetKey, {
      targetKey, identity, team, game, source,
      video: { name: video.name, seconds: video.seconds, bytes: video.bytes },
      segments
    });
    return targetKey;
  }
  function status() {
    if (!enabled) return { enabled: false };
    const value = oauth.status({ environment });
    const connected = value.connected && value.environment === environment && value.origin === origin
      && typeof value.device_id === 'string' && !!value.device_id
      && Array.isArray(value.scopes) && value.scopes.includes('workspace:read')
      && (!value.device_expires_at || value.device_expires_at > Date.now());
    const identity = connected ? digest(JSON.stringify([environment, value.device_id, value.connected_at])) : '';
    if (session !== identity) reset(identity);
    return { enabled: true, environment, generation, connected, expired: Boolean(connected && value.access_expired), signingIn: !!login };
  }

  async function signIn(confirm) {
    ensure(confirm === true && opener, 'STUDIO_CONFIRM', 'ログインを確認してください。');
    ensure(!login && !active, 'STUDIO_BUSY', '進行中の処理が終わってからログインしてください。', 409);
    login = new AbortController();
    const signal = AbortSignal.any([lifetime.signal, login.signal]);
    try {
      await oauth.login({ environment, scopes: ['workspace:read'], signal, openBrowser(uri) {
        const url = new URL(uri);
        ensure(url.origin === origin && !url.username && !url.password && /^\/auth\/authorize\/[A-Za-z0-9_-]+$/.test(url.pathname)
          && !url.search && !url.hash, 'STUDIO_AUTH_URL', 'dev の認証先を確認できません。');
        return opener(url.href);
      } });
    } catch {
      throw new AdeError('STUDIO_SIGN_IN', signal.aborted ? 'ログインを中止しました。' :
        'dev の認証が完了しませんでした。ブラウザでの承認を確認してください。');
    } finally {
      login = undefined;
    }
    if (!status().connected) throw authError();
    return status();
  }

  async function inspect(team, game, signal, sources) {
    // The Studio API resolves a workspace ID as well as a game ID. Use the
    // exact workspace and then verify all four fields on each response.
    const selector = { account_id: team.account, team_id: team.id, game_id: game.workspace, signal };
    const missing = [];
    async function part(name, read, project) {
      let data;
      try { data = await read.call(api, origin, selector); }
      catch (error) {
        if (signal.aborted || !status().connected || /HTTP (401|403)/.test(error.message)) throw error;
        missing.push(name);
        return null;
      }
      verifyTarget(data, team, game);
      return project(data);
    }
    const [videos, events, history] = await Promise.all([
      part('videos', api.getVideoMetadata, data => {
        const view = videoView(data);
        sources.set(game.key, videoSources(team, game, data.videos, view));
        return view;
      }),
      part('events', api.getTransitionAnnotations, eventView),
      part('history', api.getAnalysisResults, resultView)
    ]);
    if (!videos && !events && !history) throw unavailable();
    const totals = events && { phases: tally(events.items, 'phase'), outcomes: tally(events.items, 'outcome'),
      plays: tally(events.items, 'play') };
    return { game, videos, events, totals, history, missing };
  }

  async function query(input) {
    ensure(enabled, 'STUDIO_DISABLED', 'この起動モードでは Studio に接続しません。', 403);
    const { action } = input;
    ensure(typeof action === 'string' && Object.hasOwn(fields, action) &&
      Object.keys(input).every(k => ['action', 'id', ...fields[action]].includes(k)));
    const state = status();
    if (action === 'status') return state;
    if (action === 'login') return signIn(input.confirm);
    if (action === 'cancel') { login?.abort(); return { cancelled: true }; }
    if (action === 'stop') {
      const error = media.stop(input.handle);
      return error ? { error } : {};
    }
    if (!state.connected) throw authError();
    ensure(!login && active < 4, 'STUDIO_BUSY', 'dev の処理が進行中です。少し待って再試行してください。', 429);
    const identity = session;
    const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(action === 'inspect' ? 100000 : 40000)]);
    const sameUser = () => {
      if (!status().connected) throw authError();
      if (session !== identity || lifetime.signal.aborted) throw changed();
    };
    active++;
    try {
      if (action === 'teams') {
        const list = teamList(await api.listTeams(origin, { signal }), identity);
        sameUser();
        // Opening another tab should not invalidate an unchanged selection.
        teams = new Map(list.map(team => {
          const prior = teams.get(team.key);
          return [team.key, prior && JSON.stringify(prior.team) === JSON.stringify(team)
            ? prior : { team, games: new Map(), sources: new Map() }];
        }));
        return { teams: list, at: Date.now() };
      }
      const entry = teams.get(input.team);
      if (!entry) throw changed();
      const { team, games } = entry;
      if (action === 'games') {
        const list = gameList(await api.listGames(origin, {
          account_id: team.account, team_id: team.id, signal
        }), team);
        sameUser();
        if (teams.get(team.key) !== entry) throw changed();
        if (JSON.stringify([...games.values()]) !== JSON.stringify(list)) {
          entry.games = new Map(list.map(game => [game.key, game]));
          entry.sources.clear();
        }
        return { games: list, at: Date.now() };
      }
      if (action === 'play') {
        ensure(input.confirm === true, 'STUDIO_CONFIRM', 'dev からの映像転送を確認してください。');
        const game = games.get(input.game);
        const source = entry.sources.get(input.game)?.get(input.video);
        if (!game || !source) throw changed();
        const valid = () => session === identity && teams.get(team.key) === entry && games === entry.games
          && entry.sources.get(input.game)?.has(input.video);
        const info = await api.getVideoDownloadInfo(origin, { account_id: team.account, team_id: team.id,
          game_id: game.workspace, video_id: source.id, asset_id: source.asset, signal });
        sameUser();
        if (!valid()) throw changed();
        return media.issue(team, game, source, info, valid);
      }
      ensure(Array.isArray(input.games) && input.games.length >= 1 && input.games.length <= 5
        && new Set(input.games).size === input.games.length, 'STUDIO_SELECTION', '同じチームから1〜5試合を選択してください。');
      const selection = input.games.map(key => games.get(key));
      if (selection.some(g => !g)) throw changed();
      const rows = [], sources = new Map();
      for (const game of selection) {
        sameUser();
        if (teams.get(team.key) !== entry || entry.games !== games) throw changed();
        rows.push(await inspect(team, game, signal, sources));
      }
      sameUser();
      if (teams.get(team.key) !== entry || entry.games !== games) throw changed();
      const summary = studioBrief(rows);
      for (const game of selection) {
        const segsMap = new Map();
        const row = rows.find(r => r.game.key === game.key);
        const gameSources = sources.get(game.key);
        if (gameSources && row?.videos && row.events) {
          for (const src of gameSources.values()) segsMap.set(src.id, collectSegments(row.events, src.id));
        }
        entry.sources.set(game.key, gameSources ?? new Map());
        entry.segments = entry.segments ?? new Map();
        entry.segments.set(game.key, segsMap);
      }
      const targetKeys = [];
      for (const row of rows) {
        const gameSources = sources.get(row.game.key);
        if (!gameSources || !row.videos) continue;
        for (const v of row.videos) {
          if (!v.playback) continue;
          const src = gameSources.get(v.playback);
          if (!src) continue;
          const segs = entry.segments?.get(row.game.key)?.get(src.id) ?? [];
          targetKeys.push(rememberTarget(identity, team, row.game, src, v, segs));
          break;
        }
      }
      const ticket = randomUUID(), at = Date.now();
      const brief = { summary, at, sha: digest(summary), team: team.name, games: rows.map(r => r.game.name) };
      for (const [k, saved] of briefs) {
        if (at - saved.brief.at > 15 * 60000) briefs.delete(k);
      }
      if (briefs.size >= 32) briefs.delete(briefs.keys().next().value);
      briefs.set(ticket, { brief, entry, games, targetKeys });
      return { rows, summary, ticket, at };
    } catch (error) {
      if (error instanceof AdeError) throw error;
      if (!status().connected || /HTTP 401/.test(error.message)) throw authError();
      if (signal.aborted) throw new AdeError('STUDIO_TIMEOUT', 'dev からの読み込みがタイムアウトしました。再試行してください。', 504);
      if (/HTTP 403/.test(error.message)) throw new AdeError('STUDIO_DENIED', 'このデータへのアクセス権を確認してください。', 403);
      throw unavailable();
    } finally { active--; }
  }

  function consumeEntry(ticket) {
    const saved = briefs.get(ticket);
    if (!status().connected || !saved || Date.now() - saved.brief.at > 15 * 60000 ||
      teams.get(saved.entry.team.key) !== saved.entry || saved.games !== saved.entry.games) throw changed();
    briefs.delete(ticket);
    return saved;
  }
  function consume(ticket) { return consumeEntry(ticket).brief; }
  function consumeWithTargets(ticket) {
    const saved = consumeEntry(ticket);
    return { brief: saved.brief, targetKeys: saved.targetKeys ?? [] };
  }
  function targetKeyFor(teamKey, gameKey, videoKey) {
    if (!status().connected) throw authError();
    const entry = teams.get(teamKey);
    const game = entry?.games.get(gameKey);
    const source = entry?.sources.get(gameKey)?.get(videoKey);
    if (!entry || !game || !source) throw changed();
    const segs = entry.segments?.get(gameKey)?.get(source.id) ?? [];
    return rememberTarget(session, entry.team, game, source, { name: source.asset, seconds: null, bytes: source.size }, segs);
  }
  function describeTarget(key) {
    if (!status().connected) throw authError();
    const item = videoTargets.get(key);
    if (!item || item.identity !== session) throw changed();
    return {
      teamId: item.team.id, teamName: item.team.name,
      gameId: item.game.id, gameName: item.game.name, gameKind: item.game.kind,
      videoName: item.video.name, videoBytes: item.video.bytes, videoSeconds: item.video.seconds,
      segmentCount: item.segments?.length ?? 0
    };
  }
  function targetSegments(key) {
    if (!status().connected) throw authError();
    const item = videoTargets.get(key);
    if (!item || item.identity !== session) return [];
    return item.segments ?? [];
  }
  async function downloadTarget(key, { signal, onProgress } = {}) {
    if (!status().connected) throw authError();
    const item = videoTargets.get(key);
    if (!item || item.identity !== session) throw changed();
    const manager = new StudioDataManager(profile, { oauth, mcp: api });
    downloads.add(item.source.path);
    try {
      const result = await manager.ensureVideoFile({
        environment, origin,
        team_id: item.team.id, game_id: item.game.workspace, workspace_id: item.game.workspace,
        account_id: item.team.account, video_id: item.source.id, asset_id: item.source.asset,
        signal, onProgress
      });
      ensure(result?.path && result.sha256 === item.source.hash && result.size_bytes === item.source.size,
        'STUDIO_MEDIA', '取得した動画ファイルを照合できませんでした。', 502);
      return { path: result.path, sha256: result.sha256, size_bytes: result.size_bytes, source: result.source };
    } finally {
      downloads.delete(item.source.path);
    }
  }
  return { query, status, consume, consumeWithTargets, targetKeyFor, describeTarget, targetSegments, downloadTarget,
    range: media.range, close() { lifetime.abort(); reset(''); } };
}
