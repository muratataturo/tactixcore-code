import assert from 'node:assert/strict';
import { test } from 'node:test';
import { existsSync, linkSync, readFileSync, statSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { openWorkspace, changes } from '../src/ade/workspace.mjs';
import { setup } from '../test-support/ade.mjs';

test('workspace isolates the profile, keys and aliases and bounds file access', t => {
  const f = setup(t);
  const envFile = f.write('club.conf', 'fixture');
  const profile = join(f.root, 'settings');
  f.write('settings/notes', 'profile');
  f.write('sample.md', '日本語');
  f.write('nul.bin', Buffer.from([0, 1]));
  f.write('invalid.txt', Buffer.from([0xff]));
  f.write('big.txt', 'a'.repeat(256 * 1024 + 1));
  f.write('ignored.txt', 'sk-or-v1-' + 'a'.repeat(48));
  f.write('id_ed25519', 'fixture');
  f.write('data/video.mp4', 'fixture');
  f.write('config/credentials.yaml', 'fixture');
  symlinkSync(f.base, join(f.root, 'alias'));
  linkSync(f.write('linked', 'fixture'), join(f.root, 'twin'));
  const work = openWorkspace(f.root, { profile, envFile });
  assert.equal(work.read('sample.md').text, '日本語');
  assert(!work.list().some(e => ['alias', 'club.conf', 'data', 'settings', 'id_ed25519'].includes(e.path)));
  for (const path of ['sample.md/', 'club.conf', 'CLUB.CONF', '../club/sample.md', './sample.md', 'alias/test.txt',
    'nul.bin', 'invalid.txt', 'big.txt', 'ignored.txt', 'id_ed25519', 'data/video.mp4', 'linked', 'twin',
    'settings/notes', 'a\\b', 'x:y', '.git/config', 'config/credentials.yaml', '.env', '/etc/passwd']) {
    assert.throws(() => work.read(path), undefined, path);
    assert.throws(() => work.draft(path, 'test', null), undefined, path);
  }
  assert.throws(() => work.list('../'));
  assert.throws(() => work.draft('.GitHub/workflows/main.yml', 'unsafe', null));
  assert.throws(() => work.draft('preview', 'sk-or-v1-' + 'a'.repeat(48), null));
  assert.throws(() => openWorkspace(f.root, { profile: f.root }).list());
});

test('directory search includes names after the first page', t => {
  const f = setup(t);
  for (let n = 0; n < 203; ++n) f.write('file-' + String(n).padStart(4, '0'), 'x');
  const work = openWorkspace(f.root);
  assert.equal(work.list().length, 200);
  assert.equal(work.browse('', '', 200).items.length, 3);
  assert.equal(work.browse('', 'FILE-0202').items[0].path, 'file-0202');
  assert.throws(() => work.browse('', '', -1));
});

test('approval uses the exact reviewed bytes, rechecks disk, and does not delete new files', async t => {
  const f = setup(t);
  const path = 'scripts/analyze.mjs';
  const input = f.write(path, 'first\n', { mode: 0o700 });
  const { read, action, dispatch } = f.start();
  const { id } = await read();
  const { sha } = await dispatch('file', { id, path });
  await action('draft', { path, sha, text: 'second\n' });
  const [summary] = (await read()).changes;
  assert.equal(summary.before, undefined);
  const change = summary.id;
  const original = await dispatch('diff', { id, change });
  assert.deepEqual(original.parts, [{ kind: 'remove', text: 'first\n' }, { kind: 'add', text: 'second\n' }]);
  assert.equal(readFileSync(input, 'utf8'), 'first\n');
  f.write(path, 'outside edit');
  await assert.rejects(action('approve', { change }), { code: 'STALE_FILE' });
  assert.equal(readFileSync(input, 'utf8'), 'outside edit');
  assert.equal((await read()).changes[0].status, 'pending');
  f.write(path, 'first\n');
  await action('approve', { change, text: 'unreviewed' });
  assert.equal(readFileSync(input, 'utf8'), 'second\n');
  assert.equal(statSync(input).mode & 0o777, 0o700);
  await assert.rejects(action('approve', { change }), { code: 'ALREADY_REVIEWED' });
  f.write(path, 'newer');
  await assert.rejects(action('undo', { change }), { code: 'STALE_FILE' });
  f.write(path, 'second\n');
  await action('undo', { change });
  assert.equal(readFileSync(input, 'utf8'), 'first\n');
  const newPath = 'docs/report.md';
  await action('draft', { path: newPath, sha: null, text: '# Report' });
  assert(!existsSync(join(f.root, 'docs')));
  const fresh = { change: (await read()).changes.at(-1).id };
  await action('approve', fresh);
  await assert.rejects(action('undo', fresh), { code: 'NEW_FILE' });
  assert.equal(readFileSync(join(f.root, newPath), 'utf8'), '# Report');
  assert.equal((await read()).changes.at(-1).status, 'applied');
});

test('two threads cannot overwrite each other by approving a stale base', async t => {
  const f = setup(t);
  const { action, dispatch, read } = f.start();
  const ids = [(await read()).id, (await dispatch('create')).id];
  const changes = [];
  for (const id of ids) {
    await action('draft', { path: 'new.md', text: id, sha: null }, id);
    changes.push({ change: (await read(id)).changes[0].id });
  }
  await action('approve', changes[1], ids[1]);
  await assert.rejects(action('approve', changes[0], ids[0]), { code: 'STALE_FILE' });
  await action('reject', changes[0], ids[0]);
  assert.equal(readFileSync(join(f.root, 'new.md'), 'utf8'), ids[1]);
});

test('Git fork takes the confirmed HEAD, keeps original edits separate, and fails closed on a switched branch', async t => {
  const f = setup(t);
  f.git('init', '-q', '-b', 'main');
  const envFile = f.write('auth-location.txt', 'not a key');
  f.write('notes.md', 'A\n');
  f.git('add', 'notes.md', 'auth-location.txt');
  f.git('commit', '-qm', 'fixture');
  f.write('notes.md', 'B\n');
  const { action, dispatch, read } = f.start({ envFile });
  const { git, thread } = await dispatch('init');
  const { head } = await dispatch('main');
  assert.equal(head, f.git('rev-parse', 'HEAD'));
  assert.deepEqual(git.files, [{ code: 'M', path: 'notes.md', staged: false, unstaged: true }]);
  const main = { id: thread.id, path: 'notes.md' };
  assert.deepEqual((await dispatch('gitDiff', main)).parts, changes('A\n', 'B\n'));
  await assert.rejects(dispatch('create', { isolated: true, head: '0'.repeat(40) }), { code: 'HEAD_CHANGED' });
  await action('send', { model: 'local', prompt: '/note 64分', mode: 'ask' });
  const { id } = await action('fork', { message: (await read()).messages[0].id, isolated: true, head });
  const tree = await dispatch('state', { id, git: true });
  assert.match(tree.thread.branch, /^ade\//);
  assert.equal(tree.git.branch, tree.thread.branch);
  assert.equal(tree.thread.messages[0].text, '64分');
  const file = await dispatch('file', { ...main, id });
  assert.equal(file.text, 'A\n');
  await assert.rejects(dispatch('file', { id, path: 'auth-location.txt' }), { code: 'FILE_UNAVAILABLE' });
  await action('draft', { path: file.path, text: 'C\n', sha: file.sha }, id);
  await action('approve', { change: (await read(id)).changes.at(-1).id }, id);
  assert.equal((await dispatch('file', main)).text, 'B\n');
  assert.equal(readFileSync(join(tree.rootPath, 'notes.md'), 'utf8'), 'C\n');
  f.git('-C', tree.rootPath, 'switch', '-qc', 'another');
  await assert.rejects(dispatch('file', { ...main, id }), { code: 'WORKTREE_MISSING' });
  assert.equal((await read(id)).messages[0].text, '64分');
});
