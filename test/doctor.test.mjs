import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import pkg from '../package.json' with { type: 'json' };

const executable = fileURLToPath(new URL('../bin/tactixcore-code.mjs', import.meta.url));
const sample = 'sk-or-v1-' + 'j'.repeat(64);

function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'code doctor ')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const work = join(root, 'PRIVATE playground');
  mkdirSync(work);
  function file(path, body = '', mode = 0o600) {
    const full = join(work, path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, body, { mode });
    return full;
  }
  function run(...args) {
    // Exercise real Node option handling without an artificial "--" prefix.
    const r = spawnSync(process.execPath, [executable, ...args], {
      cwd: root, env: { HOME: root, PATH: join(work, 'bin') }, encoding: 'utf8', timeout: 5000
    });
    assert.doesNotMatch(r.stdout + r.stderr, /PRIVATE|sk-or-v1/);
    assert.ok(!(r.stdout + r.stderr).includes(root));
    return r;
  }
  function inspect(...flags) {
    const r = run('doctor', '--playground', work, ...flags);
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout);
  }
  return { root, work, file, run, inspect };
}

test('real CLI reads only the selected dotenv key and preserves the configured file reference', t => {
  const { root, file, run, inspect } = fixture(t);
  const keyFile = file('PRIVATE file', 'XDG_CONFIG_HOME=' + join(root, 'wrong') + '\nOPENROUTER_API_KEY=' + sample);
  assert.equal(run('configure', '--key-file', keyFile).status, 0);
  const saved = JSON.parse(readFileSync(join(root, '.config/tactixcore-code/config.json')));
  assert.deepEqual(saved, { schema: 1, env_file: keyFile });
  assert.equal(existsSync(join(root, 'wrong')), false);
  assert.equal(run('doctor').status, 0);
  assert.equal(inspect().openrouter, 'not_checked');
  assert.equal(inspect('--key-file', keyFile).openrouter, 'configured');
  writeFileSync(keyFile, 'OTHER=PRIVATE');
  assert.equal(run('doctor').status, 1);
  const missing = run('doctor', '--key-file', 'MISSING-PRIVATE');
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /configure --key-file PATH/);
  const inventory = run('doctor', '--playground', root, '--key-file', keyFile);
  assert.equal(inventory.status, 1);
  assert.equal(JSON.parse(inventory.stdout).openrouter, 'unavailable');
  assert.equal(run('doctor', '--key-file', keyFile, '--key-file', keyFile).status, 2);
});

test('an empty playground reports all five routes without touching profiles or writing state', t => {
  const { root, work, run, inspect } = fixture(t);
  const result = inspect();
  assert.equal(result.schema, 'soccer-code-readiness/v1');
  assert.equal(result.version, pkg.version);
  assert.equal(result.node, process.versions.node);
  assert.equal(result.skills.length, 5);
  assert.deepEqual(result.skills[0].missing, ['adk_entrypoint', 'adk_python', 'output_parent']);
  assert.deepEqual(result.skills.at(-1).missing, ['python3_on_path', 'review_parent']);
  assert.equal(result.skills.at(-1).entrypoint, 'bundled');
  assert.equal(run('doctor', '--playground', 'PRIVATE missing').status, 1);
  assert.equal(run('doctor', '--playground', work, '--playground', root).status, 2);
  assert.deepEqual(readdirSync(work), []);
  assert.deepEqual(readdirSync(root), ['PRIVATE playground']);
});

test('diagnosis finds the shared interpreter and valid review assets without executing selected files', t => {
  const { root, work, file, inspect } = fixture(t);
  const marker = join(root, 'unexpected');
  const body = '#!/bin/sh\n: > "' + marker + '"\n';
  file('dataset_collector/ownteam_analysis_adk/src/ownteam_analysis_adk/cli.py', body);
  file('dataset_collector/.venv/bin/python', body, 0o700);
  file('bin/python3', body, 0o700);
  mkdirSync(join(work, 'temp/ownanalysis'), { recursive: true });
  const name = 'own-team-match-review';
  const skill = '.agents/skills/' + name + '/';
  file(skill + 'SKILL.md', 'PRIVATE');
  file(skill + 'scripts/finalize_antigravity_review.py', body, 0o700);
  file(skill + 'cli-contract.json', JSON.stringify({ schema: name + '-cli/v1' }));
  mkdirSync(join(work, 'temp/artifacts/runs', name), { recursive: true });
  const result = inspect();
  assert.deepEqual(result.skills.find(row => row.skill_id === 'soccer-ownteam').missing, []);
  assert.deepEqual(result.skills.find(row => row.skill_id === name), {
    skill_id: name, input: 'audited-video', entrypoint: 'playground', missing: []
  });
  assert.equal(existsSync(marker), false);
  file(skill + 'cli-contract.json', '{"schema":"PRIVATE"}');
  assert.deepEqual(inspect().skills.find(row => row.skill_id === name).missing, ['review_skill']);
});

test('linked output parents and a directory named python cannot make an adapter look installed', t => {
  const { root, work, file, inspect } = fixture(t);
  file('dataset_collector/focus_player_comment/src/focus_player_comment/cli.py');
  mkdirSync(join(work, 'dataset_collector/focus_player_comment/.venv/bin/python'), { recursive: true });
  mkdirSync(join(work, 'temp'));
  symlinkSync(root, join(work, 'temp/playeranalysis'));
  assert.deepEqual(inspect().skills.find(row => row.skill_id === 'soccer-player').missing, ['adk_python', 'output_parent']);
});
