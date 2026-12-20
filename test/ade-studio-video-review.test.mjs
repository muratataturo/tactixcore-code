import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, chmodSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { setup } from '../test-support/ade.mjs';
import { studioFixture } from '../test-support/ade-studio.mjs';
import { fixtureKey, reply } from '../test-support/ade-stream.mjs';
import { planAnalysis } from '../src/analysis.mjs';

function makeVertexEnv(profile, env = {}) {
  const gcloudDir = join(profile, 'gcloud');
  mkdirSync(gcloudDir, { recursive: true });
  writeFileSync(join(gcloudDir, 'application_default_credentials.json'), JSON.stringify({
    type: 'authorized_user',
    client_id: 'fake-client',
    client_secret: 'fake-secret',
    refresh_token: 'fake-refresh',
    quota_project_id: 'demo-vertex-proj'
  }));
  return { ...env, CLOUDSDK_CONFIG: gcloudDir, XDG_CONFIG_HOME: join(profile, 'xdg'), TACTIXCORE_PROFILE_DIR: profile };
}

test('Studio video review: chat request and studioVideoPlan create 1-click approval card without leaking raw IDs to Pi, and execute downloads into studio-cache', async t => {
  const f = setup(t);
  const env = makeVertexEnv(f.profile, f.env);
  const mediaBytes = Buffer.from('0123456789abcdef');
  const fixture = studioFixture(f.profile, { media: mediaBytes });
  let piCalls = 0;
  let capturedPlan = null;
  const fakeStart = async (plan) => {
    capturedPlan = plan;
    mkdirSync(dirname(plan.artifact), { recursive: true });
    writeFileSync(plan.artifact, '<!doctype html><title>ok</title>');
    writeFileSync(plan.evidence, JSON.stringify({ ok: true }));
    return 0;
  };
  const c = f.start({
    env,
    key: fixtureKey,
    vertexProject: 'demo-vertex-proj',
    fetchStudio: fixture.fetchStudio,
    fetchModel: async () => { piCalls++; return reply('should not be called'); },
    analysisStart: fakeStart
  });
  const query = (action, params = {}) => c.dispatch('studio', { action, ...params });
  const teams = (await query('teams')).teams;
  const team = teams[0].key;
  const games = (await query('games', { team })).games;
  const game = games[0].key;
  const inspected = await query('inspect', { team, games: [game] });
  const video = inspected.rows[0].videos[0].playback;
  assert(video);

  // Flow B: studioStart + natural Japanese prompt triggers local pending approval card without calling Pi
  const { id: threadId } = await c.dispatch('studioStart', { ticket: inspected.ticket, confirm: true });
  const before = await c.read(threadId);
  assert.doesNotMatch(JSON.stringify(before), /PRIVATE_|download_path|asset_id|work0/);
  await c.send('この試合に対して、自チーム分析のレポートの作成できる？skillsにあると思うんだよね。動画からお願いします。', { model: 'mini' }, threadId);
  assert.equal(piCalls, 0);
  const afterChat = await c.read(threadId);
  const planMsg = afterChat.messages.find(m => m.plan);
  assert(planMsg, 'expected pending approval card in thread');
  assert.equal(planMsg.plan.spec.skill, 'own-team-match-review');
  assert.equal(planMsg.plan.spec.runner, 'vertex');
  assert.equal(planMsg.plan.fields.coverage, 'vertex-gemini-4-neon-medium');
  assert.equal(planMsg.plan.spec.maxClips, 18);
  assert(planMsg.plan.studioTarget);
  assert.doesNotMatch(JSON.stringify(afterChat), /PRIVATE_|download_path|synthetic-access/);

  // Flow A: direct button creates fresh thread with pending card, and execute downloads into studio-cache
  await assert.rejects(c.dispatch('studioVideoPlan', { team, game, video }), { code: 'STUDIO_CONFIRM' });
  const { id: directId } = await c.dispatch('studioVideoPlan', {
    team, game, video, confirm: true,
    ownKit: '青・水色', opponentName: '相手FC', opponentKit: '緑・白',
    thinkingLevel: 'high', maxClips: 24, useAnnotations: true
  });
  const directThread = await c.read(directId);
  const directPlanMsg = directThread.messages.find(m => m.plan);
  assert(directPlanMsg?.plan?.studioTarget);
  assert.equal(directPlanMsg.plan.spec.ownKit, '青・水色');
  assert.equal(directPlanMsg.plan.spec.opponentName, '相手FC');
  assert.equal(directPlanMsg.plan.spec.opponentKit, '緑・白');
  assert.equal(directPlanMsg.plan.spec.thinkingLevel, 'high');
  assert.equal(directPlanMsg.plan.spec.maxClips, 24);
  assert(!fixture.calls.some(call => call.name === 'range'), 'must not download before user clicks execute');

  await c.action('execute', { message: directPlanMsg.id, sha: directPlanMsg.plan.fields.plan_sha256 }, directId);
  const directAfter = await c.idle(directId);
  assert(fixture.calls.some(call => call.name === 'range'),
    'execute must download video into studio-cache: ' + JSON.stringify({
      calls: fixture.calls.map(x => x.name),
      lastMsg: directAfter.messages.at(-1)?.text
    }));
  assert.equal(directAfter.messages.at(-1)?.report?.status, 'verified', directAfter.messages.at(-1)?.text);
  assert(capturedPlan, 'expected analysisStart to run');
  const inputIdx = capturedPlan.args.indexOf('--input');
  assert(inputIdx >= 0);
  const downloadedPath = capturedPlan.args[inputIdx + 1];
  assert(downloadedPath.includes('studio-cache'));
  assert(existsSync(downloadedPath));
  const maxClipsIdx = capturedPlan.args.indexOf('--max-clips');
  assert.equal(capturedPlan.args[maxClipsIdx + 1], '24');
  assert(capturedPlan.args.includes('--own-kit'));
  assert.equal(capturedPlan.args[capturedPlan.args.indexOf('--own-kit') + 1], '青・水色');
  assert.equal(capturedPlan.args[capturedPlan.args.indexOf('--opponent-name') + 1], '相手FC');
  assert.equal(capturedPlan.args[capturedPlan.args.indexOf('--opponent-kit') + 1], '緑・白');

  // After restart (in-memory binding cleared), asking again politely guides user to re-select
  await c.host.close();
  const reopened = f.start({
    env, key: fixtureKey, vertexProject: 'demo-vertex-proj',
    fetchStudio: fixture.fetchStudio,
    fetchModel: async () => { piCalls++; return reply('unexpected'); }
  });
  await reopened.send('動画から自チーム分析をお願いします。', { model: 'mini' }, threadId);
  assert.equal(piCalls, 0);
  const afterReopen = await reopened.read(threadId);
  assert(afterReopen.messages.at(-1).text.includes('動画から自チーム分析'));
});

