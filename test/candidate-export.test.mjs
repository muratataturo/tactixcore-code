import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { main } from '../src/cli.mjs';
import { collectCandidates } from '../src/improve.mjs';

function workspace(t) {
  const root = mkdtempSync(join(tmpdir(), 'candidate export '));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const state = join(root, '.local', 'autonomy');
  mkdirSync(state, { recursive: true });
  writeFileSync(join(state, 'STOP.json'), '{}');
  const observations = join(root, 'observations.json');
  const call = async (...args) => {
    const stdout = [], stderr = [];
    const code = await main(['improve', ...args], {
      env: { TACTIXCORE_PLAYGROUND: root }, out: v => stdout.push(v), err: v => stderr.push(v)
    });
    assert.ok(!JSON.stringify([stdout, stderr]).includes(root));
    return { code, stdout, stderr };
  };
  const scan = () => call('scan', '--observations', observations);
  return { root, state, observations, scan, call };
}

const reviewed = (kind = 'missing_evidence', skill_id = 'soccer-ownteam') =>
  ['a', 'b', 'c'].map(letter => ({ kind, skill_id, reviewed: true, trace_id: letter.repeat(32), note: 'PRIVATE_NOTE' }));

test('capabilities is offline, tracks the shipped version and leaves the caller workspace untouched', t => {
  const { root } = workspace(t);
  const json = path => JSON.parse(readFileSync(new URL('../' + path, import.meta.url)));
  const pkg = json('package.json'), lock = json('package-lock.json');
  const cli = fileURLToPath(new URL('../bin/tactixcore-code.mjs', import.meta.url));
  const run = (...args) => spawnSync(process.execPath, ['--', cli, ...args], {
    cwd: root, env: { HOME: root, PATH: '' }, timeout: 5000, encoding: 'utf8'
  });
  const reply = run('capabilities');
  assert.equal(reply.status, 0, reply.stderr);
  assert.deepEqual(JSON.parse(reply.stdout), {
    schema: 'soccer-harness-capabilities/v1', component: 'tactixcore-code',
    version: pkg.version, provides: ['soccer-skill-candidate/v1', 'soccer-analysis-plan/v1',
      'soccer-verified-report/v1', 'soccer-code-readiness/v1'], accepts: []
  });
  assert.equal(lock.version, pkg.version);
  assert.equal(lock.packages[''].version, pkg.version);
  assert.equal(run('--version').stdout.split(' ')[1], pkg.version);
  assert.equal(run('capabilities', '--env-file', 'PRIVATE').status, 2);
  assert.deepEqual(readdirSync(root), ['.local']);
});

test('all six findings export closed metadata, preserving evidence count, candidate bytes and STOP', async t => {
  const { observations, scan, state, call } = workspace(t);
  const rows = [
    ...reviewed(), ...reviewed('opponent_scope_mismatch', 'soccer-opponent'),
    ...reviewed('player_unconfirmed', 'soccer-player'), ...reviewed('stale_source', 'web-search'),
    ...reviewed('inaccessible_source', 'web-fetch'), ...reviewed('unsupported_evidence_review', null)
  ];
  writeFileSync(observations, JSON.stringify([...rows, rows[0]]));
  const first = await scan();
  assert.equal(first.code, 0);
  assert.deepEqual(await scan(), first);
  const { candidates } = JSON.parse(first.stdout[0]);
  assert.equal(candidates.length, 6);
  for (const { candidate_id } of candidates) {
    const path = join(state, 'tactixcore-code-candidates', candidate_id + '.json');
    const bytes = readFileSync(path, 'utf8');
    const { kind, skill, mode, baseline_sha256, skill_sha256, status } = JSON.parse(bytes);
    const result = await call('export', '--candidate', candidate_id);
    assert.equal(result.code, 0);
    assert.deepEqual(result.stderr, []);
    assert.deepEqual(result.stdout.map(row => JSON.parse(row)), [{
      schema: 'soccer-skill-candidate/v1', candidate_id, kind, skill, mode, baseline_sha256,
      skill_sha256, evidence_count: 3, status
    }]);
    assert.doesNotMatch(result.stdout[0], /PRIVATE_NOTE|skill_markdown|source_trace_ids|a{32}/);
    assert.equal(readFileSync(path, 'utf8'), bytes);
  }
  assert.equal(readFileSync(join(state, 'STOP.json'), 'utf8'), '{}');
});

test('type coercion cannot inflate the number of distinct traces', () => {
  const [row] = reviewed();
  assert.throws(() => collectCandidates([row, ...[1, 2].map(() => ({ ...row, trace_id: [row.trace_id] }))]));
  assert.throws(() => collectCandidates([{ ...row, kind: [row.kind] }]));
});

test('a changed, partial or linked candidate fails both export and rescan without replacing it', async t => {
  const { observations, state, call, scan } = workspace(t);
  writeFileSync(observations, JSON.stringify(reviewed()));
  const id = JSON.parse((await scan()).stdout[0]).candidates[0].candidate_id;
  const file = join(state, 'tactixcore-code-candidates', id + '.json');
  const saved = JSON.parse(readFileSync(file, 'utf8'));
  const check = async () => {
    for (const result of [await call('export', '--candidate', id), await scan()]) {
      assert.equal(result.code, 1);
      assert.deepEqual(result.stdout, []);
      assert.doesNotMatch(result.stderr.join(), /PRIVATE/);
    }
  };
  for (const value of [{ ...saved, skill_markdown: 'PRIVATE' }, { ...saved, extra: true },
    { ...saved, baseline_sha256: '0'.repeat(64) }, { ...saved, source_trace_ids: saved.source_trace_ids.slice(1) },
    { ...saved, status: 'accepted' }, { ...saved, candidate_id: '1'.repeat(64) }]) {
    const bytes = JSON.stringify(value);
    writeFileSync(file, bytes);
    await check();
    assert.equal(readFileSync(file, 'utf8'), bytes);
  }
  writeFileSync(file, '{');
  await check();
  rmSync(file);
  writeFileSync(join(state, 'saved.json'), JSON.stringify(saved));
  symlinkSync(join(state, 'saved.json'), file);
  await check();
});

test('bad candidate selectors and ambiguous options produce only a usage error', async t => {
  const { call } = workspace(t);
  const id = 'a'.repeat(64);
  for (const args of [['export'], ['export', '--candidate', '../PRIVATE'],
    ['export', '--candidate', id, '--candidate', id], ['scan', '--candidate', id], ['scan'],
    ['export', '--candidate', id, '--observations', 'PRIVATE'], ['status', '--candidate', id]]) {
    const result = await call(...args);
    assert.equal(result.code, 2);
    assert.deepEqual(result.stdout, []);
    assert.doesNotMatch(result.stderr.join(), /PRIVATE/);
  }
});
