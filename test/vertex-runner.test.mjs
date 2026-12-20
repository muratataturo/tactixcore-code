import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { planAnalysis } from '../src/analysis.mjs';

test('vertex runner requires --allow-vertex-media and project, and wires horizon options cleanly', () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'tactixcore-vertex-test-')));
  try {
    const mp4 = join(dir, 'sample.mp4');
    writeFileSync(mp4, 'fake');
    assert.throws(() => planAnalysis('soccer-ownteam', {
      runner: 'vertex',
      playground: dir,
      team: 'fukuroi',
      video: mp4,
      vertexProject: 'proj-test',
      env: {},
    }), /allow-vertex-media/);
    assert.throws(() => planAnalysis('soccer-ownteam', {
      runner: 'vertex',
      playground: dir,
      team: 'fukuroi',
      video: mp4,
      allowVertexMedia: true,
      env: { CLOUDSDK_CONFIG: join(dir, 'no-gcloud') },
    }), /vertex-project|GOOGLE_CLOUD_PROJECT/);
    assert.throws(() => planAnalysis('soccer-ownteam', {
      runner: 'vertex',
      playground: dir,
      team: 'fukuroi',
      video: mp4,
      allowVertexMedia: true,
      vertexProject: 'proj-test',
      preprocessMode: 'invalid',
      env: {},
    }), /preprocess mode/i);
    const plan = planAnalysis('soccer-ownteam', {
      runner: 'vertex',
      playground: dir,
      team: 'fukuroi',
      video: mp4,
      allowVertexMedia: true,
      vertexProject: 'proj-test',
      model: 'gemini-4-neon',
      thinkingLevel: 'low',
      preprocessMode: 'horizon',
      horizonCrop: '1920:460:0:250',
      auditConcurrency: 4,
      env: {},
    });
    assert.equal(plan.runner, 'vertex');
    assert.equal(plan.skill, 'soccer-ownteam');
    assert.equal(plan.coverage, 'vertex-gemini-4-neon-low');
    assert.ok(plan.args.includes('--preprocess-mode'));
    assert.ok(plan.args.includes('horizon'));
    assert.ok(plan.args.includes('--horizon-crop'));
    assert.ok(plan.args.includes('1920:460:0:250'));
    assert.ok(plan.args.includes('--audit-concurrency'));
    assert.ok(plan.args.includes('4'));
    assert.match(plan.manifestSha256, /^[0-9a-f]{64}$/);

    const hybridPlan = planAnalysis('soccer-ownteam', {
      runner: 'vertex',
      playground: dir,
      team: 'fukuroi',
      video: mp4,
      allowVertexMedia: true,
      vertexProject: 'proj-test',
      model: 'gemini-helium',
      hybridVerifyModel: 'gemini-4-neon',
      hybridMergeRule: 'a',
      env: {},
    });
    assert.ok(hybridPlan.args.includes('--hybrid-verify-model'));
    assert.ok(hybridPlan.args.includes('gemini-4-neon'));
    assert.ok(hybridPlan.args.includes('--hybrid-merge-rule'));
    assert.ok(hybridPlan.args.includes('a'));
    assert.throws(() => planAnalysis('soccer-ownteam', {
      runner: 'vertex',
      playground: dir,
      team: 'fukuroi',
      video: mp4,
      allowVertexMedia: true,
      vertexProject: 'proj-test',
      model: 'gemini-helium',
      hybridVerifyModel: 'gemini-4-neon',
      hybridMergeRule: 'z',
      env: {},
    }), /hybrid merge rule/i);

    const playerPlan = planAnalysis('player-individual-analysis', {
      runner: 'vertex',
      playground: dir,
      team: 'trm45',
      player: 'blue45',
      playerName: '青45番',
      video: mp4,
      allowVertexMedia: true,
      vertexProject: 'proj-test',
      model: 'gemini-4-neon',
      thinkingLevel: 'low',
      env: {},
    });
    assert.equal(playerPlan.skill, 'soccer-player');
    assert.equal(playerPlan.player, 'blue45');
    assert.ok(playerPlan.args.includes('player'));
    assert.ok(playerPlan.args.includes('--player-name'));

    const coachPlan = planAnalysis('coach-training-review', {
      runner: 'vertex',
      playground: dir,
      team: 'ground-tr',
      video: mp4,
      allowVertexMedia: true,
      vertexProject: 'proj-test',
      model: 'gemini-4-neon',
      thinkingLevel: 'low',
      env: {},
    });
    assert.equal(coachPlan.skill, 'coach-training-review');
    assert.ok(coachPlan.args.includes('coach'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