test('planAnalysis prefers profile vertex-venv/bin/python and TACTIXCORE_VERTEX_PYTHON', async t => {
  const f = setup(t);
  const video = join(f.root, 'sample.mp4');
  writeFileSync(video, 'fake-mp4');
  const xdg = join(f.profile, 'xdg');
  const profileDir = join(xdg, 'tactixcore-code');
  const profileVenv = join(profileDir, 'vertex-venv', 'bin', 'python');
  mkdirSync(join(profileDir, 'vertex-venv', 'bin'), { recursive: true });
  writeFileSync(profileVenv, '#!/bin/sh\nexit 0\n');
  chmodSync(profileVenv, 0o755);

  const p1 = planAnalysis('own-team-match-review', {
    playground: f.root, env: { XDG_CONFIG_HOME: xdg },
    team: 'club-a', video, runner: 'vertex', allowVertexMedia: true, vertexProject: 'demo-proj'
  });
  assert.equal(p1.python, profileVenv);

  const customPython = join(f.profile, 'custom-python');
  writeFileSync(customPython, '#!/bin/sh\nexit 0\n');
  chmodSync(customPython, 0o755);
  const p2 = planAnalysis('own-team-match-review', {
    playground: f.root, env: { XDG_CONFIG_HOME: xdg, TACTIXCORE_VERTEX_PYTHON: customPython },
    team: 'club-a', video, runner: 'vertex', allowVertexMedia: true, vertexProject: 'demo-proj'
  });
  assert.equal(p2.python, customPython);
});

