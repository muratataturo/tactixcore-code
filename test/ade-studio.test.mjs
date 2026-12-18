import test from 'node:test';
import assert from 'node:assert/strict';
import { setup } from '../test-support/ade.mjs';
import { studioFixture } from '../test-support/ade-studio.mjs';
import { fixtureKey, reply } from '../test-support/ade-stream.mjs';
import { parseAde } from '../src/ade/cli.mjs';
import { example } from '../src/ade/match.mjs';

function create(t, options, settings) {
  const f = setup(t);
  const fixture = studioFixture(f.profile, options);
  if (settings?.matchPath) f.write(settings.matchPath, JSON.stringify(example));
  const client = f.start({ ...settings, fetchStudio: fixture.fetchStudio });
  const query = (action, params = {}) => client.dispatch('studio', { action, ...params });
  return { ...f, ...fixture, ...client, query };
}
async function catalog({ query }, index = 0) {
  const teams = (await query('teams')).teams;
  const team = teams[index].key;
  const games = (await query('games', { team })).games;
  const inspect = (...indices) => query('inspect', { team, games: indices.map(i => games[i].key) });
  return { teams, team, games, inspect };
}
const privateData = /PRIVATE_|synthetic-access|synthetic-refresh|synthetic-user|device_id|private_key|bound_users|https?:\/\//;

test('Studio is fixed to dev. The offline and demo hosts cannot consult Studio, including valid profiles', async t => {
  assert.equal(parseAde(['--studio', 'dev']).studio, 'dev');
  for (const flags of [['--studio', 'prd'], ['--studio', 'dev', '--demo'], ['--studio', 'dev', '--offline'],
    ['--studio', 'dev', '--studio', 'off']]) assert.throws(() => parseAde(flags));
  for (const options of [{ demo: true }, { offline: true }, { studio: 'off' }]) {
    const c = create(t, {}, options);
    const init = await c.dispatch('init');
    assert.equal(init.studio.enabled, false);
    for (const op of ['status', 'teams', 'login']) await assert.rejects(c.query(op), { code: 'STUDIO_DISABLED' });
    assert.deepEqual(c.calls, []);
  }
  const c = create(t, { signedIn: false });
  assert.equal((await c.dispatch('init')).studio.landing, true);
  assert.equal((await c.query('status')).connected, false);
  await assert.rejects(c.query('teams'), { code: 'STUDIO_LOGIN' });
  await assert.rejects(c.query('login'), { code: 'STUDIO_CONFIRM' });
  assert.deepEqual(c.calls, []);
});

test('only allowlisted reads are possible and all device, cloud and member details are filtered', async t => {
  const c = create(t, { expired: true }, { studio: 'dev' });
  const info = await c.dispatch('init');
  assert.equal(info.studio.landing, true);
  assert.equal(info.studio.expired, true);
  assert.equal(info.providerAvailable, false);
  assert.equal(c.calls.length, 0);
  for (const params of [{ environment: 'prd' }, { origin: 'https://example.invalid' }, { account: 'club-b' },
    { tool: 'get_video_download_info' }]) await assert.rejects(c.query('teams', params), { code: 'INVALID_REQUEST' });
  for (const op of ['logout', 'clean', 'fetch', 'cache', '__proto__', 'constructor']) {
    await assert.rejects(c.query(op), { code: 'INVALID_REQUEST' });
  }
  const { teams, team, games, inspect } = await catalog(c);
  assert.equal(c.calls.filter(x => x.name === 'renew').length, 1);
  assert.equal((await c.query('status')).expired, false);
  assert.deepEqual(c.calls.at(-1).args, { team_id: 'north', account_id: 'club-a' });
  assert.equal(teams[0].id, teams[2].id);
  assert.notEqual(teams[0].key, teams[2].key);
  assert.equal(games[0].id, 'game0');
  assert.equal(games[0].workspace, 'work0');
  assert.deepEqual((await c.query('games', { team: teams.at(-1).key })).games, []);
  const data = await inspect(0, 2);
  const [first, empty] = data.rows;
  assert.equal(first.events.items.length, 18);
  assert.equal(first.events.items[0].phase, 'ビルドアップ');
  assert.equal(first.totals.phases.reduce((s, p) => s + p.count, 0), 18);
  assert.equal(first.videos[0].seconds, 2732.5);
  assert.equal(first.history.count, 2);
  assert.equal(first.history.jobs[0].created, 1746252600000);
  assert.deepEqual(empty.events.items, []);
  assert.deepEqual(empty.videos, []);
  assert.match(data.summary, /登録済みの注釈はありません/);
  assert.doesNotMatch(JSON.stringify([info.studio, teams, games, data]), privateData);
  assert.doesNotMatch(data.summary, /ユナイテッド|アズール|club-a|north|game0|work0|mp4/);
  for (const call of c.calls.filter(x => x.name.startsWith('get_'))) {
    assert.equal(call.args.team_id, 'north');
    assert.equal(call.args.account_id, 'club-a');
    assert.match(call.args.game_id, /^work[02]$/);
  }
  for (const list of [[], [0, 0], [0, 1, 2, 3, 4, 5]]) await assert.rejects(inspect(...list), { code: 'STUDIO_SELECTION' });
  await assert.rejects(c.query('inspect', { team, games: ['game0'] }), { code: 'STUDIO_CHANGED' });
  const second = (await c.query('games', { team: teams[2].key })).games;
  assert.notEqual(second[0].key, games[0].key);
  await assert.rejects(c.query('inspect', { team, games: [second[0].key] }), { code: 'STUDIO_CHANGED' });
});

