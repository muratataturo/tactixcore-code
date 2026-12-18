import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync, realpathSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { executeAnalysis, planAnalysis } from '../src/analysis.mjs';
import { runAnalysisCommand } from '../src/analysis-cli.mjs';
import { describePlan } from '../src/analysis-plan.mjs';
import { verifyReport } from '../src/reports.mjs';
import { createWebTools, fetchPublic, isPublicAddress, searchPublic } from '../src/web.mjs';
import { Trace } from '../src/telemetry.mjs';
import { runPi } from '../src/pi.mjs';

function playground(t, skill, engine, family) {
  const dir = mkdtempSync(join(tmpdir(), 'playground-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  function file(path, value = '', mode) {
    const full = join(dir, path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, typeof value === 'string' ? value : JSON.stringify(value), { mode });
    return full;
  }
  file(`dataset_collector/${engine}/src/${engine}/cli.py`, '# stub');
  file(`dataset_collector/${engine}/.venv/bin/python`, '# stub', 0o700);
  mkdirSync(join(dir, 'temp', family), { recursive: true });
  mkdirSync(join(dir, 'items'));
  mkdirSync(join(dir, 'tracks'));
  return { dir, file, scope: { schema: 1, team_id: 'test-team', game_id: 'test-game', skill } };
}

async function completeAndVerify(plan) {
  let result;
  assert.equal(await executeAnalysis(plan, {
    env: {}, out: line => { result = JSON.parse(line); }, err: assert.fail,
    start: async ({ artifact, evidence }) => {
      const native = dirname(artifact);
      mkdirSync(native, { recursive: true });
      if (plan.skill === 'soccer-opponent') {
        writeFileSync(join(native, 'evaluation.json'), '{"status":"accepted"}');
        artifact = join(native, 'enemy-report.html');
      }
      writeFileSync(artifact, '<html>Fixture</html>');
      writeFileSync(evidence, '{}');
      return 0;
    }
  }), 0);
  const receipt = await verifyReport(result.directory, result.run_sha256);
  assert.equal(receipt.plan_sha256, describePlan(plan).plan_sha256);
  assert.equal(receipt.skill_id, plan.skill);
  assert.equal(receipt.pinned, true);
}

test('own-team fixture preserves the report and evidence from the scoped adapter', async t => {
  const skill = 'soccer-ownteam';
  const { dir, file, scope } = playground(t, skill, 'ownteam_analysis_adk', 'ownanalysis');
  for (const path of ['videos.json', 'detections.json', 'keypoints.json']) file(path, {});
  file('input.json', {
    ...scope, team_name: 'Test', items: 'items', videos: 'videos.json',
    detections: 'detections.json', keypoints: 'keypoints.json'
  });
  const options = { playground: dir, team: scope.team_id, game: scope.game_id, input: 'input.json' };
  assert.throws(() => planAnalysis(skill, { ...options, team: 'other' }));
  symlinkSync('/does-not-exist', join(dir, 'wrong.json'));
  assert.throws(() => planAnalysis(skill, { ...options, input: 'wrong.json' }));
  const plan = planAnalysis(skill, options);
  assert.equal(plan.args.includes('--output-root'), true);
  const output = [];
  const status = await executeAnalysis(plan, {
    env: {}, out: text => output.push(JSON.parse(text)), err: assert.fail,
    start: async (planned, _env, traceparent) => {
      assert.match(traceparent, /^00-[a-f0-9]{32}-[a-f0-9]{16}-01$/);
      mkdirSync(dirname(planned.artifact), { recursive: true });
      writeFileSync(planned.artifact, '<html>Fixture</html>');
      writeFileSync(planned.evidence, '{}');
      return 0;
    }
  });
  assert.equal(status, 0);
  assert.equal(output[0].evidence, 'engine/test-game_v001/evidence.json');
  assert.match(output[0].evidence_sha256, /^[a-f0-9]{64}$/);
});

test('Antigravity own-team review requires authorized media and produces a scoped local report', async t => {
  const skill = 'soccer-ownteam';
  const { dir, file, scope } = playground(t, skill, 'ownteam_analysis_adk', 'ownanalysis');
  const video = file('match.mp4');
  const manifest = { ...scope, team_name: 'Test', own_kit: 'Red', video: 'match.mp4' };
  file('input.json', manifest);
  const options = {
    playground: dir, team: scope.team_id, game: scope.game_id, input: 'input.json', runner: 'antigravity'
  };
  assert.throws(() => planAnalysis(skill, options), /allow_antigravity_media/);
  file('input.json', { ...manifest, video: 'https://app.veo.co.invalid/matches/sample', allow_antigravity_media: true });
  assert.throws(() => planAnalysis(skill, options), /HTTPS Veo or YouTube/);
  file('input.json', { ...manifest, allow_antigravity_media: true });
  const plan = planAnalysis(skill, options);
  assert.ok(plan.args.includes(realpathSync(video)));
  assert.match(plan.args[0], /runtime[/\\]own-team-match-review[/\\]scripts[/\\]antigravity_review\.py$/);
  const output = [];
  const status = await executeAnalysis(plan, {
    env: {}, out: text => output.push(JSON.parse(text)), err: assert.fail,
    start: async planned => {
      assert.ok(planned.args.includes(dirname(planned.artifact)));
      mkdirSync(dirname(planned.artifact), { recursive: true });
      writeFileSync(planned.artifact, '<html>Fixture</html>');
      writeFileSync(planned.evidence, '{}');
      return 0;
    }
  });
  assert.equal(status, 0);
  assert.equal(output[0].runner, 'antigravity');
  assert.equal(output[0].plan_sha256, null);
  assert.equal((await verifyReport(output[0].directory)).status, 'verified');
  assert.equal(output[0].report, 'engine/index.html');
  assert.match(output[0].directory, /own-team-match-review[/\\]code-test-team-test-game-/);
});

test('direct own-team CLI accepts MP4, Veo and YouTube and issues a new game ID', async t => {
  const skill = 'soccer-ownteam';
  const { dir, file, scope } = playground(t, skill, 'ownteam_analysis_adk', 'ownanalysis');
  const outside = mkdtempSync(join(tmpdir(), 'direct-video-'));
  t.after(() => rmSync(outside, { recursive: true, force: true }));
  const mp4 = join(outside, 'match with spaces.MP4');
  writeFileSync(mp4, 'placeholder');
  const sources = [mp4, 'https://app.veo.co/matches/sample/', 'https://youtu.be/example', 'https://www.youtube.com/watch?v=example'];
  const output = [];
  const args = [skill, '--team-id', scope.team_id, '--dry-run', '--sample', '--allow-antigravity-media'];
  const context = { env: { TACTIXCORE_PLAYGROUND: dir }, out: line => output.push(JSON.parse(line)), err: assert.fail };
  for (const source of sources) {
    assert.equal(await runAnalysisCommand('run', [...args, '--video', source], context), 0);
  }
  assert.equal(new Set(output.flatMap(row => row.game_ids)).size, sources.length);
  for (const row of output) {
    assert.equal(row.team_id, scope.team_id);
    assert.equal(row.runner, 'antigravity');
    assert.equal(row.coverage, 'sampled-video');
    assert.equal(row.plan_sha256, null);
    assert.match(row.game_ids[0], /^match-[a-f0-9-]{36}$/);
  }
  const options = { playground: dir, team: scope.team_id, video: mp4, sample: true, allowAntigravityMedia: true,
    ownKit: 'Red shirt', teamName: 'Example club' };
  const plan = planAnalysis(skill, options);
  assert.deepEqual(plan.args.slice(1, 7), ['--input', realpathSync(mp4), '--team-name', 'Example club', '--own-kit', 'Red shirt']);
  assert.throws(() => planAnalysis(skill, { ...options, input: file('input.json', scope) }), /--video alone/);
  assert.throws(() => planAnalysis(skill, { ...options, game: scope.game_id }), /--video alone/);
  assert.throws(() => planAnalysis(skill, { ...options, allowAntigravityMedia: false }), /--allow-antigravity-media/);
  assert.throws(() => planAnalysis(skill, { ...options, video: 'https://youtu.be.invalid/example' }), /HTTPS Veo or YouTube/);
  assert.throws(() => planAnalysis('soccer-opponent', options), /available for soccer-ownteam/);
});

test('own-team direct video selects the audited skill report without an input manifest', async t => {
  const skill = 'soccer-ownteam';
  const { dir, file, scope } = playground(t, skill, 'ownteam_analysis_adk', 'ownanalysis');
  const base = 'temp/artifacts/runs/own-team-match-review/audited';
  const source = 'https://app.veo.co/matches/example/';
  const video = file('match.mp4', 'fixture');
  file(base + '/report_data.json', { ...scope, schema: 'own-team-antigravity-full/v1', source });
  file(base + '/source/meta.json', { input: source });
  symlinkSync(video, join(dir, base, 'source/match.mp4'));
  const options = { playground: dir, team: scope.team_id };
  for (const input of [source, source.slice(0, -1), video]) {
    const plan = planAnalysis(skill, { ...options, video: input });
    assert.equal(plan.coverage, 'comprehensive-review');
    assert.equal(plan.game, scope.game_id);
    assert.ok(plan.args.includes(source));
    assert.ok(plan.args.includes('--require-reference-layout'));
  }
  const output = [];
  assert.equal(await runAnalysisCommand('run', ['own-team-match-review', '--team-id', scope.team_id, '--video', source, '--dry-run'], {
    env: { TACTIXCORE_PLAYGROUND: dir }, out: line => output.push(JSON.parse(line)), err: assert.fail
  }), 0);
  assert.deepEqual(output[0].game_ids, [scope.game_id]);
  file(base + '/report_data.json', { ...scope, schema: 'own-team-antigravity-full/v1', source, revised: true });
  const current = () => describePlan(planAnalysis(skill, { ...options, video: source })).plan_sha256;
  const revised = current();
  assert.notEqual(revised, output[0].plan_sha256);
  file(base + '/report_layout.json', { bindings: { TITLE: 'Original' } });
  const originalLayout = current();
  assert.notEqual(originalLayout, revised);
  file(base + '/report_layout.json', { bindings: { TITLE: 'Updated' } });
  assert.notEqual(current(), originalLayout);
  assert.throws(() => planAnalysis(skill, { ...options, video: source, team: 'other' }), /No audited/);
  assert.throws(() => planAnalysis(skill, { ...options, video: source + 'other' }), /No audited/);
  file(base + '-2/report_data.json', { ...scope, schema: 'own-team-antigravity-full/v1', source });
  assert.throws(() => planAnalysis(skill, { ...options, video: source }), /Multiple audited/);
  assert.equal(planAnalysis(skill, { ...options, video: source, reviewBundle: base }).game, scope.game_id);
});

test('own-team CLI follows the workspace skill updates and records the effective revision', async t => {
  const skill = 'soccer-ownteam';
  const { dir, file, scope } = playground(t, skill, 'ownteam_analysis_adk', 'ownanalysis');
  const video = 'https://app.veo.co/matches/example/';
  file('temp/artifacts/runs/own-team-match-review/test/report_data.json', {
    ...scope, schema: 'own-team-antigravity-full/v1', source: video
  });
  const options = { playground: dir, team: scope.team_id, video };
  assert.equal(planAnalysis(skill, options).skillRevision.template_source, 'bundled');
  const prefix = '.agents/skills/own-team-match-review/';
  file(prefix + 'SKILL.md', 'Workspace version one');
  const template = file(prefix + 'templates/comprehensive_reference.html', 'Template one');
  const entrypoint = file(prefix + 'scripts/finalize_antigravity_review.py', '# entrypoint one');
  file(prefix + 'cli-contract.json', { schema: 'own-team-match-review-cli/v1' });
  const before = planAnalysis(skill, options);
  assert.equal(before.args[0], realpathSync(entrypoint));
  assert.ok(before.args.includes(realpathSync(template)));
  assert.deepEqual([before.skillRevision.definition_source, before.skillRevision.entrypoint_source,
    before.skillRevision.template_source], ['playground', 'playground', 'playground']);

  file(prefix + 'SKILL.md', 'Workspace version two');
  file(prefix + 'templates/comprehensive_reference.html', 'Template two');
  file(prefix + 'scripts/finalize_antigravity_review.py', '# entrypoint two');
  const after = planAnalysis(skill, options);
  assert.notEqual(after.skillRevision.definition_sha256, before.skillRevision.definition_sha256);
  assert.notEqual(after.skillRevision.template_sha256, before.skillRevision.template_sha256);
  assert.notEqual(after.engineEntrypointSha256, before.engineEntrypointSha256);
  assert.notEqual(describePlan(after).plan_sha256, describePlan(before).plan_sha256);
  await completeAndVerify(after);
  const output = [];
  assert.equal(await runAnalysisCommand('skills', ['show', 'own-team-match-review', '--playground', dir], {
    env: {}, out: value => output.push(value), err: assert.fail
  }), 0);
  assert.deepEqual(output, ['Workspace version two']);
});

test('opponent scouting resolves the current skill and the whole video set', async t => {
  const name = 'opponent-scouting-gameplan';
  const { dir, file, scope } = playground(t, 'soccer-opponent', 'opponent_analysis_adk', 'enemyanalysis');
  const sourceA = file('a.mp4', 'a');
  const sourceB = 'https://app.veo.co/matches/test/';
  const bundle = 'temp/artifacts/runs/opponent-scouting-gameplan/scouting';
  const registration = { schema: 'opponent-scouting-bundle/v1', team_id: scope.team_id, opponent_id: 'rival',
    game_id: 'report-1', sources: [{ game_id: 'match-a', video: sourceA }, { game_id: 'match-b', video: sourceB }] };
  file(bundle + '/scouting_bundle.json', registration);
  const prefix = '.agents/skills/opponent-scouting-gameplan/';
  file(prefix + 'SKILL.md', 'Current opponent skill');
  const entrypoint = file(prefix + 'scripts/finalize_scouting_report.py', '# current script');
  const template = file(prefix + 'templates/scouting_cli_template.html', 'Current template');
  file(prefix + 'cli-contract.json', { schema: name + '-cli/v1' });
  const options = { playground: dir, team: scope.team_id, opponent: 'rival', videos: [sourceB.slice(0,-1), sourceA] };
  const planned = planAnalysis(name, options);
  assert.deepEqual(planned.gameIds, ['match-a', 'match-b']);
  assert.equal(planned.args[0], realpathSync(entrypoint));
  assert.ok(planned.args.includes(realpathSync(template)));
  assert.equal(planned.skillRevision.definition_source, 'playground');
  assert.throws(() => planAnalysis(name, { ...options, opponent: 'different' }), /No audited/);
  assert.throws(() => planAnalysis(name, { ...options, videos: [sourceA] }), /No audited/);
  assert.throws(() => planAnalysis(name, { ...options, videos: [sourceA, sourceA] }), /different match/);
  const out = [];
  const cli = [name, '--team-id', scope.team_id, '--opponent', 'rival', '--video', sourceB, '--video', sourceA, '--dry-run'];
  assert.equal(await runAnalysisCommand('run', cli, {
    env: { TACTIXCORE_PLAYGROUND: dir }, out: value => out.push(JSON.parse(value)), err: assert.fail
  }), 0);
  assert.equal(out[0].coverage, 'opponent-scouting');
  assert.equal(out[0].match_id, 'report-1');
  assert.equal(out[0].opponent_id, 'rival');
  assert.equal(out[0].plan_sha256, describePlan(planned).plan_sha256);
  assert.deepEqual(out[0].game_ids, planned.gameIds);
  await completeAndVerify(planned);
});

test('Antigravity uses the comprehensive runner for a scoped prepared bundle', t => {
  const skill = 'soccer-ownteam';
  const { dir, file, scope } = playground(t, skill, 'ownteam_analysis_adk', 'ownanalysis');
  const bundle = dirname(file('temp/artifacts/runs/own-team-match-review/match/report_data.json', {}));
  const manifest = { ...scope, video: 'https://app.veo.co/matches/sample/' };
  const options = {
    playground: dir, team: scope.team_id, game: scope.game_id, input: 'input.json', runner: 'antigravity'
  };
  file('input.json', { ...manifest, review_bundle: dir });
  assert.throws(() => planAnalysis(skill, options), /outside playground/);
  file('input.json', { ...manifest, review_bundle: 'temp/artifacts/runs/own-team-match-review/match' });
  const plan = planAnalysis(skill, options);
  assert.equal(plan.coverage, 'comprehensive-review');
  assert.ok(plan.args.includes(realpathSync(bundle)));
  assert.ok(plan.args.includes(manifest.video));
});

test('Pi runs one pre-bound analysis and keeps its report out of the model transcript', async t => {
  const skill = 'soccer-ownteam';
  const { dir, file, scope } = playground(t, skill, 'ownteam_analysis_adk', 'ownanalysis');
  for (const path of ['videos.json', 'detections.json', 'keypoints.json']) file(path, {});
  file('input.json', {
    ...scope, team_name: 'Private team fixture', items: 'items', videos: 'videos.json',
    detections: 'detections.json', keypoints: 'keypoints.json'
  });
  const analysis = planAnalysis(skill, { playground: dir, team: scope.team_id, game: scope.game_id, input: 'input.json' });
  const outputs = [];
  const errors = [];
  let calls = 0;
  let engineRuns = 0;
  let spans;
  const status = await runPi({
    skill, analysis, env: {}, key: 'unused-fixture-key', prompt: 'Run the selected analysis',
    out: value => outputs.push(value), err: value => errors.push(value),
    endpoint: 'http://127.0.0.1:4318/v1/traces',
    fetchTrace: async (url, init) => {
      spans = JSON.parse(init.body).resourceSpans[0].scopeSpans[0].spans;
      return Response.json({});
    },
    analysisStart: async planned => {
      engineRuns++;
      mkdirSync(dirname(planned.artifact), { recursive: true });
      writeFileSync(planned.artifact, 'Private report fixture');
      writeFileSync(planned.evidence, '{}');
      return 0;
    },
    fetchModel: async (url, init) => {
      calls++;
      assert.doesNotMatch(init.body, /Private team fixture|Private report fixture|tactixcore-run.json/);
      const body = JSON.parse(init.body);
      assert.equal(body.tool_choice, calls === 1 ? 'required' : 'none');
      const toolName = 'run_scoped_soccer_analysis';
      const finish = calls === 1 ? 'tool_calls' : 'stop';
      const delta = calls === 1 ? {
        role: 'assistant',
        tool_calls: [{ index: 0, id: 'call_fixture', type: 'function',
          function: { name: toolName, arguments: '{}' } }]
      } : { role: 'assistant', content: 'Local analysis completed.' };
      const base = { id: 'gen-fixture-' + calls, created: 1, object: 'chat.completion.chunk', model: 'openai/gpt-5-nano' };
      const chunks = [
        { ...base, choices: [{ index: 0, delta, finish_reason: null }] },
        { ...base, choices: [{ index: 0, delta: {}, finish_reason: finish }] }
      ];
      return new Response(chunks.map(value => `data: ${JSON.stringify(value)}\n\n`).join('') + 'data: [DONE]\n\n', {
        headers: { 'Content-Type': 'text/event-stream' }
      });
    }
  });
  assert.equal(status, 0, errors.join('\n'));
  assert.equal(calls, 2);
  assert.equal(engineRuns, 1);
  assert.equal(outputs.length, 2);
  assert.equal(JSON.parse(outputs[0]).skill_id, skill);
  const agent = spans.find(span => span.name.startsWith('invoke_agent'));
  assert.equal(spans.length, 4);
  assert.ok(spans.filter(span => span !== agent).every(span => span.parentSpanId === agent.spanId));
});

test('player adapter requires a confirmed player and maps human annotation IDs deterministically', async t => {
  const skill = 'soccer-player';
  const { dir, file, scope } = playground(t, skill, 'focus_player_comment', 'playeranalysis');
  file('video-test.mp4');
  file('comments.json', {
    team_id: scope.team_id, game_id: scope.game_id, video_id: 'video-test',
    annotations: [
      { id: 'generated', author_role: 'coach', source: 'scene_analysis', time: 1, comment: 'AI' },
      { id: 'human-2', author_role: 'coach', time: 30, comment: 'Second' },
      { id: 'human-1', author_role: 'coach', time: 20, comment: 'First' }
    ]
  });
  file('input.json', {
    ...scope, player_id: 'confirmed-player', video_id: 'video-test', confirmed_annotation_ids: ['human-2'],
    comments: 'comments.json', video: 'video-test.mp4', tracks_dir: 'tracks'
  });
  const options = { playground: dir, team: scope.team_id, game: scope.game_id, input: 'input.json' };
  assert.throws(() => planAnalysis(skill, { ...options, player: 'someone-else' }));
  const plan = planAnalysis(skill, { ...options, player: 'confirmed-player' });
  assert.equal(describePlan(plan).player_id, 'confirmed-player');
  assert.deepEqual(plan.args.slice(-2), ['--clip', '2']);
  await completeAndVerify(plan);
});

test('opponent fixture rejects a different team and an unaccepted engine result', async t => {
  const skill = 'soccer-opponent';
  const { dir, file, scope } = playground(t, skill, 'opponent_analysis_adk', 'enemyanalysis');
  file('video.mp4');
  file('input.json', {
    ...scope, team_name: 'Test', opponent_id: 'their-team', opponent: 'Opponent',
    competition: 'Test cup', as_of: '2026-11-25', formation: '4-2-3-1',
    items: 'items', video_files: ['video.mp4'], video_match_opponent: 'Previous opponent',
    video_annotated_team: 'opponent', video_coverage_note: 'First half'
  });
  const options = { playground: dir, team: scope.team_id, game: scope.game_id, input: 'input.json' };
  assert.throws(() => planAnalysis(skill, { ...options, opponent: 'other-team' }));
  const plan = planAnalysis(skill, { ...options, opponent: 'their-team' });
  assert.equal(describePlan(plan).opponent_id, 'their-team');
  assert.equal(plan.args.includes('--video-match-opponent'), true);
  const errors = [];
  assert.equal(await executeAnalysis(plan, {
    env: {}, out: assert.fail, err: text => errors.push(text),
    start: async planned => {
      const native = dirname(planned.artifact);
      mkdirSync(native);
      writeFileSync(join(native, 'evaluation.json'), '{"status":"rejected"}');
      return 0;
    }
  }), 1);
  assert.match(errors[0], /Analysis failed/);
  assert.match(errors[0], /engine\.log/);
  await completeAndVerify(plan);
});

test('planAnalysis accepts inputs stored under ~/.config/tactixcore-code/studio-cache and rejects arbitrary external paths', t => {
  const skill = 'soccer-player';
  const { dir, file, scope } = playground(t, skill, 'focus_player_comment', 'playeranalysis');
  const xdg = mkdtempSync(join(tmpdir(), 'tc-xdg-'));
  const outside = mkdtempSync(join(tmpdir(), 'tc-outside-'));
  t.after(() => {
    rmSync(xdg, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  });

  const cacheMediaDir = join(xdg, 'tactixcore-code', 'studio-cache', 'origin01', 'teams', scope.team_id, scope.game_id, 'media');
  mkdirSync(cacheMediaDir, { recursive: true });
  const cachedVideo = join(cacheMediaDir, 'asset1.mp4');
  writeFileSync(cachedVideo, 'fake-mp4');
  const cachedComments = join(cacheMediaDir, 'comments.json');
  writeFileSync(cachedComments, JSON.stringify({
    team_id: scope.team_id, game_id: scope.game_id, video_id: 'video-test',
    annotations: [{ id: 'human-1', author_role: 'coach', time: 12, comment: 'Good press' }]
  }));
  const cachedManifest = join(cacheMediaDir, 'player-input.json');
  writeFileSync(cachedManifest, JSON.stringify({
    ...scope, player_id: 'confirmed-player', video_id: 'video-test',
    confirmed_annotation_ids: ['human-1'],
    comments: cachedComments, video: cachedVideo, tracks_dir: 'tracks'
  }));

  const plan = planAnalysis(skill, {
    playground: dir,
    team: scope.team_id,
    game: scope.game_id,
    player: 'confirmed-player',
    input: cachedManifest,
    env: { XDG_CONFIG_HOME: xdg }
  });
  assert.equal(plan.args.includes(realpathSync(cachedVideo)), true);
  assert.equal(plan.args.includes(realpathSync(cachedComments)), true);

  // Arbitrary external file outside playground and studio-cache must still be rejected
  const outsideVideo = join(outside, 'secret.mp4');
  writeFileSync(outsideVideo, 'secret');
  const badManifest = file('bad-input.json', {
    ...scope, player_id: 'confirmed-player', video_id: 'video-test',
    confirmed_annotation_ids: ['human-1'],
    comments: cachedComments, video: outsideVideo, tracks_dir: 'tracks'
  });
  assert.throws(() => planAnalysis(skill, {
    playground: dir,
    team: scope.team_id,
    game: scope.game_id,
    player: 'confirmed-player',
    input: badManifest,
    env: { XDG_CONFIG_HOME: xdg }
  }), /Path outside playground and studio-cache/);
});

test('web search normalizes only public citation candidates', async () => {
  const key = 'fixture';
  const result = await searchPublic('official league', key, { requestModel: async (_url, init) => {
    assert.equal(init.redirect, 'error');
    assert.equal(JSON.parse(init.body).messages.length, 1);
    return Response.json({ choices: [{ message: {
      content: 'untrusted answer',
      annotations: [
        { type: 'url_citation', url_citation: { url: 'https://www.example.com/match#anchor', title: 'Fixture' } },
        { type: 'url_citation', url_citation: { url: 'https://127.0.0.1/test' } }
      ]
    } }] });
  }});
  assert.deepEqual(result.results, [{
    url: 'https://www.example.com/match', title: 'Fixture', status: 'unverified_search_result'
  }]);
});

test('web fetch rejects protected addresses including mixed public and private DNS', async () => {
  for (const ip of ['127.0.0.1', '169.254.169.254', '::ffff:127.0.0.1', 'fe80::1', '100.64.0.1']) {
    assert.equal(isPublicAddress(ip), false);
  }
  await assert.rejects(fetchPublic('https://example.com', async () => [
    { address: '93.184.216.34', family: 4 }, { address: '127.0.0.1', family: 4 }
  ]), /forbidden address/);
  await assert.rejects(fetchPublic('https://user:password@example.com'), /public HTTPS/);
  await assert.rejects(fetchPublic('https://example.com/?access_token=secret'), /without access tokens/);
});

test('interactive Web tools share the agent trace and record paid search usage', async () => {
  const trace = new Trace();
  const parent = trace.start('agent');
  const usage = [];
  const [search, fetch] = createWebTools({
    key: 'fixture', scope: () => ({ trace, parent }), recordUsage: record => usage.push(record),
    search: async (query, key, options) => {
      assert.equal(query, 'public fixtures');
      assert.equal(key, 'fixture');
      options.onRequest();
      options.reportUsage({ prompt_tokens: 3, completion_tokens: 2, cost: 0.001 }, 'openai/gpt-5-nano');
      return { results: [{ url: 'https://example.com/' }] };
    },
    fetchPage: async url => ({ url, excerpt: 'Public document' })
  });
  assert.equal(search.name, 'web_search');
  assert.equal(fetch.name, 'web_fetch');
  const found = await search.execute('search', { query: 'public fixtures' });
  assert.match(found.content[0].text, /example\.com/);
  const page = await fetch.execute('fetch', { url: 'https://example.com/' });
  assert.match(page.content[0].text, /Public document/);
  assert.equal(usage[0].source, 'web_search');
  assert.equal(usage[0].usage.cost, 0.001);
  assert.equal(trace.spans.find(span => span.name === 'execute_tool web-fetch').parentSpanId, parent.spanId);
  assert.equal(trace.spans.find(span => span.name === 'execute_tool web-search').parentSpanId, parent.spanId);
});
