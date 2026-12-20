import { randomUUID } from 'node:crypto';
import { StudioOAuthClient, StudioMCPClient, studioProfile } from '../studio-mcp.mjs';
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
  function fetchDev(url, options) {
    const target = new URL(url);
    ensure(target.origin === origin && !target.username && !target.password && !target.search && !target.hash
      && ((options.method === 'POST' && ['/auth/requests', '/auth/token', '/mcp/studio/'].includes(target.pathname))
        || (options.method === 'GET' && media.permits(target.pathname))));
    const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(40000), ...(options.signal ? [options.signal] : [])]);
    return (transport ?? globalThis.fetch)(url, { ...options, signal, redirect: 'error' });
  }
  const oauth = enabled && new StudioOAuthClient(profile, { fetchImpl: fetchDev });
  const api = enabled && new StudioMCPClient(oauth);
  const media = studioMedia((path, options) => oauth.authorizedFetch(origin, path, options), () => status().connected);
  const briefs = new Map();
  let session = '', teams = new Map(), login, active = 0, generation = 0;

  function reset(identity) {
    generation++;
    session = identity;
    teams = new Map();
    briefs.clear();
    media.clear();
    api?.initializedOrigins?.clear();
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
      for (const game of selection) entry.sources.set(game.key, sources.get(game.key) ?? new Map());
      const ticket = randomUUID(), at = Date.now();
      const brief = { summary, at, sha: digest(summary), team: team.name, games: rows.map(r => r.game.name) };
      for (const [k, saved] of briefs) {
        if (at - saved.brief.at > 15 * 60000) briefs.delete(k);
      }
      if (briefs.size >= 32) briefs.delete(briefs.keys().next().value);
      briefs.set(ticket, { brief, entry, games });
      return { rows, summary, ticket, at };
    } catch (error) {
      if (error instanceof AdeError) throw error;
      if (!status().connected || /HTTP 401/.test(error.message)) throw authError();
      if (signal.aborted) throw new AdeError('STUDIO_TIMEOUT', 'dev からの読み込みがタイムアウトしました。再試行してください。', 504);
      if (/HTTP 403/.test(error.message)) throw new AdeError('STUDIO_DENIED', 'このデータへのアクセス権を確認してください。', 403);
      throw unavailable();
    } finally { active--; }
  }

  function consume(ticket) {
    const saved = briefs.get(ticket);
    if (!status().connected || !saved || Date.now() - saved.brief.at > 15 * 60000 ||
      teams.get(saved.entry.team.key) !== saved.entry || saved.games !== saved.entry.games) throw changed();
    briefs.delete(ticket);
    return saved.brief;
  }
  return { query, status, consume, range: media.range, close() { lifetime.abort(); reset(''); } };
}