test('account-wide matches are narrowed, and any cross-workspace response is rejected as a unit', async t => {
  for (const key of ['account_id', 'team_id', 'game_id', 'workspace_id']) {
    const c = create(t, { respond(method, args, data) {
      if (method === 'list_games') {
        data.games.push({ ...data.games[0], team_id: 'sibling' });
        data.count++;
      }
      if (method === 'get_transition_annotations') data[key] = 'unrelated';
    } });
    const { games, inspect } = await catalog(c);
    assert.equal(games.length, 6);
    await assert.rejects(inspect(0), { code: 'STUDIO_DATA' });
  }
});

test('unavailable sources are distinct from zero records, and upstream error text is never exposed', async t => {
  const c = create(t, { respond(method, args, data) {
    if (method === 'get_transition_annotations') throw Error('PRIVATE_INFORMATION');
    if (method === 'get_video_metadata') data.videos[0].filename = 'https://example.invalid/PRIVATE_NAME';
  } });
  const data = await (await catalog(c)).inspect(0);
  assert.deepEqual(data.rows[0].missing, ['events']);
  assert.equal(data.rows[0].totals, null);
  assert.match(data.summary, /注釈を取得できません/);
  assert.doesNotMatch(JSON.stringify(data), privateData);
  const missing = create(t, { respond(name) {
    if (name.startsWith('get_')) throw Error('PRIVATE_INFORMATION');
  } });
  await assert.rejects((await catalog(missing)).inspect(0), e => e.code === 'STUDIO_UNAVAILABLE' && !e.message.includes('PRIVATE_'));
  const malformed = create(t, { respond(method, args, data) {
    if (method === 'get_transition_annotations') data.items[0].segment.start_sec = -1;
  } });
  await assert.rejects((await catalog(malformed)).inspect(0), { code: 'STUDIO_DATA' });
});

test('opening a second tab keeps identical choices but invalidates a changed game list', async t => {
  let renamed = false;
  const c = create(t, { respond(method, args, data) {
    if (renamed && method === 'list_games') data.games[0].name = '更新された試合';
  } });
  const first = await catalog(c);
  const saved = await first.inspect(0);
  const other = await catalog(c);
  assert.equal(first.team, other.team);
  const viewed = await first.inspect(0);
  const { id } = await c.dispatch('studioStart', { ticket: saved.ticket, confirm: true });
  assert.equal((await c.read(id)).model, 'local');
  renamed = true;
  await catalog(c);
  await assert.rejects(c.dispatch('studioStart', { ticket: viewed.ticket, confirm: true }), { code: 'STUDIO_CHANGED' });
});

test('session changes invalidate in-flight selections and unconsumed snapshots', async t => {
  let rotate = false;
  const c = create(t, { respond(method) {
    if (rotate && method === 'get_video_metadata') c.authorize('changed-device');
  } });
  const { team, inspect } = await catalog(c);
  const initial = await c.query('status');
  const preview = await inspect(0);
  rotate = true;
  await assert.rejects(inspect(1), { code: 'STUDIO_CHANGED' });
  assert.notEqual((await c.query('status')).generation, initial.generation);
  await assert.rejects(c.dispatch('studioStart', { ticket: preview.ticket, confirm: true }), { code: 'STUDIO_CHANGED' });
  await assert.rejects(c.query('games', { team }), { code: 'STUDIO_CHANGED' });
  c.logout();
  await assert.rejects(c.query('teams'), { code: 'STUDIO_LOGIN' });
  assert.equal((await c.dispatch('init')).threads.length, 1);
});

