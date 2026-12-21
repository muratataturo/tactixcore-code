import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  BUILTIN_VIDEO_SKILLS,
  LEGACY_SKILL_ALIASES,
  VIDEO_SKILL_SCHEMA,
  isValidVideoSkillId,
  loadVideoSkillRegistry
} from '../src/video-skills.mjs';
import { planAnalysis } from '../src/analysis.mjs';
import { setup } from '../test-support/ade.mjs';
import { studioFixture } from '../test-support/ade-studio.mjs';
import { fixtureKey, reply } from '../test-support/ade-stream.mjs';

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

function writeCustomSkill(root, id, manifest, files = {}) {
  const dir = join(root, '.agents', 'skills', id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'skill.json'), typeof manifest === 'string' ? manifest : JSON.stringify(manifest));
  for (const [name, content] of Object.entries(files)) {
    writeFileSync(join(dir, name), content);
  }
  return dir;
}

test('built-in registry exposes 4 soccer skills, legacy aliases, and strips filesystem paths from publicSkills', () => {
  const registry = loadVideoSkillRegistry();
  assert.equal(registry.skills.length, 4);
  assert.deepEqual(registry.skills.map(s => s.id), BUILTIN_VIDEO_SKILLS.map(s => s.id));
  for (const [alias, target] of Object.entries(LEGACY_SKILL_ALIASES)) {
    assert.equal(registry.resolveSkill(alias)?.id, target);
  }
  assert.equal(isValidVideoSkillId('basketball-game-review'), true);
  assert.equal(isValidVideoSkillId('../escape'), false);
  assert.equal(isValidVideoSkillId('Bad_ID'), false);
  for (const pub of registry.publicSkills) {
    assert.equal(pub.custom, false);
    assert.equal('promptFile' in pub, false);
    assert.equal('schemaFile' in pub, false);
    assert.equal('templateFile' in pub, false);
  }
  assert.equal(registry.detectSkill('敵チーム分析を動画からお願いします', 'own'), 'opponent-scouting-gameplan');
  assert.equal(registry.detectSkill('動画からお願いします', 'individual'), 'player-individual-analysis');
  assert.equal(registry.matchesVideoRequest('練習レビューお願い'), true);
  assert.equal(registry.matchesVideoRequest('こんにちは'), false);
});

