import assert from 'node:assert/strict';
import { test } from 'node:test';
import { appendFileSync, mkdirSync, writeFileSync, symlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fixtureAnalysis, setup } from '../test-support/ade.mjs';
import pkg from '../package.json' with { type: 'json' };

async function plan(client, spec) {
  await client.action('plan', { spec });
  const m = (await client.read()).messages.at(-1);
  assert.equal(m.plan.fields.code_version, pkg.version);
  return { message: m.id, sha: m.plan.fields.plan_sha256 };
}

test('plans must match at execution, cannot be replayed, and verified artifacts are checked on every open', async t => {
  const f = setup(t);
  const { spec, entry, input } = fixtureAnalysis(f);
  const code = join(f.base, 'src');
  mkdirSync(code);
  let calls = 0;
  const client = f.start({ root: code, playground: f.root, analysisStart: async ({ artifact, evidence }) => {
    calls++;
    mkdirSync(dirname(artifact), { recursive: true });
    writeFileSync(artifact, '<html><h1>Fixture</h1></html>');
    writeFileSync(evidence, JSON.stringify({ x: 1 }));
    return 0;
  } });
  const { dispatch, action, read, idle } = client;
  const { id } = await read();
  const diagnosis = await dispatch('doctor');
  assert.equal(diagnosis.skills.length, 5);
  assert.deepEqual(diagnosis.skills.find(s => s.skill_id === spec.skill).missing, []);
  const preview = await plan(client, spec);
  await assert.rejects(action('execute', { ...preview, sha: 'a'.repeat(64) }), { code: 'INVALID_PLAN' });
  appendFileSync(input, '\n');
  await action('execute', preview);
  assert.match((await idle()).messages.at(-1).text, /計画が変わり/);
  const second = await plan(client, spec);
  appendFileSync(entry, '# changed');
  await action('execute', second);
  assert.equal((await idle()).messages.at(-1).failed, true);
  assert.equal(calls, 0);
  const latest = await plan(client, spec);
  await action('execute', latest);
  const m = (await idle()).messages.at(-1);
  assert.equal(m.report?.status, 'verified', m.text);
  assert.equal(m.report.plan_sha256, latest.sha);
  assert(!m.report.directory.includes(f.root));
  assert.equal(calls, 1);
  await assert.rejects(action('execute', latest), { code: 'INVALID_PLAN' });
  const view = part => dispatch('report', { id, message: m.id, part });
  assert.match((await view('report')).text, /Fixture/);
  assert.equal((await view('report')).path, join(f.root, m.report.directory, m.report.report));
  assert.deepEqual(JSON.parse((await view('evidence')).text), { x: 1 });
  await assert.rejects(view('../notes'));
  appendFileSync(join(f.root, m.report.directory, m.report.report), 'altered');
  for (const part of ['report', 'evidence']) await assert.rejects(view(part), { code: 'UNVERIFIED' });
});

test('analysis confines explicit input paths and disables engines in offline workspaces', async t => {
  const f = setup(t);
  const { spec } = fixtureAnalysis(f);
  const path = join(f.base, 'outside.json');
  writeFileSync(path, '{}');
  symlinkSync(path, join(f.root, 'outside.json'));
  let calls = 0;
  const client = f.start({ offline: true, analysisStart: () => { calls++; } });
  await assert.rejects(plan(client, { ...spec, input: 'outside.json' }), { code: 'OUTSIDE_PROJECT' });
  await assert.rejects(plan(client, { ...spec, input: path }), { code: 'OUTSIDE_PROJECT' });
  await assert.rejects(plan(client, { ...spec, team: 'not-club' }), { code: 'BAD_INPUTS' });
  await assert.rejects(plan(client, { ...spec, skill: 'web-fetch' }));
  const preview = await plan(client, spec);
  await assert.rejects(client.action('execute', preview), { code: 'OFFLINE' });
  assert.equal((await client.read()).messages.at(-1).started, undefined);
  assert.equal(calls, 0);
});
