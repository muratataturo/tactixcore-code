import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdirSync, writeFileSync, chmodSync, truncateSync, symlinkSync, readFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { setup } from '../test-support/ade.mjs';
import { detectExternalAgents, handoffCommand } from '../src/ade/agents.mjs';
import { safeGitEnv, normalizeSearchText, sliceUtf8Head, sliceUtf8Tail, flattenRetainedSlice, splitCjkUrlBoundaries, countLines } from '../src/ade/text.mjs';
import { splitCjkUrlToken, countSecrets, redactSecrets, rankFuzzyMatch, parseCodeFenceInfo, trimCommonIndent, countLines as uiCountLines } from '../src/ade/ui/text.mjs';
import { evaluatePrChecks, normalizePrDetail } from '../src/ade/pr.mjs';
import { changes } from '../src/ade/workspace.mjs';

const tinyPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

test('local annotated notes validate PNG data URLs and stay isolated from Pi history', async t => {
  const f = setup(t);
  const c = f.start({ offline: true });
  const { thread } = await c.dispatch('init');
  await c.action('note', { text: '64分 右SBの絞り遅れ', annotation: tinyPng }, thread.id);
  const after = await c.read(thread.id);
  const saved = after.messages.find(m => m.role === 'note');
  assert.equal(saved.text, '64分 右SBの絞り遅れ');
  assert.equal(saved.annotation, tinyPng);

  await assert.rejects(
    c.action('note', { text: 'bad', annotation: 'data:text/html,<script>alert(1)</script>' }, thread.id),
    err => err.code === 'BAD_ANNOTATION'
  );
});

test('change summaries report added and removed line counts for lean changed-files cards', async t => {
  const f = setup(t);
  writeFileSync(join(f.root, 'sample.mjs'), 'export const a = 1;\nexport const b = 2;\n');
  const c = f.start({ offline: true });
  const { thread } = await c.dispatch('init');
  const file = await c.dispatch('file', { id: thread.id, path: 'sample.mjs' });
  await c.action('draft', {
    path: 'sample.mjs',
    sha: file.sha,
    text: 'export const a = 1;\nexport const b = 20;\nexport const c = 30;\n'
  }, thread.id);
  const after = await c.read(thread.id);
  assert.equal(after.changes.length, 1);
  assert.equal(after.changes[0].added, 2);
  assert.equal(after.changes[0].removed, 1);
});

test('worktree inspect detects gitignored local files and removes worktree safely', async t => {
  const f = setup(t);
  writeFileSync(join(f.root, '.gitignore'), '.env.local\n');
  writeFileSync(join(f.root, 'index.mjs'), 'export const ok = true;\n');
  execFileSync('git', ['init', '-q'], { cwd: f.root });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: f.root });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: f.root });
  execFileSync('git', ['add', '.gitignore', 'index.mjs'], { cwd: f.root });
  execFileSync('git', ['commit', '-q', '-m', 'init'], { cwd: f.root });

  const c = f.start({ offline: true });
  const { head } = await c.dispatch('main');
  const { id } = await c.dispatch('create', { title: 'WT test', isolated: true, head });
  const snap = await c.dispatch('state', { id, git: true });
  assert.ok(snap.thread.branch.startsWith('ade/'));
  writeFileSync(join(snap.rootPath, '.env.local'), 'SECRET_LOCAL=1\n');
  writeFileSync(join(snap.rootPath, 'index.mjs'), 'export const ok = false;\n');

  const inspected = await c.dispatch('worktreeInspect', { id });
  assert.equal(inspected.exists, true);
  assert.ok(inspected.ignored.includes('.env.local'));
  assert.ok(inspected.dirty.some(d => d.path === 'index.mjs'));

  // Detaching after inspection must not unlink the checkout or delete its original branch.
  const runGit = args => execFileSync('git', args, { cwd: snap.rootPath, encoding: 'utf8' }).trim();
  runGit(['switch', '-q', '--detach']);
  await assert.rejects(c.dispatch('worktreeInspect', { id }), { code: 'WORKTREE_CHANGED' });
  await assert.rejects(c.action('worktreeRemove', { confirm: true, deleteBranch: true }, id),
    { code: 'WORKTREE_CHANGED' });
  assert.equal(runGit(['rev-parse', snap.thread.branch]), head);
  assert.equal((await c.read(id)).branch, snap.thread.branch);
  runGit(['switch', '-q', snap.thread.branch]);

  await c.action('worktreeRemove', { confirm: true, deleteBranch: true }, id);
  const after = await c.read(id);
  assert.equal(after.branch, null);
  assert.ok(after.messages.some(m => m.text.includes('専用作業ツリー')));
});

test('message queue supports add, reorder, remove and /compact compresses older messages', async t => {
  const f = setup(t);
  const c = f.start({ offline: true });
  const { thread } = await c.dispatch('init');

  const first = await c.dispatch('queueAdd', { id: thread.id, prompt: '/help', model: 'local', mode: 'ask' });
  const second = await c.dispatch('queueAdd', { id: thread.id, prompt: '/files', model: 'local', mode: 'ask' });
  let snap = await c.dispatch('state', { id: thread.id });
  assert.deepEqual(snap.thread.queue.map(q => q.id), [first.id, second.id]);

  await c.dispatch('queueReorder', { id: thread.id, itemId: second.id, toIndex: 0 });
  snap = await c.dispatch('state', { id: thread.id });
  assert.deepEqual(snap.thread.queue.map(q => q.id), [second.id, first.id]);

  await c.dispatch('queueRemove', { id: thread.id, itemId: second.id });
  snap = await c.dispatch('state', { id: thread.id });
  assert.deepEqual(snap.thread.queue.map(q => q.id), [first.id]);

  // Add enough notes to verify /compact compresses older history
  for (let i = 1; i <= 7; i++) {
    await c.action('note', { text: 'note-' + i }, thread.id);
  }
  await c.action('send', { prompt: '/compact', model: 'local', mode: 'ask' }, thread.id);
  const compacted = await c.read(thread.id);
  assert.ok(compacted.messages.some(m => m.kind === 'compact'));
  assert.ok(compacted.messages.length < 7);
});

test('lineage exposes source in thread summaries, pipelines and @mention search work', async t => {
  const f = setup(t);
  writeFileSync(join(f.root, 'tactics.mjs'), 'export const press = true;\n');
  const c = f.start({ offline: true });
  const init = await c.dispatch('init');
  assert.ok(Array.isArray(init.pipelines) && init.pipelines.length >= 3);

  await c.action('note', { text: 'root finding' }, init.thread.id);
  const parent = await c.read(init.thread.id);
  const forked = await c.action('fork', { message: parent.messages[0].id }, parent.id);
  const listSnap = await c.dispatch('state', { id: forked.id });
  const childSummary = listSnap.threads.find(item => item.id === forked.id);
  assert.equal(childSummary.source, parent.id);

  const mentions = await c.dispatch('mention', { id: forked.id, query: 'tactics' });
  assert.ok(mentions.items.some(i => i.path === 'tactics.mjs' && i.repo === null));
});