test('failed Vertex plan card can rerender from report_data.json or rerun, while succeeded plan stays locked', async t => {
  const f = setup(t);
  const env = makeVertexEnv(f.profile, f.env);
  const fixture = studioFixture(f.profile, { media: Buffer.from('0123456789abcdef') });
  let attempt = 0;
  let lastArgs = [];
  const fakeStart = async (plan) => {
    attempt++;
    lastArgs = plan.args;
    mkdirSync(dirname(plan.artifact), { recursive: true });
    if (attempt === 1) {
      writeFileSync(join(dirname(plan.artifact), 'report_data.json'), JSON.stringify({ ok: true }));
      writeFileSync(join(dirname(plan.artifact), 'initial_annotations.json'), JSON.stringify([]));
      writeFileSync(plan.logPath, 'FileNotFoundError: missing template\n');
      return 1;
    }
    writeFileSync(plan.artifact, '<!doctype html><title>rerendered</title>');
    writeFileSync(plan.evidence, JSON.stringify({ ok: true, rerender: true }));
    return 0;
  };
  const c = f.start({
    env, key: fixtureKey, vertexProject: 'demo-vertex-proj',
    fetchStudio: fixture.fetchStudio, analysisStart: fakeStart
  });
  const query = (action, params = {}) => c.dispatch('studio', { action, ...params });
  const team = (await query('teams')).teams[0].key;
  const game = (await query('games', { team })).games[0].key;
  const inspected = await query('inspect', { team, games: [game] });
  const video = inspected.rows[0].videos[0].playback;

  const { id } = await c.dispatch('studioVideoPlan', { team, game, video, confirm: true });
  const planMsg = (await c.read(id)).messages.find(m => m.plan);
  const sha = planMsg.plan.fields.plan_sha256;

  // Attempt 1 fails AFTER writing report_data.json -> exposes canRerender
  await c.action('execute', { message: planMsg.id, sha }, id);
  const afterFail = await c.idle(id);
  const failedPlanMsg = afterFail.messages.find(m => m.id === planMsg.id);
  assert.equal(failedPlanMsg.failed?.canRerender, true);
  assert(failedPlanMsg.failed?.rerenderDir);

  // Rerender succeeds with --rerender-from, --seeded-annos-json, and --no-auto-space-annos
  await c.action('retryExecute', { message: planMsg.id, sha, mode: 'rerender' }, id);
  const afterRerender = await c.idle(id);
  assert.equal(afterRerender.messages.at(-1)?.report?.status, 'verified', afterRerender.messages.at(-1)?.text);
  assert(lastArgs.includes('--rerender-from'));
  assert(lastArgs.includes('--seeded-annos-json'));
  assert(lastArgs.includes('--no-auto-space-annos'));
  assert.equal(afterRerender.messages.find(m => m.id === planMsg.id).failed, undefined);

  // Succeeded plan cannot be replayed via retryExecute or execute
  await assert.rejects(c.action('retryExecute', { message: planMsg.id, sha, mode: 'rerun' }, id), { code: 'INVALID_PLAN' });
  await assert.rejects(c.action('execute', { message: planMsg.id, sha }, id), { code: 'INVALID_PLAN' });
});

test('all 4 video skills (own, opponent, player, coach) connect from Studio chat and direct plan with report verification', async t => {
  const f = setup(t);
  const env = makeVertexEnv(f.profile, f.env);
  const fixture = studioFixture(f.profile, { media: Buffer.from('0123456789abcdef') });
  let piCalls = 0;
  const fakeStart = async (plan) => {
    mkdirSync(dirname(plan.artifact), { recursive: true });
    writeFileSync(plan.artifact, '<!doctype html><title>' + plan.skill + '</title>');
    writeFileSync(plan.evidence, JSON.stringify({ ok: true, skill: plan.skill }));
    return 0;
  };
  const c = f.start({
    env, key: fixtureKey, vertexProject: 'demo-vertex-proj',
    fetchStudio: fixture.fetchStudio,
    fetchModel: async () => { piCalls++; return reply('unexpected'); },
    analysisStart: fakeStart
  });
  const query = (action, params = {}) => c.dispatch('studio', { action, ...params });
  const team = (await query('teams')).teams[0].key;
  const game = (await query('games', { team })).games[0].key;
  const inspected = await query('inspect', { team, games: [game] });
  const video = inspected.rows[0].videos[0].playback;

  // Chat auto-routing for all 4 skills (zero Pi calls)
  const { id: chatId } = await c.dispatch('studioStart', { ticket: inspected.ticket, confirm: true });
  for (const [prompt, expectedSkill] of [
    ['この試合の敵チーム分析を動画からお願いします。', 'opponent-scouting-gameplan'],
    ['選手個人分析を動画から作成して。', 'player-individual-analysis'],
    ['コーチ練習レビューを動画からお願いします。', 'coach-training-review'],
    ['自チーム分析を動画からお願いします。', 'own-team-match-review']
  ]) {
    await c.send(prompt, { model: 'mini' }, chatId);
    const msgs = (await c.read(chatId)).messages;
    assert.equal(msgs.at(-1).plan?.spec?.skill, expectedSkill, prompt);
  }
  assert.equal(piCalls, 0);

  // Direct plan + execute + verifyReport() for opponent, player, and coach
  for (const spec of [
    { skill: 'opponent-scouting-gameplan', opponent: 'opp-fc', opponentName: '相手FC', opponentKit: '緑' },
    { skill: 'player-individual-analysis', player: 'p10', playerName: '青10番', playerKit: '青ユニフォーム' },
    { skill: 'coach-training-review' }
  ]) {
    const { id } = await c.dispatch('studioVideoPlan', { team, game, video, confirm: true, ...spec });
    const planMsg = (await c.read(id)).messages.find(m => m.plan);
    assert.equal(planMsg.plan.spec.skill, spec.skill);
    await c.action('execute', { message: planMsg.id, sha: planMsg.plan.fields.plan_sha256 }, id);
    const after = await c.idle(id);
    assert.equal(after.messages.at(-1)?.report?.status, 'verified', spec.skill + ': ' + after.messages.at(-1)?.text);
  }
});
