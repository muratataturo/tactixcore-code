import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  appendFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync,
  renameSync, rmSync, symlinkSync, writeFileSync
} from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { main } from '../src/cli.mjs';
import { executeAnalysis, planAnalysis } from '../src/analysis.mjs';
import { verifyReport } from '../src/reports.mjs';
import pkg from '../package.json' with { type: 'json' };

const hash = data => createHash('sha256').update(data).digest('hex');
const json = path => JSON.parse(readFileSync(path));
async function cli(...args) {
  const out = [], err = [];
  const status = await main(args, { env: {}, out: line => out.push(JSON.parse(line)), err: line => err.push(line) });
  return { status, reply: out[0], error: err.join(' ') };
}

function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'test receipt ')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const engine = join(root, 'dataset_collector/ownteam_analysis_adk');
  const module = join(engine, 'src/ownteam_analysis_adk/cli.py');
  mkdirSync(dirname(module), { recursive: true });
  mkdirSync(join(engine, '.venv/bin'), { recursive: true });
  mkdirSync(join(root, 'temp/ownanalysis'), { recursive: true });
  mkdirSync(join(root, 'items'));
  writeFileSync(module, '# stub');
  writeFileSync(join(engine, '.venv/bin/python'), '# stub', { mode: 0o700 });
  writeFileSync(join(root, 'data.json'), '{}');
  const input = join(root, 'fixture.json');
  const skill = 'soccer-ownteam';
  const options = { team: 'club', game: 'cup', playground: root, input };
  writeFileSync(input, JSON.stringify({
    schema: 1, team_id: options.team, game_id: options.game, skill, team_name: 'Fixture',
    items: 'items', videos: 'data.json', detections: 'data.json', keypoints: 'data.json'
  }));
  const args = ['run', skill, '--team', options.team, '--game', options.game, '--input', input, '--playground', root];
  return { root, plan: () => planAnalysis(skill, options), args, module, input };
}

async function run(t) {
  const { plan, args } = fixture(t);
  const preview = (await cli(...args, '--dry-run')).reply;
  let result;
  const status = await executeAnalysis(plan(), {
    env: {}, out: text => { result = JSON.parse(text); }, err: assert.fail, expectedPlanSha256: preview.plan_sha256,
    start: async ({ artifact, evidence }) => {
      mkdirSync(dirname(artifact), { recursive: true });
      writeFileSync(artifact, '<html>Fixture</html>');
      writeFileSync(evidence, JSON.stringify({ data: 'x'.repeat(530000) }));
      return 0;
    }
  });
  assert.equal(status, 0);
  assert.equal(result.plan_sha256, preview.plan_sha256);
  const path = name => join(result.directory, name);
  return { ...result, path, verify: (...flags) => cli('reports', 'verify', '--directory', result.directory, ...flags) };
}

test('stable analysis plan binds version, inputs and entrypoint and refuses drift before allocating a generation', async t => {
  const { plan, args, module, input } = fixture(t);
  const preview = async () => (await cli(...args, '--dry-run')).reply;
  const first = await preview(), second = await preview();
  assert.equal(first.schema, 'soccer-analysis-plan/v1');
  assert.equal(first.code_version, pkg.version);
  assert.notEqual(first.run_id, second.run_id);
  assert.match(first.plan_sha256, /^[a-f0-9]{64}$/);
  assert.equal(first.plan_sha256, second.plan_sha256);
  appendFileSync(input, '\n');
  const changed = await preview();
  assert.notEqual(first.plan_sha256, changed.plan_sha256);
  appendFileSync(module, '\n# updated');
  assert.notEqual(changed.plan_sha256, (await preview()).plan_sha256);
  const stale = await cli(...args, '--expected-plan-sha256', changed.plan_sha256);
  assert.equal(stale.status, 1);
  assert.match(stale.error, /plan does not match/);
  assert.equal(existsSync(plan().reportParent), false);
});

test('ambiguous flags and unexpected opponent or player scopes cannot start an analysis', async t => {
  const { args, plan } = fixture(t);
  for (const flags of [['--team', 'club'], ['--player', 'other'], ['--opponent', 'other'], ['--expected-plan-sha256', 'a'.repeat(64)]]) {
    assert.notEqual((await cli(...args, '--dry-run', ...flags)).status, 0);
  }
  assert.equal((await cli(...args, '--expected-plan-sha256', 'xyz')).status, 1);
  assert.equal(existsSync(plan().reportParent), false);
});

