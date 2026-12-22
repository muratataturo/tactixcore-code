import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('v0.131.0: idle DOM signature guards and explicit stopped/failed journal badges', () => {
  const app = readFileSync(new URL('../src/ade/ui/app.mjs', import.meta.url), 'utf8');
  assert.match(app, /if \(sig === lastTasksSig && !host\.hidden && host\.childNodes\.length\) return;/);
  assert.match(app, /if \(sig === lastLineageSig && !bar\.hidden && bar\.childNodes\.length\) return;/);

  const inspector = readFileSync(new URL('../src/ade/ui/inspector.mjs', import.meta.url), 'utf8');
  assert.match(inspector, /if \(sig === lastTabsSig && \$\('tabs'\)\.childNodes\.length\) return;/);

  const timeline = readFileSync(new URL('../src/ade/ui/timeline.mjs', import.meta.url), 'utf8');
  assert.match(timeline, /m\.stopped && h\('span', 'badge pending', '中断'\)/);
  assert.match(timeline, /!m\.stopped && m\.failed && h\('span', 'badge', 'エラー'\)/);
});
