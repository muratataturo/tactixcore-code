import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setup } from '../test-support/ade.mjs';

test('v0.130.0: allDiffs enforces byte budget and reports truncated + omittedCount (t3code#62969)', async t => {
  const f = setup(t);
  writeFileSync(join(f.root, 'a.txt'), 'a1\n');
  writeFileSync(join(f.root, 'b.txt'), 'b1\n');
  writeFileSync(join(f.root, 'c.txt'), 'c1\n');
  const c = f.start({ offline: true });
  const { thread } = await c.dispatch('init');
  const fa = await c.dispatch('file', { id: thread.id, path: 'a.txt' });
  const fb = await c.dispatch('file', { id: thread.id, path: 'b.txt' });
  const fc = await c.dispatch('file', { id: thread.id, path: 'c.txt' });

  await c.action('draft', { path: 'a.txt', sha: fa.sha, text: 'a'.repeat(120) + '\n' }, thread.id);
  await c.action('draft', { path: 'b.txt', sha: fb.sha, text: 'b'.repeat(120) + '\n' }, thread.id);
  await c.action('draft', { path: 'c.txt', sha: fc.sha, text: 'c'.repeat(120) + '\n' }, thread.id);

  // Full result fits within default 2 MiB budget.
  const full = await c.dispatch('allDiffs', { id: thread.id });
  assert.equal(full.items.length, 3);
  assert.equal(full.truncated, false);
  assert.equal(full.omittedCount, 0);

  // Tight budget always includes the first item and stops before spending past budget.
  const capped = await c.dispatch('allDiffs', { id: thread.id, maxBytes: 150 });
  assert.equal(capped.items.length, 1);
  assert.equal(capped.truncated, true);
  assert.equal(capped.omittedCount, 2);

  // UI renders truncation banner and preserves total pending count on approveAll.
  const panels = readFileSync(new URL('../src/ade/ui/panels.mjs', import.meta.url), 'utf8');
  assert.match(panels, /omittedCount/);
  assert.match(panels, /すべて反映 \(' \+ totalPending \+ '\)/);
});

test('v0.130.0: non-Latin keyboard code fallbacks, hidden-tab throttling, and zero-alloc gutter', () => {
  const app = readFileSync(new URL('../src/ade/ui/app.mjs', import.meta.url), 'utf8');
  for (const code of ['KeyK', 'KeyP', 'KeyG', 'KeyC', 'KeyF']) {
    assert.match(app, new RegExp(`e\\.code === '${code}'`), `app.mjs must handle ${code}`);
  }
  assert.match(app, /!document\.hidden && \$\('timer'\)/);

  const inspector = readFileSync(new URL('../src/ade/ui/inspector.mjs', import.meta.url), 'utf8');
  assert.match(inspector, /lastStudioCheckAt/);
  assert.match(inspector, /document\.hidden \|\| Date\.now\(\) - lastStudioCheckAt < 15_000/);

  const source = readFileSync(new URL('../src/ade/ui/source.mjs', import.meta.url), 'utf8');
  assert.match(source, /e\.code === 'KeyS'/);
  assert.doesNotMatch(source, /Array\.from\(/);
  const countLinesFn = source.match(/function countSplitLines[\s\S]*?\n\}/)?.[0];
  const gutterFn = source.match(/function gutter[\s\S]*?\n\}/)?.[0];
  assert.ok(countLinesFn && gutterFn);
  const runGutter = new Function(`${countLinesFn}\n${gutterFn}\nreturn gutter;`)();
  assert.equal(runGutter('single'), '1');
  assert.equal(runGutter('a\nb\nc'), '1\n2\n3');
  assert.equal(runGutter('\n'.repeat(8001)), '');
});