test('the offline verifier binds exact run bytes, streamed artifacts and an optional external digest', async t => {
  const f = await run(t);
  for (const [name, key] of [[f.report, 'report_sha256'], [f.evidence, 'evidence_sha256'], ['tactixcore-run.json', 'run_sha256']]) {
    assert.equal(f[key], hash(readFileSync(f.path(name))));
  }
  assert.equal((await f.verify()).reply.pinned, false);
  const pinned = await f.verify('--expected-run-sha256', f.run_sha256);
  assert.equal(pinned.status, 0, pinned.error);
  assert.deepEqual(pinned.reply, {
    schema: 'soccer-verified-report/v1', status: 'verified', pinned: true, code_version: pkg.version,
    skill_id: f.skill_id, run_id: f.run_id, plan_sha256: f.plan_sha256, run_sha256: f.run_sha256,
    report_sha256: f.report_sha256, evidence_sha256: f.evidence_sha256
  });
  assert.match((await f.verify('--expected-run-sha256', '0'.repeat(64))).error, /RUN_DIGEST_MISMATCH/);
  assert.equal((await f.verify('--expected-run-sha256', 'bad')).status, 2);
  assert.equal((await f.verify('--directory', f.directory)).status, 2);
});

test('edits to either artifact, the run, the output order or match ID are detected independently', async t => {
  const f = await run(t);
  for (const [name, code] of [[f.report, 'REPORT'], [f.evidence, 'EVIDENCE'], ['tactixcore-run.json', 'RUN']]) {
    const original = readFileSync(f.path(name));
    appendFileSync(f.path(name), ' ');
    assert.match((await f.verify()).error, new RegExp(code + '_DIGEST_MISMATCH'));
    writeFileSync(f.path(name), original);
  }
  const index = f.path('manifest.json'), original = json(index);
  for (const changes of [{ match_id: 'other' }, { team_id: 'other' }, { outputs: [...original.outputs].reverse() }]) {
    writeFileSync(index, JSON.stringify({ ...original, ...changes }));
    assert.match((await f.verify()).error, /MANIFEST_MISMATCH/);
  }
  delete original.run_sha256;
  writeFileSync(index, JSON.stringify(original));
  assert.match((await f.verify()).error, /LEGACY_REPORT_MISSING_DIGESTS/);
  assert.deepEqual(json(index), original);
});

test('an updated local checksum cannot validate an old pin or a different scope or inspect unrelated paths', async t => {
  const f = await run(t);
  const record = f.path('tactixcore-run.json'), index = f.path('manifest.json');
  const original = json(record);
  function replace(changes) {
    const bytes = JSON.stringify({ ...original, ...changes });
    writeFileSync(record, bytes);
    writeFileSync(index, JSON.stringify({ ...json(index), run_sha256: hash(bytes) }));
  }
  replace({ trace_id: '1'.repeat(32) });
  assert.equal((await f.verify()).reply.pinned, false);
  assert.match((await f.verify('--expected-run-sha256', f.run_sha256)).error, /RUN_DIGEST_MISMATCH/);
  replace({ team_id: 'other' });
  assert.match((await f.verify()).error, /PLAN_DIGEST_MISMATCH/);
  for (const report of ['../PRIVATE', f.path(f.report), 'engine/unrelated.html']) {
    replace({ report });
    const { status, error } = await f.verify();
    assert.equal(status, 1);
    assert.match(error, /INVALID_REPORT/);
    assert.ok(!error.includes(report));
  }
});

test('linked files, redirected directories and oversized metadata cannot be verified', async t => {
  const f = await run(t);
  const file = f.path(f.report), saved = file + '.saved';
  renameSync(file, saved);
  symlinkSync(saved, file);
  await assert.rejects(verifyReport(f.directory), /UNSAFE_REPORT_PATH/);
  rmSync(file);
  linkSync(saved, file);
  await assert.rejects(verifyReport(f.directory), /INVALID_REPORT_FILE/);
  rmSync(saved);
  renameSync(f.path('engine'), f.path('saved'));
  symlinkSync(f.path('saved'), f.path('engine'));
  await assert.rejects(verifyReport(f.directory), /UNSAFE_REPORT_PATH/);
  writeFileSync(f.path('manifest.json'), ' '.repeat(65537));
  await assert.rejects(verifyReport(f.directory), /INVALID_REPORT_FILE/);
});

test('an engine that returns a symlink cannot publish a completion manifest', async t => {
  const { plan, input } = fixture(t);
  let output;
  assert.equal(await executeAnalysis(plan(), {
    env: {}, out: assert.fail, err: message => assert.match(message, /UNSAFE_REPORT_PATH/),
    start: async run => {
      output = run.output;
      mkdirSync(dirname(run.artifact), { recursive: true });
      symlinkSync(input, run.artifact);
      writeFileSync(run.evidence, '{}');
      return 0;
    }
  }), 1);
  assert.equal(existsSync(join(output, 'manifest.json')), false);
});