test('dynamic discovery loads valid custom multi-sport skill.json and rejects unsafe manifests', t => {
  const f = setup(t);
  const validDir = writeCustomSkill(f.root, 'basketball-game-review', {
    schema: VIDEO_SKILL_SCHEMA,
    id: 'basketball-game-review',
    sport: 'basketball',
    mode: 'custom',
    label: 'バスケ試合分析',
    shortLabel: 'バスケ分析',
    keywords: ['バスケ分析', 'バスケットボール分析'],
    fields: ['teamName', 'ownKit', 'opponentName'],
    maxVideos: 2,
    promptFile: 'prompt.txt',
    schemaFile: 'schema.json'
  }, {
    'prompt.txt': 'バスケの映像分析を行ってください。',
    'schema.json': JSON.stringify({ type: 'OBJECT', properties: { title: { type: 'STRING' } } })
  });

  // Invalid: tries to override built-in ID
  writeCustomSkill(f.root, 'own-team-match-review', {
    schema: VIDEO_SKILL_SCHEMA,
    id: 'own-team-match-review',
    label: 'Override Attempt'
  });

  // Invalid: id mismatch with directory name
  writeCustomSkill(f.root, 'wrong-dir-name', {
    schema: VIDEO_SKILL_SCHEMA,
    id: 'other-skill-id',
    label: 'Mismatch'
  });

  // Invalid: oversized manifest (>16 KiB)
  writeCustomSkill(f.root, 'too-big-skill', JSON.stringify({
    schema: VIDEO_SKILL_SCHEMA,
    id: 'too-big-skill',
    label: 'Too Big',
    pad: 'x'.repeat(17 * 1024)
  }));

  // Invalid: symlinked skill directory
  const outsideDir = join(f.profile, 'outside-skill');
  mkdirSync(outsideDir, { recursive: true });
  writeFileSync(join(outsideDir, 'skill.json'), JSON.stringify({
    schema: VIDEO_SKILL_SCHEMA, id: 'symlink-skill', label: 'Symlink'
  }));
  symlinkSync(outsideDir, join(f.root, '.agents', 'skills', 'symlink-skill'));

  // Partial invalid: traversal promptFile/schemaFile must be dropped while keeping manifest safe
  const secretFile = join(f.profile, 'secret.txt');
  writeFileSync(secretFile, 'SECRET');
  const travDir = writeCustomSkill(f.root, 'traversal-test-skill', {
    schema: VIDEO_SKILL_SCHEMA,
    id: 'traversal-test-skill',
    sport: 'volleyball',
    mode: 'custom',
    label: 'バレー分析',
    promptFile: '../../../secret.txt',
    schemaFile: secretFile
  });
  // Symlinked subfile inside skill dir must also be dropped
  symlinkSync(secretFile, join(travDir, 'link.txt'));
  writeFileSync(join(travDir, 'skill.json'), JSON.stringify({
    schema: VIDEO_SKILL_SCHEMA,
    id: 'traversal-test-skill',
    sport: 'volleyball',
    mode: 'custom',
    label: 'バレー分析',
    promptFile: '../../../secret.txt',
    schemaFile: secretFile,
    templateFile: 'link.txt'
  }));

  const registry = loadVideoSkillRegistry({ playgroundRoot: f.root });
  const ids = registry.skills.map(s => s.id);
  assert.deepEqual(ids, [
    'own-team-match-review',
    'opponent-scouting-gameplan',
    'player-individual-analysis',
    'coach-training-review',
    'basketball-game-review',
    'traversal-test-skill'
  ]);
  assert.equal(registry.byId.get('own-team-match-review').builtin, true);
  assert.equal(registry.byId.get('own-team-match-review').label, '自チーム映像レビュー');

  const bball = registry.byId.get('basketball-game-review');
  assert.equal(bball.sport, 'basketball');
  assert.equal(bball.mode, 'custom');
  assert.equal(bball.maxVideos, 2);
  assert.equal(bball.promptFile, join(validDir, 'prompt.txt'));
  assert.equal(bball.schemaFile, join(validDir, 'schema.json'));

  const trav = registry.byId.get('traversal-test-skill');
  assert.equal(trav.promptFile, undefined);
  assert.equal(trav.schemaFile, undefined);
  assert.equal(trav.templateFile, undefined);

  // Public serialization never leaks local filesystem paths
  const pubBball = registry.publicSkills.find(s => s.id === 'basketball-game-review');
  assert.equal(pubBball.custom, true);
  assert.equal(pubBball.sport, 'basketball');
  assert.doesNotMatch(JSON.stringify(pubBball), /prompt\.txt|schema\.json|\/Users|\/var|\/tmp/);

  // Matching prefers custom specific keyword
  assert.equal(registry.matchesVideoRequest('バスケ分析を動画からお願いします。'), true);
  assert.equal(registry.detectSkill('バスケ分析を動画からお願いします。', 'own'), 'basketball-game-review');

  // planAnalysis accepts custom skill with --runner vertex and passes custom args
  const video = join(f.root, 'bball.mp4');
  writeFileSync(video, 'fake-mp4');
  const planned = planAnalysis('basketball-game-review', {
    playground: f.root, env: f.env,
    team: 'bball-a', video, runner: 'vertex', allowVertexMedia: true, vertexProject: 'demo-proj'
  });
  assert.equal(planned.skill, 'basketball-game-review');
  assert.equal(planned.args[planned.args.indexOf('--mode') + 1], 'custom');
  assert.equal(planned.args[planned.args.indexOf('--skill-id') + 1], 'basketball-game-review');
  assert.equal(planned.args[planned.args.indexOf('--sport') + 1], 'basketball');
  assert.equal(planned.args[planned.args.indexOf('--prompt-file') + 1], join(validDir, 'prompt.txt'));
  assert.equal(planned.args[planned.args.indexOf('--schema-file') + 1], join(validDir, 'schema.json'));
});

test('custom multi-sport skill routes from Studio chat to approval card, executes, and passes verifyReport()', async t => {
  const f = setup(t);
  writeCustomSkill(f.root, 'basketball-game-review', {
    schema: VIDEO_SKILL_SCHEMA,
    id: 'basketball-game-review',
    sport: 'basketball',
    mode: 'custom',
    label: 'バスケ試合分析',
    shortLabel: 'バスケ分析',
    keywords: ['バスケ分析'],
    fields: ['teamName', 'ownKit', 'opponentName'],
    maxVideos: 1
  });
  const env = makeVertexEnv(f.profile, f.env);
  const fixture = studioFixture(f.profile, { media: Buffer.from('basketball-video-bytes') });
  let piCalls = 0;
  let capturedPlan = null;
  const fakeStart = async (plan) => {
    capturedPlan = plan;
    mkdirSync(dirname(plan.artifact), { recursive: true });
    writeFileSync(plan.artifact, '<!doctype html><title>Basketball Report</title>');
    writeFileSync(plan.evidence, JSON.stringify({ sport: 'basketball', ok: true }));
    return 0;
  };
  const c = f.start({
    env, key: fixtureKey, vertexProject: 'demo-vertex-proj',
    fetchStudio: fixture.fetchStudio,
    fetchModel: async () => { piCalls++; return reply('must not call pi'); },
    analysisStart: fakeStart
  });

  const init = await c.dispatch('init');
  assert(init.videoSkills.some(s => s.id === 'basketball-game-review' && s.sport === 'basketball' && s.custom === true));
  assert.equal(init.skills['basketball-game-review'], 'バスケ試合分析');
  assert.doesNotMatch(JSON.stringify(init.videoSkills), /promptFile|schemaFile|templateFile/);

  const teams = (await c.dispatch('studio', { action: 'teams' })).teams;
  const team = teams[0].key;
  const games = (await c.dispatch('studio', { action: 'games', team })).games;
  const game = games[0].key;
  const inspected = await c.dispatch('studio', { action: 'inspect', team, games: [game] });

  const { id: threadId } = await c.dispatch('studioStart', { ticket: inspected.ticket, confirm: true });
  await c.send('バスケ分析を動画からお願いします。', { model: 'mini' }, threadId);
  assert.equal(piCalls, 0);
  const afterChat = await c.read(threadId);
  const planMsg = afterChat.messages.find(m => m.plan);
  assert(planMsg, 'expected approval card for custom basketball skill');
  assert.equal(planMsg.plan.spec.skill, 'basketball-game-review');
  assert.equal(planMsg.plan.spec.runner, 'vertex');
  assert.doesNotMatch(JSON.stringify(afterChat), /PRIVATE_|download_path|synthetic-access/);

  await c.action('execute', { message: planMsg.id, sha: planMsg.plan.fields.plan_sha256 }, threadId);
  const done = await c.idle(threadId);
  assert.equal(done.messages.at(-1)?.report?.status, 'verified', done.messages.at(-1)?.text);
  assert.equal(capturedPlan?.skill, 'basketball-game-review');
  assert.equal(capturedPlan?.args[capturedPlan.args.indexOf('--sport') + 1], 'basketball');
  assert.equal(capturedPlan?.args[capturedPlan.args.indexOf('--mode') + 1], 'custom');
});