test('external agent detection respects offline mode and builds safe handoff commands', async t => {
  const f = setup(t);
  const binDir = join(f.base, 'fake-bin');
  mkdirSync(binDir, { recursive: true });
  const fakeCodex = join(binDir, 'codex');
  writeFileSync(fakeCodex, '#!/bin/sh\nexit 0\n');
  chmodSync(fakeCodex, 0o755);

  assert.deepEqual(detectExternalAgents({ env: { PATH: binDir }, offline: true }), []);
  const detected = detectExternalAgents({ env: { PATH: binDir }, offline: false, demo: false });
  assert.equal(detected.length, 1);
  assert.equal(detected[0].id, 'codex');

  const cmd = handoffCommand('codex', "/tmp/my'dir", "fix 'bug'");
  assert.match(cmd, /^cd '\/tmp\/my'\\''dir' && codex 'fix '\\''bug'\\'''$/);
});

test('terminal execCommand requires allowTests and streams command output into thread history', async t => {
  const f = setup(t);
  const locked = f.start({ offline: true });
  const initLocked = await locked.dispatch('init');
  await assert.rejects(
    locked.action('execCommand', { command: 'echo hello', confirm: true }, initLocked.thread.id),
    err => err.code === 'TEST_DISABLED'
  );

  const f2 = setup(t);
  const c = f2.start({ allowTests: true });
  const init = await c.dispatch('init');
  assert.ok(Array.isArray(init.commandPresets) && init.commandPresets.length >= 4);
  await c.action('execCommand', { command: 'echo ade-terminal-ok', confirm: true }, init.thread.id);
  const done = await c.idle(init.thread.id);
  const last = done.messages.at(-1);
  assert.equal(last.check?.kind, 'terminal');
  assert.equal(last.check?.code, 0);
  assert.match(last.check?.output, /ade-terminal-ok/);
});

test('gitCommit and prDraft create a local commit and Conventional Commit PR summary', async t => {
  const f = setup(t);
  writeFileSync(join(f.root, 'app.mjs'), 'export const v = 1;\n');
  execFileSync('git', ['init', '-q'], { cwd: f.root });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: f.root });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: f.root });
  execFileSync('git', ['add', 'app.mjs'], { cwd: f.root });
  execFileSync('git', ['commit', '-q', '-m', 'init'], { cwd: f.root });

  writeFileSync(join(f.root, 'app.mjs'), 'export const v = 2;\n');
  const c = f.start({ offline: true });
  const { thread } = await c.dispatch('init');

  const draft = await c.dispatch('prDraft', { id: thread.id });
  assert.match(draft.title, /^feat:/);
  assert.match(draft.body, /app\.mjs/);
  assert.match(draft.command, /^gh pr create /);

  const committed = await c.action('gitCommit', { message: 'feat: bump v to 2', confirm: true }, thread.id);
  assert.equal(committed.count, 1);
  assert.ok(committed.sha.length >= 7);
  const gitState = await c.dispatch('git', { id: thread.id });
  assert.equal(gitState.files.length, 0);
});

test('background process manager starts, captures output, and stops cleanly', async t => {
  const f = setup(t);
  const c = f.start({ allowTests: true });
  const { thread } = await c.dispatch('init');

  const proc = await c.dispatch('procStart', {
    id: thread.id,
    command: 'echo bg-started && sleep 30',
    confirm: true
  });
  assert.equal(proc.status, 'running');

  // Wait briefly for stdout
  await new Promise(resolve => setTimeout(resolve, 250));
  const snap = await c.dispatch('state', { id: thread.id });
  const running = snap.thread.procs.find(p => p.id === proc.id);
  assert.ok(running);
  assert.match(running.output, /bg-started/);

  const stopped = await c.dispatch('procStop', { id: thread.id, procId: proc.id });
  assert.equal(stopped.status, 'stopped');
});

test('multi-repository thread creation targets sibling repo files independently', async t => {
  const f = setup(t);
  const sibling = join(f.base, 'tactixcore-harness');
  mkdirSync(sibling, { recursive: true });
  writeFileSync(join(sibling, 'harness-only.mjs'), 'export const harness = 42;\n');

  const c = f.start({ offline: true });
  const init = await c.dispatch('init');
  assert.ok(init.relatedRepos.includes('tactixcore-harness'));

  const created = await c.dispatch('create', { title: 'Harness work', repo: 'tactixcore-harness' });
  const file = await c.dispatch('file', { id: created.id, path: 'harness-only.mjs' });
  assert.match(file.text, /harness = 42/);
});

test('batch approveAll/rejectAll and thread tasks checklist (/todo, toggle, remove)', async t => {
  const f = setup(t);
  writeFileSync(join(f.root, 'a.mjs'), 'export const a = 1;\n');
  writeFileSync(join(f.root, 'b.mjs'), 'export const b = 1;\n');
  const c = f.start({ offline: true });
  const { thread } = await c.dispatch('init');

  const fa = await c.dispatch('file', { id: thread.id, path: 'a.mjs' });
  const fb = await c.dispatch('file', { id: thread.id, path: 'b.mjs' });
  await c.action('draft', { path: 'a.mjs', sha: fa.sha, text: 'export const a = 2;\n' }, thread.id);
  await c.action('draft', { path: 'b.mjs', sha: fb.sha, text: 'export const b = 2;\n' }, thread.id);

  await c.action('approveAll', {}, thread.id);
  let after = await c.read(thread.id);
  assert.ok(after.changes.every(ch => ch.status === 'applied'));

  const fa2 = await c.dispatch('file', { id: thread.id, path: 'a.mjs' });
  await c.action('draft', { path: 'a.mjs', sha: fa2.sha, text: 'export const a = 3;\n' }, thread.id);
  await c.action('rejectAll', {}, thread.id);
  after = await c.read(thread.id);
  assert.equal(after.changes.at(-1).status, 'rejected');

  await c.action('send', { prompt: '/todo 後半64分の絞り確認', model: 'local', mode: 'ask' }, thread.id);
  after = await c.read(thread.id);
  assert.equal(after.tasks.length, 1);
  assert.equal(after.tasks[0].done, false);

  await c.action('taskToggle', { taskId: after.tasks[0].id }, thread.id);
  after = await c.read(thread.id);
  assert.equal(after.tasks[0].done, true);

  await c.action('taskRemove', { taskId: after.tasks[0].id }, thread.id);
  after = await c.read(thread.id);
  assert.equal(after.tasks.length, 0);
});

test('v0.19 hardening: safeGitEnv, NFC/NFD search folding, CJK bare URL boundaries and UTF-8 slicing', async t => {
  // t3code #59956: partial-clone maintenance/gc storm guards
  assert.equal(safeGitEnv.GIT_CONFIG_COUNT, '2');
  assert.equal(safeGitEnv.GIT_CONFIG_KEY_0, 'maintenance.auto');
  assert.equal(safeGitEnv.GIT_CONFIG_VALUE_0, 'false');
  assert.equal(safeGitEnv.GIT_CONFIG_KEY_1, 'gc.auto');
  assert.equal(safeGitEnv.GIT_CONFIG_VALUE_1, '0');

  // t3code #60013 / orca #65253: NFC/NFD match while keeping dakuten distinct
  assert.equal(normalizeSearchText('ガハ'.normalize('NFD')), normalizeSearchText('ガハ'.normalize('NFC')));
  assert.notEqual(normalizeSearchText('が'), normalizeSearchText('か'));
  assert.notEqual(normalizeSearchText('パ'), normalizeSearchText('ハ'));
  assert.equal(normalizeSearchText('  Café  Ｒésumé '), 'cafe resume');
  assert.notEqual(normalizeSearchText('किताब'), normalizeSearchText('कताब'));

  // orca #73865: stop bare URLs before glued CJK prose without breaking /2024年夏季 or Japanese paths
  assert.deepEqual(splitCjkUrlToken('https://example.comを確認してください'), ['https://example.com', 'を確認してください']);
  assert.deepEqual(splitCjkUrlToken('https://example.com/docs这是说明'), ['https://example.com/docs', '这是说明']);
  assert.deepEqual(splitCjkUrlToken('https://example.com/2024年夏季'), ['https://example.com/2024年夏季']);
  assert.deepEqual(splitCjkUrlToken('https://ja.wikipedia.org/wiki/ジョン・スミス'), ['https://ja.wikipedia.org/wiki/ジョン・スミス']);
  assert.deepEqual(splitCjkUrlToken('https://a.com/x。続き'), ['https://a.com/x', '。続き']);
  assert.equal(splitCjkUrlBoundaries('参照 https://example.comを確認'), '参照 https://example.com\u200bを確認');

  // orca #73843: UTF-8 boundary-safe head/tail slicing never emits U+FFFD replacement chars
  const sample = 'サッカー分析⚽'.repeat(20);
  const head = flattenRetainedSlice(sliceUtf8Head(sample, 17));
  const tail = flattenRetainedSlice(sliceUtf8Tail(sample, 17));
  assert.ok(!head.includes('\ufffd'));
  assert.ok(!tail.includes('\ufffd'));
  assert.ok(Buffer.byteLength(head, 'utf8') <= 17);
  assert.ok(Buffer.byteLength(tail, 'utf8') <= 17);

  // macOS NFD directory search matches NFC input
  const f = setup(t);
  writeFileSync(join(f.root, 'ゴール分析.mjs'.normalize('NFD')), 'export const g = 1;\n');
  const c = f.start({ offline: true });
  const { thread } = await c.dispatch('init');
  const browsed = await c.dispatch('browse', { id: thread.id, path: '', filter: 'ゴール'.normalize('NFC'), offset: 0 });
  assert.equal(browsed.total, 1);

  // t3code #59996 / #59707: fork preserves sibling repo and sourceTitle
  const f2 = setup(t);
  const sibling = join(f2.base, 'tactixcore-harness');
  mkdirSync(sibling, { recursive: true });
  writeFileSync(join(sibling, 'rule.mjs'), 'export const rule = true;\n');
  const c2 = f2.start({ offline: true });
  const parentCreated = await c2.dispatch('create', { title: 'Harness Parent', repo: 'tactixcore-harness' });
  await c2.action('note', { text: 'parent note' }, parentCreated.id);
  const parent = await c2.read(parentCreated.id);
  const forked = await c2.action('fork', { message: parent.messages[0].id }, parent.id);
  const child = await c2.read(forked.id);
  assert.equal(child.repo, 'tactixcore-harness');
  assert.equal(child.source, parent.id);
  assert.equal(child.sourceTitle, 'Harness Parent');
  const snap = await c2.dispatch('state', { id: forked.id });
  const summary = snap.threads.find(item => item.id === forked.id);
  assert.equal(summary.sourceTitle, 'Harness Parent');
});

test('v0.20: nested worktree deletion guard, sampled dirty totals, inline secret redaction & repo-care pipeline', async t => {
  // t3code #57906: inline secret detection & one-click redaction
  const fakeKey = 'sk-or-v1-' + 'a'.repeat(32);
  const fakeGh = 'ghp_' + 'B'.repeat(30);
  const mixed = `Check ${fakeKey} and ${fakeGh} please`;
  assert.equal(countSecrets(mixed), 2);
  assert.equal(countSecrets('ordinary message without secrets'), 0);
  const redacted = redactSecrets(mixed);
  assert.equal(countSecrets(redacted), 0);
  assert.equal(redacted, 'Check [REDACTED_SECRET] and [REDACTED_SECRET] please');

  // orca #72364 & #72697: dirty/ignored totals and refusing deletion if nested worktree exists
  const f = setup(t);
  writeFileSync(join(f.root, '.gitignore'), 'tmp_ignored/\n');
  writeFileSync(join(f.root, 'root.mjs'), 'export const r = 1;\n');
  execFileSync('git', ['init', '-q'], { cwd: f.root });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: f.root });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: f.root });
  execFileSync('git', ['add', '.gitignore', 'root.mjs'], { cwd: f.root });
  execFileSync('git', ['commit', '-q', '-m', 'init'], { cwd: f.root });

  const c = f.start({ offline: true });
  const init = await c.dispatch('init');
  // t3code #59781: repo-care built-in starter pipeline exists
  assert.ok(init.pipelines.some(p => p.id === 'repo-care'));

  const { head } = await c.dispatch('main');
  const { id } = await c.dispatch('create', { title: 'Outer WT', isolated: true, head });
  const snap = await c.dispatch('state', { id, git: true });
  for (let i = 0; i < 18; i++) writeFileSync(join(snap.rootPath, `dirty-${i}.txt`), 'x');

  // Register a nested worktree inside the outer worktree
  const nestedPath = join(snap.rootPath, 'nested-wt');
  execFileSync('git', ['worktree', 'add', '--quiet', '-b', 'nested-test', nestedPath, head], { cwd: f.root });

  const inspected = await c.dispatch('worktreeInspect', { id });
  // 18 dirty-*.txt files + 1 nested-wt/ directory (sampled to 15 rows)
  assert.equal(inspected.dirtyTotal, 19);
  assert.equal(inspected.dirty.length, 15);
  assert.deepEqual(inspected.nestedWorktrees, ['nested-wt']);

  await assert.rejects(
    c.action('worktreeRemove', { confirm: true, deleteBranch: false }, id),
    err => err.code === 'NESTED_WORKTREE'
  );

  execFileSync('git', ['worktree', 'remove', '--force', nestedPath], { cwd: f.root });
  // Ignore links out of the checkout. A separate repo created after inspection
  // must still be protected, even inside Git-ignored directories.
  const ignored = join(snap.rootPath, 'tmp_ignored');
  mkdirSync(ignored);
  if (process.platform !== 'win32') symlinkSync(f.root, join(ignored, 'external'));
  assert.deepEqual((await c.dispatch('worktreeInspect', { id })).nestedWorktrees, []);
  const embedded = join(ignored, 'separate repo');
  execFileSync('git', ['init', '-q', embedded], { cwd: f.root });
  writeFileSync(join(embedded, 'keep.txt'), 'local changes');
  await assert.rejects(c.action('worktreeRemove', { confirm: true, deleteBranch: true }, id),
    err => err.code === 'NESTED_WORKTREE');
  assert.equal(readFileSync(join(embedded, 'keep.txt'), 'utf8'), 'local changes');
  assert.deepEqual((await c.dispatch('worktreeInspect', { id })).nestedWorktrees, ['tmp_ignored/separate repo']);
  renameSync(embedded, join(f.base, 'rescued'));
  await c.action('worktreeRemove', { confirm: true, deleteBranch: true }, id);
  assert.equal((await c.read(id)).branch, null);
});

test('v0.21: STALE PR check rollup, unavailable labels distinction, allDiffs combined view & incremental store summaries', async t => {
  // t3code #60001: STALE check is pending (never passing), but a newer SUCCESS retry supersedes it in either order
  const lint = { name: 'lint', status: 'COMPLETED', conclusion: 'SUCCESS', completedAt: '2026-12-19T01:00:00Z' };
  const staleBuild = { name: 'build', status: 'COMPLETED', conclusion: 'STALE', isRequired: true, completedAt: '2026-12-19T01:00:00Z' };
  const okBuild = { name: 'build', status: 'COMPLETED', conclusion: 'SUCCESS', isRequired: true, completedAt: '2026-12-19T02:00:00Z' };

  const expired = evaluatePrChecks([lint, staleBuild]);
  assert.equal(expired.state, 'pending');
  assert.equal(expired.pending, 1);

  assert.equal(evaluatePrChecks([lint, staleBuild, okBuild]).state, 'passing');
  assert.equal(evaluatePrChecks([lint, okBuild, staleBuild]).state, 'passing');

  // t3code #59730: unavailable labels stay null rather than empty array []
  const missingLabels = normalizePrDetail({ number: 42, title: 'Fix', state: 'OPEN', statusCheckRollup: [] });
  assert.equal(missingLabels.labels, null);
  const emptyLabels = normalizePrDetail({ number: 43, title: 'Docs', state: 'OPEN', labels: [], statusCheckRollup: [] });
  assert.deepEqual(emptyLabels.labels, []);

  // Combined diff view + incremental store summary updates
  const f = setup(t);
  writeFileSync(join(f.root, 'x.mjs'), 'export const x = 1;\n');
  writeFileSync(join(f.root, 'y.mjs'), 'export const y = 1;\n');
  const c = f.start({ offline: true });
  const { thread } = await c.dispatch('init');
  const fx = await c.dispatch('file', { id: thread.id, path: 'x.mjs' });
  const fy = await c.dispatch('file', { id: thread.id, path: 'y.mjs' });
  await c.action('draft', { path: 'x.mjs', sha: fx.sha, text: 'export const x = 2;\nexport const x2 = 3;\n' }, thread.id);
  await c.action('draft', { path: 'y.mjs', sha: fy.sha, text: 'export const y = 9;\n' }, thread.id);

  const combined = await c.dispatch('allDiffs', { id: thread.id });
  assert.equal(combined.items.length, 2);
  assert.equal(combined.items[0].added, 2);
  assert.equal(combined.items[0].removed, 1);
  assert.equal(combined.items[1].added, 1);
  assert.equal(combined.items[1].removed, 1);

  // Rename & pin update the incremental summary index immediately
  await c.action('rename', { title: 'Updated Summary' }, thread.id);
  await c.action('pin', {}, thread.id);
  const state = await c.dispatch('state', { id: thread.id });
  const row = state.threads.find(item => item.id === thread.id);
  assert.equal(row.title, 'Updated Summary');
  assert.equal(row.pinned, true);
  assert.equal(row.pending, 2);
});

test('v0.22: /help lists /todo, /compact and /dev', async t => {
  const f = setup(t);
  const c = f.start({ offline: true });
  const { thread } = await c.dispatch('init');
  const reply = await c.send('/help', {}, thread.id);
  assert.match(reply.text, /\/todo/);
  assert.match(reply.text, /\/compact/);
  assert.match(reply.text, /\/dev/);
});

test('v0.23: partial hunk approval applies only selected hunks, supports undo, and reports thread storage', async t => {
  const f = setup(t);
  const initial = 'line1\nline2\nline3\nline4\nline5\n';
  const proposed = 'LINE1\nline2\nline3\nline4\nLINE5\n';
  writeFileSync(join(f.root, 'hunks.txt'), initial);

  const c = f.start({ offline: true });
  const { thread } = await c.dispatch('init');
  assert.ok(thread.storage && thread.storage.limit === 8 * 1024 * 1024 && thread.storage.pct >= 0);

  const file = await c.dispatch('file', { id: thread.id, path: 'hunks.txt' });
  await c.action('draft', { path: 'hunks.txt', sha: file.sha, text: proposed }, thread.id);
  const afterDraft = await c.read(thread.id);
  const changeId = afterDraft.changes[0].id;
  const diff = await c.dispatch('diff', { id: thread.id, change: changeId });

  // Apply only the first hunk (replace line1 -> LINE1), skip the last hunk (line5 -> LINE5)
  const firstHunkIndices = diff.parts
    .map((p, idx) => ({ p, idx }))
    .filter(({ p }) => (p.kind === 'add' || p.kind === 'remove') && /line1/i.test(p.text))
    .map(({ idx }) => idx);

  await c.action('approveHunks', { change: changeId, indices: firstHunkIndices }, thread.id);
  const saved = await c.dispatch('file', { id: thread.id, path: 'hunks.txt' });
  assert.equal(saved.text, 'LINE1\nline2\nline3\nline4\nline5\n');

  // Undo restores the exact original file bytes
  await c.action('undo', { change: changeId }, thread.id);
  const reverted = await c.dispatch('file', { id: thread.id, path: 'hunks.txt' });
  assert.equal(reverted.text, initial);
});

test('v0.25: Pi-style fuzzy ranking (word+version) and /compact byte-reduction stats & no-op guard', async t => {
  // pi #13302: `opus55` and `55opus` rank Opus 5.5 above Sonnet 5.5
  const opus = 'anthropic anthropic/claude-opus-5-5';
  const sonnet = 'anthropic anthropic/claude-sonnet-5-5';
  assert.ok(rankFuzzyMatch('opus55', opus) > rankFuzzyMatch('opus55', sonnet));
  assert.ok(rankFuzzyMatch('55opus', opus) > rankFuzzyMatch('55opus', sonnet));
  assert.equal(rankFuzzyMatch('nonexistent', opus), null);

  // t3code #60124 + hermes-agent #173036: /compact reports byte reduction and skips ineffective re-compaction
  const f = setup(t);
  const c = f.start({ offline: true });
  const { thread } = await c.dispatch('init');
  for (let i = 1; i <= 8; i++) {
    await c.action('note', { text: `note-${i} ` + 'x'.repeat(300) }, thread.id);
  }
  await c.action('send', { prompt: '/compact', model: 'local', mode: 'ask' }, thread.id);
  const after = await c.read(thread.id);
  const note = after.messages.find(m => m.kind === 'compact');
  assert.ok(note?.compacted);
  assert.ok(note.compacted.beforeBytes > note.compacted.afterBytes);
  assert.match(note.text, /→/);
  assert.match(note.text, /−\d+%/);

  // Calling /compact immediately again does not fabricate another compaction entry
  const countBefore = after.messages.filter(m => m.kind === 'compact').length;
  await c.action('send', { prompt: '/compact', model: 'local', mode: 'ask' }, thread.id);
  const afterSecond = await c.read(thread.id);
  assert.equal(afterSecond.messages.filter(m => m.kind === 'compact').length, countBefore);
});

test('v0.26: code-fence path labels, one-sided diff fast path, prDraft dedupe & empty queue reuse', async t => {
  // t3code #60127: parse absolute/relative paths and title attributes from fence info strings
  assert.deepEqual(parseCodeFenceInfo('ts /Users/me/app/src/index.ts'), {
    lang: 'ts', path: '/Users/me/app/src/index.ts', label: 'index.ts'
  });
  assert.deepEqual(parseCodeFenceInfo('json /home/me/app/package.json {1,3}'), {
    lang: 'json', path: '/home/me/app/package.json', label: 'package.json'
  });
  assert.deepEqual(parseCodeFenceInfo('mjs ./src/ade/host.mjs'), {
    lang: 'mjs', path: './src/ade/host.mjs', label: 'host.mjs'
  });
  assert.deepEqual(parseCodeFenceInfo('js title="demo.js"'), {
    lang: 'js', path: 'demo.js', label: 'demo.js'
  });
  assert.deepEqual(parseCodeFenceInfo('python'), { lang: 'python', path: null, label: null });
  assert.deepEqual(parseCodeFenceInfo(''), { lang: 'code', path: null, label: null });

  // orca #74005: one-sided & identical diffs return directly without line-diff table allocation
  assert.deepEqual(changes(null, 'a\nb\n'), [{ kind: 'add', text: 'a\nb\n' }]);
  assert.deepEqual(changes('a\nb\n', null), [{ kind: 'remove', text: 'a\nb\n' }]);
  assert.deepEqual(changes('same\n', 'same\n'), [{ kind: 'same', text: 'same\n' }]);
  assert.deepEqual(changes(null, ''), []);

  // t3code #60081 & orca #74080: deduplicate applied paths in prDraft and reuse empty queue array
  const f = setup(t);
  writeFileSync(join(f.root, 'dup.mjs'), 'export const n = 1;\n');
  execFileSync('git', ['init', '-q'], { cwd: f.root });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: f.root });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: f.root });
  execFileSync('git', ['add', 'dup.mjs'], { cwd: f.root });
  execFileSync('git', ['commit', '-q', '-m', 'init'], { cwd: f.root });
  const c = f.start({ offline: true });
  const { thread } = await c.dispatch('init');
  const s1 = await c.dispatch('state', { id: thread.id });
  const s2 = await c.dispatch('state', { id: thread.id, revision: s1.thread.revision });
  assert.equal(s1.thread.queue.length, 0);
  assert.equal(s1.thread.queue, s2.queue);

  // Apply two changes to the same path, then verify prDraft lists dup.mjs only once
  const f1 = await c.dispatch('file', { id: thread.id, path: 'dup.mjs' });
  await c.action('draft', { path: 'dup.mjs', sha: f1.sha, text: 'export const n = 2;\n' }, thread.id);
  const c1 = (await c.read(thread.id)).changes.at(-1).id;
  await c.action('approve', { change: c1 }, thread.id);
  const f2 = await c.dispatch('file', { id: thread.id, path: 'dup.mjs' });
  await c.action('draft', { path: 'dup.mjs', sha: f2.sha, text: 'export const n = 3;\n' }, thread.id);
  const c2 = (await c.read(thread.id)).changes.at(-1).id;
  await c.action('approve', { change: c2 }, thread.id);
  const draft = await c.dispatch('prDraft', { id: thread.id });
  assert.equal((draft.body.match(/`dup\.mjs`/g) ?? []).length, 1);
});

test('v0.27: terminal common-indent trim, empty procs reuse & clean kill-timer teardown', async t => {
  // orca #74035: single-pass left margin trimming leaves unindented/blank strings untouched
  const unindented = 'line1\n  line2';
  assert.equal(trimCommonIndent(unindented), unindented);
  assert.equal(trimCommonIndent('   \n  '), '   \n  ');
  assert.equal(trimCommonIndent('    alpha\n      beta\n\n    gamma'), 'alpha\n  beta\n\ngamma');
  assert.equal(trimCommonIndent(''), '');

  // orca #74080 & #74049: empty procs array is reused across polls
  const f = setup(t);
  const c = f.start({ allowTests: true });
  const { thread } = await c.dispatch('init');
  const s1 = await c.dispatch('state', { id: thread.id });
  const s2 = await c.dispatch('state', { id: thread.id, revision: s1.thread.revision });
  assert.equal(s1.thread.procs.length, 0);
  assert.equal(s1.thread.procs, s2.procs);
});

test('v0.28: allocation-free countLines parity across server and UI helpers', () => {
  for (const [sample, expected] of [['', 0], ['a', 1], ['a\n', 1], ['a\nb', 2], ['a\nb\n', 2], ['\n\n', 2]]) {
    assert.equal(countLines(sample), expected);
    assert.equal(uiCountLines(sample), expected);
  }
});

test('v0.29: fork collapses repeated suffix and derives title from user turn when untitled', async t => {
  const f = setup(t);
  const c = f.start({ offline: true });
  const { thread } = await c.dispatch('init');
  await c.action('note', { text: 'first finding' }, thread.id);
  const t1 = await c.read(thread.id);
  const f1 = await c.action('fork', { message: t1.messages[0].id }, thread.id);
  const tf1 = await c.read(f1.id);
  const f2 = await c.action('fork', { message: tf1.messages[0].id }, f1.id);
  const tf2 = await c.read(f2.id);
  assert.equal((tf2.title.match(/ の分岐/g) ?? []).length, 1);
});

test('v0.33: store preserves newest-first order for same-millisecond thread creation', async t => {
  const f = setup(t);
  const c = f.start({ offline: true });
  const a = await c.dispatch('create', { title: 'first' });
  const b = await c.dispatch('create', { title: 'second' });
  const state = await c.dispatch('state', { id: b.id });
  const ids = state.threads.map(item => item.id);
  assert.ok(ids.indexOf(b.id) < ids.indexOf(a.id));
});

test('v0.34: detectExternalAgents ignores directories named like CLIs on PATH', async t => {
  const f = setup(t);
  const fakeBin = join(f.base, 'fake-bin');
  mkdirSync(join(fakeBin, 'codex'), { recursive: true });
  const detected = detectExternalAgents({ env: { PATH: fakeBin }, offline: false, demo: false });
  assert.deepEqual(detected, []);
});

test('v0.37: gitCommit refuses unresolved conflict markers even when .gitattributes sets -diff', async t => {
  const f = setup(t);
  writeFileSync(join(f.root, '.gitattributes'), '*.txt -diff\n');
  writeFileSync(join(f.root, 'note.txt'), 'clean\n');
  execFileSync('git', ['init', '-q'], { cwd: f.root });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: f.root });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: f.root });
  execFileSync('git', ['add', '.gitattributes', 'note.txt'], { cwd: f.root });
  execFileSync('git', ['commit', '-q', '-m', 'init'], { cwd: f.root });
  writeFileSync(join(f.root, 'note.txt'), '<<<<<<< HEAD\nours\n=======\ntheirs\n>>>>>>> topic\n');
  const c = f.start({ offline: true });
  const { thread } = await c.dispatch('init');
  await assert.rejects(
    c.action('gitCommit', { message: 'fix: commit conflict', confirm: true }, thread.id),
    err => err.code === 'CONFLICT_MARKERS'
  );
  // Resolving the conflict allows committing cleanly
  writeFileSync(join(f.root, 'note.txt'), 'resolved\n');
  const res = await c.action('gitCommit', { message: 'fix: resolved conflict', confirm: true }, thread.id);
  assert.ok(res.sha);
});

test('v0.44: user-stopped Pi stream preserves safe partialText and terminal abort terminates cleanly', async t => {
  // hermes-agent #173288: user-stopped turn keeps safe streamed text, omits secrets
  const f = setup(t);
  const fakeKey = 'sk-or-v1-' + 'k'.repeat(32);
  let releaseStream;
  const started = new Promise(resolve => { releaseStream = resolve; });
  const c = f.start({
    key: fakeKey,
    fetchModel: (_url, { signal }) => {
      const encoder = new TextEncoder();
      const body = new ReadableStream({
        start(controller) {
          controller.enqueue(encoder.encode('data: ' + JSON.stringify({
            id: 'chatcmpl-1', object: 'chat.completion.chunk', model: 'openai/gpt-5-mini',
            choices: [{ index: 0, delta: { role: 'assistant', content: '途中までの分析結果です' }, finish_reason: null }]
          }) + '\n\n'));
          setTimeout(() => releaseStream(), 60);
          signal.addEventListener('abort', () => {
            try { controller.error(new DOMException('aborted', 'AbortError')); } catch { /* closed */ }
          }, { once: true });
        }
      });
      return Promise.resolve(new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } }));
    }
  });
  const { thread } = await c.dispatch('init');
  const { runId } = await c.action('send', { prompt: '分析して', model: 'mini', mode: 'ask' }, thread.id);
  await started;
  await c.dispatch('stop', { id: thread.id, runId });
  const settled = await c.idle(thread.id);
  const stoppedMsg = settled.messages.at(-1);
  assert.equal(stoppedMsg.stopped, true);
  assert.match(stoppedMsg.partialText ?? '', /途中までの分析結果です/);

  // terminal abort cleanly cancels a SIGTERM-resistant process
  const { runTerminalCommand } = await import('../src/ade/terminal.mjs');
  const ac = new AbortController();
  const cmdPromise = runTerminalCommand(f.root, 'trap "" TERM; sleep 30', {
    signal: ac.signal, onText: () => {}, progress: () => {}
  });
  setTimeout(() => ac.abort(), 80);
  await assert.rejects(cmdPromise, err => err?.name === 'AbortError');
});

test('v0.53: Batch 3 regressions (match metrics, telemetry cap, session diagnostics)', async t => {
  const f = setup(t);

  // match.mjs single-pass metrics() and O(N) max-xG matchReport()
  const { example, matchData, metrics, matchReport } = await import('../src/ade/match.mjs');
  const parsed = matchData(example);
  const totals = metrics(parsed.shots);
  assert.deepEqual(totals, { attempts: 12, goals: 2, onTarget: 6, xg: '1.86' });
  const report = matchReport(parsed, 2);
  assert.match(report, /64分の田中/);
  assert.match(report, /0\.43/);
  const noShots = matchReport({ ...parsed, shots: parsed.shots.filter(s => s.half === 1) }, 2);
  assert.match(noShots, /記録されていません/);

  // telemetry.mjs caps retained spans at 500 (newest preserved)
  const { Trace } = await import('../src/telemetry.mjs');
  const trace = new Trace();
  for (let i = 0; i < 520; i++) {
    trace.start(`span-${i}`).end({ idx: i });
  }
  assert.equal(trace.spans.length, 500);
  assert.equal(trace.spans[0].name, 'span-20');
  assert.equal(trace.spans.at(-1).name, 'span-519');

  // telemetry.mjs rejects oversized (>64 KiB) OTLP response
  const oversizedTrace = new Trace('https://example.invalid/v1/traces', async () => new Response('x'.repeat(70000), { status: 200 }));
  oversizedTrace.start('big').end();
  assert.equal(await oversizedTrace.flush(), false);

  // sessions.mjs single-pass NDJSON parsing skips malformed lines and guards >8 MiB
  const { readSessionDiagnostics } = await import('../src/sessions.mjs');
  const diagDir = join(f.root, 'diagnostics');
  mkdirSync(diagDir, { recursive: true });
  const validId = 'session-valid-1234';
  writeFileSync(join(diagDir, `${validId}.ndjson`), '{"type":"ok","n":1}\n{bad-json\n\n{"type":"ok","n":2}\n');
  assert.deepEqual(readSessionDiagnostics(f.root, validId), [{ type: 'ok', n: 1 }, { type: 'ok', n: 2 }]);

  const bigId = 'session-oversize-12';
  const bigFile = join(diagDir, `${bigId}.ndjson`);
  writeFileSync(bigFile, '');
  truncateSync(bigFile, 8 * 1024 * 1024 + 1);
  assert.deepEqual(readSessionDiagnostics(f.root, bigId), []);
});

test('v0.60: Batch 4 regressions (single-pass PR checks, usage guards, pre-aborted check)', async t => {
  const f = setup(t);

  // evaluatePrChecks single-pass counts and STALE superseding
  const rollup = evaluatePrChecks([
    { name: 'ci', status: 'COMPLETED', conclusion: 'STALE', completedAt: '2026-01-01T00:00:00Z' },
    { name: 'ci', status: 'COMPLETED', conclusion: 'SUCCESS', completedAt: '2026-01-01T00:01:00Z' },
    { name: 'lint', status: 'COMPLETED', conclusion: 'FAILURE', completedAt: '2026-01-01T00:01:00Z' },
    { name: 'e2e', status: 'IN_PROGRESS', conclusion: '', startedAt: '2026-01-01T00:02:00Z' },
    { name: 'note', status: 'COMPLETED', conclusion: 'NEUTRAL', completedAt: '2026-01-01T00:01:00Z' }
  ]);
  assert.equal(rollup.state, 'failing');
  assert.equal(rollup.passed, 1);
  assert.equal(rollup.failed, 1);
  assert.equal(rollup.pending, 1);
  assert.equal(rollup.checks.length, 4);

  // formatCount / formatUsd guard non-finite and negative inputs
  const { formatCount, formatUsd } = await import('../src/usage.mjs');
  assert.equal(formatCount(NaN), '—');
  assert.equal(formatCount(-1), '—');
  assert.equal(formatCount(Infinity), '—');
  assert.equal(formatCount(1234, 0, 1), '1,234');
  assert.equal(formatUsd(NaN, 0, 1), '—');
  assert.equal(formatUsd(-0.5, 0, 1), '—');
  assert.equal(formatUsd(0.000000001, 0, 1), '<$0.00000001');

  // checkFile rejects cleanly when signal is already aborted
  const { checkFile } = await import('../src/ade/checks.mjs');
  const ac = new AbortController();
  ac.abort();
  await assert.rejects(
    checkFile({ path: 'ok.mjs', text: 'export const x = 1;\n' }, { root: f.root, signal: ac.signal, progress: () => {} }),
    err => err?.name === 'AbortError'
  );
});

test('v0.79: Batch 5 regressions (local single-pass, CJK URL O(N), studio-view unique, terminal pre-abort)', async t => {
  const f = setup(t);

  // local.mjs matchAnswer() O(N) max xG and single-pass period totals
  const { example, matchData } = await import('../src/ade/match.mjs');
  const { matchAnswer } = await import('../src/ade/local.mjs');
  const parsed = matchData(example);
  const full = matchAnswer(parsed, 0);
  assert.equal(full.kind, 'shots');
  assert.equal(full.focus, parsed.shots.find(s => s.minute === 64).id);
  assert.match(full.text, /1.29|0.57/);

  // O(N) multi-URL CJK boundary splitting parity across server & UI helpers
  const multi = '参照 https://example.com/aを確認し、次に https://example.org/bも確認';
  const uiParts = splitCjkUrlToken(multi);
  assert.equal(uiParts.length, 3);
  assert.equal(uiParts[0], '参照 https://example.com/a');
  const srv = splitCjkUrlBoundaries(multi);
  assert.equal(srv.split('\u200b').length, 3);

  // studio-view.mjs single-pass gameList() scopes by team and rejects duplicate keys
  const { gameList } = await import('../src/ade/studio-view.mjs');
  const team = { key: 'tk', account: 'acc1', id: 'team1' };
  const scoped = gameList({ count: 2, games: [
    { account_id: 'acc1', team_id: 'team1', game_id: 'g1', workspace_id: 'w1', name: 'A', kind: 'own', videos_count: 1 },
    { account_id: 'acc1', team_id: 'other', game_id: 'g2', workspace_id: 'w2', name: 'B', kind: 'own', videos_count: 1 }
  ] }, team);
  assert.equal(scoped.length, 1);
  assert.equal(scoped[0].id, 'g1');
  assert.throws(() => gameList({ count: 2, games: [
    { account_id: 'acc1', team_id: 'team1', game_id: 'g1', workspace_id: 'w1', name: 'A', kind: 'own', videos_count: 1 },
    { account_id: 'acc1', team_id: 'team1', game_id: 'g1', workspace_id: 'w1', name: 'A', kind: 'own', videos_count: 1 }
  ] }, team));

  // terminal.mjs rejects pre-aborted signal cleanly
  const { runTerminalCommand } = await import('../src/ade/terminal.mjs');
  const ac = new AbortController();
  ac.abort();
  await assert.rejects(
    runTerminalCommand(f.root, 'echo hi', { signal: ac.signal, onText: () => {}, progress: () => {} }),
    err => err?.name === 'AbortError'
  );
});

test('v0.87: Batch 6 regressions (RTL bidi plaintext CSS & analysis-cli repeated option)', async () => {
  const { readFileSync } = await import('node:fs');
  const styles = readFileSync(new URL('../src/ade/ui/styles.css', import.meta.url), 'utf8');
  const studio = readFileSync(new URL('../src/ade/ui/studio.css', import.meta.url), 'utf8');
  assert.match(styles, /\.truncate\s*\{[^}]*unicode-bidi:\s*plaintext/);
  assert.match(studio, /\.sn-label b\s*\{[^}]*unicode-bidi:\s*plaintext/);

  const { runAnalysisCommand } = await import('../src/analysis-cli.mjs');
  let errOut = '';
  const code = await runAnalysisCommand('run', ['soccer-ownteam', '--team-id', 'a', '--team-id', 'b', '--input', 'x.json'], {
    out: () => {}, err: s => { errOut += s; }, env: {}
  });
  assert.equal(code, 2);
  assert.ok(errOut.length > 0);
});

test('v0.91: parseTerminalFileLinks extracts safe workspace file:line links only', async () => {
  const { parseTerminalFileLinks } = await import('../src/ade/ui/text.mjs');
  const out = 'at foo (src/ade/host.mjs:42:5)\nFAIL ./test/ade-host.test.mjs:19\nsee https://example.com/a.js:12\nskip ../secret.js:3 .env:1 /abs/path.js:4 id_rsa:2';
  const segs = parseTerminalFileLinks(out);
  const links = segs.filter(s => s.type === 'link');
  assert.deepEqual(links.map(l => ({ path: l.path, line: l.line, col: l.col })), [
    { path: 'src/ade/host.mjs', line: 42, col: 5 },
    { path: 'test/ade-host.test.mjs', line: 19, col: null }
  ]);
  assert.equal(segs.map(s => s.text).join(''), out);
  assert.deepEqual(parseTerminalFileLinks('plain text without colons'), [{ type: 'text', text: 'plain text without colons' }]);
});

test('v0.93: buildDiffRows pairs adjacent remove+add chunks for side-by-side diff', async () => {
  const { buildDiffRows } = await import('../src/ade/ui/text.mjs');
  const rows = buildDiffRows([
    { kind: 'same', text: 'a\n' },
    { kind: 'remove', text: 'old\n' },
    { kind: 'add', text: 'new1\nnew2\n' },
    { kind: 'same', text: 'z\n' }
  ]);
  assert.equal(rows.length, 3);
  assert.equal(rows[0].kind, 'same');
  assert.equal(rows[1].kind, 'change');
  assert.equal(rows[1].left.line, 2);
  assert.equal(rows[1].left.partIndex, 1);
  assert.equal(rows[1].right.line, 2);
  assert.equal(rows[1].right.partIndex, 2);
  assert.equal(rows[2].kind, 'same');
  assert.equal(rows[2].left.line, 3);
  assert.equal(rows[2].right.line, 4);
});

test('v0.95: per-file Git stage, unstage, stagedOnly commit and path traversal guard', async t => {
  const f = setup(t);
  execFileSync('git', ['init', '-b', 'main'], { cwd: f.root });
  execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: f.root });
  execFileSync('git', ['config', 'user.email', 'test@example.invalid'], { cwd: f.root });
  writeFileSync(join(f.root, 'a.txt'), 'init\n');
  writeFileSync(join(f.root, 'b.txt'), 'init\n');
  execFileSync('git', ['add', '.'], { cwd: f.root });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: f.root });

  writeFileSync(join(f.root, 'a.txt'), 'changed-a\n');
  writeFileSync(join(f.root, 'b.txt'), 'changed-b\n');
  const c = f.start({ offline: true });
  const { thread } = await c.dispatch('init');

  await assert.rejects(c.action('gitStage', { path: '../outside.txt' }, thread.id), { code: 'BAD_PATH' });
  await c.action('gitStage', { path: 'a.txt' }, thread.id);
  let git = await c.dispatch('git', { id: thread.id });
  assert.equal(git.files.find(x => x.path === 'a.txt').staged, true);
  assert.equal(git.files.find(x => x.path === 'b.txt').staged, false);

  await c.action('gitUnstage', { path: 'a.txt' }, thread.id);
  git = await c.dispatch('git', { id: thread.id });
  assert.equal(git.files.find(x => x.path === 'a.txt').staged, false);

  await c.action('gitStage', { path: 'a.txt' }, thread.id);
  const res = await c.action('gitCommit', { message: 'commit staged only', confirm: true, stagedOnly: true }, thread.id);
  assert.equal(res.count, 1);
  git = await c.dispatch('git', { id: thread.id });
  assert.deepEqual(git.files.map(x => x.path), ['b.txt']);
});

test('v0.97: spaced terminal links, Quick Open file:line jump, duplicate disambiguation & localized bytes', async () => {
  const { parseTerminalFileLinks, parseFileJumpQuery, disambiguateFilePaths, formatBytesJa } = await import('../src/ade/ui/text.mjs');
  const spaced = 'see "src/my file.mjs":42 and \'docs/my notes.md:7:2\' and src/sub dir/app.js:9';
  const links = parseTerminalFileLinks(spaced).filter(s => s.type === 'link');
  assert.deepEqual(links.map(l => ({ path: l.path, line: l.line, col: l.col })), [
    { path: 'src/my file.mjs', line: 42, col: null },
    { path: 'docs/my notes.md', line: 7, col: 2 },
    { path: 'src/sub dir/app.js', line: 9, col: null }
  ]);
  assert.equal(parseTerminalFileLinks(spaced).map(s => s.text).join(''), spaced);
  assert.deepEqual(parseTerminalFileLinks('"../secret file.js":1 ".env":2'), [{ type: 'text', text: '"../secret file.js":1 ".env":2' }]);

  assert.deepEqual(parseFileJumpQuery('src/ade/host.mjs:42:5'), { pathQuery: 'src/ade/host.mjs', line: 42, col: 5 });
  assert.deepEqual(parseFileJumpQuery('README.md'), { pathQuery: 'README.md', line: undefined, col: undefined });

  const disamb = disambiguateFilePaths([
    { path: 'src/index.mjs', repo: '' },
    { path: 'test/index.mjs', repo: 'router' },
    { path: 'src/unique.mjs', repo: '' }
  ]);
  assert.equal(disamb[0].duplicate, true);
  assert.equal(disamb[0].detail, 'src');
  assert.equal(disamb[1].duplicate, true);
  assert.equal(disamb[1].detail, 'router · test');
  assert.equal(disamb[2].duplicate, false);

  assert.equal(formatBytesJa(512), '512 B');
  assert.equal(formatBytesJa(2048), '2 KiB');
});

test('v0.98: permanent refusal in queued turn posts visible failure message instead of silent drop', async t => {
  const f = setup(t);
  const c = f.start({ offline: true });
  const { thread } = await c.dispatch('init');
  // Queue a turn that requires Pi while offline (permanent NO_KEY refusal), then run a local turn.
  await c.dispatch('queueAdd', { id: thread.id, prompt: 'needs pi', model: 'mini', mode: 'ask' });
  await c.send('/doctor', { model: 'local', mode: 'ask' }, thread.id);
  for (let i = 0; i < 40; i++) {
    const cur = await c.read(thread.id);
    if (!cur.running && cur.messages.some(m => m.text.includes('キュー内の指示を実行できませんでした'))) break;
    await new Promise(r => setTimeout(r, 25));
  }
  const done = await c.read(thread.id);
  assert.ok(done.messages.some(m => m.failed && m.text.includes('キュー内の指示を実行できませんでした')));
  assert.equal(done.queue.length, 0);
});

test('v0.101: diffInlineLines highlights changed spans in EN/CJK and skips mismatched/oversized chunks', async () => {
  const { diffInlineLines } = await import('../src/ade/ui/text.mjs');
  const en = diffInlineLines('const count = 1;\n', 'const count = 2;\n');
  assert.ok(en);
  assert.deepEqual(en.left[0], [
    { text: 'const count = ', changed: false },
    { text: '1', changed: true },
    { text: ';', changed: false }
  ]);
  assert.deepEqual(en.right[0], [
    { text: 'const count = ', changed: false },
    { text: '2', changed: true },
    { text: ';', changed: false }
  ]);
  const ja = diffInlineLines('シュート数は5本です\n', 'シュート数は7本です\n');
  assert.equal(ja.left[0].find(s => s.changed).text, '5');
  assert.equal(ja.right[0].find(s => s.changed).text, '7');
  assert.equal(diffInlineLines('a\n', 'a\nb\n'), null);
  assert.equal(diffInlineLines('x'.repeat(4001), 'y'.repeat(4001)), null);
});

test('v0.102: gitStageAll, gitUnstageAll and gitDiscard enforce confirm and untracked guards', async t => {
  const f = setup(t);
  execFileSync('git', ['init', '-b', 'main'], { cwd: f.root });
  execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: f.root });
  execFileSync('git', ['config', 'user.email', 'test@example.invalid'], { cwd: f.root });
  writeFileSync(join(f.root, 't1.txt'), 'orig1\n');
  writeFileSync(join(f.root, 't2.txt'), 'orig2\n');
  execFileSync('git', ['add', '.'], { cwd: f.root });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: f.root });

  writeFileSync(join(f.root, 't1.txt'), 'mod1\n');
  writeFileSync(join(f.root, 't2.txt'), 'mod2\n');
  writeFileSync(join(f.root, 'new.txt'), 'untracked\n');
  const c = f.start({ offline: true });
  const { thread } = await c.dispatch('init');

  await c.action('gitStageAll', {}, thread.id);
  let git = await c.dispatch('git', { id: thread.id });
  assert.equal(git.files.filter(x => x.staged).length, 3);

  await c.action('gitUnstageAll', {}, thread.id);
  git = await c.dispatch('git', { id: thread.id });
  assert.equal(git.files.filter(x => x.staged).length, 0);

  await assert.rejects(c.action('gitDiscard', { path: 't1.txt' }, thread.id), { code: 'DISCARD_CONFIRM' });
  await assert.rejects(c.action('gitDiscard', { path: 'new.txt', confirm: true }, thread.id), { code: 'UNTRACKED_FILE' });
  await c.action('gitDiscard', { path: 't1.txt', confirm: true }, thread.id);
  const { readFileSync } = await import('node:fs');
  assert.equal(readFileSync(join(f.root, 't1.txt'), 'utf8'), 'orig1\n');
});

test('v0.103: /git marks staged files and /help documents /thinking', async t => {
  const f = setup(t);
  execFileSync('git', ['init', '-b', 'main'], { cwd: f.root });
  execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: f.root });
  execFileSync('git', ['config', 'user.email', 'test@example.invalid'], { cwd: f.root });
  writeFileSync(join(f.root, 's.txt'), 'v1\n');
  execFileSync('git', ['add', 's.txt'], { cwd: f.root });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: f.root });
  writeFileSync(join(f.root, 's.txt'), 'v2\n');
  const c = f.start({ offline: true });
  const { thread } = await c.dispatch('init');
  await c.action('gitStage', { path: 's.txt' }, thread.id);
  const gitReply = await c.send('/git', {}, thread.id);
  assert.match(gitReply.text, /\[staged\]/);
  const helpReply = await c.send('/help', {}, thread.id);
  assert.match(helpReply.text, /\/thinking/);
});

test('v0.107: Batch A-C regressions (clampLineNumber, single-pass match/pr, ja-JP formatting, Cmd+G)', async () => {
  const { clampLineNumber } = await import('../src/ade/ui/text.mjs');
  assert.equal(clampLineNumber('42', 100), 42);
  assert.equal(clampLineNumber('0', 100), 1);
  assert.equal(clampLineNumber('999', 100), 100);
  assert.equal(clampLineNumber('abc', 100), null);

  const { normalizePrDetail } = await import('../src/ade/pr.mjs');
  const pr = normalizePrDetail({ number: 7, title: 'T', state: 'OPEN', labels: ['bug', { name: 'ux' }, null] });
  assert.deepEqual(pr.labels, ['bug', 'ux']);

  const { matchReport } = await import('../src/ade/match.mjs');
  const report = matchReport({
    team: 'North FC',
    opponent: 'South FC',
    shots: [
      { id: '1', minute: 12, half: 1, player: 'A', x: 90, y: 50, xg: 0.2, result: 'goal' },
      { id: '2', minute: 68, half: 2, player: 'B', x: 88, y: 45, xg: 0.3, result: 'saved' }
    ]
  }, 0);
  assert.match(report, /前半/);
  assert.match(report, /後半/);

  const { readFileSync } = await import('node:fs');
  const panelsSrc = readFileSync(new URL('../src/ade/ui/panels.mjs', import.meta.url), 'utf8');
  const timelineSrc = readFileSync(new URL('../src/ade/ui/timeline.mjs', import.meta.url), 'utf8');
  const appSrc = readFileSync(new URL('../src/ade/ui/app.mjs', import.meta.url), 'utf8');
  assert.ok(panelsSrc.includes('onauxclick') && panelsSrc.includes("'data-path': p"));
  assert.ok(timelineSrc.includes("toLocaleString('ja-JP')"));
  assert.ok(appSrc.includes('goToLineDialog') && appSrc.includes("e.key.toLowerCase() === 'g'"));
});

test('v0.110: Batch G-H regressions (codespell spaced link, tab-size 4, paused send guard, timer reuse)', async () => {
  const { parseTerminalFileLinks } = await import('../src/ade/ui/text.mjs');
  const hit = 'docs/my guide.md:12: teh ==> the';
  const links = parseTerminalFileLinks(hit).filter(s => s.type === 'link');
  assert.deepEqual(links.map(l => ({ path: l.path, line: l.line })), [{ path: 'docs/my guide.md', line: 12 }]);
  assert.equal(parseTerminalFileLinks(hit).map(s => s.text).join(''), hit);

  const { readFileSync } = await import('node:fs');
  const enhCss = readFileSync(new URL('../src/ade/ui/enhancements.css', import.meta.url), 'utf8');
  const workCss = readFileSync(new URL('../src/ade/ui/work.css', import.meta.url), 'utf8');
  const composerSrc = readFileSync(new URL('../src/ade/ui/composer.mjs', import.meta.url), 'utf8');
  const timelineSrc = readFileSync(new URL('../src/ade/ui/timeline.mjs', import.meta.url), 'utf8');
  assert.match(enhCss, /\.term-out\s*\{[^}]*tab-size:\s*4/);
  assert.match(workCss, /\.check-card \.raw\s*\{[^}]*tab-size:\s*4/);
  assert.ok(composerSrc.includes('!ctx.online()'));
  assert.ok(timelineSrc.includes("'data-run-id'"));
});

test('v0.111: Batch I regressions (single-pass /files & formatCitationsBlock dedupe)', async t => {
  const f = setup(t);
  writeFileSync(join(f.root, 'one.txt'), '1');
  const c = f.start({ offline: true });
  const { thread } = await c.dispatch('init');
  const filesReply = await c.send('/files', {}, thread.id);
  assert.match(filesReply.text, /- one\.txt/);
  const { readFileSync } = await import('node:fs');
  const composerSrc = readFileSync(new URL('../src/ade/ui/composer.mjs', import.meta.url), 'utf8');
  assert.ok(composerSrc.includes('function formatCitationsBlock('));
});

test('v0.113: Batch M regressions (capDiffParts, compact boundary, model palette priority, terminal finish guard)', async () => {
  const { capDiffParts } = await import('../src/ade/ui/text.mjs');
  const many = Array.from({ length: 300 }, (_, i) => ({ kind: i % 2 === 0 ? 'add' : 'same', text: 'line ' + i + '\n' }));
  const capped = capDiffParts(many, 240, 2000);
  assert.equal(capped.truncated, true);
  assert.equal(capped.parts.length, 240);
  assert.equal(capped.added, 150);
  assert.equal(capped.totalLines, 300);
  assert.equal(capped.omittedParts, 60);

  // Single giant chunk exceeding maxLines slices cleanly on a line boundary
  const giant = [{ kind: 'add', text: 'x\n'.repeat(2500) }];
  const giantCap = capDiffParts(giant, 240, 2000);
  assert.equal(giantCap.truncated, true);
  assert.equal(giantCap.shownLines, 2000);
  assert.equal(giantCap.totalLines, 2500);
  assert.equal(giantCap.parts[0].text.endsWith('\n'), true);

  const { readFileSync } = await import('node:fs');
  const timelineSrc = readFileSync(new URL('../src/ade/ui/timeline.mjs', import.meta.url), 'utf8');
  const appSrc = readFileSync(new URL('../src/ade/ui/app.mjs', import.meta.url), 'utf8');
  const terminalSrc = readFileSync(new URL('../src/ade/terminal.mjs', import.meta.url), 'utf8');
  const enhCss = readFileSync(new URL('../src/ade/ui/enhancements.css', import.meta.url), 'utf8');
  assert.ok(timelineSrc.includes("m.kind === 'compact'") && timelineSrc.includes('compact-boundary'));
  assert.ok(enhCss.includes('.compact-boundary') && enhCss.includes('.diff-truncated'));
  assert.ok(appSrc.includes("thinking reasoning effort level model 推論 思考 モデル"));
  assert.ok(appSrc.includes("model agent pi mode モデル"));
  assert.match(terminalSrc, /const finish = code => \{\s*if \(entry\.exited\) return;/);
});
