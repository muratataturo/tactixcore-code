import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { delimiter } from 'node:path';
import { safePathEnv } from '../src/ade/text.mjs';

test('v0.128.0: safePathEnv strips empty and relative PATH segments', () => {
  const raw = ['.', '', './bin', '/usr/bin', 'relative/dir', '/opt/homebrew/bin'].join(delimiter);
  assert.equal(safePathEnv(raw), ['/usr/bin', '/opt/homebrew/bin'].join(delimiter));
  assert.equal(safePathEnv(''), '');
  assert.equal(safePathEnv(undefined), '');
});

test('v0.128.0: all ADE child-process spawns use safePathEnv and renderQueue skips unchanged frames', () => {
  for (const rel of ['../src/ade/workspace.mjs', '../src/ade/checks.mjs', '../src/ade/terminal.mjs']) {
    const src = readFileSync(new URL(rel, import.meta.url), 'utf8');
    assert.match(src, /safePathEnv\(/, `${rel} must use safePathEnv`);
    assert.doesNotMatch(src, /PATH:\s*process\.env\.PATH\b/, `${rel} must not pass raw process.env.PATH`);
  }
  const composer = readFileSync(new URL('../src/ade/ui/composer.mjs', import.meta.url), 'utf8');
  assert.match(composer, /if \(sig === lastQueueSig/);
});
