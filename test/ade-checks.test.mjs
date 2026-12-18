import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { setup } from '../test-support/ade.mjs';

test('syntax checks parse in memory, bind exact content, and never execute the draft', async t => {
  const f = setup(t);
  const { read, action, dispatch, idle } = f.start({ offline: true });
  const { id } = await read();
  const path = 'example.mjs';
  const marker = join(f.root, 'marker.txt');
  const text = 'import { writeFileSync } from "node:fs"; writeFileSync(' + JSON.stringify(marker) + ', "ran");\n';
  await action('draft', { path, sha: null, text });
  await action('syntax', { change: (await read()).changes[0].id });
  assert.equal((await idle()).messages.at(-1).check.passed, true);
  assert(!existsSync(marker));
  assert(!existsSync(join(f.root, path)));
  f.write(path, 'export const broken =');
  const file = await dispatch('file', { id, path });
  await action('syntax', { path, sha: file.sha });
  const error = (await idle()).messages.at(-1);
  assert.equal(error.failed, true);
  assert.equal(error.check.sha, file.sha);
  assert.match(error.check.output, /SyntaxError/);
  f.write(path, text);
  await assert.rejects(action('syntax', { path, sha: file.sha }), { code: 'STALE_FILE' });
  f.write('shots.json', '{"schema":"tactixcore-shots/v1","shots":[]}');
  const shots = await dispatch('file', { id, path: 'shots.json' });
  await action('syntax', shots);
  assert.equal((await idle()).messages.at(-1).check.passed, false);
});

test('project checks require opt-in plus confirmation and pass no API credentials to node --test', async t => {
  const f = setup(t);
  const denied = f.start();
  await assert.rejects(denied.action('test', { confirm: true }), { code: 'TEST_DISABLED' });
  await denied.host.close();
  const offline = f.start({ offline: true, allowTests: true });
  await assert.rejects(offline.action('test', { confirm: true }), { code: 'TEST_DISABLED' });
  await offline.host.close();
  f.write('game.test.mjs', [
    'import test from "node:test";', 'import assert from "node:assert/strict";',
    'test("match clock", () => { assert.equal(process.env.OPENROUTER_API_KEY, undefined); });'
  ].join('\n'));
  const { action, idle } = f.start({ allowTests: true, env: { OPENROUTER_API_KEY: 'not-an-api-key' } });
  await assert.rejects(action('test'), { code: 'TEST_DISABLED' });
  await action('test', { confirm: true, cmd: 'ignored' });
  const record = (await idle()).messages.at(-1);
  assert.equal(record.check.command, 'node --test');
  assert.equal(record.check.passed, true, record.check.output);
  assert.match(record.check.output, /match clock/);
  f.write('game.test.mjs', 'throw new Error("failing example");');
  await action('test', { confirm: true });
  assert.equal((await idle()).messages.at(-1).check.passed, false);
});
