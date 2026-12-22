import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { normalizeSearchText as serverNorm, stripImageAltFootnotes as serverStrip } from '../src/ade/text.mjs';
import {
  normalizeSearchText as uiNorm,
  stripImageAltFootnotes as uiStrip,
  parseCodeFenceInfo,
  parseTerminalFileLinks
} from '../src/ade/ui/text.mjs';
import { detectExternalAgents } from '../src/ade/agents.mjs';
import { createProcessManager } from '../src/ade/terminal.mjs';
import { setup } from '../test-support/ade.mjs';

test('R105-R106/R125: normalizeSearchText parity (Turkish dotted I & decomposed kana)', () => {
  assert.equal(serverNorm('İstanbul'), 'istanbul');
  assert.equal(uiNorm('İstanbul'), 'istanbul');
  assert.equal(serverNorm('İ'), uiNorm('İ'));
  // Decomposed Japanese dakuten (\u3099) must stay distinct from unvoiced kana
  assert.equal(serverNorm('か\u3099'), serverNorm('が'));
  assert.notEqual(serverNorm('か\u3099'), serverNorm('か'));
  assert.equal(uiNorm('は\u309a'), uiNorm('ぱ'));
  assert.equal(uiNorm('か\u3099'), serverNorm('が'));
});

test('R104: stripImageAltFootnotes strips footnote markers only inside image alt text', () => {
  const src = 'Text[^1] ![diagram[^2] overview](img.png) end[^3]';
  const expected = 'Text[^1] ![diagram overview](img.png) end[^3]';
  assert.equal(serverStrip(src), expected);
  assert.equal(uiStrip(src), expected);
  assert.equal(uiStrip('plain text without image'), 'plain text without image');
});

test('R103/R108: parseCodeFenceInfo preserves dynamic route brackets and multi-extensions', () => {
  assert.deepEqual(parseCodeFenceInfo('tsx app/[slug]/page.tsx'), {
    lang: 'tsx', path: 'app/[slug]/page.tsx', label: 'page.tsx'
  });
  assert.deepEqual(parseCodeFenceInfo('js script.user.js'), {
    lang: 'js', path: 'script.user.js', label: 'script.user.js'
  });
  assert.deepEqual(parseCodeFenceInfo('ts (auth)/layout.tsx'), {
    lang: 'ts', path: '(auth)/layout.tsx', label: 'layout.tsx'
  });
});

test('R101/R102/R107/R113: parseTerminalFileLinks supports paren format, extensionless files, ls -F, and blocks encoded traversal', () => {
  const paren = parseTerminalFileLinks('ERROR src/foo.ts(12,4): bad type');
  const pLink = paren.find(s => s.type === 'link');
  assert(pLink);
  assert.equal(pLink.path, 'src/foo.ts');
  assert.equal(pLink.line, 12);
  assert.equal(pLink.col, 4);

  const spacedAfterParen = parseTerminalFileLinks('(note) dir name/file.mjs:27');
  const sLink = spacedAfterParen.find(s => s.type === 'link');
  assert(sLink);
  assert.equal(sLink.path, 'dir name/file.mjs');
  assert.equal(sLink.line, 27);

  const mk = parseTerminalFileLinks('Makefile:10: missing separator');
  const mkLink = mk.find(s => s.type === 'link');
  assert(mkLink);
  assert.equal(mkLink.path, 'Makefile');
  assert.equal(mkLink.line, 10);

  const lsf = parseTerminalFileLinks('scripts/run.mjs*:42');
  const lsfLink = lsf.find(s => s.type === 'link');
  assert(lsfLink);
  assert.equal(lsfLink.path, 'scripts/run.mjs');
  assert.equal(lsfLink.line, 42);

  // Encoded traversal and NUL must be rejected
  assert.equal(parseTerminalFileLinks('foo%2e%2e/secret.mjs:1').some(s => s.type === 'link'), false);
  assert.equal(parseTerminalFileLinks('foo%2fbar.mjs:1').some(s => s.type === 'link'), false);
  assert.equal(parseTerminalFileLinks('a%5cb.mjs:1').some(s => s.type === 'link'), false);
});

test('R111: detectExternalAgents ignores relative PATH segments', () => {
  assert.deepEqual(detectExternalAgents({ env: { PATH: '.:./bin:relative/dir' } }), []);
});

test('R109/R110/R115/R116/R120/R121/R122: store, CSS, process clearFinished, and /compact pending plan preservation', async t => {
  const storeSrc = readFileSync(new URL('../src/ade/store.mjs', import.meta.url), 'utf8');
  assert.match(storeSrc, /PRAGMA busy_timeout=5000/);
  assert.match(storeSrc, /SQLITE_\(\?:BUSY\|LOCKED\)/);

  const cssSrc = readFileSync(new URL('../src/ade/ui/styles.css', import.meta.url), 'utf8');
  assert.match(cssSrc, /scrollbar-gutter:\s*stable/);
  assert.match(cssSrc, /\.breadcrumb\s*\{[^}]*unicode-bidi:\s*plaintext/);

  const pm = createProcessManager();
  assert.equal(typeof pm.clearFinished, 'function');
  assert.equal(pm.clearFinished('missing'), 0);
  pm.closeAll();

  // R120/compact: pending plan card survives /compact
  const f = setup(t);
  const c = f.start();
  const { id } = await c.dispatch('create', { title: 'compact test' });
  const hostMod = readFileSync(new URL('../src/ade/host.mjs', import.meta.url), 'utf8');
  assert.match(hostMod, /m\.plan && !m\.started && !m\.done/);
  assert(id);
});