test('Studio threads contain reviewed aggregates only, never carry sample data or implicitly share history', async t => {
  const requests = [];
  const c = create(t, {}, { matchPath: 'shots.json', key: fixtureKey, fetchModel: async (url, init) => {
    requests.push(init.body);
    return reply(requests.length === 1 ? 'review answer' : 'other answer');
  } });
  const { ticket, summary } = await (await catalog(c)).inspect(0, 1);
  assert.equal((await c.dispatch('init')).studio.landing, false);
  assert.equal(requests.length, 0);
  assert.equal((await c.read()).match.sample, true);
  assert.doesNotMatch(JSON.stringify(await c.read()), /ユナイテッド/);
  await assert.rejects(c.dispatch('studioStart', { ticket }), { code: 'STUDIO_CONFIRM' });
  const { id } = await c.dispatch('studioStart', { ticket, confirm: true });
  await assert.rejects(c.dispatch('studioStart', { ticket, confirm: true }), { code: 'STUDIO_CHANGED' });
  const thread = await c.read(id);
  assert.equal(thread.match, undefined);
  assert.equal(thread.model, 'auto');
  assert.equal(thread.mode, 'ask');
  assert.equal(thread.studio.summary, summary);
  assert.equal(thread.studio.games.length, 2);
  assert.doesNotMatch(JSON.stringify(thread), privateData);
  assert.equal(requests.length, 0);
  await assert.rejects(c.send('check', { model: 'mini', studioConsent: 'wrong' }, id), { code: 'STUDIO_CONSENT' });
  await assert.rejects(c.send('/note check', { model: 'mini', studioConsent: thread.studio.sha }, id), { code: 'STUDIO_CONSENT' });
  const share = { model: 'mini', studioConsent: thread.studio.sha };
  await c.send('first aggregate question', share, id);
  await c.send('different question', { model: 'mini' }, id);
  await c.send('second aggregate question', share, id);
  assert.equal(requests.length, 3);
  assert.match(requests[0], /studioAggregate/);
  assert.match(requests[0], /ビルドアップ/);
  assert.doesNotMatch(requests[1], /studioAggregate|ビルドアップ|review answer|first aggregate question/);
  assert.match(requests[2], /review answer/);
  assert.doesNotMatch(requests[2], /different question/);
  assert.doesNotMatch(requests.join(''), /ユナイテッド|アズール|club-a|north|game0|work0|mp4|PRIVATE_/);
  const next = await c.action('fork', { message: thread.messages[0].id }, id);
  assert.equal((await c.read(next.id)).studio, undefined);
  await c.host.close();
  const reopened = c.start();
  assert.equal((await reopened.read(id)).studio.summary, summary);
  assert.equal(c.calls.filter(x => x.name.startsWith('get_')).length, 6);
});

test('Studio sign-in uses a dev-only browser approval, handles cancellation and never exposes OAuth secrets', async t => {
  let enrollment;
  const c = create(t, { signedIn: false, login(data) { enrollment = data; } }, {
    openStudioBrowser: async uri => {
      assert.match(uri, /\/auth\/authorize\/trial$/);
      const callback = new URL(enrollment.redirect_uri);
      callback.searchParams.set('state', enrollment.state);
      callback.searchParams.set('code', 'fixture-grant');
      const response = await fetch(callback);
      assert.equal(response.status, 200);
      await response.text();
    }
  });
  const login = await c.query('login', { confirm: true });
  assert.equal(login.connected, true);
  assert.doesNotMatch(JSON.stringify(login), privateData);
  let opened = false;
  const wrong = create(t, { signedIn: false, login: () => 'https://example.invalid/auth/authorize/trial' },
    { openStudioBrowser() { opened = true; } });
  await assert.rejects(wrong.query('login', { confirm: true }), { code: 'STUDIO_SIGN_IN' });
  assert.equal(opened, false);
  const entered = Promise.withResolvers();
  const cancel = create(t, { signedIn: false }, { openStudioBrowser() { entered.resolve(); } });
  const running = cancel.query('login', { confirm: true });
  await entered.promise;
  assert.equal((await cancel.query('status')).signingIn, true);
  await cancel.query('cancel');
  await assert.rejects(running, { code: 'STUDIO_SIGN_IN' });
  assert.equal((await cancel.query('status')).signingIn, false);
});