test('custom opponent-mode plugin passes verifyReport with opponent_id', async t => {
  const f = setup(t);
  writeCustomSkill(f.root, 'basketball-scouting', {
    schema: VIDEO_SKILL_SCHEMA,
    id: 'basketball-scouting',
    sport: 'basketball',
    mode: 'opponent',
    label: 'バスケ相手スカウティング',
    keywords: ['バスケ相手分析']
  });
  const env = makeVertexEnv(f.profile, f.env);
  const fixture = studioFixture(f.profile, { media: Buffer.from('bball-scout-bytes') });
  const c = f.start({
    env, key: fixtureKey, vertexProject: 'demo-vertex-proj',
    fetchStudio: fixture.fetchStudio,
    analysisStart: async (plan) => {
      mkdirSync(dirname(plan.artifact), { recursive: true });
      writeFileSync(plan.artifact, '<!doctype html><title>Scout</title>');
      writeFileSync(plan.evidence, JSON.stringify({ ok: true }));
      return 0;
    }
  });
  const team = (await c.dispatch('studio', { action: 'teams' })).teams[0].key;
  const game = (await c.dispatch('studio', { action: 'games', team })).games[0].key;
  const inspected = await c.dispatch('studio', { action: 'inspect', team, games: [game] });
  const video = inspected.rows[0].videos[0].playback;
  const { id: tid } = await c.dispatch('studioVideoPlan', { skill: 'basketball-scouting', team, game, video, confirm: true });
  const planMsg = (await c.read(tid)).messages.find(m => m.plan);
  assert.equal(planMsg.plan.spec.skill, 'basketball-scouting');
  assert.equal(planMsg.plan.spec.opponent, 'opponent');
  await c.action('execute', { message: planMsg.id, sha: planMsg.plan.fields.plan_sha256 }, tid);
  const done = await c.idle(tid);
  assert.equal(done.messages.at(-1)?.report?.status, 'verified', done.messages.at(-1)?.text);
});

test('render_generic_html produces escaped standalone HTML for arbitrary sport payloads', () => {
  const py = [
    'import json, sys',
    'sys.path.insert(0, "runtime/vertex-review/scripts")',
    'from render_vertex_report import render_generic_html',
    'data = {',
    '  "title": "バスケ試合分析 <script>alert(1)</script>",',
    '  "summary": "ハーフコートオフェンスとリバウンドの検証",',
    '  "quarter_stats": [{"title": "Q1", "fg_pct": "48%", "turnovers": 3}],',
    '  "key_findings": [{"title": "PnR対応", "detail": "スイッチ判断の遅れ"}],',
    '  "clip_audits": [{"clip_id": "clip_01", "timestamp_mmss": "02:15", "observation": "トップからのピック"}],',
    '  "next_actions": ["ヘルプサイドのローテーション確認"],',
    '  "limitations": ["音声なし区間あり"]',
    '}',
    'clips = [{"id": "clip_01", "mmss": "02:15", "file": "clips/clip_01.mp4", "poster": "thumbs/clip_01.jpg"}]',
    'meta = {"skill_id": "basketball-game-review", "sport": "basketball", "team_name": "Demo Team", "model_version": "gemini-4-neon", "thinking_level": "medium", "wall_sec": 12.4}',
    'html = render_generic_html(data, clips, meta, {"estimated": True, "total_usd": 0.04, "total_jpy": 6})',
    'print(html)'
  ].join('\n');
  const res = spawnSync('python3', ['-c', py], { encoding: 'utf8' });
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /basketball/);
  assert.match(res.stdout, /basketball-game-review/);
  assert.match(res.stdout, /quarter_stats/);
  assert.match(res.stdout, /PnR対応/);
  assert.match(res.stdout, /clip_01/);
  assert.doesNotMatch(res.stdout, /<script>alert\(1\)<\/script>/);
  assert.match(res.stdout, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
});
